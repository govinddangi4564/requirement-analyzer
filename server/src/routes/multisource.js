import crypto from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { requireFeature } from "../config/featureFlags.js";
import { enforceAnalysisQuota } from "../services/quota.js";
import { recordAudit } from "../services/audit.js";
import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import {
  MAX_AUDIO_BYTES,
  MAX_IMAGE_BYTES,
  bundleMultiSources,
  extractImageRequirements,
  parseEmailThread,
  transcribeAudioBuffer,
} from "../services/multisource.js";
import { safeFetchWebsiteSummary } from "../services/ssrf.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const audioUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES },
});

const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES },
});

const emailUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const UrlFetchSchema = z.object({
  url: z.string().trim().min(1, "Website URL is required.").max(1000),
});

const BundleSchema = z.object({
  sources: z
    .array(
      z.object({
        sourceType: z.string().trim().min(1).max(40),
        label: z.string().trim().min(1).max(160),
        content: z.string().max(40000),
      })
    )
    .min(1),
});

const DeleteAudioSchema = z.object({
  storageKey: z.string().trim().min(1).max(400),
});

export function createMultiSourceRouter({
  AuditLogModel = AuditLog,
  UserModel = User,
  WorkspaceModel = Workspace,
  storageProvider,
  transcribeAudioFn = transcribeAudioBuffer,
  extractImageFn = extractImageRequirements,
  fetchWebsiteFn = safeFetchWebsiteSummary,
  dnsLookup,
  fetchFn,
  analyzeLimiter = (req, res, next) => next(),
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_MULTISOURCE", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  // Upload & transcribe audio recording (stored in StorageProvider; delete on request)
  router.post(
    "/audio",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    audioUpload.single("audio"),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return next(httpError(400, "Please upload an audio file."));
        }
        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const result = await transcribeAudioFn({
          filename: req.file.originalname,
          mimeType: req.file.mimetype,
          buffer: req.file.buffer,
        });

        let storageKey = "";
        if (storageProvider) {
          const safeName = String(req.file.originalname || "audio").replace(/[^a-zA-Z0-9._-]/g, "_");
          storageKey = `workspaces/${req.workspaceId}/intake-audio/${crypto.randomUUID()}-${safeName}`;
          await storageProvider.upload({
            key: storageKey,
            buffer: req.file.buffer,
            mimeType: req.file.mimetype,
            filename: safeName,
          });
        }

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "multisource.audio",
          resourceType: "intake_source",
          resourceId: req.workspaceId,
          req,
          metadata: { filename: req.file.originalname, sizeBytes: req.file.size },
        });

        return res.status(201).json({
          sourceType: "audio",
          filename: req.file.originalname,
          label: `Audio: ${req.file.originalname}`,
          transcript: result.transcript,
          segments: result.segments,
          storageKey,
          limitNote: "Max 10 MB (~15 min compressed audio). Review & edit before analyzing.",
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.delete(
    "/audio",
    requireRole("admin", "manager", "analyst"),
    validateBody(DeleteAudioSchema),
    async (req, res, next) => {
      try {
        const expectedPrefix = `workspaces/${req.workspaceId}/intake-audio/`;
        if (!req.body.storageKey.startsWith(expectedPrefix)) {
          return next(httpError(403, "Cannot delete audio outside your workspace intake scope."));
        }
        if (storageProvider) {
          await storageProvider.delete({ storageKey: req.body.storageKey });
        }
        return res.status(204).end();
      } catch (error) {
        return next(error);
      }
    }
  );

  // Extract visible requirements/text from image (whiteboard, wireframe, screenshot)
  router.post(
    "/image",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    imageUpload.single("image"),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return next(httpError(400, "Please upload a PNG, JPEG, or WebP image."));
        }
        await enforceAnalysisQuota({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.workspaceId,
        });

        const result = await extractImageFn({
          filename: req.file.originalname,
          mimeType: req.file.mimetype,
          buffer: req.file.buffer,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "multisource.image",
          resourceType: "intake_source",
          resourceId: req.workspaceId,
          req,
          metadata: { filename: req.file.originalname },
        });

        return res.status(201).json({
          sourceType: "image",
          filename: req.file.originalname,
          label: `Image (${result.imageType}): ${req.file.originalname}`,
          imageType: result.imageType,
          summary: result.summary,
          extractedText: result.extractedText,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Parse pasted email thread or uploaded .eml file cleanly
  router.post(
    "/email",
    requireRole("admin", "manager", "analyst"),
    emailUpload.single("file"),
    async (req, res, next) => {
      try {
        let rawEmail = "";
        let filename = "";
        if (req.file) {
          filename = String(req.file.originalname || "email.eml");
          if (!/\.(eml|txt)$/i.test(filename)) {
            return next(httpError(400, "Upload an .eml or .txt email file."));
          }
          rawEmail = req.file.buffer.toString("utf8");
        } else {
          rawEmail = typeof req.body?.rawEmail === "string" ? req.body.rawEmail : "";
        }

        const parsed = parseEmailThread(rawEmail);
        return res.status(200).json({
          sourceType: "email",
          label: `Email: ${parsed.subject}${filename ? ` (${filename})` : ""}`,
          subject: parsed.subject,
          from: parsed.from,
          cleanedText: parsed.cleanedText,
          strippedLinesCount: parsed.strippedLinesCount,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  // Safe SSRF-protected website URL summary extractor
  router.post(
    "/url",
    requireRole("admin", "manager", "analyst"),
    analyzeLimiter,
    validateBody(UrlFetchSchema),
    async (req, res, next) => {
      try {
        const fetched = await fetchWebsiteFn(req.body.url, { dnsLookup, fetchFn });
        return res.status(200).json({
          sourceType: "website",
          label: `Website: ${fetched.url}`,
          url: fetched.url,
          title: fetched.title,
          description: fetched.description,
          extractedText: fetched.extractedText,
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.post(
    "/bundle",
    requireRole("admin", "manager", "analyst"),
    validateBody(BundleSchema),
    (req, res) => {
      const bundledText = bundleMultiSources(req.body.sources);
      return res.json({ bundledText });
    }
  );

  return router;
}
