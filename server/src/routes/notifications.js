import crypto from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { Notification } from "../models/Notification.js";
import { ApiKey } from "../models/ApiKey.js";
import { WEBHOOK_EVENTS, WebhookDelivery, WebhookEndpoint } from "../models/Webhook.js";
import { User } from "../models/User.js";
import { AuditLog } from "../models/AuditLog.js";
import { requireFeature } from "../config/featureFlags.js";
import { recordAudit } from "../services/audit.js";
import { validateSafeHttpUrl } from "../services/ssrf.js";
import {
  attemptWebhookDelivery,
  generateApiKeyPair,
  isEmailConfigured,
  processDueWebhookRetries,
  verifyUnsubscribeToken,
} from "../services/notifications.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const UpdatePreferencesSchema = z.object({
  emailOnClarification: z.boolean().optional(),
  emailOnApproval: z.boolean().optional(),
  emailOnAnalysis: z.boolean().optional(),
  emailOnQuota: z.boolean().optional(),
  unsubscribedNonCritical: z.boolean().optional(),
});

const CreateApiKeySchema = z.object({
  name: z.string().trim().min(1, "Key name is required.").max(120),
  scopes: z.array(z.enum(["read", "write"])).min(1).default(["read"]),
  expiresInDays: z.number().int().min(1).max(365).nullable().optional(),
});

const CreateWebhookSchema = z.object({
  url: z.string().trim().min(1, "Webhook URL is required.").max(500),
  description: z.string().trim().max(200).optional().default(""),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).default(["approval.approved", "clarification.answered"]),
});

function summarizeNotification(n, userId) {
  const readList = Array.isArray(n.readByUserIds) ? n.readByUserIds.map(String) : [];
  return {
    id: String(n._id),
    type: n.type,
    title: n.title,
    message: n.message || "",
    projectId: n.projectId ? String(n.projectId) : null,
    linkPath: n.linkPath || "/",
    read: readList.includes(String(userId)),
    createdAt: n.createdAt,
  };
}

function summarizeApiKey(k) {
  return {
    id: String(k._id),
    name: k.name,
    keyPrefix: k.keyPrefix,
    scopes: k.scopes || ["read"],
    role: k.role || "analyst",
    lastUsedAt: k.lastUsedAt || null,
    expiresAt: k.expiresAt || null,
    revokedAt: k.revokedAt || null,
    createdAt: k.createdAt,
  };
}

function summarizeWebhook(w) {
  return {
    id: String(w._id),
    url: w.url,
    description: w.description || "",
    events: w.events || [],
    secretPrefix: w.secretPrefix,
    isActive: w.isActive !== false,
    createdAt: w.createdAt,
  };
}

export function createNotificationsRouter({
  NotificationModel = Notification,
  UserModel = User,
  authMiddleware,
  featureFlags,
  env = process.env,
} = {}) {
  const router = Router();
  const { requireAuth, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_NOTIFICATIONS", featureFlags));

  // Public signed unsubscribe endpoint for email footer links (non-critical notifications)
  router.get("/unsubscribe", async (req, res, next) => {
    try {
      const claims = verifyUnsubscribeToken(req.query?.token);
      if (!claims?.u || !claims?.w) {
        return next(httpError(400, "Invalid or expired unsubscribe token."));
      }
      await UserModel.updateOne(
        { _id: claims.u, workspaceId: claims.w },
        { $set: { "notificationPreferences.unsubscribedNonCritical": true } }
      );
      return res.json({
        unsubscribed: true,
        message: "You have been unsubscribed from non-critical notification emails.",
      });
    } catch (error) {
      return next(error);
    }
  });

  router.use(requireAuth, scopeToWorkspace);

  router.get("/", async (req, res, next) => {
    try {
      const [items, userDoc] = await Promise.all([
        NotificationModel.find({
          workspaceId: req.workspaceId,
          $or: [{ userId: null }, { userId: req.auth.userId }],
        })
          .sort({ createdAt: -1 })
          .limit(50)
          .lean(),
        UserModel.findById(req.auth.userId).lean(),
      ]);

      const notifications = items.map((n) => summarizeNotification(n, req.auth.userId));
      const unreadCount = notifications.filter((n) => !n.read).length;

      return res.json({
        notifications,
        unreadCount,
        emailConfigured: isEmailConfigured(env),
        preferences: userDoc?.notificationPreferences || {
          emailOnClarification: true,
          emailOnApproval: true,
          emailOnAnalysis: true,
          emailOnQuota: true,
          unsubscribedNonCritical: false,
        },
      });
    } catch (error) {
      return next(error);
    }
  });

  router.patch("/:notifId/read", async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.notifId)) {
        return next(httpError(404, "Notification not found."));
      }
      const updated = await NotificationModel.findOneAndUpdate(
        {
          _id: req.params.notifId,
          workspaceId: req.workspaceId,
          $or: [{ userId: null }, { userId: req.auth.userId }],
        },
        { $addToSet: { readByUserIds: req.auth.userId } },
        { new: true }
      );
      if (!updated) return next(httpError(404, "Notification not found."));
      return res.json({ notification: summarizeNotification(updated, req.auth.userId) });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/read-all", async (req, res, next) => {
    try {
      await NotificationModel.updateMany(
        {
          workspaceId: req.workspaceId,
          $or: [{ userId: null }, { userId: req.auth.userId }],
        },
        { $addToSet: { readByUserIds: req.auth.userId } }
      );
      return res.json({ ok: true });
    } catch (error) {
      return next(error);
    }
  });

  router.patch(
    "/preferences",
    validateBody(UpdatePreferencesSchema),
    async (req, res, next) => {
      try {
        const userDoc = await UserModel.findById(req.auth.userId).lean();
        const nextPrefs = {
          ...(userDoc?.notificationPreferences || {
            emailOnClarification: true,
            emailOnApproval: true,
            emailOnAnalysis: true,
            emailOnQuota: true,
            unsubscribedNonCritical: false,
          }),
          ...req.body,
        };
        await UserModel.updateOne(
          { _id: req.auth.userId, workspaceId: req.workspaceId },
          { $set: { notificationPreferences: nextPrefs } }
        );
        return res.json({ preferences: nextPrefs });
      } catch (error) {
        return next(error);
      }
    }
  );

  return router;
}

export function createApiKeysRouter({
  ApiKeyModel = ApiKey,
  AuditLogModel = AuditLog,
  authMiddleware,
  featureFlags,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_NOTIFICATIONS", featureFlags));
  router.use(requireAuth, scopeToWorkspace);

  router.get("/", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      const items = await ApiKeyModel.find({ workspaceId: req.workspaceId })
        .sort({ createdAt: -1 })
        .lean();
      return res.json({ apiKeys: items.map(summarizeApiKey) });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/",
    requireRole("admin", "manager"),
    validateBody(CreateApiKeySchema),
    async (req, res, next) => {
      try {
        const { plaintext, keyPrefix, keyHash } = generateApiKeyPair();
        const expiresAt = req.body.expiresInDays
          ? new Date(Date.now() + req.body.expiresInDays * 24 * 60 * 60 * 1000)
          : null;

        const created = await ApiKeyModel.create({
          workspaceId: req.workspaceId,
          createdBy: req.auth.userId,
          name: req.body.name,
          keyPrefix,
          keyHash,
          scopes: req.body.scopes,
          role: req.auth.role === "admin" ? "manager" : req.auth.role,
          expiresAt,
          revokedAt: null,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "api_key.create",
          resourceType: "api_key",
          resourceId: created._id,
          req,
          metadata: { name: created.name, scopes: created.scopes },
        });

        return res.status(201).json({
          apiKey: summarizeApiKey(created),
          plaintextKey: plaintext, // Shown strictly once
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.delete("/:keyId", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.keyId)) {
        return next(httpError(404, "API key not found."));
      }
      const updated = await ApiKeyModel.findOneAndUpdate(
        { _id: req.params.keyId, workspaceId: req.workspaceId, revokedAt: null },
        { $set: { revokedAt: new Date() } },
        { new: true }
      );
      if (!updated) {
        return next(httpError(404, "API key not found or already revoked."));
      }
      await recordAudit({
        AuditLogModel,
        workspaceId: req.workspaceId,
        userId: req.auth.userId,
        action: "api_key.revoke",
        resourceType: "api_key",
        resourceId: updated._id,
        req,
      });
      return res.json({ apiKey: summarizeApiKey(updated) });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export function createWebhooksRouter({
  WebhookEndpointModel = WebhookEndpoint,
  WebhookDeliveryModel = WebhookDelivery,
  AuditLogModel = AuditLog,
  fetchFn = fetch,
  dnsLookup,
  authMiddleware,
  featureFlags,
  env = process.env,
} = {}) {
  const router = Router();
  const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

  router.use(requireFeature("FEATURE_NOTIFICATIONS", featureFlags));

  // Cron-compatible retry endpoint (Vercel Cron CRON_SECRET Bearer or authenticated Admin)
  router.post("/process-retries", async (req, res, next) => {
    try {
      const configuredSecret = String(env.CRON_SECRET || "").trim();
      const authHeader = String(req.headers?.authorization || "");
      if (configuredSecret && authHeader === `Bearer ${configuredSecret}`) {
        const result = await processDueWebhookRetries({
          WebhookEndpointModel,
          WebhookDeliveryModel,
          fetchFn,
          dnsLookup,
        });
        return res.json(result);
      }
      // Fall back to authenticated admin if CRON_SECRET not used
      return requireAuth(req, res, () => {
        if (req.auth?.role !== "admin") {
          return next(httpError(403, "Only workspace admins or cron token may run webhook retries."));
        }
        return processDueWebhookRetries({
          WebhookEndpointModel,
          WebhookDeliveryModel,
          fetchFn,
          dnsLookup,
        })
          .then((result) => res.json(result))
          .catch(next);
      });
    } catch (error) {
      return next(error);
    }
  });

  router.use(requireAuth, scopeToWorkspace);

  router.get("/", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      const [webhooks, deliveries] = await Promise.all([
        WebhookEndpointModel.find({ workspaceId: req.workspaceId }).sort({ createdAt: -1 }).lean(),
        WebhookDeliveryModel.find({ workspaceId: req.workspaceId })
          .sort({ createdAt: -1 })
          .limit(50)
          .lean(),
      ]);
      return res.json({
        webhooks: webhooks.map(summarizeWebhook),
        deliveries: deliveries.map((d) => ({
          id: String(d._id),
          webhookId: String(d.webhookId),
          event: d.event,
          status: d.status,
          attempts: d.attempts,
          lastStatusCode: d.lastStatusCode,
          lastError: d.lastError || "",
          nextRetryAt: d.nextRetryAt || null,
          deliveredAt: d.deliveredAt || null,
          createdAt: d.createdAt,
        })),
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post(
    "/",
    requireRole("admin", "manager"),
    validateBody(CreateWebhookSchema),
    async (req, res, next) => {
      try {
        await validateSafeHttpUrl(req.body.url, { dnsLookup });
        const secret = `whsec_${crypto.randomBytes(24).toString("base64url")}`;
        const created = await WebhookEndpointModel.create({
          workspaceId: req.workspaceId,
          url: req.body.url,
          description: req.body.description || "",
          events: req.body.events,
          secret,
          secretPrefix: secret.slice(0, 12),
          isActive: true,
          createdBy: req.auth.userId,
        });

        await recordAudit({
          AuditLogModel,
          workspaceId: req.workspaceId,
          userId: req.auth.userId,
          action: "webhook.create",
          resourceType: "webhook_endpoint",
          resourceId: created._id,
          req,
          metadata: { events: created.events },
        });

        return res.status(201).json({
          webhook: summarizeWebhook(created),
          signingSecret: secret, // Shown once on creation
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  router.post("/:webhookId/test", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.webhookId)) {
        return next(httpError(404, "Webhook endpoint not found."));
      }
      const wh = await WebhookEndpointModel.findOne({
        _id: req.params.webhookId,
        workspaceId: req.workspaceId,
      }).lean();
      if (!wh) return next(httpError(404, "Webhook endpoint not found."));

      const delivery = await WebhookDeliveryModel.create({
        workspaceId: req.workspaceId,
        webhookId: wh._id,
        event: "analysis.finished",
        payload: {
          event: "webhook.test",
          workspaceId: String(req.workspaceId),
          message: "Test signed webhook delivery from Requirement Analyzer",
          createdAt: new Date().toISOString(),
        },
        status: "pending",
        attempts: 0,
      });

      const outcome = await attemptWebhookDelivery({
        webhook: wh,
        delivery,
        WebhookDeliveryModel,
        fetchFn,
        dnsLookup,
      });

      return res.json({ deliveryOutcome: outcome });
    } catch (error) {
      return next(error);
    }
  });

  router.delete("/:webhookId", requireRole("admin", "manager"), async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.webhookId)) {
        return next(httpError(404, "Webhook endpoint not found."));
      }
      const deleted = await WebhookEndpointModel.findOneAndDelete({
        _id: req.params.webhookId,
        workspaceId: req.workspaceId,
      });
      if (!deleted) return next(httpError(404, "Webhook endpoint not found."));
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
