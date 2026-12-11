import crypto from "node:crypto";
import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import { z } from "zod";
import {
  BUDGET_FLEXIBILITIES,
  BUDGET_STATUSES,
  CURRENCIES,
  EXISTING_FEATURE_STATUSES,
  PAYMENT_MODELS,
  PROJECT_STATUSES,
  Project,
} from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { Asset } from "../models/Asset.js";
import { AuditLog } from "../models/AuditLog.js";
import { ShareLink } from "../models/ShareLink.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { AnalysisTemplate } from "../models/AnalysisTemplate.js";
import {
  buildTemplatePromptContext,
  resolveAnalysisTemplate,
} from "../services/templates.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { recordAudit } from "../services/audit.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { scanAndRedactPII } from "../services/pii.js";
import { initSseResponse, sendSseEvent, wantsSse } from "../services/sse.js";
import { diffProjectVersions } from "../services/diff.js";
import { analyzeV2 } from "../services/llmV2.js";
import { combineSourceInputs, extractText } from "../services/ingest.js";
import {
  computeMilestoneSchedule,
  normalizeLegacyResult,
} from "../schemas/analysisV2.js";
import { validateMilestones } from "../services/verify.js";
import { toCsv, toDocxBuffer, toMarkdown, toPdfBuffer } from "../services/export.js";
import {
  collectApprovedFeatures,
  pushToIntegration,
} from "../services/integrations.js";
import {
  deriveProjectFeaturesFromResult,
  ensureBudgetClarification,
  extractPrimaryObjectiveText,
  validateNewProjectBudget,
} from "../services/intake.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const intakeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024 },
}).fields([
  { name: "file", maxCount: 1 },
  { name: "files", maxCount: 10 },
]);

function collectUploadedFiles(req) {
  if (!req.files) return [];
  return [...(req.files.file || []), ...(req.files.files || [])];
}

function parseMaybeJson(value, fieldName) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    throw httpError(400, `Invalid JSON in '${fieldName}'.`);
  }
}

export const BudgetInputSchema = z
  .object({
    amount: z.number().nonnegative().nullable().optional(),
    min: z.number().nonnegative().nullable().optional(),
    max: z.number().nonnegative().nullable().optional(),
    currency: z.enum(CURRENCIES).default("INR"),
    flexibility: z.enum(BUDGET_FLEXIBILITIES).default("unknown"),
    paymentModel: z.enum(PAYMENT_MODELS).default("unknown"),
    status: z.enum(BUDGET_STATUSES).default("not_provided"),
  })
  .refine(
    (b) => b.min == null || b.max == null || b.max >= b.min,
    "budget.max must be greater than or equal to budget.min"
  );

export const ExistingFeatureInputSchema = z.object({
  featureId: z.string().trim().min(1).max(60).optional(),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional().default(""),
  status: z.enum(EXISTING_FEATURE_STATUSES).default("planned"),
  notes: z.string().max(1000).optional().default(""),
});

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1, "Project name is required.").max(200),
  clientName: z.string().trim().max(200).optional().default(""),
  clientEmail: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Invalid client email.")
    .optional()
    .default(""),
  status: z.enum(PROJECT_STATUSES).optional().default("active"),
  budget: BudgetInputSchema.optional(),
  targetDeadline: z
    .union([
      z.string().datetime({ offset: true }),
      z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      z.null(),
    ])
    .optional(),
  existingFeatures: z.array(ExistingFeatureInputSchema).optional().default([]),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional().default([]),
  primaryObjective: z.string().trim().max(1000).optional().default(""),
});

export const UpdateProjectSchema = CreateProjectSchema.partial().refine(
  (obj) => Object.keys(obj).length > 0,
  "At least one field must be provided."
);

function normalizeExistingFeatures(features = []) {
  return features.map((f, index) => ({
    featureId: f.featureId || `EF-${String(index + 1).padStart(3, "0")}`,
    name: f.name,
    description: f.description || "",
    status: f.status || "planned",
    notes: f.notes || "",
  }));
}

function summarizeProject(project) {
  return {
    id: String(project._id),
    workspaceId: String(project.workspaceId),
    name: project.name,
    clientName: project.clientName || "",
    clientEmail: project.clientEmail || "",
    status: project.status,
    budget: project.budget || { currency: "INR", status: "not_provided" },
    targetDeadline: project.targetDeadline || null,
    currentVersionId: project.currentVersionId ? String(project.currentVersionId) : null,
    existingFeatures: project.existingFeatures || [],
    tags: project.tags || [],
    primaryObjective: project.primaryObjective || "",
    createdBy: project.createdBy ? String(project.createdBy) : null,
    archivedAt: project.archivedAt || null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function summarizeVersion(version) {
  return {
    id: String(version._id),
    projectId: String(version.projectId),
    versionNumber: version.versionNumber,
    schemaVersion: version.schemaVersion,
    mode: version.mode,
    changeSummary: version.changeSummary || "",
    createdBy: version.createdBy ? String(version.createdBy) : null,
    editedBy: version.editedBy ? String(version.editedBy) : null,
    parentVersionId: version.parentVersionId ? String(version.parentVersionId) : null,
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  };
}

export function createProjectsRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  AssetModel = Asset,
  AuditLogModel = AuditLog,
  ShareLinkModel = ShareLink,
  UserModel = User,
  WorkspaceModel = Workspace,
  AnalysisTemplateModel = AnalysisTemplate,
  analyzeFn = analyzeV2,
  extractTextFn = extractText,
  analyzeLimiter = (req, res, next) => next(),
  integrationEnv = process.env,
  fetchFn = fetch,
  onNotificationEvent = null,
  metrics = null,
  authMiddleware,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireAuth, scopeToWorkspace);

  async function loadAccessibleProject(req) {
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

  // List / search / filter projects in the workspace
  router.get("/", async (req, res, next) => {
    try {
      const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
      const statusFilter = typeof req.query.status === "string" ? req.query.status.trim() : "";

      const filter = { workspaceId: req.workspaceId };
      if (statusFilter && statusFilter !== "all") {
        if (!PROJECT_STATUSES.includes(statusFilter)) {
          return next(httpError(400, "Invalid status filter."));
        }
        filter.status = statusFilter;
      }

      const items = await ProjectModel.find(filter).sort({ updatedAt: -1 }).limit(200).lean();

      const accessible = items.filter((p) => hasProjectAccess(req.auth, p));
      const filtered = q
        ? accessible.filter((p) => {
            const hay = `${p.name} ${p.clientName || ""} ${(p.tags || []).join(" ")}`.toLowerCase();
            return q.split(/\s+/).every((term) => hay.includes(term));
          })
        : accessible;

      return res.json(filtered.map(summarizeProject));
    } catch (error) {
      return next(error);
    }
  });

  // Create a project (blank OR with initialAnalysis in new-project intake mode)
  router.post(
    "/",
    requireRole("admin", "manager", "analyst"),
    intakeUpload,
    async (req, res, next) => {
      const streamMode = wantsSse(req);
      try {
        const files = collectUploadedFiles(req);
        const rawPayload = req.body?.payload
          ? parseMaybeJson(req.body.payload, "payload")
          : { ...(req.body || {}) };

        if (typeof rawPayload.budget === "string") {
          rawPayload.budget = parseMaybeJson(rawPayload.budget, "budget");
        }
        if (typeof rawPayload.tags === "string") {
          rawPayload.tags = parseMaybeJson(rawPayload.tags, "tags");
        }
        if (typeof rawPayload.existingFeatures === "string") {
          rawPayload.existingFeatures = parseMaybeJson(
            rawPayload.existingFeatures,
            "existingFeatures"
          );
        }
        if (typeof rawPayload.initialAnalysis === "string") {
          const parsedInit = parseMaybeJson(rawPayload.initialAnalysis, "initialAnalysis");
          rawPayload.initialAnalysis = parsedInit;
        }

        const hasInitialAnalysis =
          Boolean(rawPayload.initialAnalysis) ||
          files.length > 0 ||
          (typeof rawPayload.text === "string" && rawPayload.text.trim().length > 0);

        // Run analyze limiter and daily quota check if this request performs an AI analysis
        if (hasInitialAnalysis) {
          let blocked = false;
          await new Promise((resolve) => {
            analyzeLimiter(req, res, (err) => {
              if (err) {
                blocked = true;
                next(err);
              }
              resolve();
            });
            if (res.headersSent) {
              blocked = true;
              resolve();
            }
          });
          if (blocked) return;

          await enforceAnalysisQuota({
            UserModel,
            WorkspaceModel,
            AuditLogModel,
            userId: req.auth.userId,
            workspaceId: req.workspaceId,
          });
        }

        const parsedMeta = CreateProjectSchema.safeParse({
          name: rawPayload.name,
          clientName: rawPayload.clientName,
          clientEmail: rawPayload.clientEmail,
          status: rawPayload.status,
          budget: rawPayload.budget,
          targetDeadline: rawPayload.targetDeadline || null,
          existingFeatures: rawPayload.existingFeatures,
          tags: rawPayload.tags,
          primaryObjective: rawPayload.primaryObjective,
        });

        if (!parsedMeta.success) {
          const issue = parsedMeta.error.issues[0];
          const prefix = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
          return next(httpError(400, `${prefix}${issue?.message || "Invalid project payload."}`));
        }

        const meta = parsedMeta.data;
        let validatedBudget = meta.budget || {
          currency: "INR",
          flexibility: "unknown",
          paymentModel: "unknown",
          status: "not_provided",
        };

        let combinedSource = null;
        const shouldRedactPii = Boolean(
          rawPayload.redactPii === true || rawPayload.redactPii === "true"
        );
        if (hasInitialAnalysis) {
          validatedBudget = validateNewProjectBudget(rawPayload.budget);
          const initialText =
            typeof rawPayload.initialAnalysis === "object" && rawPayload.initialAnalysis !== null
              ? rawPayload.initialAnalysis.text || rawPayload.text || ""
              : rawPayload.text || "";

          combinedSource = await combineSourceInputs({
            text: initialText,
            files,
            extractFn: extractTextFn,
          });
          if (shouldRedactPii) {
            combinedSource.sourceText = scanAndRedactPII(combinedSource.sourceText).redactedText;
          }
        }

        if (hasInitialAnalysis && streamMode) {
          initSseResponse(res);
          sendSseEvent(res, "progress", {
            stage: "reading",
            message: "Reading and validating requirement documents...",
          });
        }

        const project = await ProjectModel.create({
          workspaceId: req.workspaceId,
          name: meta.name,
          clientName: meta.clientName,
          clientEmail: meta.clientEmail,
          status: meta.status,
          budget: validatedBudget,
          targetDeadline: meta.targetDeadline ? new Date(meta.targetDeadline) : null,
          existingFeatures: normalizeExistingFeatures(meta.existingFeatures),
          tags: meta.tags,
          primaryObjective: meta.primaryObjective,
          createdBy: req.auth.userId,
          assignedUserIds: [req.auth.userId],
        });

        if (req.auth.role === "analyst") {
          await UserModel.updateOne(
            { _id: req.auth.userId },
            { $addToSet: { assignedProjectIds: project._id } }
          );
        }

        let createdVersion = null;
        let finalProject = project;
        let tokenUsage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };

        if (hasInitialAnalysis && combinedSource) {
          const [wsDoc, tplDoc] = await Promise.all([
            WorkspaceModel.findById(req.workspaceId).lean(),
            rawPayload.templateId
              ? resolveAnalysisTemplate({
                  templateId: rawPayload.templateId,
                  workspaceId: req.workspaceId,
                  AnalysisTemplateModel,
                })
              : Promise.resolve(null),
          ]);
          const wsSettings = wsDoc?.settings || {};
          const templateContext = buildTemplatePromptContext(tplDoc, wsSettings);
          const outputLanguage = rawPayload.language || wsSettings.outputLanguage || "English";

          const analysisStartedAt = Date.now();
          const rawResult = await analyzeFn(combinedSource.sourceText, {
            mode: "new_project",
            budget: validatedBudget,
            project: {
              name: project.name,
              clientName: project.clientName,
              targetDeadline: project.targetDeadline,
            },
            ...(outputLanguage !== "English" ? { language: outputLanguage } : {}),
            ...(templateContext ? { templateContext } : {}),
            onProgress: (stage, message) => {
              if (streamMode) sendSseEvent(res, "progress", { stage, message });
            },
            onTokenUsage: (u) => {
              if (u) tokenUsage = u;
            },
          });
          metrics?.recordTiming("analysis", Date.now() - analysisStartedAt, {
            mode: "new_project",
            workspaceId: String(req.workspaceId),
          });
          const result = ensureBudgetClarification(rawResult, validatedBudget);

          createdVersion = await ProjectVersionModel.create({
            projectId: project._id,
            workspaceId: req.workspaceId,
            versionNumber: 1,
            schemaVersion: result?.schemaVersion === 2 ? 2 : 1,
            mode: "new_project",
            sourceText: combinedSource.sourceText,
            sourceFiles: combinedSource.sourceFiles,
            result,
            tokenUsage,
            changeSummary: "Initial project analysis",
            createdBy: req.auth.userId,
          });

          const nextObjective =
            project.primaryObjective || extractPrimaryObjectiveText(result);
          const nextFeatures = deriveProjectFeaturesFromResult(
            result,
            project.existingFeatures || []
          );

          finalProject = await ProjectModel.findOneAndUpdate(
            { _id: project._id, workspaceId: req.workspaceId },
            {
              $set: {
                currentVersionId: createdVersion._id,
                primaryObjective: nextObjective,
                existingFeatures: nextFeatures,
              },
            },
            { new: true }
          );

          await recordAudit({
            AuditLogModel,
            workspaceId: req.workspaceId,
            userId: req.auth.userId,
            projectId: project._id,
            action: "version.create",
            resourceType: "project_version",
            resourceId: createdVersion._id,
            req,
            metadata: { mode: "new_project", versionNumber: 1, tokenUsage },
          });

          onNotificationEvent?.({
            workspaceId: req.workspaceId,
            projectId: project._id,
            userId: req.auth.userId,
            type: "analysis.finished",
            title: `Analysis complete for ${project.name} (v1)`,
            payload: { versionNumber: 1, mode: "new_project" },
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "project.create",
          resourceType: "project",
          resourceId: project._id,
          req,
          metadata: { name: project.name, withInitialAnalysis: hasInitialAnalysis },
        });

        const payload = summarizeProject(finalProject);
        if (createdVersion) {
          payload.currentVersion = {
            ...summarizeVersion(createdVersion),
            sourceText: createdVersion.sourceText,
            sourceFiles: createdVersion.sourceFiles || [],
            result: createdVersion.result,
            tokenUsage,
          };
        }

        if (hasInitialAnalysis && streamMode) {
          sendSseEvent(res, "complete", payload);
          return res.end();
        }
        return res.status(201).json(payload);
      } catch (error) {
        if (streamMode && res.headersSent) {
          if (!error.expose) {
            console.error(
              JSON.stringify({
                level: "error",
                requestId: req.requestId,
                method: req.method,
                path: req.originalUrl || req.url,
                error: error.message,
              })
            );
          }
          sendSseEvent(res, "error", {
            error: error.expose ? error.message : "Analysis failed. Please try again.",
            status: error.status || 500,
          });
          return res.end();
        }
        return next(error);
      }
    }
  );

  // Run change-request analysis on an existing project, creating a new version
  router.post(
    "/:id/analyses",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    intakeUpload,
    async (req, res, next) => {
      const streamMode = wantsSse(req);
      try {
        const project = await loadAccessibleProject(req);
        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const files = collectUploadedFiles(req);
        const rawText =
          typeof req.body?.text === "string"
            ? req.body.text
            : typeof req.body?.changeRequest === "string"
              ? req.body.changeRequest
              : "";
        const changeSummary =
          typeof req.body?.changeSummary === "string"
            ? req.body.changeSummary.trim().slice(0, 1000)
            : "Change request analysis";

        const combined = await combineSourceInputs({
          text: rawText,
          files,
          extractFn: extractTextFn,
        });
        const shouldRedactPii = Boolean(
          req.body?.redactPii === true || req.body?.redactPii === "true"
        );
        const sourceText = shouldRedactPii
          ? scanAndRedactPII(combined.sourceText).redactedText
          : combined.sourceText;
        const sourceFiles = combined.sourceFiles;

        if (streamMode) {
          initSseResponse(res);
          sendSseEvent(res, "progress", {
            stage: "reading",
            message: "Reading existing project scope and change request...",
          });
        }

        const existingVersions = await ProjectVersionModel.find({
          projectId: project._id,
          workspaceId: req.workspaceId,
        })
          .sort({ versionNumber: -1 })
          .limit(1)
          .lean();

        const previousVersion = existingVersions[0] || null;
        const nextVersionNumber = (previousVersion?.versionNumber || 0) + 1;
        let tokenUsage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };

        const [wsDoc, tplDoc] = await Promise.all([
          WorkspaceModel.findById(req.workspaceId).lean(),
          req.body?.templateId
            ? resolveAnalysisTemplate({
                templateId: req.body.templateId,
                workspaceId: req.workspaceId,
                AnalysisTemplateModel,
              })
            : Promise.resolve(null),
        ]);
        const wsSettings = wsDoc?.settings || {};
        const templateContext = buildTemplatePromptContext(tplDoc, wsSettings);
        const outputLanguage = req.body?.language || wsSettings.outputLanguage || "English";

        const analysisStartedAt = Date.now();
        const rawResult = await analyzeFn(sourceText, {
          mode: "change_request",
          budget: project.budget,
          project,
          previousVersion,
          ...(outputLanguage !== "English" ? { language: outputLanguage } : {}),
          ...(templateContext ? { templateContext } : {}),
          onProgress: (stage, message) => {
            if (streamMode) sendSseEvent(res, "progress", { stage, message });
          },
          onTokenUsage: (u) => {
            if (u) tokenUsage = u;
          },
        });
        metrics?.recordTiming("analysis", Date.now() - analysisStartedAt, {
          mode: "change_request",
          workspaceId: String(req.workspaceId),
        });

        const result = ensureBudgetClarification(rawResult, project.budget);

        const version = await ProjectVersionModel.create({
          projectId: project._id,
          workspaceId: req.workspaceId,
          versionNumber: nextVersionNumber,
          schemaVersion: result?.schemaVersion === 2 ? 2 : 1,
          mode: "change_request",
          sourceText,
          sourceFiles,
          result,
          tokenUsage,
          changeSummary,
          parentVersionId: previousVersion?._id || null,
          createdBy: req.auth.userId,
        });

        const updatedFeatures = deriveProjectFeaturesFromResult(
          result,
          project.existingFeatures || []
        );
        const updatedProject = await ProjectModel.findOneAndUpdate(
          { _id: project._id, workspaceId: req.workspaceId },
          {
            $set: {
              currentVersionId: version._id,
              existingFeatures: updatedFeatures,
              primaryObjective:
                project.primaryObjective || extractPrimaryObjectiveText(result),
            },
          },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "version.create",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { mode: "change_request", versionNumber: nextVersionNumber, tokenUsage },
        });

        onNotificationEvent?.({
          workspaceId: req.workspaceId,
          projectId: project._id,
          userId: req.auth.userId,
          type: "analysis.finished",
          title: `Change request v${nextVersionNumber} ready for ${project.name}`,
          payload: { versionNumber: nextVersionNumber, mode: "change_request" },
        });

        const responseBody = {
          project: summarizeProject(updatedProject),
          version: {
            ...summarizeVersion(version),
            sourceText: version.sourceText,
            sourceFiles: version.sourceFiles || [],
            result: version.result,
            tokenUsage,
          },
        };
        if (streamMode) {
          sendSseEvent(res, "complete", responseBody);
          return res.end();
        }
        return res.status(201).json(responseBody);
      } catch (error) {
        if (streamMode && res.headersSent) {
          if (!error.expose) {
            console.error(
              JSON.stringify({
                level: "error",
                requestId: req.requestId,
                method: req.method,
                path: req.originalUrl || req.url,
                error: error.message,
              })
            );
          }
          sendSseEvent(res, "error", {
            error: error.expose ? error.message : "Analysis failed. Please try again.",
            status: error.status || 500,
          });
          return res.end();
        }
        return next(error);
      }
    }
  );

  // Get single project with latest version and summary counts
  router.get("/:id", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      const versions = await ProjectVersionModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ versionNumber: -1 })
        .lean();

      const currentVersion =
        versions.find((v) => String(v._id) === String(project.currentVersionId)) ||
        versions[0] ||
        null;

      const assets = await AssetModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ createdAt: -1 })
        .lean();

      return res.json({
        ...summarizeProject(project),
        versionCount: versions.length,
        currentVersion: currentVersion
          ? {
              ...summarizeVersion(currentVersion),
              sourceText: currentVersion.sourceText,
              sourceFiles: currentVersion.sourceFiles || [],
              result: currentVersion.result,
              comments: currentVersion.comments || [],
            }
          : null,
        assets: assets.map((a) => ({
          id: String(a._id),
          type: a.type,
          kind: a.kind,
          originalName: a.originalName,
          url: a.url || "",
          status: a.status,
          requestKey: a.requestKey || "",
          createdAt: a.createdAt,
        })),
      });
    } catch (error) {
      return next(error);
    }
  });

  // Update project metadata
  router.patch(
    "/:id",
    requireRole("admin", "manager", "analyst"),
    validateBody(UpdateProjectSchema),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        const body = req.body;
        const updates = {};

        if (body.name !== undefined) updates.name = body.name;
        if (body.clientName !== undefined) updates.clientName = body.clientName;
        if (body.clientEmail !== undefined) updates.clientEmail = body.clientEmail;
        if (body.status !== undefined) {
          updates.status = body.status;
          updates.archivedAt = body.status === "archived" ? new Date() : null;
        }
        if (body.budget !== undefined) updates.budget = body.budget;
        if (body.targetDeadline !== undefined) {
          updates.targetDeadline = body.targetDeadline ? new Date(body.targetDeadline) : null;
        }
        if (body.existingFeatures !== undefined) {
          updates.existingFeatures = normalizeExistingFeatures(body.existingFeatures);
        }
        if (body.tags !== undefined) updates.tags = body.tags;
        if (body.primaryObjective !== undefined) updates.primaryObjective = body.primaryObjective;

        const updated = await ProjectModel.findOneAndUpdate(
          { _id: project._id, workspaceId: req.workspaceId },
          { $set: updates },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: body.status === "archived" ? "project.archive" : "project.update",
          resourceType: "project",
          resourceId: project._id,
          req,
          metadata: { fields: Object.keys(updates) },
        });

        return res.json(summarizeProject(updated));
      } catch (error) {
        return next(error);
      }
    }
  );

  // Archive project (admin/manager only)
  router.post("/:id/archive", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      const updated = await ProjectModel.findOneAndUpdate(
        { _id: project._id, workspaceId: req.workspaceId },
        { $set: { status: "archived", archivedAt: new Date() } },
        { new: true }
      );

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "project.archive",
        resourceType: "project",
        resourceId: project._id,
        req,
      });

      return res.json(summarizeProject(updated));
    } catch (error) {
      return next(error);
    }
  });

  // Delete project (admin/manager only)
  router.delete("/:id", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      await ProjectModel.findOneAndDelete({
        _id: project._id,
        workspaceId: req.workspaceId,
      });

      if (typeof ProjectVersionModel.deleteMany === "function") {
        await ProjectVersionModel.deleteMany({ projectId: project._id });
      }
      if (typeof AssetModel.deleteMany === "function") {
        await AssetModel.deleteMany({ projectId: project._id });
      }
      if (typeof ShareLinkModel.deleteMany === "function") {
        await ShareLinkModel.deleteMany({ projectId: project._id });
      }

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "project.delete",
        resourceType: "project",
        resourceId: project._id,
        req,
        metadata: { name: project.name },
      });

      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  // List project versions
  router.get("/:id/versions", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      const versions = await ProjectVersionModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ versionNumber: -1 })
        .lean();

      return res.json(versions.map(summarizeVersion));
    } catch (error) {
      return next(error);
    }
  });

  // Get a single project version
  router.get("/:id/versions/:vid", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      if (!mongoose.isValidObjectId(req.params.vid)) {
        return next(httpError(404, "Version not found."));
      }
      const version = await ProjectVersionModel.findOne({
        _id: req.params.vid,
        projectId: project._id,
        workspaceId: req.workspaceId,
      }).lean();

      if (!version) {
        return next(httpError(404, "Version not found."));
      }

      return res.json({
        ...summarizeVersion(version),
        sourceText: version.sourceText,
        sourceFiles: version.sourceFiles || [],
        result: version.result,
        comments: version.comments || [],
      });
    } catch (error) {
      return next(error);
    }
  });

  // Edit brief content (objectives, features, priorities, milestones & durations) -> new version
  router.put(
    "/:id/versions/:vid",
    requireRole("admin", "manager", "analyst"),
    validateBody(
      z.object({
        summary: z.string().min(1).optional(),
        objectives: z
          .object({
            primary: z.object({
              statement: z.string().min(1),
              successMetrics: z.array(z.string()).default([]),
              source: z.enum(["client_stated", "inferred"]).default("inferred"),
            }),
            secondary: z
              .array(
                z.object({
                  statement: z.string().min(1),
                  source: z.enum(["client_stated", "inferred"]).default("inferred"),
                })
              )
              .default([]),
          })
          .optional(),
        requestedFeatures: z
          .array(
            z.object({
              id: z.string().optional(),
              name: z.string().min(1),
              description: z.string().default(""),
              priority: z.enum(["Must", "Should", "Could", "Won't"]),
              sourceQuote: z.string().default(""),
              relation: z
                .enum(["new", "extension_of_existing", "modification", "duplicate_of_existing"])
                .default("new"),
              relatedExistingFeatureId: z.string().nullable().default(null),
              acceptanceCriteria: z.array(z.string()).default([]),
            })
          )
          .optional(),
        phases: z
          .array(
            z.object({
              order: z.number().int().positive(),
              name: z.string().min(1),
              description: z.string().default(""),
              durationDays: z.number().nonnegative(),
              dependsOn: z.array(z.number().int().nonnegative()).default([]),
              deliverables: z.array(z.string()).default([]),
              tasks: z
                .array(
                  z.object({
                    title: z.string().min(1),
                    effortPersonDays: z.number().nonnegative().default(0),
                  })
                )
                .default([]),
              ownerRole: z.string().default("Team"),
              acceptanceCriteria: z.array(z.string()).default([]),
              risks: z.array(z.string()).default([]),
              clientDependencies: z.array(z.string()).default([]),
            })
          )
          .optional(),
        assumptions: z.array(z.string()).optional(),
        changeSummary: z.string().max(1000).optional(),
      })
    ),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const baseVersion = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();
        if (!baseVersion) {
          return next(httpError(404, "Version not found."));
        }

        const normalized = normalizeLegacyResult(baseVersion.result) || {};
        const nextResult = structuredClone(normalized);
        nextResult.schemaVersion = 2;
        delete nextResult.legacyNormalized;

        if (req.body.summary !== undefined) nextResult.summary = req.body.summary;
        if (req.body.objectives !== undefined) nextResult.objectives = req.body.objectives;
        if (req.body.requestedFeatures !== undefined) {
          nextResult.features = nextResult.features || { requested: [], existing: [], suggested: [] };
          nextResult.features.requested = req.body.requestedFeatures.map((f, idx) => ({
            ...f,
            id: f.id || `F-${String(idx + 1).padStart(3, "0")}`,
          }));
        }
        if (req.body.assumptions !== undefined) nextResult.assumptions = req.body.assumptions;

        if (req.body.phases !== undefined) {
          const check = validateMilestones(req.body.phases);
          if (check.errors.length > 0) {
            return next(httpError(400, check.errors.join("; ")));
          }
          nextResult.milestones = computeMilestoneSchedule({
            phases: req.body.phases,
            assumedTeam: nextResult.milestones?.assumedTeam || [],
          });
          if (check.warnings.length > 0) {
            nextResult.validationWarnings = check.warnings;
          } else {
            delete nextResult.validationWarnings;
          }
        } else if (nextResult.milestones?.phases) {
          nextResult.milestones = computeMilestoneSchedule(nextResult.milestones);
        }

        const allVersions = await ProjectVersionModel.find({
          projectId: project._id,
          workspaceId: req.workspaceId,
        })
          .sort({ versionNumber: -1 })
          .limit(1)
          .lean();
        const nextVersionNumber = (allVersions[0]?.versionNumber || baseVersion.versionNumber) + 1;

        const createdVersion = await ProjectVersionModel.create({
          projectId: project._id,
          workspaceId: req.workspaceId,
          versionNumber: nextVersionNumber,
          schemaVersion: 2,
          mode: "manual_edit",
          sourceText: baseVersion.sourceText,
          sourceFiles: baseVersion.sourceFiles || [],
          result: nextResult,
          changeSummary:
            req.body.changeSummary || `Manual brief edit from v${baseVersion.versionNumber}`,
          parentVersionId: baseVersion._id,
          createdBy: baseVersion.createdBy || req.auth.userId,
          editedBy: req.auth.userId,
        });

        const updatedProject = await ProjectModel.findOneAndUpdate(
          { _id: project._id, workspaceId: req.workspaceId },
          {
            $set: {
              currentVersionId: createdVersion._id,
              primaryObjective:
                extractPrimaryObjectiveText(nextResult) || project.primaryObjective,
            },
          },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "version.edit",
          resourceType: "project_version",
          resourceId: createdVersion._id,
          req,
          metadata: { versionNumber: nextVersionNumber, fromVersion: baseVersion.versionNumber },
        });

        return res.status(201).json({
          project: summarizeProject(updatedProject),
          version: {
            ...summarizeVersion(createdVersion),
            sourceText: createdVersion.sourceText,
            sourceFiles: createdVersion.sourceFiles || [],
            result: createdVersion.result,
            comments: createdVersion.comments || [],
          },
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Export project version as MD, PDF, DOCX, or CSV
  router.get("/:id/versions/:vid/export.:ext", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      if (!mongoose.isValidObjectId(req.params.vid)) {
        return next(httpError(404, "Version not found."));
      }
      const version = await ProjectVersionModel.findOne({
        _id: req.params.vid,
        projectId: project._id,
        workspaceId: req.workspaceId,
      }).lean();

      if (!version) {
        return next(httpError(404, "Version not found."));
      }

      const ext = String(req.params.ext || "").toLowerCase();
      const title = `${project.name} (v${version.versionNumber})`;
      const baseFilename = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "project"}-v${version.versionNumber}`;

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "version.export",
        resourceType: "project_version",
        resourceId: version._id,
        req,
        metadata: { format: ext },
      });

      if (ext === "md") {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}.md"`);
        return res.send(toMarkdown(version.result, title));
      }

      if (ext === "csv") {
        const scope = ["features", "milestones", "all"].includes(req.query.scope)
          ? req.query.scope
          : "all";
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}.csv"`);
        return res.send(toCsv(version.result, scope));
      }

      if (ext === "pdf") {
        const pdfBuffer = await toPdfBuffer(version.result, title);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}.pdf"`);
        return res.send(pdfBuffer);
      }

      if (ext === "docx") {
        const docxBuffer = await toDocxBuffer(version.result, title);
        res.setHeader(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}.docx"`);
        return res.send(docxBuffer);
      }

      return next(httpError(400, `Unsupported export format ".${ext}". Use md, pdf, docx, or csv.`));
    } catch (error) {
      return next(error);
    }
  });

  // Push approved features to configured PM integration (Jira / Trello / Notion / Linear)
  router.post(
    "/:id/versions/:vid/integrations/:provider",
    requireRole("admin", "manager", "analyst"),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();

        if (!version) {
          return next(httpError(404, "Version not found."));
        }

        const provider = String(req.params.provider || "").toLowerCase();
        if (!["jira", "trello", "notion", "linear"].includes(provider)) {
          return next(httpError(400, "Unsupported integration provider."));
        }

        const features = collectApprovedFeatures(normalizeLegacyResult(version.result));
        const out = await pushToIntegration(provider, {
          project,
          features,
          env: integrationEnv,
          fetchFn,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "integration.export",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { provider, count: out.count },
        });

        return res.json(out);
      } catch (error) {
        return next(error);
      }
    }
  );

  // Internal section comments (never exposed on public share links)
  router.get("/:id/versions/:vid/comments", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      if (!mongoose.isValidObjectId(req.params.vid)) {
        return next(httpError(404, "Version not found."));
      }
      const version = await ProjectVersionModel.findOne({
        _id: req.params.vid,
        projectId: project._id,
        workspaceId: req.workspaceId,
      }).lean();
      if (!version) return next(httpError(404, "Version not found."));

      return res.json(version.comments || []);
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/versions/:vid/comments",
    requireRole("admin", "manager", "analyst"),
    validateBody(
      z.object({
        section: z
          .enum([
            "summary",
            "objectives",
            "features",
            "technical",
            "stack",
            "milestones",
            "assets",
            "budget",
            "risks",
            "clarifications",
          ])
          .default("summary"),
        body: z.string().trim().min(1, "Comment cannot be empty.").max(2000),
      })
    ),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();
        if (!version) return next(httpError(404, "Version not found."));

        const comment = {
          commentId: crypto.randomUUID(),
          section: req.body.section,
          body: req.body.body,
          authorId: req.auth.userId,
          authorName: req.auth.name,
          createdAt: new Date().toISOString(),
        };

        const nextComments = [...(version.comments || []), comment];
        await ProjectVersionModel.updateOne(
          { _id: version._id },
          { $set: { comments: nextComments } }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "version.comment_added",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { section: comment.section },
        });

        return res.status(201).json({ comment, comments: nextComments });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.delete(
    "/:id/versions/:vid/comments/:commentId",
    requireRole("admin", "manager", "analyst"),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();
        if (!version) return next(httpError(404, "Version not found."));

        const existing = (version.comments || []).find(
          (c) => String(c.commentId) === String(req.params.commentId)
        );
        if (!existing) return next(httpError(404, "Comment not found."));

        if (
          req.auth.role === "analyst" &&
          String(existing.authorId) !== String(req.auth.userId)
        ) {
          return next(httpError(403, "You can only delete your own comments."));
        }

        const nextComments = (version.comments || []).filter(
          (c) => String(c.commentId) !== String(req.params.commentId)
        );
        await ProjectVersionModel.updateOne(
          { _id: version._id },
          { $set: { comments: nextComments } }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "version.comment_deleted",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { commentId: req.params.commentId },
        });

        return res.json({ comments: nextComments });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Update AI-suggested feature decision (accept / reject / defer / pending)
  router.patch(
    "/:id/versions/:vid/suggestions/:sid",
    requireRole("admin", "manager", "analyst"),
    validateBody(
      z.object({
        decision: z.enum(["pending", "accepted", "rejected", "deferred"]),
      })
    ),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();

        if (!version) {
          return next(httpError(404, "Version not found."));
        }
        if (
          project.approvalStatus === "approved" &&
          project.baselineVersionId &&
          String(project.baselineVersionId) === String(version._id)
        ) {
          return next(
            httpError(
              409,
              "This version is approved and locked as baseline. Create a new version or change request instead."
            )
          );
        }

        const suggested = version.result?.features?.suggested;
        if (!Array.isArray(suggested)) {
          return next(httpError(404, "Suggested feature not found."));
        }

        const idx = suggested.findIndex((s) => String(s.id) === String(req.params.sid));
        if (idx === -1) {
          return next(httpError(404, "Suggested feature not found."));
        }

        const updatedResult = structuredClone(version.result);
        updatedResult.features.suggested[idx].decision = req.body.decision;

        const updatedVersion = await ProjectVersionModel.findOneAndUpdate(
          { _id: version._id, projectId: project._id, workspaceId: req.workspaceId },
          { $set: { result: updatedResult } },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "suggestion.decision",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { suggestionId: req.params.sid, decision: req.body.decision },
        });

        return res.json({
          suggestion: updatedVersion.result.features.suggested[idx],
          version: {
            ...summarizeVersion(updatedVersion),
            sourceText: updatedVersion.sourceText,
            sourceFiles: updatedVersion.sourceFiles || [],
            result: updatedVersion.result,
            comments: updatedVersion.comments || [],
          },
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Update clarification status, answer, or severity
  router.patch(
    "/:id/versions/:vid/clarifications/:cid",
    requireRole("admin", "manager", "analyst"),
    validateBody(
      z.object({
        status: z.enum(["open", "answered", "assumed"]).optional(),
        severity: z.enum(["blocking", "important", "nice_to_have"]).optional(),
        answer: z.string().max(4000).optional(),
      })
    ),
    async (req, res, next) => {
      try {
        const project = await loadAccessibleProject(req);
        if (!mongoose.isValidObjectId(req.params.vid)) {
          return next(httpError(404, "Version not found."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: req.params.vid,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();

        if (!version) {
          return next(httpError(404, "Version not found."));
        }
        if (
          project.approvalStatus === "approved" &&
          project.baselineVersionId &&
          String(project.baselineVersionId) === String(version._id)
        ) {
          return next(
            httpError(
              409,
              "This version is approved and locked as baseline. Create a new version or change request instead."
            )
          );
        }

        const updatedResult = structuredClone(version.result || {});
        if (!Array.isArray(updatedResult.clarifications)) {
          if (Array.isArray(updatedResult.clarificationQuestions)) {
            updatedResult.clarifications = updatedResult.clarificationQuestions.map((q, idx) => ({
              id: `C-${String(idx + 1).padStart(3, "0")}`,
              question: String(q),
              category: "scope",
              whyItMatters: "",
              severity: /\[BLOCKING\]/i.test(String(q)) ? "blocking" : "important",
              suggestedDefault: "",
              status: "open",
              answer: "",
            }));
          } else {
            return next(httpError(404, "Clarification not found."));
          }
        }

        let idx = updatedResult.clarifications.findIndex(
          (c) => String(c.id || "") === String(req.params.cid)
        );
        if (idx === -1 && /^\d+$/.test(req.params.cid)) {
          const numIdx = Number(req.params.cid);
          if (numIdx >= 0 && numIdx < updatedResult.clarifications.length) idx = numIdx;
        }
        if (idx === -1) {
          return next(httpError(404, "Clarification not found."));
        }

        const target = { ...updatedResult.clarifications[idx] };
        if (req.body.answer !== undefined) target.answer = req.body.answer;
        if (req.body.severity !== undefined) target.severity = req.body.severity;
        if (req.body.status !== undefined) {
          target.status = req.body.status;
        } else if (req.body.answer !== undefined && req.body.answer.trim()) {
          target.status = "answered";
        }
        target.answeredAt = target.status === "answered" ? new Date().toISOString() : target.answeredAt;

        updatedResult.clarifications[idx] = target;

        const updatedVersion = await ProjectVersionModel.findOneAndUpdate(
          { _id: version._id, projectId: project._id, workspaceId: req.workspaceId },
          { $set: { result: updatedResult } },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "clarification.update",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: { clarificationId: req.params.cid, status: target.status },
        });

        return res.json({
          clarification: target,
          version: {
            ...summarizeVersion(updatedVersion),
            sourceText: updatedVersion.sourceText,
            sourceFiles: updatedVersion.sourceFiles || [],
            result: updatedVersion.result,
            comments: updatedVersion.comments || [],
          },
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Re-analyse project using answered clarifications and accepted suggestions
  router.post(
    "/:id/reanalyse",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(
      z
        .object({
          versionId: z.string().optional(),
          additionalNotes: z.string().max(10000).optional().default(""),
          changeSummary: z.string().max(1000).optional(),
        })
        .optional()
        .default({})
    ),
    async (req, res, next) => {
      const streamMode = wantsSse(req);
      try {
        const project = await loadAccessibleProject(req);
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

        if (versions.length === 0) {
          return next(httpError(400, "No existing brief version to re-analyse."));
        }

        const baseVersion = req.body.versionId
          ? versions.find((v) => String(v._id) === String(req.body.versionId))
          : versions[0];
        if (!baseVersion) {
          return next(httpError(404, "Base version not found."));
        }

        if (streamMode) {
          initSseResponse(res);
          sendSseEvent(res, "progress", {
            stage: "reading",
            message: "Preparing clarification answers and accepted features...",
          });
        }

        const clarifications = Array.isArray(baseVersion.result?.clarifications)
          ? baseVersion.result.clarifications
          : [];
        const answers = clarifications
          .filter((c) => c.status === "answered" || c.status === "assumed" || (c.answer && c.answer.trim()))
          .map((c) => ({
            id: c.id,
            category: c.category,
            question: c.question,
            status: c.status,
            answer: c.answer || c.suggestedDefault || "",
          }));

        const acceptedSuggestions = Array.isArray(baseVersion.result?.features?.suggested)
          ? baseVersion.result.features.suggested.filter((s) => s.decision === "accepted")
          : [];

        const combinedSource = req.body.additionalNotes?.trim()
          ? `${baseVersion.sourceText}\n\n--- Additional Notes ---\n${req.body.additionalNotes.trim()}`
          : baseVersion.sourceText;

        const effectiveMode =
          baseVersion.mode === "change_request" ? "change_request" : "new_project";
        let tokenUsage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };

        const rawResult = await analyzeFn(combinedSource, {
          mode: effectiveMode,
          budget: project.budget,
          project,
          previousVersion: baseVersion,
          answers,
          acceptedSuggestions,
          onProgress: (stage, message) => {
            if (streamMode) sendSseEvent(res, "progress", { stage, message });
          },
          onTokenUsage: (u) => {
            if (u) tokenUsage = u;
          },
        });

        const budgetAnswered = answers.some((a) => a.category === "budget");
        const result = budgetAnswered
          ? rawResult
          : ensureBudgetClarification(rawResult, project.budget);

        const nextVersionNumber = versions[0].versionNumber + 1;
        const newVersion = await ProjectVersionModel.create({
          projectId: project._id,
          workspaceId: req.workspaceId,
          versionNumber: nextVersionNumber,
          schemaVersion: result?.schemaVersion === 2 ? 2 : 1,
          mode: "reanalysis",
          sourceText: combinedSource,
          sourceFiles: baseVersion.sourceFiles || [],
          result,
          tokenUsage,
          changeSummary:
            req.body.changeSummary ||
            `Re-analysed with ${answers.length} clarification response(s) and ${acceptedSuggestions.length} accepted suggestion(s)`,
          parentVersionId: baseVersion._id,
          createdBy: req.auth.userId,
        });

        const updatedFeatures = deriveProjectFeaturesFromResult(
          result,
          project.existingFeatures || []
        );
        const updatedProject = await ProjectModel.findOneAndUpdate(
          { _id: project._id, workspaceId: req.workspaceId },
          {
            $set: {
              currentVersionId: newVersion._id,
              existingFeatures: updatedFeatures,
              primaryObjective:
                extractPrimaryObjectiveText(result) || project.primaryObjective,
            },
          },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "version.reanalyse",
          resourceType: "project_version",
          resourceId: newVersion._id,
          req,
          metadata: {
            versionNumber: nextVersionNumber,
            answersUsed: answers.length,
            acceptedSuggestionsUsed: acceptedSuggestions.length,
            tokenUsage,
          },
        });

        const responseBody = {
          project: summarizeProject(updatedProject),
          version: {
            ...summarizeVersion(newVersion),
            sourceText: newVersion.sourceText,
            sourceFiles: newVersion.sourceFiles || [],
            result: newVersion.result,
            comments: newVersion.comments || [],
            tokenUsage,
          },
        };
        if (streamMode) {
          sendSseEvent(res, "complete", responseBody);
          return res.end();
        }
        return res.status(201).json(responseBody);
      } catch (error) {
        if (streamMode && res.headersSent) {
          if (!error.expose) {
            console.error(
              JSON.stringify({
                level: "error",
                requestId: req.requestId,
                method: req.method,
                path: req.originalUrl || req.url,
                error: error.message,
              })
            );
          }
          sendSseEvent(res, "error", {
            error: error.expose ? error.message : "Re-analysis failed. Please try again.",
            status: error.status || 500,
          });
          return res.end();
        }
        return next(error);
      }
    }
  );

  // Diff two versions of a project: GET /api/projects/:id/diff?from=&to=
  router.get("/:id/diff", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      const { from, to } = req.query;
      if (!from || !to) {
        return next(httpError(400, "Both 'from' and 'to' version IDs are required."));
      }
      if (!mongoose.isValidObjectId(from) || !mongoose.isValidObjectId(to)) {
        return next(httpError(404, "Version not found."));
      }

      const [fromVersion, toVersion] = await Promise.all([
        ProjectVersionModel.findOne({
          _id: from,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean(),
        ProjectVersionModel.findOne({
          _id: to,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean(),
      ]);

      if (!fromVersion || !toVersion) {
        return next(httpError(404, "One or both versions were not found."));
      }

      return res.json(diffProjectVersions(fromVersion, toVersion));
    } catch (error) {
      return next(error);
    }
  });

  // Project activity feed
  router.get("/:id/activity", async (req, res, next) => {
    try {
      const project = await loadAccessibleProject(req);
      const entries = await AuditLogModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();

      return res.json(
        entries.map((e) => ({
          id: String(e._id),
          action: e.action,
          resourceType: e.resourceType,
          resourceId: e.resourceId,
          userId: e.userId ? String(e.userId) : null,
          metadata: e.metadata || {},
          createdAt: e.createdAt,
        }))
      );
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
