import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectBacklog } from "../models/ProjectBacklog.js";
import { AnalysisTemplate } from "../models/AnalysisTemplate.js";
import { resolveAnalysisTemplate } from "../services/templates.js";
import {
  PROJECT_TYPES,
  ProjectQuality,
  QualityFindingDecision,
} from "../models/ProjectQuality.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import { analyzeRequirementQuality } from "../services/quality.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const AnalyzeQualitySchema = z.object({
  projectType: z.enum(PROJECT_TYPES).optional().default("web_app"),
  templateId: z.string().trim().max(100).optional(),
  useAi: z.boolean().optional().default(true),
});

const DecisionUpdateSchema = z.object({
  status: z.enum(["open", "resolved", "ignored"]),
  reason: z.string().trim().max(1000).optional().default(""),
});

function summarizeQuality(doc, decisionsMap = null) {
  if (!doc) return null;
  const apply = (list = []) =>
    decisionsMap
      ? list.map((f) => {
          const d = decisionsMap.get(f.findingKey);
          return d ? { ...f, status: d.status, decisionReason: d.reason || "" } : f;
        })
      : list;

  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    projectId: String(doc.projectId),
    versionId: String(doc.versionId),
    projectType: doc.projectType || "web_app",
    ambiguityFindings: apply(doc.ambiguityFindings || []),
    conflictFindings: apply(doc.conflictFindings || []),
    completeness: doc.completeness || { scorePercent: 0, coveredCount: 0, totalAreas: 0, areas: [] },
    traceabilityMatrix: doc.traceabilityMatrix || [],
    testCases: doc.testCases || [],
    tokenUsage: doc.tokenUsage || { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
    updatedAt: doc.updatedAt,
  };
}

export function createQualityRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectBacklogModel = ProjectBacklog,
  ProjectQualityModel = ProjectQuality,
  QualityDecisionModel = QualityFindingDecision,
  AnalysisTemplateModel = AnalysisTemplate,
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  analyzeQualityFn = analyzeRequirementQuality,
  analyzeLimiter = (req, res, next) => next(),
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_QUALITY", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  async function loadProjectAndVersion(req) {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.vid)) {
      throw httpError(404, "Project or version not found.");
    }
    const project = await ProjectModel.findOne({
      _id: req.params.id,
      workspaceId: req.workspaceId,
    }).lean();
    if (!project || !hasProjectAccess(req.auth, project)) {
      throw httpError(404, "Project not found.");
    }
    const version = await ProjectVersionModel.findOne({
      _id: req.params.vid,
      projectId: project._id,
      workspaceId: req.workspaceId,
    }).lean();
    if (!version) {
      throw httpError(404, "Version not found.");
    }
    return { project, version };
  }

  async function loadDecisionsMap(workspaceId, projectId) {
    const items = await QualityDecisionModel.find({ workspaceId, projectId }).lean();
    return new Map(items.map((d) => [d.findingKey, d]));
  }

  router.get("/:id/versions/:vid/quality", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const [doc, decisionsMap] = await Promise.all([
        ProjectQualityModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean(),
        loadDecisionsMap(req.workspaceId, project._id),
      ]);
      return res.json({ quality: summarizeQuality(doc, decisionsMap) });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/versions/:vid/quality/analyze",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(AnalyzeQualitySchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);

        if (req.body.useAi) {
          await enforceAnalysisQuota({
            UserModel,
            WorkspaceModel,
            AuditLogModel,
            userId: req.auth.userId,
            workspaceId: req.workspaceId,
          });
        }

        const [backlog, decisionsMap, template] = await Promise.all([
          ProjectBacklogModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
          }).lean(),
          loadDecisionsMap(req.workspaceId, project._id),
          req.body.templateId
            ? resolveAnalysisTemplate({
                templateId: req.body.templateId,
                workspaceId: req.workspaceId,
                AnalysisTemplateModel,
              })
            : Promise.resolve(null),
        ]);

        const computed = await analyzeQualityFn({
          project,
          version,
          backlog,
          decisionsMap,
          projectType: template?.projectType || req.body.projectType,
          customChecklistAreas:
            template?.checklistAreas?.length > 0 ? template.checklistAreas : null,
          useAi: req.body.useAi,
        });

        const existing = await ProjectQualityModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        let saved;
        if (existing) {
          saved = await ProjectQualityModel.findOneAndUpdate(
            { _id: existing._id, workspaceId: req.workspaceId },
            { $set: { ...computed } },
            { new: true }
          );
        } else {
          saved = await ProjectQualityModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
            ...computed,
            createdBy: req.auth.userId,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "quality.analyze",
          resourceType: "project_quality",
          resourceId: saved._id,
          req,
          metadata: {
            projectType: saved.projectType,
            completenessScore: saved.completeness?.scorePercent ?? 0,
            ambiguities: saved.ambiguityFindings?.length ?? 0,
            conflicts: saved.conflictFindings?.length ?? 0,
          },
        });

        return res.status(201).json({ quality: summarizeQuality(saved, decisionsMap) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Resolve or ignore a quality finding (persisted at project level across future versions)
  router.patch(
    "/:id/versions/:vid/quality/findings/:findingKey",
    requireRole("admin", "manager", "analyst"),
    validateBody(DecisionUpdateSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        const findingKey = decodeURIComponent(String(req.params.findingKey || "")).trim();
        if (!findingKey) {
          return next(httpError(400, "Finding key is required."));
        }

        const existingDecision = await QualityDecisionModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          findingKey,
        }).lean();

        if (existingDecision) {
          await QualityDecisionModel.updateOne(
            { _id: existingDecision._id },
            {
              $set: {
                status: req.body.status,
                reason: req.body.reason || "",
                updatedBy: req.auth.userId,
              },
            }
          );
        } else {
          await QualityDecisionModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            findingKey,
            status: req.body.status,
            reason: req.body.reason || "",
            updatedBy: req.auth.userId,
          });
        }

        const [doc, decisionsMap] = await Promise.all([
          ProjectQualityModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
          }).lean(),
          loadDecisionsMap(req.workspaceId, project._id),
        ]);

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "quality.finding_decision",
          resourceType: "project_quality",
          resourceId: doc?._id || project._id,
          req,
          metadata: { findingKey, status: req.body.status },
        });

        return res.json({ quality: summarizeQuality(doc, decisionsMap) });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}
