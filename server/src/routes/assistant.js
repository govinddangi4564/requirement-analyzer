import crypto from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectPricing } from "../models/ProjectPricing.js";
import { ProjectDocument } from "../models/ProjectDocument.js";
import { Asset } from "../models/Asset.js";
import { AssistantThread } from "../models/AssistantThread.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import {
  SUGGESTED_ASSISTANT_PROMPTS,
  askBriefAssistant,
  buildBriefGroundingContext,
} from "../services/assistant.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const AskSchema = z.object({
  versionId: z.string().optional(),
  question: z.string().trim().min(1, "Question is required.").max(2000),
  language: z.string().trim().min(1).max(40).optional().default("English"),
});

const AddClarificationSchema = z.object({
  versionId: z.string().optional(),
  question: z.string().trim().min(1).max(1000),
  category: z.string().trim().max(60).optional().default("scope"),
  severity: z.enum(["blocking", "important", "nice_to_have"]).optional().default("important"),
  messageId: z.string().optional(),
});

export function createAssistantRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectPricingModel = ProjectPricing,
  ProjectDocumentModel = ProjectDocument,
  AssetModel = Asset,
  AssistantThreadModel = AssistantThread,
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  askBriefFn = askBriefAssistant,
  analyzeLimiter = (req, res, next) => next(),
  metrics = null,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_ASSISTANT", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  async function loadProject(req) {
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw httpError(404, "Project not found.");
    }
    const project = await ProjectModel.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    }).lean();
    if (!project || !hasProjectAccess(req.auth, project)) {
      throw httpError(404, "Project not found.");
    }
    return project;
  }

  router.get("/:id/assistant", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      const thread = await AssistantThreadModel.findOne({
        workspaceId: req.workspaceId,
        projectId: project._id,
        userId: req.auth.userId,
      }).lean();

      return res.json({
        messages: thread?.messages || [],
        suggestedPrompts: SUGGESTED_ASSISTANT_PROMPTS,
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/assistant/ask",
    analyzeLimiter,
    validateBody(AskSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);

        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const versions = await ProjectVersionModel.find({
          projectId: project._id,
          workspaceId: req.workspaceId,
        })
          .sort({ versionNumber: -1 })
          .lean();

        const targetVersion =
          (req.body.versionId &&
            versions.find((v) => String(v._id) === String(req.body.versionId))) ||
          versions.find((v) => String(v._id) === String(project.currentVersionId)) ||
          versions[0];

        if (!targetVersion) {
          return next(httpError(400, "No project version exists yet to query."));
        }

        const previousVersion =
          versions.find((v) => v.versionNumber === targetVersion.versionNumber - 1) || null;

        const [pricing, documents, assets, existingThread] = await Promise.all([
          ProjectPricingModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: targetVersion._id,
          }).lean(),
          ProjectDocumentModel.find({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: targetVersion._id,
          })
            .sort({ docVersion: -1 })
            .lean(),
          AssetModel.find({
            workspaceId: req.workspaceId,
            projectId: project._id,
          }).lean(),
          AssistantThreadModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            userId: req.auth.userId,
          }).lean(),
        ]);

        const context = buildBriefGroundingContext({
          project,
          version: targetVersion,
          previousVersion,
          pricing,
          documents,
          assets,
        });

        const startedAt = Date.now();
        const reply = await askBriefFn({
          question: req.body.question,
          context,
          history: existingThread?.messages || [],
          language: req.body.language || "English",
        });
        const timingStats = metrics?.recordTiming("assistant", Date.now() - startedAt, {
          workspaceId: String(req.workspaceId),
        });
        if (timingStats) {
          res.setHeader("X-Assistant-Duration-Ms", String(timingStats.durationMs));
        }

        const userMsg = {
          id: `msg-${crypto.randomUUID()}`,
          role: "user",
          content: req.body.question,
          versionId: targetVersion._id,
          citations: [],
          notFoundInBrief: false,
          suggestedClarification: "",
          clarificationAdded: false,
          createdAt: new Date(),
        };

        const assistantMsg = {
          id: `msg-${crypto.randomUUID()}`,
          role: "assistant",
          content: reply.content,
          versionId: targetVersion._id,
          citations: reply.citations || [],
          notFoundInBrief: Boolean(reply.notFoundInBrief),
          suggestedClarification: reply.suggestedClarification || "",
          clarificationAdded: false,
          createdAt: new Date(),
        };

        const nextMessages = [...(existingThread?.messages || []), userMsg, assistantMsg];

        if (existingThread) {
          await AssistantThreadModel.updateOne(
            { _id: existingThread._id },
            { $set: { messages: nextMessages } }
          );
        } else {
          await AssistantThreadModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            userId: req.auth.userId,
            messages: nextMessages,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "assistant.ask",
          resourceType: "project_version",
          resourceId: targetVersion._id,
          req,
          metadata: {
            notFoundInBrief: assistantMsg.notFoundInBrief,
            tokenUsage: reply.tokenUsage || {},
          },
        });

        return res.status(201).json({
          message: assistantMsg,
          messages: nextMessages,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Add a missing item discovered by the assistant directly to the version's clarifications
  router.post(
    "/:id/assistant/add-clarification",
    requireRole("admin", "manager", "analyst"),
    validateBody(AddClarificationSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        const versions = await ProjectVersionModel.find({
          projectId: project._id,
          workspaceId: req.workspaceId,
        })
          .sort({ versionNumber: -1 })
          .lean();

        const targetVersion =
          (req.body.versionId &&
            versions.find((v) => String(v._id) === String(req.body.versionId))) ||
          versions.find((v) => String(v._id) === String(project.currentVersionId)) ||
          versions[0];

        if (!targetVersion) {
          return next(httpError(404, "Version not found."));
        }

        const updatedResult = structuredClone(targetVersion.result || {});
        const existingList = Array.isArray(updatedResult.clarifications)
          ? updatedResult.clarifications
          : [];

        const newItem = {
          id: `C-${String(existingList.length + 1).padStart(3, "0")}`,
          question: req.body.question,
          category: req.body.category || "scope",
          whyItMatters: "Identified during Ask-the-Brief review as missing from the brief.",
          severity: req.body.severity || "important",
          suggestedDefault: "To be confirmed by client",
          status: "open",
          answer: "",
        };

        updatedResult.clarifications = [...existingList, newItem];

        await ProjectVersionModel.updateOne(
          { _id: targetVersion._id, workspaceId: req.workspaceId },
          { $set: { result: updatedResult } }
        );

        if (req.body.messageId) {
          const thread = await AssistantThreadModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            userId: req.auth.userId,
          }).lean();
          if (thread) {
            const nextMsgs = (thread.messages || []).map((m) =>
              m.id === req.body.messageId ? { ...m, clarificationAdded: true } : m
            );
            await AssistantThreadModel.updateOne(
              { _id: thread._id },
              { $set: { messages: nextMsgs } }
            );
          }
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "assistant.add_clarification",
          resourceType: "project_version",
          resourceId: targetVersion._id,
          req,
          metadata: { clarificationId: newItem.id },
        });

        return res.status(201).json({
          clarification: newItem,
          clarifications: updatedResult.clarifications,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.delete("/:id/assistant", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      await AssistantThreadModel.deleteMany({
        workspaceId: req.workspaceId,
        projectId: project._id,
        userId: req.auth.userId,
      });
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
