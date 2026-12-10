import crypto from "node:crypto";
import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import { z } from "zod";
import { ASSET_STATUSES, ASSET_TYPES, Asset } from "../models/Asset.js";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { AuditLog } from "../models/AuditLog.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { recordAudit } from "../services/audit.js";
import { MAX_ASSET_FILE_BYTES, validateAssetFile } from "../services/assets.js";
import { verifyDownloadToken } from "../services/storage.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const assetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_ASSET_FILE_BYTES },
});

const LinkAssetSchema = z.object({
  kind: z.literal("link").optional().default("link"),
  type: z.enum(ASSET_TYPES).default("figma_link"),
  name: z.string().trim().min(1, "Link label is required.").max(255),
  url: z
    .string()
    .trim()
    .url("Valid URL is required.")
    .refine((val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    }, "URL must start with http:// or https://"),
  requestKey: z.string().trim().max(120).optional().default(""),
});

function summarizeAsset(asset) {
  return {
    id: String(asset._id),
    projectId: String(asset.projectId),
    type: asset.type,
    kind: asset.kind,
    originalName: asset.originalName,
    sanitizedName: asset.sanitizedName || asset.originalName,
    mimeType: asset.mimeType || "",
    sizeBytes: asset.sizeBytes || 0,
    storageProvider: asset.storageProvider,
    url: asset.url || "",
    status: asset.status,
    requestKey: asset.requestKey || "",
    createdAt: asset.createdAt,
  };
}

export function createAssetsRouter({
  AssetModel = Asset,
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  AuditLogModel = AuditLog,
  storageProvider,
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

  async function syncAssetRequestStatus(project, requestKey, status) {
    if (!requestKey || !project.currentVersionId) return;
    const version = await ProjectVersionModel.findOne({
      _id: project.currentVersionId,
      projectId: project._id,
      workspaceId: project.workspaceId,
    }).lean();
    if (!version || !Array.isArray(version.result?.assetRequests)) return;

    const updatedResult = structuredClone(version.result);
    let changed = false;
    updatedResult.assetRequests = updatedResult.assetRequests.map((item) => {
      if (String(item.id || item.type) === String(requestKey)) {
        changed = true;
        return { ...item, status };
      }
      return item;
    });

    if (changed) {
      await ProjectVersionModel.updateOne(
        { _id: version._id },
        { $set: { result: updatedResult } }
      );
    }
  }

  // List project assets
  router.get("/:id/assets", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      const assets = await AssetModel.find({
        projectId: project._id,
        workspaceId: req.workspaceId,
      })
        .sort({ createdAt: -1 })
        .lean();

      return res.json(assets.map(summarizeAsset));
    } catch (error) {
      return next(error);
    }
  });

  // Upload a file asset or add a Figma/website URL link
  router.post(
    "/:id/assets",
    requireRole("admin", "manager", "analyst"),
    assetUpload.single("file"),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);

        if (req.file) {
          const validated = validateAssetFile(req.file);
          const assetType = ASSET_TYPES.includes(req.body?.type) ? req.body.type : "other";
          const requestKey = String(req.body?.requestKey || "").trim().slice(0, 120);
          const key = `workspaces/${req.workspaceId}/projects/${project._id}/${crypto.randomUUID()}-${validated.sanitizedName}`;

          const stored = await storageProvider.upload({
            key,
            buffer: req.file.buffer,
            mimeType: validated.mimeType,
            filename: validated.sanitizedName,
          });

          const created = await AssetModel.create({
            projectId: project._id,
            workspaceId: req.workspaceId,
            requestKey,
            type: assetType,
            kind: "file",
            originalName: String(req.file.originalname).slice(0, 255),
            sanitizedName: validated.sanitizedName,
            mimeType: validated.mimeType,
            sizeBytes: validated.sizeBytes,
            storageKey: stored.storageKey,
            storageProvider: stored.provider,
            status: "received",
            uploadedBy: req.auth.userId,
          });

          await syncAssetRequestStatus(project, requestKey, "received");

          await recordAudit({
            AuditLogModel,
            workspaceId: req.workspaceId,
            userId: req.auth.userId,
            projectId: project._id,
            action: "asset.upload",
            resourceType: "asset",
            resourceId: created._id,
            req,
            metadata: { filename: validated.sanitizedName, sizeBytes: validated.sizeBytes },
          });

          return res.status(201).json(summarizeAsset(created));
        }

        // Link creation
        const parsed = LinkAssetSchema.safeParse(req.body);
        if (!parsed.success) {
          const issue = parsed.error.issues[0];
          return next(httpError(400, issue?.message || "Invalid link asset payload."));
        }

        const link = parsed.data;
        const created = await AssetModel.create({
          projectId: project._id,
          workspaceId: req.workspaceId,
          requestKey: link.requestKey,
          type: link.type,
          kind: "link",
          originalName: link.name,
          sanitizedName: link.name,
          storageProvider: "external_link",
          url: link.url,
          status: "received",
          uploadedBy: req.auth.userId,
        });

        await syncAssetRequestStatus(project, link.requestKey, "received");

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "asset.link_added",
          resourceType: "asset",
          resourceId: created._id,
          req,
          metadata: { url: link.url },
        });

        return res.status(201).json(summarizeAsset(created));
      } catch (error) {
        return next(error);
      }
    }
  );

  // Update assetRequest status on current version
  router.patch(
    "/:id/assets/requests/:rid",
    requireRole("admin", "manager", "analyst"),
    validateBody(z.object({ status: z.enum(ASSET_STATUSES) })),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        if (!project.currentVersionId) {
          return next(httpError(404, "No brief version found for this project."));
        }
        const version = await ProjectVersionModel.findOne({
          _id: project.currentVersionId,
          projectId: project._id,
          workspaceId: req.workspaceId,
        }).lean();

        if (!version || !Array.isArray(version.result?.assetRequests)) {
          return next(httpError(404, "Asset request not found."));
        }

        const updatedResult = structuredClone(version.result);
        const idx = updatedResult.assetRequests.findIndex(
          (a, i) => String(a.id || i) === String(req.params.rid)
        );
        if (idx === -1) {
          return next(httpError(404, "Asset request not found."));
        }
        updatedResult.assetRequests[idx].status = req.body.status;

        await ProjectVersionModel.updateOne(
          { _id: version._id },
          { $set: { result: updatedResult } }
        );

        return res.json({ assetRequest: updatedResult.assetRequests[idx] });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Get a signed download URL for an uploaded file (or external URL for links)
  router.get("/:id/assets/:assetId/download", async (req, res, next) => {
    try {
      const project = await loadProject(req);
      if (!mongoose.isValidObjectId(req.params.assetId)) {
        return next(httpError(404, "Asset not found."));
      }

      const asset = await AssetModel.findOne({
        _id: req.params.assetId,
        projectId: project._id,
        workspaceId: req.workspaceId,
      }).lean();

      if (!asset) {
        return next(httpError(404, "Asset not found."));
      }

      if (asset.kind === "link") {
        return res.json({ url: asset.url, filename: asset.originalName, kind: "link" });
      }

      const signed = await storageProvider.getSignedDownloadUrl({
        storageKey: asset.storageKey,
        filename: asset.sanitizedName || asset.originalName,
        mimeType: asset.mimeType,
        expiresInSeconds: 300,
      });

      return res.json({
        url: signed.url,
        expiresAt: signed.expiresAt,
        filename: asset.sanitizedName || asset.originalName,
        kind: "file",
      });
    } catch (error) {
      return next(error);
    }
  });

  // Delete an asset
  router.delete(
    "/:id/assets/:assetId",
    requireRole("admin", "manager", "analyst"),
    async (req, res, next) => {
      try {
        const project = await loadProject(req);
        if (!mongoose.isValidObjectId(req.params.assetId)) {
          return next(httpError(404, "Asset not found."));
        }

        const deleted = await AssetModel.findOneAndDelete({
          _id: req.params.assetId,
          projectId: project._id,
          workspaceId: req.workspaceId,
        });

        if (!deleted) {
          return next(httpError(404, "Asset not found."));
        }

        if (deleted.kind === "file" && deleted.storageKey) {
          await storageProvider.delete({ storageKey: deleted.storageKey });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "asset.delete",
          resourceType: "asset",
          resourceId: req.params.assetId,
          req,
          metadata: { filename: deleted.originalName },
        });

        return res.status(204).end();
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}

/**
 * Serves signed memory-storage downloads with strict malware-safe headers (no inline execution).
 */
export function createSignedDownloadHandler(storageProvider) {
  return async (req, res, next) => {
    try {
      const token = req.query?.token;
      const claims = verifyDownloadToken(token);
      if (typeof storageProvider.getObject !== "function") {
        return next(httpError(404, "Download object not available on this provider."));
      }

      const obj = await storageProvider.getObject(claims.storageKey);
      if (!obj) {
        return next(httpError(404, "Asset content not found."));
      }

      const safeFilename = String(claims.filename || "download").replace(/"/g, "");
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
      return res.send(obj.buffer);
    } catch (error) {
      return next(error);
    }
  };
}
