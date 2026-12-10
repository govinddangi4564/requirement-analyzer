import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { ACCESS_COOKIE_NAME, toPublicUser, verifyAccessToken } from "../services/auth.js";
import { httpError } from "../utils/httpError.js";

function extractBearer(req) {
  const authHeader = req.headers?.authorization;
  if (typeof authHeader !== "string") return "";
  const [scheme, token] = authHeader.split(" ");
  if (scheme?.toLowerCase() === "bearer" && token) return token.trim();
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

export function createAuthMiddleware({ UserModel = User, WorkspaceModel = Workspace } = {}) {
  async function requireAuth(req, res, next) {
    try {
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
