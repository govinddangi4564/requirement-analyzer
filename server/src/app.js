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
import { createAssetsRouter, createSignedDownloadHandler } from "./routes/assets.js";
import { createProjectShareRouter, createPublicShareRouter } from "./routes/share.js";
import { AuditLog } from "./models/AuditLog.js";
import { createStorageProviderFromEnv } from "./services/storage.js";
import { getIntegrationStatus } from "./services/integrations.js";
import { scanAndRedactPII } from "./services/pii.js";
import { httpError } from "./utils/httpError.js";

function parseAllowedOrigins(envValue) {
  if (!envValue) return [];
  return String(envValue)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildCorsOptions(allowedOriginsEnv) {
  const configured = parseAllowedOrigins(allowedOriginsEnv);
  const devDefaults =
    process.env.NODE_ENV === "production"
      ? []
      : ["http://localhost:5173", "http://127.0.0.1:5173"];
  const allowed = new Set(configured.length > 0 ? configured : devDefaults);

  return {
    credentials: true,
    origin(origin, callback) {
      // Allow requests without an Origin header (same-origin server calls, curl, tests).
      if (!origin) return callback(null, true);
      if (allowed.has(origin)) return callback(null, true);
      return callback(httpError(403, "Origin not allowed by CORS policy."));
    },
  };
}

export function createApp({
  models = {},
  services = {},
  rateLimits = {},
  corsOrigin = process.env.CORS_ORIGIN,
  loginThrottle,
  requestLogger,
} = {}) {
  const app = express();

  app.set("etag", false);
  app.set("trust proxy", 1);

  app.use(createRequestLogger(requestLogger));
  app.use(helmet());
  app.use(cors(buildCorsOptions(corsOrigin)));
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
  });

  const storageProvider = services.storageProvider || createStorageProviderFromEnv();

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
      analyzeFn: services.analyze,
      extractTextFn: services.extractText,
      authMiddleware,
      analyzeLimiter: limiters.analyzeLimiter,
    })
  );

  app.get("/api/integrations/status", authMiddleware.requireAuth, (req, res) => {
    res.json(getIntegrationStatus(services.integrationEnv || process.env));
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
      analyzeFn: services.analyze,
      extractTextFn: services.extractText,
      analyzeLimiter: limiters.analyzeLimiter,
      integrationEnv: services.integrationEnv,
      fetchFn: services.fetchFn,
      authMiddleware,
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
    "/api/share",
    createPublicShareRouter({
      ShareLinkModel: models.ShareLink,
      ProjectModel: models.Project,
      ProjectVersionModel: models.ProjectVersion,
      AuditLogModel: models.AuditLog,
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
  app.use((err, req, res, next) => {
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
