import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import { Analysis } from "../models/Analysis.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { analyze } from "../services/llm.js";
import { extractText } from "../services/ingest.js";
import { toMarkdown } from "../services/export.js";
import { recordAudit } from "../services/audit.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { httpError } from "../utils/httpError.js";

const MAX_TEXT_CHARS = 60000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
});

function makeTitle(text) {
  const firstLine = text.split("\n").find((line) => line.trim()) || "Untitled";
  return firstLine.trim().slice(0, 80);
}

function isValidId(id) {
  return mongoose.isValidObjectId(id);
}

export function createAnalysesRouter({
  AnalysisModel = Analysis,
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  analyzeFn = analyze,
  extractTextFn = extractText,
  authMiddleware,
  analyzeLimiter = (req, res, next) => next(),
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireAuth, scopeToWorkspace);

  // List recent analyses in the caller's workspace
  router.get("/", async (req, res, next) => {
    try {
      const items = await AnalysisModel.find({ workspaceId: req.workspaceId })
        .sort({ createdAt: -1 })
        .limit(50)
        .select("title createdAt")
        .lean();
      res.json(
        items.map((item) => ({
          id: String(item._id),
          title: item.title,
          createdAt: item.createdAt,
        }))
      );
    } catch (error) {
      next(error);
    }
  });

  // Create an analysis from pasted text or an uploaded file
  router.post(
    "/",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    upload.single("file"),
    async (req, res, next) => {
      try {
        let text;
        let title;

        if (req.file) {
          text = await extractTextFn(req.file.originalname, req.file.buffer);
          title = req.file.originalname.slice(0, 200);
        } else {
          text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
        }

        if (!text) {
          throw httpError(400, "Paste requirements or upload a file.");
        }
        if (text.length > MAX_TEXT_CHARS) {
          throw httpError(413, `Input is too long (max ${MAX_TEXT_CHARS} characters).`);
        }

        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const result = await analyzeFn(text);
        const doc = await AnalysisModel.create({
          title: title || makeTitle(text),
          sourceText: text,
          result,
          workspaceId: req.workspaceId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "analysis.create",
          resourceType: "analysis",
          resourceId: doc._id,
          req,
        });

        res.status(201).json({ id: String(doc._id), title: doc.title, result: doc.result });
      } catch (error) {
        next(error);
      }
    }
  );

  // Get one analysis (workspace-scoped)
  router.get("/:id", async (req, res, next) => {
    try {
      if (!isValidId(req.params.id)) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      const doc = await AnalysisModel.findOne({
        _id: req.params.id,
        workspaceId: req.workspaceId,
      }).lean();
      if (!doc) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      res.json({
        id: String(doc._id),
        title: doc.title,
        result: doc.result,
        createdAt: doc.createdAt,
      });
    } catch (error) {
      next(error);
    }
  });

  // Download as Markdown (workspace-scoped)
  router.get("/:id/export.md", async (req, res, next) => {
    try {
      if (!isValidId(req.params.id)) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      const doc = await AnalysisModel.findOne({
        _id: req.params.id,
        workspaceId: req.workspaceId,
      }).lean();
      if (!doc) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="analysis-${req.params.id}.md"`);
      res.send(toMarkdown(doc.result, doc.title));
    } catch (error) {
      next(error);
    }
  });

  // Delete an analysis (admin or manager only, workspace-scoped)
  router.delete("/:id", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (!isValidId(req.params.id)) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      const deleted = await AnalysisModel.findOneAndDelete({
        _id: req.params.id,
        workspaceId: req.workspaceId,
      });
      if (!deleted) {
        return res.status(404).json({ error: "Analysis not found" });
      }
      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        action: "analysis.delete",
        resourceType: "analysis",
        resourceId: req.params.id,
        req,
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  return router;
}
