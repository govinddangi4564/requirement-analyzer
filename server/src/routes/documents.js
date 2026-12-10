import crypto from "node:crypto";
import { Router } from "express";
import multer from "multer";
import mongoose from "mongoose";
import { z } from "zod";
import { Workspace } from "../models/Workspace.js";
import { Project } from "../models/Project.js";
import { ProjectVersion } from "../models/ProjectVersion.js";
import { ProjectPricing } from "../models/ProjectPricing.js";
import { DOCUMENT_TYPES, ProjectDocument } from "../models/ProjectDocument.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { hasProjectAccess } from "../middleware/auth.js";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import { validateAssetFile } from "../services/assets.js";
import {
  documentToDocxBuffer,
  documentToMarkdown,
  documentToPdfBuffer,
  generateProjectDocument,
} from "../services/documents.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const BrandingUpdateSchema = z
  .object({
    companyName: z.string().trim().max(140).optional(),
    primaryColor: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, "Primary color must be a 6-digit hex code like #173b67")
      .optional(),
    footerText: z.string().trim().max(300).optional(),
  })
  .refine((o) => Object.keys(o).length > 0, "At least one branding field is required.");

const GenerateDocSchema = z.object({
  docType: z.enum(DOCUMENT_TYPES).default("proposal"),
  language: z.string().trim().min(1).max(40).optional().default("English"),
});

const EditDocSchema = z.object({
  title: z.string().trim().min(1).max(240).optional(),
  sections: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(80),
        title: z.string().trim().min(1).max(200),
        body: z.string().max(30000),
        requiresLegalReview: z.boolean().optional().default(false),
        dataBacked: z.boolean().optional().default(false),
      })
    )
    .min(1),
});

function summarizeDocument(doc) {
  return {
    id: String(doc._id),
    workspaceId: String(doc.workspaceId),
    projectId: String(doc.projectId),
    versionId: String(doc.versionId),
    docType: doc.docType,
    docVersion: doc.docVersion,
    title: doc.title,
    sections: doc.sections || [],
    brandingSnapshot: doc.brandingSnapshot || {},
    pricingSnapshot: doc.pricingSnapshot || null,
    source: doc.source || "ai_suggested",
    parentDocId: doc.parentDocId ? String(doc.parentDocId) : null,
    createdBy: doc.createdBy ? String(doc.createdBy) : null,
    createdAt: doc.createdAt,
  };
}

export function createBrandingRouter({
  WorkspaceModel = Workspace,
  AuditLogModel = AuditLog,
  storageProvider,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_PROPOSAL", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  router.get("/", async (req, res, next) => {
    try {
      const ws = await WorkspaceModel.findById(req.workspaceId).lean();
      const branding = ws?.settings?.branding || {};
      let logoDownloadUrl = "";
      if (branding.logoStorageKey && storageProvider) {
        try {
          const signed = await storageProvider.getSignedDownloadUrl({
            storageKey: branding.logoStorageKey,
            filename: "workspace-logo",
            mimeType: branding.logoMimeType || "image/png",
            expiresInSeconds: 300,
          });
          logoDownloadUrl = signed.url;
        } catch {
          logoDownloadUrl = "";
        }
      }
      return res.json({
        branding: {
          companyName: branding.companyName || ws?.name || "",
          primaryColor: branding.primaryColor || "#173b67",
          footerText: branding.footerText || "",
          hasLogo: Boolean(branding.logoStorageKey),
          logoDownloadUrl,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  router.patch(
    "/",
    requireRole("admin", "manager"),
    validateBody(BrandingUpdateSchema),
    async (req, res, next) => {
      try {
        const ws = await WorkspaceModel.findById(req.workspaceId).lean();
        const existingBranding = ws?.settings?.branding || {};
        const nextBranding = {
          ...existingBranding,
          ...(req.body.companyName !== undefined ? { companyName: req.body.companyName } : {}),
          ...(req.body.primaryColor !== undefined ? { primaryColor: req.body.primaryColor } : {}),
          ...(req.body.footerText !== undefined ? { footerText: req.body.footerText } : {}),
        };

        await WorkspaceModel.updateOne(
          { _id: req.workspaceId },
          { $set: { "settings.branding": nextBranding } }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "workspace.branding_update",
          resourceType: "workspace",
          resourceId: req.workspaceId,
          req,
        });

        return res.json({ branding: nextBranding });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.post(
    "/logo",
    requireRole("admin", "manager"),
    logoUpload.single("logo"),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return next(httpError(400, "Select a PNG or JPEG logo image."));
        }
        const validated = validateAssetFile(req.file);
        if (!["image/png", "image/jpeg", "image/webp"].includes(validated.mimeType)) {
          return next(httpError(400, "Logo must be PNG, JPEG, or WebP."));
        }
        const key = `workspaces/${req.workspaceId}/branding/${crypto.randomUUID()}-${validated.sanitizedName}`;
        const stored = await storageProvider.upload({
          key,
          buffer: req.file.buffer,
          mimeType: validated.mimeType,
          filename: validated.sanitizedName,
        });

        const ws = await WorkspaceModel.findById(req.workspaceId).lean();
        const nextBranding = {
          ...(ws?.settings?.branding || {}),
          logoStorageKey: stored.storageKey,
          logoMimeType: validated.mimeType,
        };
        await WorkspaceModel.updateOne(
          { _id: req.workspaceId },
          { $set: { "settings.branding": nextBranding } }
        );

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "workspace.branding_logo",
          resourceType: "workspace",
          resourceId: req.workspaceId,
          req,
        });

        return res.status(201).json({
          branding: {
            companyName: nextBranding.companyName || ws?.name || "",
            primaryColor: nextBranding.primaryColor || "#173b67",
            footerText: nextBranding.footerText || "",
            hasLogo: true,
          },
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}

export function createProjectDocumentsRouter({
  ProjectModel = Project,
  ProjectVersionModel = ProjectVersion,
  ProjectPricingModel = ProjectPricing,
  ProjectDocumentModel = ProjectDocument,
  WorkspaceModel = Workspace,
  AuditLogModel = AuditLog,
  UserModel = User,
  storageProvider,
  generateDocumentFn = generateProjectDocument,
  analyzeLimiter = (req, res, next) => next(),
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_PROPOSAL", featureFlags));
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

  router.get("/:id/versions/:vid/documents", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      const docs = await ProjectDocumentModel.find({
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      })
        .sort({ docVersion: -1 })
        .lean();

      return res.json({ documents: docs.map(summarizeDocument) });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/:id/versions/:vid/documents/generate",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(GenerateDocSchema),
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

        const [pricing, ws, prevDocs] = await Promise.all([
          ProjectPricingModel.findOne({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
          }).lean(),
          WorkspaceModel.findById(req.workspaceId).lean(),
          ProjectDocumentModel.find({
            workspaceId: req.workspaceId,
            projectId: project._id,
            versionId: version._id,
            docType: req.body.docType,
          })
            .sort({ docVersion: -1 })
            .limit(1)
            .lean(),
        ]);

        const nextDocVersion = prevDocs[0] ? prevDocs[0].docVersion + 1 : 1;
        const generated = await generateDocumentFn({
          project,
          version,
          pricing,
          branding: ws?.settings?.branding || {},
          docType: req.body.docType,
          language: req.body.language || "English",
        });

        const created = await ProjectDocumentModel.create({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
          docType: req.body.docType,
          docVersion: nextDocVersion,
          title: generated.title,
          sections: generated.sections,
          brandingSnapshot: generated.brandingSnapshot,
          pricingSnapshot: generated.pricingSnapshot,
          source: "ai_suggested",
          parentDocId: prevDocs[0]?._id || null,
          tokenUsage: generated.tokenUsage || { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "document.generate",
          resourceType: "project_document",
          resourceId: created._id,
          req,
          metadata: { docType: created.docType, docVersion: created.docVersion },
        });

        return res.status(201).json({ document: summarizeDocument(created) });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Editing any document creates a new immutable revision (version N+1)
  router.put(
    "/:id/versions/:vid/documents/:docId",
    requireRole("admin", "manager", "analyst"),
    validateBody(EditDocSchema),
    async (req, res, next) => {
      try {
        const { project, version } = await loadProjectAndVersion(req);
        if (!mongoose.isValidObjectId(req.params.docId)) {
          return next(httpError(404, "Document not found."));
        }
        const sourceDoc = await ProjectDocumentModel.findOne({
          _id: req.params.docId,
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
        }).lean();

        if (!sourceDoc) {
          return next(httpError(404, "Document not found."));
        }

        const latest = await ProjectDocumentModel.find({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
          docType: sourceDoc.docType,
        })
          .sort({ docVersion: -1 })
          .limit(1)
          .lean();

        const nextDocVersion = (latest[0]?.docVersion || sourceDoc.docVersion) + 1;
        const created = await ProjectDocumentModel.create({
          workspaceId: req.workspaceId,
          projectId: project._id,
          versionId: version._id,
          docType: sourceDoc.docType,
          docVersion: nextDocVersion,
          title: req.body.title || sourceDoc.title,
          sections: req.body.sections,
          brandingSnapshot: sourceDoc.brandingSnapshot || {},
          pricingSnapshot: sourceDoc.pricingSnapshot || null,
          source: "manual_edit",
          parentDocId: sourceDoc._id,
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          projectId: project._id,
          action: "document.edit",
          resourceType: "project_document",
          resourceId: created._id,
          req,
          metadata: { docType: created.docType, docVersion: created.docVersion },
        });

        return res.status(201).json({ document: summarizeDocument(created) });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.get("/:id/versions/:vid/documents/:docId/export.:ext", async (req, res, next) => {
    try {
      const { project, version } = await loadProjectAndVersion(req);
      if (!mongoose.isValidObjectId(req.params.docId)) {
        return next(httpError(404, "Document not found."));
      }
      const doc = await ProjectDocumentModel.findOne({
        _id: req.params.docId,
        workspaceId: req.workspaceId,
        projectId: project._id,
        versionId: version._id,
      }).lean();

      if (!doc) {
        return next(httpError(404, "Document not found."));
      }

      const ext = String(req.params.ext || "").toLowerCase();
      const baseName = `${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "project"}-${doc.docType}-v${doc.docVersion}`;

      let logoBuffer = null;
      const logoKey = doc.brandingSnapshot?.logoStorageKey;
      if (logoKey && storageProvider && typeof storageProvider.getObject === "function") {
        try {
          const obj = await storageProvider.getObject(logoKey);
          if (obj?.buffer && ["image/png", "image/jpeg"].includes(obj.mimeType)) {
            logoBuffer = obj.buffer;
          }
        } catch {
          logoBuffer = null;
        }
      }

      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        projectId: project._id,
        action: "document.export",
        resourceType: "project_document",
        resourceId: doc._id,
        req,
        metadata: { docType: doc.docType, format: ext },
      });

      if (ext === "md") {
        res.setHeader("Content-Type", "text/markdown; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="${baseName}.md"`);
        return res.send(documentToMarkdown(doc));
      }

      if (ext === "pdf") {
        const buf = await documentToPdfBuffer(doc, logoBuffer);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${baseName}.pdf"`);
        return res.send(buf);
      }

      if (ext === "docx") {
        const buf = await documentToDocxBuffer(doc, logoBuffer);
        res.setHeader(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        res.setHeader("Content-Disposition", `attachment; filename="${baseName}.docx"`);
        return res.send(buf);
      }

      return next(httpError(400, `Unsupported document format ".${ext}". Use pdf, docx, or md.`));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
