import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { createAuthMiddleware } from "./middleware/auth.js";
import { createRateLimiters } from "./middleware/rateLimit.js";
import { createRequestLogger } from "./middleware/requestLogger.js";
import { createAuthRouter } from "./routes/auth.js";
import { createAnalysesRouter } from "./routes/analyses.js";
import { createProjectsRouter } from "./routes/projects.js";
import { createBacklogRouter } from "./routes/backlog.js";
import { createProjectPricingRouter, createRateCardsRouter } from "./routes/pricing.js";
import { createBrandingRouter, createProjectDocumentsRouter } from "./routes/documents.js";
import { createDesignRouter } from "./routes/design.js";
import { createQualityRouter } from "./routes/quality.js";
import { createAssistantRouter } from "./routes/assistant.js";
import { createMultiSourceRouter } from "./routes/multisource.js";
import { createApprovalsRouter } from "./routes/approvals.js";
import {
  createApiKeysRouter,
  createNotificationsRouter,
  createWebhooksRouter,
} from "./routes/notifications.js";
import { createTemplatesRouter } from "./routes/templates.js";
import { isFeatureEnabled } from "./config/featureFlags.js";
import { createNotificationDispatcher } from "./services/notifications.js";
import { Notification } from "./models/Notification.js";
import { User } from "./models/User.js";
import { WebhookDelivery, WebhookEndpoint } from "./models/Webhook.js";
import { createAssetsRouter, createSignedDownloadHandler } from "./routes/assets.js";
import { createProjectShareRouter, createPublicShareRouter } from "./routes/share.js";
import { getFeatureFlags } from "./config/featureFlags.js";
import { createMetricsCollector } from "./services/metrics.js";
import { createErrorReporter } from "./services/errorReporting.js";
import { AuditLog } from "./models/AuditLog.js";
import { createStorageProviderFromEnv } from "./services/storage.js";
import { getIntegrationStatus } from "./services/integrations.js";
import { scanAndRedactPII } from "./services/pii.js";
import { httpError } from "./utils/httpError.js";

function normalizeOrigin(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

function parseAllowedOrigins(envValue) {
  if (!envValue) return [];
  return String(envValue)
    .split(",")
    .map(normalizeOrigin)
    .filter(Boolean);
}

function buildCorsOptionsDelegate(allowedOriginsEnv) {
  const configured = parseAllowedOrigins(allowedOriginsEnv);
  const vercelOrigins = [
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "",
    process.env.VERCEL_BRANCH_URL ? `https://${process.env.VERCEL_BRANCH_URL}` : "",
    process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : "",
    process.env.APP_BASE_URL || "",
  ]
    .map(normalizeOrigin)
    .filter(Boolean);

  const devDefaults =
    process.env.NODE_ENV === "production"
      ? []
      : ["http://localhost:5173", "http://127.0.0.1:5173"];
  const allowed = new Set([
    ...(configured.length > 0 ? configured : devDefaults),
    ...vercelOrigins,
  ]);

  return (req, callback) => {
    const requestOrigin = normalizeOrigin(req.headers?.origin);
    const host = String(req.get?.("host") || req.headers?.host || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const proto = String(req.protocol || "http").toLowerCase();
    const sameOrigin = host ? `${proto}://${host}` : "";

    if (
      !requestOrigin ||
      allowed.has(requestOrigin) ||
      (sameOrigin && requestOrigin.toLowerCase() === sameOrigin)
    ) {
      return callback(null, { credentials: true, origin: true });
    }
    return callback(httpError(403, "Origin not allowed by CORS policy."));
  };
}

export function createApp({
  models = {},
  services = {},
  rateLimits = {},
  corsOrigin = process.env.CORS_ORIGIN,
  loginThrottle,
  requestLogger,
  metricsCollector,
  errorReporter,
  featureFlags,
} = {}) {
  const app = express();
  const metrics = metricsCollector || createMetricsCollector();
  const reporter = errorReporter || createErrorReporter();

  app.set("etag", false);
  app.set("trust proxy", 1);

  app.use(createRequestLogger(requestLogger));
  app.use(helmet());
  app.use(cors(buildCorsOptionsDelegate(corsOrigin)));
  app.use(cookieParser());

  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use(express.json({ limit: "200kb" }));
  app.use(express.urlencoded({ extended: false, limit: "50kb" }));

  const limiters = createRateLimiters(rateLimits);
  app.use("/api", limiters.generalLimiter);

  const authMiddleware = createAuthMiddleware({
    UserModel: models.User,
    WorkspaceModel: models.Workspace,
    ApiKeyModel: models.ApiKey,
    featureFlags,
  });

  const storageProvider = services.storageProvider || createStorageProviderFromEnv();

  const defaultDispatcher = createNotificationDispatcher({
    NotificationModel: models.Notification || Notification,
    UserModel: models.User || User,
    WebhookEndpointModel: models.WebhookEndpoint || WebhookEndpoint,
    WebhookDeliveryModel: models.WebhookDelivery || WebhookDelivery,
    sendEmailFn: services.sendEmailFn,
    fetchFn: services.webhookFetchFn || services.fetchFn || fetch,
    dnsLookup: services.dnsLookup,
    env: services.notificationEnv || process.env,
  });

  const onNotificationEvent = (evt) => {
    if (!isFeatureEnabled("FEATURE_NOTIFICATIONS", featureFlags)) return Promise.resolve(null);
    const handler = services.onNotificationEvent || defaultDispatcher;
    return Promise.resolve(handler(evt)).catch((err) => {
      console.error("Notification dispatch warning:", err?.message || err);
    });
  };

  app.get("/api/health", (req, res) => {
    const dbStatus = services.getDbStatus
      ? services.getDbStatus()
      : (() => {
          const states = {
            0: process.env.MONGODB_URI ? "disconnected" : "not_configured",
            1: "connected",
            2: "connecting",
            3: "disconnecting",
          };
          const readyState = mongoose.connection.readyState;
          return { status: states[readyState] || "unknown", readyState };
        })();
    res.json({
      ok: true,
      requestId: req.requestId,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      db: dbStatus,
      latency: metrics.getSummary(),
    });
  });

  app.post("/api/pii/scan", authMiddleware.requireAuth, (req, res) => {
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    return res.json(scanAndRedactPII(text));
  });

  app.get("/api/assets/download", createSignedDownloadHandler(storageProvider));

  app.use(
    "/api/auth",
    createAuthRouter({
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      RefreshTokenModel: models.RefreshToken,
      AuditLogModel: models.AuditLog,
      authMiddleware,
      authLimiter: limiters.authLimiter,
      loginThrottle,
    })
  );

  app.use(
    "/api/analyses",
    createAnalysesRouter({
      AnalysisModel: models.Analysis,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      AnalysisTemplateModel: models.AnalysisTemplate,
      analyzeFn: services.analyze,
      extractTextFn: services.extractText,
      authMiddleware,
      analyzeLimiter: limiters.analyzeLimiter,
    })
  );

  app.get("/api/integrations/status", authMiddleware.requireAuth, (req, res) => {
    res.json(getIntegrationStatus(services.integrationEnv || process.env));
  });

  app.get("/api/features", (req, res) => {
    res.json({ flags: getFeatureFlags(featureFlags) });
  });

  app.use(
    "/api/projects",
    createProjectsRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      AssetModel: models.Asset,
      AuditLogModel: models.AuditLog,
      ShareLinkModel: models.ShareLink,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      AnalysisTemplateModel: models.AnalysisTemplate,
      analyzeFn: services.analyze,
      extractTextFn: services.extractText,
      analyzeLimiter: limiters.analyzeLimiter,
      integrationEnv: services.integrationEnv,
      fetchFn: services.fetchFn,
      onNotificationEvent,
      metrics,
      authMiddleware,
    })
  );

  app.use(
    "/api/projects",
    createBacklogRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectBacklogModel: models.ProjectBacklog,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      generateBacklogFn: services.generateBacklog,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/rate-cards",
    createRateCardsRouter({
      RateCardModel: models.RateCard,
      AuditLogModel: models.AuditLog,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createProjectPricingRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      RateCardModel: models.RateCard,
      ProjectPricingModel: models.ProjectPricing,
      AuditLogModel: models.AuditLog,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/workspace/branding",
    createBrandingRouter({
      WorkspaceModel: models.Workspace,
      AuditLogModel: models.AuditLog,
      storageProvider,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createProjectDocumentsRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectPricingModel: models.ProjectPricing,
      ProjectDocumentModel: models.ProjectDocument,
      WorkspaceModel: models.Workspace,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      storageProvider,
      generateDocumentFn: services.generateDocument,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createDesignRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectDesignModel: models.ProjectDesign,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      generateDesignFn: services.generateDesign,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createQualityRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectBacklogModel: models.ProjectBacklog,
      ProjectQualityModel: models.ProjectQuality,
      QualityDecisionModel: models.QualityFindingDecision,
      AnalysisTemplateModel: models.AnalysisTemplate,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      analyzeQualityFn: services.analyzeQuality,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createAssistantRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectPricingModel: models.ProjectPricing,
      ProjectDocumentModel: models.ProjectDocument,
      AssetModel: models.Asset,
      AssistantThreadModel: models.AssistantThread,
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      askBriefFn: services.askBrief,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/intake/sources",
    createMultiSourceRouter({
      AuditLogModel: models.AuditLog,
      UserModel: models.User,
      WorkspaceModel: models.Workspace,
      storageProvider,
      transcribeAudioFn: services.transcribeAudio,
      extractImageFn: services.extractImage,
      fetchWebsiteFn: services.fetchWebsite,
      dnsLookup: services.dnsLookup,
      fetchFn: services.fetchFn,
      analyzeLimiter: limiters.analyzeLimiter,
      metrics,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/projects",
    createAssetsRouter({
      AssetModel: models.Asset,
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      AuditLogModel: models.AuditLog,
      storageProvider,
      authMiddleware,
    })
  );

  app.use(
    "/api/projects",
    createProjectShareRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ShareLinkModel: models.ShareLink,
      AuditLogModel: models.AuditLog,
      authMiddleware,
    })
  );

  app.use(
    "/api/projects",
    createApprovalsRouter({
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ProjectPricingModel: models.ProjectPricing,
      RateCardModel: models.RateCard,
      ApprovalRecordModel: models.ApprovalRecord,
      ChangeRequestModel: models.ChangeRequest,
      AuditLogModel: models.AuditLog,
      onNotificationEvent,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/share",
    createPublicShareRouter({
      ShareLinkModel: models.ShareLink,
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      ApprovalRecordModel: models.ApprovalRecord,
      AuditLogModel: models.AuditLog,
      onNotificationEvent,
      featureFlags,
    })
  );

  app.use(
    "/api/notifications",
    createNotificationsRouter({
      NotificationModel: models.Notification,
      UserModel: models.User,
      authMiddleware,
      featureFlags,
      env: services.notificationEnv || process.env,
    })
  );

  app.use(
    "/api/api-keys",
    createApiKeysRouter({
      ApiKeyModel: models.ApiKey,
      AuditLogModel: models.AuditLog,
      authMiddleware,
      featureFlags,
    })
  );

  app.use(
    "/api/webhooks",
    createWebhooksRouter({
      WebhookEndpointModel: models.WebhookEndpoint,
      WebhookDeliveryModel: models.WebhookDelivery,
      AuditLogModel: models.AuditLog,
      fetchFn: services.webhookFetchFn || services.fetchFn || fetch,
      dnsLookup: services.dnsLookup,
      authMiddleware,
      featureFlags,
      env: services.notificationEnv || process.env,
    })
  );

  app.use(
    "/api/templates",
    createTemplatesRouter({
      AnalysisTemplateModel: models.AnalysisTemplate,
      WorkspaceModel: models.Workspace,
      AuditLogModel: models.AuditLog,
      authMiddleware,
      featureFlags,
    })
  );

  app.get(
    "/api/audit-logs",
    authMiddleware.requireAuth,
    authMiddleware.requireRole("admin", "manager"),
    authMiddleware.scopeToWorkspace,
    async (req, res, next) => {
      try {
        const AuditLogModel = models.AuditLog || AuditLog;
        const items = await AuditLogModel.find({ workspaceId: req.workspaceId })
          .sort({ createdAt: -1 })
          .limit(200)
          .lean();
        return res.json(
          items.map((e) => ({
            id: String(e._id),
            action: e.action,
            resourceType: e.resourceType,
            resourceId: e.resourceId,
            projectId: e.projectId ? String(e.projectId) : null,
            userId: e.userId ? String(e.userId) : null,
            metadata: e.metadata || {},
            createdAt: e.createdAt,
          }))
        );
      } catch (error) {
        return next(error);
      }
    }
  );

  app.use((req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // eslint-disable-next-line no-unused-vars
  app.use(async (err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    let message = err.message;

    if (err.code === "LIMIT_FILE_SIZE") {
      status = 413;
      message = "File is too large (max 4 MB).";
    } else if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && status === 400)) {
      status = 400;
      message = "Malformed JSON request body.";
    } else if (err.name === "ValidationError" || err.name === "CastError") {
      status = 400;
    } else if (err.code === 11000) {
      status = 409;
      message = "A conflicting record already exists.";
    }

    if (status >= 500 && !err.expose) {
      console.error(
        JSON.stringify({
          level: "error",
          requestId: req.requestId,
          method: req.method,
          path: req.originalUrl || req.url,
          error: err.message,
        })
      );
      if (reporter.isEnabled()) {
        try {
          await reporter.captureException(err, {
            requestId: req.requestId,
            method: req.method,
            path: req.originalUrl || req.url,
          });
        } catch {
          // ignore telemetry transport failures
        }
      }
      message = "Something went wrong. Please try again.";
    }

    res.status(status).json(
      status >= 500 && req.requestId
        ? { error: message, requestId: req.requestId }
        : { error: message }
    );
  });

  return app;
}

export default createApp();
