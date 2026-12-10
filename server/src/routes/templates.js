import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { AnalysisTemplate } from "../models/AnalysisTemplate.js";
import { Workspace } from "../models/Workspace.js";
import { CURRENCIES } from "../models/Project.js";
import { AuditLog } from "../models/AuditLog.js";
import { requireFeature } from "../config/featureFlags.js";
import { recordAudit } from "../services/audit.js";
import {
  BUILT_IN_TEMPLATES,
  TemplatePayloadSchema,
  resolveAnalysisTemplate,
} from "../services/templates.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const CustomizationUpdateSchema = z
  .object({
    defaultCurrency: z.enum(CURRENCIES).optional(),
    defaultContingencyPercent: z.number().min(0).max(100).optional(),
    preferredStack: z.array(z.string().trim().min(1).max(80)).max(25).optional(),
    outputLanguage: z.enum(["English", "Hindi"]).optional(),
    terminologyLabel: z.enum(["phase", "sprint"]).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, "At least one customization setting is required.");

function summarizeTemplate(doc) {
  return {
    id: String(doc._id),
    name: doc.name,
    projectType: doc.projectType,
    description: doc.description || "",
    checklistAreas: doc.checklistAreas || [],
    defaultPhases: doc.defaultPhases || [],
    defaultStackHints: doc.defaultStackHints || [],
    questionBank: doc.questionBank || [],
    isBuiltIn: false,
    createdAt: doc.createdAt,
  };
}

function extractCustomization(ws) {
  const s = ws?.settings || {};
  return {
    defaultCurrency: s.defaultCurrency || "INR",
    defaultContingencyPercent: s.defaultContingencyPercent ?? 15,
    preferredStack: Array.isArray(s.preferredStack) ? s.preferredStack : [],
    outputLanguage: s.outputLanguage || "English",
    terminologyLabel: s.terminologyLabel || "phase",
  };
}

export function createTemplatesRouter({
  AnalysisTemplateModel = AnalysisTemplate,
  WorkspaceModel = Workspace,
  AuditLogModel = AuditLog,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_TEMPLATES", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  router.get("/", async (req, res, next) => {
    try {
      const [custom, ws] = await Promise.all([
        AnalysisTemplateModel.find({ workspaceId: req.workspaceId })
          .sort({ createdAt: -1 })
          .lean(),
        WorkspaceModel.findById(req.workspaceId).lean(),
      ]);

      return res.json({
        templates: [...BUILT_IN_TEMPLATES, ...custom.map(summarizeTemplate)],
        customization: extractCustomization(ws),
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/",
    requireRole("admin", "manager"),
    validateBody(TemplatePayloadSchema),
    async (req, res, next) => {
      try {
        const created = await AnalysisTemplateModel.create({
          workspaceId: req.workspaceId,
          ...req.body,
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "template.create",
          resourceType: "analysis_template",
          resourceId: created._id,
          req,
          metadata: { name: created.name, projectType: created.projectType },
        });

        return res.status(201).json({ template: summarizeTemplate(created) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Import template from validated JSON payload
  router.post(
    "/import",
    requireRole("admin", "manager"),
    validateBody(TemplatePayloadSchema),
    async (req, res, next) => {
      try {
        const created = await AnalysisTemplateModel.create({
          workspaceId: req.workspaceId,
          ...req.body,
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "template.import",
          resourceType: "analysis_template",
          resourceId: created._id,
          req,
          metadata: { name: created.name },
        });

        return res.status(201).json({ template: summarizeTemplate(created) });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.get("/:templateId/export", async (req, res, next) => {
    try {
      const tpl = await resolveAnalysisTemplate({
        templateId: req.params.templateId,
        workspaceId: req.workspaceId,
        AnalysisTemplateModel,
      });
      if (!tpl) {
        return next(httpError(404, "Template not found."));
      }
      const exportBody = {
        name: tpl.name,
        projectType: tpl.projectType,
        description: tpl.description,
        checklistAreas: tpl.checklistAreas,
        defaultPhases: tpl.defaultPhases,
        defaultStackHints: tpl.defaultStackHints,
        questionBank: tpl.questionBank,
      };
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="template-${tpl.projectType}.json"`
      );
      return res.send(JSON.stringify(exportBody, null, 2));
    } catch (error) {
      return next(error);
    }
  });

  router.delete("/:templateId", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (req.params.templateId.startsWith("builtin_")) {
        return next(httpError(400, "Built-in templates cannot be deleted."));
      }
      if (!mongoose.isValidObjectId(req.params.templateId)) {
        return next(httpError(404, "Template not found."));
      }
      const deleted = await AnalysisTemplateModel.findOneAndDelete({
        _id: req.params.templateId,
        workspaceId: req.workspaceId,
      });
      if (!deleted) {
        return next(httpError(404, "Template not found."));
      }
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  router.patch(
    "/customization",
    requireRole("admin", "manager"),
    validateBody(CustomizationUpdateSchema),
    async (req, res, next) => {
      try {
        const ws = await WorkspaceModel.findById(req.workspaceId).lean();
        const current = ws?.settings || {};
        const nextSettings = {
          ...current,
          ...(req.body.defaultCurrency !== undefined
            ? { defaultCurrency: req.body.defaultCurrency }
            : {}),
          ...(req.body.defaultContingencyPercent !== undefined
            ? { defaultContingencyPercent: req.body.defaultContingencyPercent }
            : {}),
          ...(req.body.preferredStack !== undefined
            ? { preferredStack: req.body.preferredStack }
            : {}),
          ...(req.body.outputLanguage !== undefined
            ? { outputLanguage: req.body.outputLanguage }
            : {}),
          ...(req.body.terminologyLabel !== undefined
            ? { terminologyLabel: req.body.terminologyLabel }
            : {}),
        };

        await WorkspaceModel.updateOne(
          { _id: req.workspaceId },
          { $set: { settings: nextSettings } }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "workspace.customization_update",
          resourceType: "workspace",
          resourceId: req.workspaceId,
          req,
        });

        return res.json({ customization: extractCustomization({ settings: nextSettings }) });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}
