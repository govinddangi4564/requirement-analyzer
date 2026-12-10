import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { ApiKey } from "../models/ApiKey.js";
import { isFeatureEnabled } from "../config/featureFlags.js";
import { hashApiKey } from "../services/notifications.js";
import { ACCESS_COOKIE_NAME, toPublicUser, verifyAccessToken } from "../services/auth.js";
import { httpError } from "../utils/httpError.js";

function extractBearer(req) {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== "string") return "";
  const [scheme, token] = authHeader.split(" ");
  if (scheme?.toLowerCase() === "bearer" && token) return token.trim();
  return "";
}

function extractApiKey(req) {
  const explicit = req.headers?.["x-api-key"];
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim();
  const bearer = extractBearer(req);
  if (bearer && bearer.startsWith("ra_live_")) return bearer;
  return "";
}

/**
 * Checks whether the authenticated user has access to a given project within their workspace.
 */
export function hasProjectAccess(auth, project) {
  if (!auth || !project) return false;
  if (String(project.workspaceId) !== String(auth.workspaceId)) return false;

  if (auth.role === "admin" || auth.role === "manager" || auth.role === "viewer") {
    return true;
  }

  // Analyst: allowed on projects created by them or explicitly assigned to them.
  const userId = String(auth.userId);
  if (project.createdBy && String(project.createdBy) === userId) return true;
  if (
    Array.isArray(project.assignedUserIds) &&
    project.assignedUserIds.some((id) => String(id) === userId)
  ) {
    return true;
  }
  if (
    Array.isArray(auth.assignedProjectIds) &&
    auth.assignedProjectIds.some((id) => String(id) === String(project._id))
  ) {
    return true;
  }
  return false;
}

export function createAuthMiddleware({
  UserModel = User,
  WorkspaceModel = Workspace,
  ApiKeyModel = ApiKey,
  featureFlags,
} = {}) {
  async function requireAuth(req, res, next) {
    try {
      const apiKeyRaw = extractApiKey(req);
      if (apiKeyRaw) {
        if (!isFeatureEnabled("FEATURE_NOTIFICATIONS", featureFlags)) {
          return next(httpError(401, "API key authentication is not enabled."));
        }
        const keyDoc = await ApiKeyModel.findOne({ keyHash: hashApiKey(apiKeyRaw) }).lean();
        if (!keyDoc || keyDoc.revokedAt) {
          return next(httpError(401, "Invalid or revoked API key."));
        }
        if (keyDoc.expiresAt && new Date(keyDoc.expiresAt).getTime() <= Date.now()) {
          return next(httpError(401, "API key has expired."));
        }

        const isWriteMethod = !["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase());
        const scopes = Array.isArray(keyDoc.scopes) ? keyDoc.scopes : [];
        if (isWriteMethod && !scopes.includes("write")) {
          return next(httpError(403, "API key lacks write scope."));
        }
        if (!isWriteMethod && !scopes.includes("read") && !scopes.includes("write")) {
          return next(httpError(403, "API key lacks read scope."));
        }

        const workspace = await WorkspaceModel.findById(keyDoc.workspaceId).lean();
        if (!workspace) {
          return next(httpError(401, "Workspace not found."));
        }

        await ApiKeyModel.updateOne(
          { _id: keyDoc._id },
          { $set: { lastUsedAt: new Date() } }
        );

        req.auth = {
          userId: String(keyDoc.createdBy),
          workspaceId: String(keyDoc.workspaceId),
          workspaceName: workspace.name,
          role: keyDoc.role || "analyst",
          email: "",
          name: `API Key (${keyDoc.name})`,
          assignedProjectIds: [],
          isApiKey: true,
          apiKeyId: String(keyDoc._id),
          apiKeyScopes: scopes,
          user: {
            id: String(keyDoc.createdBy),
            name: `API Key (${keyDoc.name})`,
            email: "",
            role: keyDoc.role || "analyst",
            workspaceId: String(keyDoc.workspaceId),
            workspaceName: workspace.name,
          },
        };
        return next();
      }

      const token = req.cookies?.[ACCESS_COOKIE_NAME] || extractBearer(req);
      if (!token) {
        return next(httpError(401, "Authentication required."));
      }

      let payload;
      try {
        payload = verifyAccessToken(token);
      } catch {
        return next(httpError(401, "Session expired or invalid."));
      }

      if (!payload?.sub) {
        return next(httpError(401, "Invalid authentication token."));
      }

      const user = await UserModel.findById(payload.sub).lean();
      if (!user || user.isActive === false) {
        return next(httpError(401, "Account not found or inactive."));
      }

      const workspace = await WorkspaceModel.findById(user.workspaceId).lean();
      if (!workspace) {
        return next(httpError(401, "Workspace not found."));
      }

      req.auth = {
        userId: String(user._id),
        workspaceId: String(user.workspaceId),
        workspaceName: workspace.name,
        role: user.role,
        email: user.email,
        name: user.name,
        assignedProjectIds: Array.isArray(user.assignedProjectIds)
          ? user.assignedProjectIds.map(String)
          : [],
        user: toPublicUser(user, workspace),
      };
      return next();
    } catch (error) {
      return next(error);
    }
  }

  function requireRole(...allowedRoles) {
    return (req, res, next) => {
      if (!req.auth) {
        return next(httpError(401, "Authentication required."));
      }
      if (!allowedRoles.includes(req.auth.role)) {
        return next(httpError(403, "You do not have permission to perform this action."));
      }
      return next();
    };
  }

  function scopeToWorkspace(req, res, next) {
    if (!req.auth?.workspaceId) {
      return next(httpError(401, "Authentication required."));
    }
    const requestedWorkspace =
      req.headers?.["x-workspace-id"] || req.query?.workspaceId || req.body?.workspaceId;
    if (requestedWorkspace && String(requestedWorkspace) !== String(req.auth.workspaceId)) {
      return next(httpError(403, "Cross-workspace access is forbidden."));
    }
    req.workspaceId = req.auth.workspaceId;
    return next();
  }

  return { requireAuth, requireRole, scopeToWorkspace };
}
