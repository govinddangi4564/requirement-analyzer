import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectDesign } from "../models/ProjectDesign.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import {
  buildMermaidFromDesign,
  DesignArtifactSchema,
  generateDesignFromVersion,
} from "../services/design.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const GenerateDesignSchema = z.object({
  language: z.string().trim().min(1).max(40).optional().default("English"),
});

const UpdateDesignSchema = z
  .object({
    architecture: DesignArtifactSchema.shape.architecture.optional(),
    entities: DesignArtifactSchema.shape.entities.optional(),
    sequences: DesignArtifactSchema.shape.sequences.optional(),
    endpoints: DesignArtifactSchema.shape.endpoints.optional(),
    mermaid: z
      .object({
        architecture: z.string().optional(),
        er: z.string().optional(),
        sequence: z.string().optional(),
      })
      .optional(),
    regenerateMermaid: z.boolean().optional().default(true),
  })
  .refine((o) => Object.keys(o).length > 0, "At least one design field must be provided.");

function summarizeDesign(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    projectId: String(doc.projectId),
    versionId: String(doc.versionId),
    source: doc.source || "ai_suggested",
    architecture: doc.architecture || { nodes: [], edges: [] },
    entities: doc.entities || [],
    sequences: doc.sequences || [],
    endpoints: doc.endpoints || [],
    mermaid: doc.mermaid || { architecture: "", er: "", sequence: "" },
    tokenUsage: doc.tokenUsage || { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
    updatedAt: doc.updatedAt,
  };
}

export function createDesignRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectDesignModel = ProjectDesign,
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  generateDesignFn = generateDesignFromVersion,
  analyzeLimiter = (req, res, next) => next(),
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_DIAGRAMS", featureFlags));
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

  router.get("/:id/versions/:vid/design", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const doc = await ProjectDesignModel.findOne({
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      }).lean();
      return res.json({ design: summarizeDesign(doc) });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/versions/:vid/design/generate",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(GenerateDesignSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);

        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const generated = await generateDesignFn({
          project,
          version,
          language: req.body.language || "English",
        });

        const existing = await ProjectDesignModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        let saved;
        if (existing) {
          saved = await ProjectDesignModel.findOneAndUpdate(
            { _id: existing._id, workspaceId: req.workspaceId },
            { $set: { ...generated, updatedBy: req.auth.userId } },
            { new: true }
          );
        } else {
          saved = await ProjectDesignModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
            ...generated,
            createdBy: req.auth.userId,
            updatedBy: req.auth.userId,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "design.generate",
          resourceType: "project_design",
          resourceId: saved._id,
          req,
          metadata: {
            versionId: String(version._id),
            entityCount: saved.entities?.length ?? 0,
            endpointCount: saved.endpoints?.length ?? 0,
          },
        });

        return res.status(201).json({ design: summarizeDesign(saved) });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.patch(
    "/:id/versions/:vid/design",
    requireRole("admin", "manager", "analyst"),
    validateBody(UpdateDesignSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        const existing = await ProjectDesignModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        if (!existing) {
          return next(httpError(404, "Design artifacts not generated yet for this version."));
        }

        const nextArch = req.body.architecture ?? existing.architecture;
        const nextEntities = req.body.entities ?? existing.entities;
        const nextSequences = req.body.sequences ?? existing.sequences;
        const nextEndpoints = req.body.endpoints ?? existing.endpoints;

        const rebuiltMermaid = buildMermaidFromDesign({
          architecture: nextArch,
          entities: nextEntities,
          sequences: nextSequences,
        });

        const nextMermaid = req.body.mermaid
          ? {
              architecture: req.body.mermaid.architecture ?? rebuiltMermaid.architecture,
              er: req.body.mermaid.er ?? rebuiltMermaid.er,
              sequence: req.body.mermaid.sequence ?? rebuiltMermaid.sequence,
            }
          : rebuiltMermaid;

        const updated = await ProjectDesignModel.findOneAndUpdate(
          { _id: existing._id, workspaceId: req.workspaceId },
          {
            $set: {
              architecture: nextArch,
              entities: nextEntities,
              sequences: nextSequences,
              endpoints: nextEndpoints,
              mermaid: nextMermaid,
              updatedBy: req.auth.userId,
            },
          },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "design.update",
          resourceType: "project_design",
          resourceId: updated._id,
          req,
        });

        return res.json({ design: summarizeDesign(updated) });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}
