import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectBacklog } from "../models/ProjectBacklog.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import {
  backlogToCsv,
  backlogToMarkdown,
  generateBacklogFromVersion,
} from "../services/backlog.js";
import {
  BacklogTaskInputSchema,
  computeBacklogTotals,
} from "../schemas/backlog.js";
import { normalizePriority } from "../schemas/analysis.js";
import { normalizeLegacyResult } from "../schemas/analysisV2.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const PrioritySchema = z.preprocess(normalizePriority, z.enum(["Must", "Should", "Could", "Won't"]));

const AcceptanceCriterionEditSchema = z.object({
  given: z.string().trim().min(1).max(1000),
  when: z.string().trim().min(1).max(1000),
  then: z.string().trim().min(1).max(1000),
});

const StoryUpdateSchema = z
  .object({
    title: z.string().trim().min(1).max(250).optional(),
    asA: z.string().trim().min(1).max(200).optional(),
    iWant: z.string().trim().min(1).max(500).optional(),
    soThat: z.string().trim().min(1).max(500).optional(),
    acceptanceCriteria: z.array(AcceptanceCriterionEditSchema).optional(),
    storyPoints: z.number().min(0).max(100).optional(),
    priority: PrioritySchema.optional(),
    linkedFeatureId: z.string().trim().max(60).nullable().optional(),
    linkedPhaseOrder: z.number().int().min(0).optional(),
    linkedPhaseName: z.string().trim().max(150).optional(),
    dependencies: z.array(z.string().trim().max(60)).optional(),
    tasks: z.array(BacklogTaskInputSchema).optional(),
    status: z.enum(["todo", "in_progress", "done"]).optional(),
    position: z.number().int().min(0).optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, "At least one field must be updated.");

const ReorderSchema = z.object({
  storyId: z.string().trim().min(1).max(60).optional(),
  targetPhaseOrder: z.number().int().min(0).optional(),
  targetPhaseName: z.string().trim().max(150).optional(),
  targetIndex: z.number().int().min(0).optional(),
  orderedStoryIds: z.array(z.string().trim().min(1).max(60)).optional(),
});

const GenerateBacklogSchema = z.object({
  language: z.string().trim().min(1).max(40).optional().default("English"),
});

export function summarizeBacklog(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    projectId: String(doc.projectId),
    versionId: String(doc.versionId),
    source: doc.source || "ai_suggested",
    epics: doc.epics || [],
    totals: doc.totals || computeBacklogTotals(doc.epics || []),
    tokenUsage: doc.tokenUsage || { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
    createdBy: doc.createdBy ? String(doc.createdBy) : null,
    updatedBy: doc.updatedBy ? String(doc.updatedBy) : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function createBacklogRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectBacklogModel = ProjectBacklog,
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  generateBacklogFn = generateBacklogFromVersion,
  analyzeLimiter = (req, res, next) => next(),
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_BACKLOG", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  async function loadProjectAndVersion(req) {
    if (!mongoose.isValidObjectId(req.params.id)) {
      throw httpError(404, "Project not found.");
    }
    if (!mongoose.isValidObjectId(req.params.vid)) {
      throw httpError(404, "Version not found.");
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

  // Get backlog for a project version
  router.get("/:id/versions/:vid/backlog", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const doc = await ProjectBacklogModel.findOne({
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      }).lean();

      return res.json({ backlog: summarizeBacklog(doc) });
    } catch (error) {
      return next(error);
    }
  });

  // Generate backlog (epics -> stories -> tasks) from project version
  router.post(
    "/:id/versions/:vid/backlog/generate",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(GenerateBacklogSchema),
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

        const generated = await generateBacklogFn({
          project,
          version,
          language: req.body.language || "English",
        });

        const existing = await ProjectBacklogModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        let saved;
        if (existing) {
          saved = await ProjectBacklogModel.findOneAndUpdate(
            { _id: existing._id, workspaceId: req.workspaceId },
            {
              $set: {
                source: "ai_suggested",
                epics: generated.epics,
                totals: generated.totals,
                tokenUsage: generated.tokenUsage || {
                  promptTokens: 0,
                  outputTokens: 0,
                  totalTokens: 0,
                },
                updatedBy: req.auth.userId,
              },
            },
            { new: true }
          );
        } else {
          saved = await ProjectBacklogModel.create({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
            source: "ai_suggested",
            epics: generated.epics,
            totals: generated.totals,
            tokenUsage: generated.tokenUsage || {
              promptTokens: 0,
              outputTokens: 0,
              totalTokens: 0,
            },
            createdBy: req.auth.userId,
            updatedBy: req.auth.userId,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "backlog.generate",
          resourceType: "project_backlog",
          resourceId: saved._id,
          req,
          metadata: {
            versionId: String(version._id),
            totalStories: saved.totals?.totalStories ?? 0,
            totalStoryPoints: saved.totals?.totalStoryPoints ?? 0,
            tokenUsage: saved.tokenUsage,
          },
        });

        return res.status(201).json({ backlog: summarizeBacklog(saved) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Edit an individual user story and recompute totals
  router.patch(
    "/:id/versions/:vid/backlog/stories/:storyId",
    requireRole("admin", "manager", "analyst"),
    validateBody(StoryUpdateSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        const doc = await ProjectBacklogModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        if (!doc) {
          return next(httpError(404, "Backlog not found for this version."));
        }

        const normalizedBrief = normalizeLegacyResult(version.result);
        const phaseByOrder = new Map(
          (normalizedBrief?.milestones?.phases || []).map((p) => [Number(p.order), p.name])
        );

        const nextEpics = structuredClone(doc.epics || []);
        let foundStory = null;
        for (const epic of nextEpics) {
          const story = (epic.stories || []).find((s) => s.id === req.params.storyId);
          if (story) {
            const updates = req.body;
            if (updates.title !== undefined) story.title = updates.title;
            if (updates.asA !== undefined) story.asA = updates.asA;
            if (updates.iWant !== undefined) story.iWant = updates.iWant;
            if (updates.soThat !== undefined) story.soThat = updates.soThat;
            if (updates.acceptanceCriteria !== undefined) {
              story.acceptanceCriteria = updates.acceptanceCriteria;
            }
            if (updates.storyPoints !== undefined) story.storyPoints = updates.storyPoints;
            if (updates.priority !== undefined) story.priority = updates.priority;
            if (updates.linkedFeatureId !== undefined) {
              story.linkedFeatureId = updates.linkedFeatureId;
            }
            if (updates.linkedPhaseOrder !== undefined) {
              story.linkedPhaseOrder = updates.linkedPhaseOrder;
              story.linkedPhaseName =
                updates.linkedPhaseName ||
                phaseByOrder.get(updates.linkedPhaseOrder) ||
                story.linkedPhaseName ||
                `Phase ${updates.linkedPhaseOrder}`;
            } else if (updates.linkedPhaseName !== undefined) {
              story.linkedPhaseName = updates.linkedPhaseName;
            }
            if (updates.dependencies !== undefined) story.dependencies = updates.dependencies;
            if (updates.tasks !== undefined) {
              story.tasks = updates.tasks.map((t, idx) => ({
                id: t.id || `TK-${Date.now().toString().slice(-4)}-${idx + 1}`,
                title: t.title,
                description: t.description || "",
                estimateHours: Number(t.estimateHours ?? 2),
                ownerRole: t.ownerRole || "Engineer",
                status: t.status || "todo",
              }));
            }
            if (updates.status !== undefined) story.status = updates.status;
            if (updates.position !== undefined) story.position = updates.position;
            foundStory = story;
            break;
          }
        }

        if (!foundStory) {
          return next(httpError(404, "Story not found."));
        }

        const totals = computeBacklogTotals(nextEpics);
        const updated = await ProjectBacklogModel.findOneAndUpdate(
          { _id: doc._id, workspaceId: req.workspaceId },
          {
            $set: {
              epics: nextEpics,
              totals,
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
          action: "backlog.story_update",
          resourceType: "project_backlog",
          resourceId: doc._id,
          req,
          metadata: { storyId: req.params.storyId },
        });

        return res.json({ backlog: summarizeBacklog(updated) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Reorder stories or move a story across milestone phases (drag-and-drop)
  router.patch(
    "/:id/versions/:vid/backlog/reorder",
    requireRole("admin", "manager", "analyst"),
    validateBody(ReorderSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        const doc = await ProjectBacklogModel.findOne({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        if (!doc) {
          return next(httpError(404, "Backlog not found for this version."));
        }

        const normalizedBrief = normalizeLegacyResult(version.result);
        const phaseByOrder = new Map(
          (normalizedBrief?.milestones?.phases || []).map((p) => [Number(p.order), p.name])
        );

        const nextEpics = structuredClone(doc.epics || []);
        const { storyId, targetPhaseOrder, targetPhaseName, targetIndex, orderedStoryIds } = req.body;

        if (Array.isArray(orderedStoryIds) && orderedStoryIds.length > 0) {
          const orderMap = new Map(orderedStoryIds.map((sid, idx) => [sid, idx]));
          for (const epic of nextEpics) {
            for (const story of epic.stories || []) {
              if (orderMap.has(story.id)) {
                story.position = orderMap.get(story.id);
              }
            }
            epic.stories.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
          }
        }

        if (storyId) {
          let moved = false;
          for (const epic of nextEpics) {
            const story = (epic.stories || []).find((s) => s.id === storyId);
            if (story) {
              if (targetPhaseOrder !== undefined) {
                story.linkedPhaseOrder = targetPhaseOrder;
                story.linkedPhaseName =
                  targetPhaseName ||
                  phaseByOrder.get(targetPhaseOrder) ||
                  `Phase ${targetPhaseOrder}`;
              }
              if (targetIndex !== undefined) {
                story.position = targetIndex;
              }
              moved = true;
              break;
            }
          }
          if (!moved) {
            return next(httpError(404, "Story not found."));
          }
        }

        const totals = computeBacklogTotals(nextEpics);
        const updated = await ProjectBacklogModel.findOneAndUpdate(
          { _id: doc._id, workspaceId: req.workspaceId },
          {
            $set: {
              epics: nextEpics,
              totals,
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
          action: "backlog.reorder",
          resourceType: "project_backlog",
          resourceId: doc._id,
          req,
          metadata: { storyId: storyId || null, targetPhaseOrder: targetPhaseOrder ?? null },
        });

        return res.json({ backlog: summarizeBacklog(updated) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Export backlog to Jira/Linear/Trello CSV or Markdown
  router.get("/:id/versions/:vid/backlog/export.:ext", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const doc = await ProjectBacklogModel.findOne({
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      }).lean();

      if (!doc) {
        return next(httpError(404, "Generate a backlog first before exporting."));
      }

      const ext = String(req.params.ext || "").toLowerCase();
      const format = ["jira", "linear", "trello"].includes(String(req.query.format || "").toLowerCase())
        ? String(req.query.format).toLowerCase()
        : "jira";
      const baseFilename = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "project"}-v${version.versionNumber}-backlog`;

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "backlog.export",
        resourceType: "project_backlog",
        resourceId: doc._id,
        req,
        metadata: { ext, format },
      });

      if (ext === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}-${format}.csv"`);
        return res.send(backlogToCsv(doc, format));
      }

      if (ext === "md") {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${baseFilename}.md"`);
        return res.send(backlogToMarkdown(doc, `${project.name} (v${version.versionNumber})`));
      }

      return next(httpError(400, `Unsupported backlog export format ".${ext}". Use csv or md.`));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
