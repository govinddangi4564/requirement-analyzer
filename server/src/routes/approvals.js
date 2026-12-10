import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectPricing } from "../models/ProjectPricing.js";
import { RateCard } from "../models/RateCard.js";
import { ApprovalRecord } from "../models/ApprovalRecord.js";
import { ChangeRequest } from "../models/ChangeRequest.js";
import { AuditLog } from "../models/AuditLog.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { recordAudit } from "../services/audit.js";
import {
  buildScopeGrowthSeries,
  computeChangeImpact,
  hashReviewerIp,
} from "../services/approvals.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const SubmitReviewSchema = z.object({
  notes: z.string().trim().max(2000).optional().default(""),
});

const CreateChangeRequestSchema = z.object({
  targetVersionId: z.string().min(1, "targetVersionId is required."),
  title: z.string().trim().min(1, "Title is required.").max(240),
  description: z.string().trim().max(4000).optional().default(""),
});

const DecideChangeRequestSchema = z.object({
  status: z.enum(["approved", "rejected"]),
});

function summarizeApproval(rec) {
  return {
    id: String(rec._id),
    projectId: String(rec.projectId),
    versionId: String(rec.versionId),
    versionNumber: rec.versionNumber,
    status: rec.status,
    reviewerName: rec.reviewerName,
    reviewerEmail: rec.reviewerEmail || "",
    notes: rec.notes || "",
    ipHash: rec.ipHash ? `${rec.ipHash.slice(0, 12)}...` : "",
    baselineLocked: Boolean(rec.baselineLocked),
    isImmutable: true,
    approvalNotice: "Approval record only — not a legal e-signature.",
    createdAt: rec.createdAt,
  };
}

function summarizeChangeRequest(cr) {
  return {
    id: String(cr._id),
    projectId: String(cr.projectId),
    baselineVersionId: String(cr.baselineVersionId),
    baselineVersionNumber: cr.baselineVersionNumber,
    targetVersionId: String(cr.targetVersionId),
    targetVersionNumber: cr.targetVersionNumber,
    title: cr.title,
    description: cr.description || "",
    scopeDeltaSummary: cr.scopeDeltaSummary || {},
    timeImpactDays: cr.timeImpactDays ?? 0,
    costImpactMinor: cr.costImpactMinor ?? 0,
    currency: cr.currency || "INR",
    status: cr.status,
    decidedAt: cr.decidedAt || null,
    createdAt: cr.createdAt,
  };
}

export function createApprovalsRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectPricingModel = ProjectPricing,
  RateCardModel = RateCard,
  ApprovalRecordModel = ApprovalRecord,
  ChangeRequestModel = ChangeRequest,
  AuditLogModel = AuditLog,
  onNotificationEvent = null,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_APPROVALS", featureFlags));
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

  router.get("/:id/approvals", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      const [approvals, changeRequests, versions] = await Promise.all([
        ApprovalRecordModel.find({
          workspaceId: req.workspaceId,
          projectId: project._id,
        })
          .sort({ createdAt: -1 })
          .lean(),
        ChangeRequestModel.find({
          workspaceId: req.workspaceId,
          projectId: project._id,
        })
          .sort({ createdAt: -1 })
          .lean(),
        ProjectVersionModel.find({
          workspaceId: req.workspaceId,
          projectId: project._id,
        })
          .sort({ versionNumber: 1 })
          .lean(),
      ]);

      return res.json({
        approvalStatus: project.approvalStatus || "draft",
        baselineVersionId: project.baselineVersionId ? String(project.baselineVersionId) : null,
        baselineVersionNumber: project.baselineVersionNumber ?? null,
        approvals: approvals.map(summarizeApproval),
        changeRequests: changeRequests.map(summarizeChangeRequest),
        scopeGrowthSeries: buildScopeGrowthSeries(versions, project.baselineVersionNumber),
        notice: "Client approval ledger captures review consent history only, not a legal e-signature.",
      });
    } catch (error) {
      return next(error);
    }
  });

  // Internal step: submit version for client review
  router.post(
    "/:id/versions/:vid/submit-review",
    requireRole("admin", "manager", "analyst"),
    validateBody(SubmitReviewSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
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

        const record = await ApprovalRecordModel.create({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
          versionNumber: version.versionNumber,
          status: "submitted",
          reviewerName: req.auth.name,
          reviewerEmail: req.auth.email,
          notes: req.body.notes || "Submitted for client review",
          ipHash: hashReviewerIp(req.ip),
          baselineLocked: false,
          submittedBy: req.auth.userId,
        });

        await ProjectModel.updateOne(
          { _id: project._id, workspaceId: req.workspaceId },
          {
            $set: {
              status: "in_review",
              approvalStatus: "submitted",
            },
          }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "approval.submitted",
          resourceType: "approval_record",
          resourceId: record._id,
          req,
          metadata: { versionNumber: version.versionNumber },
        });

        onNotificationEvent?.({
          workspaceId: req.workspaceId,
          projectId: project._id,
          type: "approval_submitted",
          title: `Version v${version.versionNumber} submitted for review on ${project.name}`,
        });

        return res.status(201).json({ approval: summarizeApproval(record) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Create a formal change request tracking delta from baseline version -> new target version
  router.post(
    "/:id/change-requests",
    requireRole("admin", "manager", "analyst"),
    validateBody(CreateChangeRequestSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        if (!mongoose.isValidObjectId(req.body.targetVersionId)) {
          return next(httpError(404, "Target version not found."));
        }

        const versions = await ProjectVersionModel.find({
          projectId: project._id,
          workspaceId: req.workspaceId,
        })
          .sort({ versionNumber: 1 })
          .lean();

        const targetVersion = versions.find(
          (v) => String(v._id) === String(req.body.targetVersionId)
        );
        if (!targetVersion) {
          return next(httpError(404, "Target version not found."));
        }

        const baselineVersion =
          (project.baselineVersionId &&
            versions.find((v) => String(v._id) === String(project.baselineVersionId))) ||
          versions[0];

        if (!baselineVersion) {
          return next(httpError(400, "No baseline version exists yet for this project."));
        }

        const [baselinePricing, targetPricing, rateCards] = await Promise.all([
          ProjectPricingModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: baselineVersion._id,
          }).lean(),
          ProjectPricingModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: targetVersion._id,
          }).lean(),
          RateCardModel.find({ workspaceId: req.workspaceId }).lean(),
        ]);

        const impact = computeChangeImpact({
          project,
          baselineVersion,
          targetVersion,
          baselinePricing,
          targetPricing,
          rateCards,
        });

        const cr = await ChangeRequestModel.create({
          workspaceId: req.workspaceId,
          projectId: project._id,
          baselineVersionId: baselineVersion._id,
          baselineVersionNumber: baselineVersion.versionNumber,
          targetVersionId: targetVersion._id,
          targetVersionNumber: targetVersion.versionNumber,
          title: req.body.title,
          description: req.body.description || "",
          ...impact,
          status: "proposed",
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "change_request.create",
          resourceType: "change_request",
          resourceId: cr._id,
          req,
          metadata: {
            baselineVersion: baselineVersion.versionNumber,
            targetVersion: targetVersion.versionNumber,
            timeImpactDays: impact.timeImpactDays,
          },
        });

        return res.status(201).json({ changeRequest: summarizeChangeRequest(cr) });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.patch(
    "/:id/change-requests/:crId",
    requireRole("admin", "manager"),
    validateBody(DecideChangeRequestSchema),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        if (!mongoose.isValidObjectId(req.params.crId)) {
          return next(httpError(404, "Change request not found."));
        }
        const updated = await ChangeRequestModel.findOneAndUpdate(
          {
            _id: req.params.crId,
            projectId: project._id,
            workspaceId: req.workspaceId,
          },
          {
            $set: {
              status: req.body.status,
              decidedBy: req.auth.userId,
              decidedAt: new Date(),
            },
          },
          { new: true }
        );
        if (!updated) {
          return next(httpError(404, "Change request not found."));
        }

        // Approving a CR elevates targetVersion to the new baseline
        if (req.body.status === "approved") {
          await ProjectModel.updateOne(
            { _id: project._id, workspaceId: req.workspaceId },
            {
              $set: {
                baselineVersionId: updated.targetVersionId,
                baselineVersionNumber: updated.targetVersionNumber,
                currentVersionId: updated.targetVersionId,
              },
            }
          );
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: `change_request.${req.body.status}`,
          resourceType: "change_request",
          resourceId: updated._id,
          req,
        });

        return res.json({ changeRequest: summarizeChangeRequest(updated) });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}
