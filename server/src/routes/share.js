import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ShareLink } from "../models/ShareLink.js";
import { ApprovalRecord } from "../models/ApprovalRecord.js";
import { AuditLog } from "../models/AuditLog.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { isFeatureEnabled } from "../config/featureFlags.js";
import { hashReviewerIp } from "../services/approvals.js";
import { recordAudit } from "../services/audit.js";
import {
  buildClientSharePayload,
  generateShareToken,
  hashSharePassword,
  hashShareToken,
  verifySharePassword,
} from "../services/share.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const CreateShareSchema = z.object({
  versionId: z.string().optional(),
  expiresInDays: z.number().min(1).max(365).nullable().optional(),
  password: z.string().min(4).max(100).optional(),
  includeInternal: z.boolean().optional().default(false),
  includeRisks: z.boolean().optional().default(false),
  includeBudget: z.boolean().optional().default(false),
  allowClarificationAnswers: z.boolean().optional().default(true),
  allowApproval: z.boolean().optional().default(true),
});

const ClientClarificationAnswerSchema = z.object({
  answer: z.string().trim().min(1, "Please enter an answer.").max(4000),
  responderName: z.string().trim().max(120).optional().default("Client"),
});

const ClientApprovalSchema = z.object({
  reviewerName: z.string().trim().min(1, "Your name is required.").max(140),
  reviewerEmail: z.string().trim().email("A valid email address is required.").max(200),
  decision: z.enum(["approved", "changes_requested"]),
  notes: z.string().trim().max(2000).optional().default(""),
});

function summarizeShareLink(link) {
  return {
    id: String(link._id),
    projectId: String(link.projectId),
    versionId: link.versionId ? String(link.versionId) : null,
    tokenPrefix: link.tokenPrefix || "",
    expiresAt: link.expiresAt || null,
    revokedAt: link.revokedAt || null,
    hasPassword: Boolean(link.passwordHash),
    includeInternal: Boolean(link.includeInternal),
    includeRisks: Boolean(link.includeRisks),
    includeBudget: Boolean(link.includeBudget),
    allowClarificationAnswers: link.allowClarificationAnswers !== false,
    accessCount: link.accessCount || 0,
    lastAccessedAt: link.lastAccessedAt || null,
    createdAt: link.createdAt,
  };
}

export function createProjectShareRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ShareLinkModel = ShareLink,
  AuditLogModel = AuditLog,
  authMiddleware,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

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

  router.get("/:id/share", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      const links = await ShareLinkModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ createdAt: -1 })
        .lean();
      return res.json(links.map(summarizeShareLink));
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/share",
    requireRole("admin", "manager", "analyst"),
    validateBody(CreateShareSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        const body = req.body;
        let versionId = project.currentVersionId || null;
        if (body.versionId) {
          if (!mongoose.isValidObjectId(body.versionId)) {
            return next(httpError(404, "Version not found."));
          }
          const ver = await ProjectVersionModel.findOne({
            _id: body.versionId,
            projectId: project._id,
            workspaceId: req.workspaceId,
          }).lean();
          if (!ver) return next(httpError(404, "Version not found."));
          versionId = ver._id;
        }
        if (!versionId) {
          return next(httpError(400, "Project has no analyzed brief version to share yet."));
        }

        const rawToken = generateShareToken();
        const tokenHash = hashShareToken(rawToken);
        const passwordHash = body.password ? await hashSharePassword(body.password) : null;
        const expiresAt = body.expiresInDays
          ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
          : null;

        const created = await ShareLinkModel.create({
          projectId: project._id,
          workspaceId: req.workspaceId,
          versionId,
          tokenHash,
          tokenPrefix: rawToken.slice(0, 8),
          createdBy: req.auth.userId,
          expiresAt,
          revokedAt: null,
          passwordHash,
          includeInternal: body.includeInternal,
          includeRisks: body.includeRisks,
          includeBudget: body.includeBudget,
          allowClarificationAnswers: body.allowClarificationAnswers,
          allowApproval: body.allowApproval,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "share.create",
          resourceType: "share_link",
          resourceId: created._id,
          req,
          metadata: {
            includeInternal: body.includeInternal,
            includeRisks: body.includeRisks,
            includeBudget: body.includeBudget,
            hasPassword: Boolean(passwordHash),
          },
        });

        return res.status(201).json({
          shareLink: summarizeShareLink(created),
          token: rawToken,
          sharePath: `/share/${rawToken}`,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  async function revokeHandler(req, res, next) {
    try {
      const project = await loadProject(req);
      const targetId = req.params.shareId || req.query.shareId || req.body?.shareId;

      if (targetId) {
        if (!mongoose.isValidObjectId(targetId)) {
          return next(httpError(404, "Share link not found."));
        }
        const link = await ShareLinkModel.findOneAndUpdate(
          {
            _id: targetId,
            projectId: project._id,
            workspaceId: req.workspaceId,
            revokedAt: null,
          },
          { $set: { revokedAt: new Date() } },
          { new: true }
        );
        if (!link) return next(httpError(404, "Share link not found or already revoked."));

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "share.revoke",
          resourceType: "share_link",
          resourceId: link._id,
          req,
        });
        return res.json({ revoked: true, shareLink: summarizeShareLink(link) });
      }

      const result = await ShareLinkModel.updateMany(
        { projectId: project._id, workspaceId: req.workspaceId, revokedAt: null },
        { $set: { revokedAt: new Date() } }
      );

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "share.revoke_all",
        resourceType: "project",
        resourceId: project._id,
        req,
        metadata: { modifiedCount: result.modifiedCount },
      });

      return res.json({ revoked: true, count: result.modifiedCount });
    } catch (error) {
      return next(error);
    }
  }

  router.delete("/:id/share", requireRole("admin", "manager", "analyst"), revokeHandler);
  router.delete("/:id/share/:shareId", requireRole("admin", "manager", "analyst"), revokeHandler);

  return router;
}

export function createPublicShareRouter({
  ShareLinkModel = ShareLink,
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ApprovalRecordModel = ApprovalRecord,
  AuditLogModel = AuditLog,
  onNotificationEvent = null,
  featureFlags,
} = {}) {
  const router = Router();

  async function resolveValidShare(req) {
    const rawToken = String(req.params.token || "").trim();
    if (!rawToken) {
      throw httpError(404, "Share link not found.");
    }

    const link = await ShareLinkModel.findOne({ tokenHash: hashShareToken(rawToken) }).lean();
    if (!link) {
      throw httpError(404, "Share link not found.");
    }
    if (link.revokedAt) {
      throw httpError(410, "This share link has been revoked.");
    }
    if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
      throw httpError(410, "This share link has expired.");
    }

    if (link.passwordHash) {
      const supplied = req.headers?.["x-share-password"] || req.body?.password || "";
      if (!supplied || !(await verifySharePassword(supplied, link.passwordHash))) {
        const err = httpError(401, "Password required to view this shared brief.");
        err.passwordRequired = true;
        throw err;
      }
    }

    const project = await ProjectModel.findById(link.projectId).lean();
    if (!project) {
      throw httpError(404, "Shared project no longer exists.");
    }
    const versionId = link.versionId || project.currentVersionId;
    const version = await ProjectVersionModel.findById(versionId).lean();
    if (!version) {
      throw httpError(404, "Shared brief version not found.");
    }

    return { link, project, version };
  }

  router.get("/:token", async (req, res, next) => {
    try {
      const { link, project, version } = await resolveValidShare(req);

      await ShareLinkModel.updateOne(
        { _id: link._id },
        { $set: { lastAccessedAt: new Date() }, $inc: { accessCount: 1 } }
      );

      if ((link.accessCount || 0) === 0) {
        onNotificationEvent?.({
          workspaceId: project.workspaceId,
          projectId: project._id,
          type: "share.opened",
          title: `Shared client link opened for ${project.name}`,
          message: `Client opened version v${version.versionNumber}.`,
          payload: { versionNumber: version.versionNumber },
        });
      }

      return res.json(buildClientSharePayload({ project, version, shareLink: link }));
    } catch (error) {
      if (error.passwordRequired) {
        return res.status(401).json({ error: error.message, passwordRequired: true });
      }
      return next(error);
    }
  });

  // Allow password verification via POST without putting password in URL query string
  router.post("/:token/access", async (req, res, next) => {
    try {
      const { link, project, version } = await resolveValidShare(req);
      await ShareLinkModel.updateOne(
        { _id: link._id },
        { $set: { lastAccessedAt: new Date() }, $inc: { accessCount: 1 } }
      );
      return res.json(buildClientSharePayload({ project, version, shareLink: link }));
    } catch (error) {
      if (error.passwordRequired) {
        return res.status(401).json({ error: error.message, passwordRequired: true });
      }
      return next(error);
    }
  });

  // Clients may answer clarifications through an active share link without logging in
  router.post(
    "/:token/clarifications/:cid",
    validateBody(ClientClarificationAnswerSchema),
    async (req, res, next) => {
      try {
        const { link, project, version } = await resolveValidShare(req);
        if (link.allowClarificationAnswers === false) {
          return next(httpError(403, "This share link does not permit answering clarifications."));
        }

        const updatedResult = structuredClone(version.result || {});
        if (!Array.isArray(updatedResult.clarifications)) {
          return next(httpError(404, "Clarification not found."));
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

        updatedResult.clarifications[idx] = {
          ...updatedResult.clarifications[idx],
          answer: req.body.answer,
          status: "answered",
          answeredBy: req.body.responderName || "Client",
          answeredAt: new Date().toISOString(),
        };

        const updatedVersion = await ProjectVersionModel.findOneAndUpdate(
          { _id: version._id, projectId: project._id },
          { $set: { result: updatedResult } },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: project.workspaceId,
          projectId: project._id,
          action: "share.clarification_answered",
          resourceType: "project_version",
          resourceId: version._id,
          req,
          metadata: {
            clarificationId: req.params.cid,
            responderName: req.body.responderName || "Client",
            shareLinkId: String(link._id),
          },
        });

        onNotificationEvent?.({
          workspaceId: project.workspaceId,
          projectId: project._id,
          type: "clarification.answered",
          title: `${req.body.responderName || "Client"} answered a clarification on ${project.name}`,
          message: req.body.answer,
          payload: { clarificationId: req.params.cid, responderName: req.body.responderName || "Client" },
        });

        return res.json(buildClientSharePayload({ project, version: updatedVersion, shareLink: link }));
      } catch (error) {
        if (error.passwordRequired) {
          return res.status(401).json({ error: error.message, passwordRequired: true });
        }
        return next(error);
      }
    }
  );

  // Clients may record approval / changes_requested on the shared brief version (not a legal e-signature)
  router.post(
    "/:token/approve",
    validateBody(ClientApprovalSchema),
    async (req, res, next) => {
      try {
        if (!isFeatureEnabled("FEATURE_APPROVALS", featureFlags)) {
          return next(httpError(404, "Approval workflow not enabled."));
        }
        const { link, project, version } = await resolveValidShare(req);
        if (link.allowApproval === false) {
          return next(httpError(403, "This share link does not permit client approval."));
        }

        const isApproved = req.body.decision === "approved";
        const record = await ApprovalRecordModel.create({
          workspaceId: project.workspaceId,
          projectId: project._id,
          versionId: version._id,
          versionNumber: version.versionNumber,
          shareLinkId: link._id,
          status: req.body.decision,
          reviewerName: req.body.reviewerName,
          reviewerEmail: req.body.reviewerEmail,
          notes: req.body.notes || "",
          ipHash: hashReviewerIp(req.ip),
          baselineLocked: isApproved,
        });

        const projectUpdates = isApproved
          ? {
              status: "approved",
              approvalStatus: "approved",
              baselineVersionId: version._id,
              baselineVersionNumber: version.versionNumber,
            }
          : {
              status: "in_review",
              approvalStatus: "changes_requested",
            };

        const updatedProject = await ProjectModel.findOneAndUpdate(
          { _id: project._id },
          { $set: projectUpdates },
          { new: true }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: project.workspaceId,
          projectId: project._id,
          action: isApproved ? "approval.approved" : "approval.changes_requested",
          resourceType: "approval_record",
          resourceId: record._id,
          req,
          metadata: {
            versionNumber: version.versionNumber,
            reviewerName: req.body.reviewerName,
            decision: req.body.decision,
          },
        });

        onNotificationEvent?.({
          workspaceId: project.workspaceId,
          projectId: project._id,
          type: isApproved ? "approval.approved" : "approval.changes_requested",
          title: `${req.body.reviewerName} marked ${project.name} v${version.versionNumber} as ${req.body.decision.replace("_", " ")}`,
          payload: { versionNumber: version.versionNumber, decision: req.body.decision },
        });

        return res.status(201).json({
          approval: {
            id: String(record._id),
            status: record.status,
            reviewerName: record.reviewerName,
            versionNumber: record.versionNumber,
            baselineLocked: record.baselineLocked,
            approvalNotice: "Approval record only — not a legal e-signature.",
            createdAt: record.createdAt,
          },
          payload: buildClientSharePayload({
            project: updatedProject || project,
            version,
            shareLink: link,
          }),
        });
      } catch (error) {
        if (error.passwordRequired) {
          return res.status(401).json({ error: error.message, passwordRequired: true });
        }
        return next(error);
      }
    }
  );

  return router;
}
