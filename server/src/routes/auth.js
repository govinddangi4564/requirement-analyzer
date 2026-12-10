import crypto from "node:crypto";
import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { RefreshToken } from "../models/RefreshToken.js";
import { AuditLog } from "../models/AuditLog.js";
import {
  CreateWorkspaceUserSchema,
  LoginSchema,
  REFRESH_COOKIE_NAME,
  REFRESH_TOKEN_TTL_MS,
  RegisterSchema,
  clearAuthCookies,
  createLoginThrottle,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  setAuthCookies,
  signAccessToken,
  slugifyWorkspace,
  toPublicUser,
  verifyPassword,
} from "../services/auth.js";
import { recordAudit } from "../services/audit.js";
import { getQuotaStatus } from "../services/quota.js";
import { validateBody } from "../utils/validate.js";
import { httpError } from "../utils/httpError.js";

const UpdateUserSchema = z.object({
  role: z.enum(["admin", "manager", "analyst", "viewer"]).optional(),
  isActive: z.boolean().optional(),
  assignedProjectIds: z.array(z.string()).optional(),
});

export function createAuthRouter({
  UserModel = User,
  WorkspaceModel = Workspace,
  RefreshTokenModel = RefreshToken,
  AuditLogModel = AuditLog,
  authMiddleware,
  authLimiter = (req, res, next) => next(),
  loginThrottle = createLoginThrottle(),
} = {}) {
  const router = Router();

  async function issueSession({ user, workspace, req, res, familyId = null }) {
    const accessToken = signAccessToken(user);
    const refreshToken = generateOpaqueToken();
    const tokenHash = hashToken(refreshToken);

    await RefreshTokenModel.create({
      userId: user._id,
      workspaceId: user.workspaceId,
      tokenHash,
      familyId: familyId || crypto.randomUUID(),
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      revokedAt: null,
      createdByIp: String(req.ip || "").slice(0, 100),
      userAgent: String(req.headers?.["user-agent"] || "").slice(0, 500),
    });

    setAuthCookies(res, req, { accessToken, refreshToken });
    return toPublicUser(user, workspace);
  }

  router.post("/register", authLimiter, validateBody(RegisterSchema), async (req, res, next) => {
    try {
      const { name, email, password, workspaceName } = req.body;
      const existing = await UserModel.findOne({ email }).lean();
      if (existing) {
        return next(httpError(409, "An account with this email already exists."));
      }

      const finalWorkspaceName = workspaceName || `${name}'s Workspace`;
      const workspace = await WorkspaceModel.create({
        name: finalWorkspaceName,
        slug: slugifyWorkspace(finalWorkspaceName),
      });

      const passwordHash = await hashPassword(password);
      const user = await UserModel.create({
        name,
        email,
        passwordHash,
        role: "admin",
        workspaceId: workspace._id,
        lastLoginAt: new Date(),
      });

      await WorkspaceModel.updateOne(
        { _id: workspace._id },
        { $set: { ownerId: user._id } }
      );

      const publicUser = await issueSession({ user, workspace, req, res });
      await recordAudit({
        AuditLogModel,
        workspaceId: workspace._id,
        userId: user._id,
        action: "auth.register",
        resourceType: "user",
        resourceId: user._id,
        req,
        metadata: { email: user.email, role: user.role },
      });

      return res.status(201).json({ user: publicUser });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/login", authLimiter, validateBody(LoginSchema), async (req, res, next) => {
    try {
      const { email, password } = req.body;
      const ip = req.ip || "unknown";
      const throttleStatus = loginThrottle.check(email, ip);

      if (throttleStatus.blocked) {
        res.setHeader("Retry-After", String(throttleStatus.retryAfterSeconds));
        return next(
          httpError(
            429,
            `Too many failed login attempts. Try again in ${throttleStatus.retryAfterSeconds} seconds.`
          )
        );
      }

      const user = await UserModel.findOne({ email }).lean();
      const valid = user && user.isActive !== false ? await verifyPassword(password, user.passwordHash) : false;

      if (!valid) {
        loginThrottle.recordFailure(email, ip);
        await recordAudit({
          AuditLogModel,
          workspaceId: user?.workspaceId || null,
          userId: user?._id || null,
          action: "auth.login_failed",
          resourceType: "user",
          resourceId: user?._id || "",
          req,
          metadata: { email },
        });
        return next(httpError(401, "Invalid email or password."));
      }

      loginThrottle.clear(email, ip);
      await UserModel.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
      const workspace = await WorkspaceModel.findById(user.workspaceId).lean();
      const publicUser = await issueSession({ user, workspace, req, res });

      await recordAudit({
        AuditLogModel,
        workspaceId: user.workspaceId,
        userId: user._id,
        action: "auth.login",
        resourceType: "user",
        resourceId: user._id,
        req,
      });

      return res.json({ user: publicUser });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/refresh", authLimiter, async (req, res, next) => {
    try {
      const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
      if (!rawToken) {
        clearAuthCookies(res, req);
        return next(httpError(401, "Refresh token missing."));
      }

      const tokenHash = hashToken(rawToken);
      const tokenDoc = await RefreshTokenModel.findOne({ tokenHash }).lean();

      if (!tokenDoc) {
        clearAuthCookies(res, req);
        return next(httpError(401, "Invalid refresh token."));
      }

      if (tokenDoc.revokedAt) {
        // Reuse detected: revoke every token in this rotation family.
        await RefreshTokenModel.updateMany(
          { familyId: tokenDoc.familyId, revokedAt: null },
          { $set: { revokedAt: new Date() } }
        );
        clearAuthCookies(res, req);
        await recordAudit({
          AuditLogModel,
          workspaceId: tokenDoc.workspaceId,
          userId: tokenDoc.userId,
          action: "auth.refresh_reuse_detected",
          resourceType: "refresh_token",
          resourceId: tokenDoc._id,
          req,
          metadata: { familyId: tokenDoc.familyId },
        });
        return next(httpError(401, "Session invalidated due to token reuse. Please log in again."));
      }

      if (new Date(tokenDoc.expiresAt).getTime() <= Date.now()) {
        clearAuthCookies(res, req);
        return next(httpError(401, "Refresh token expired."));
      }

      const user = await UserModel.findById(tokenDoc.userId).lean();
      if (!user || user.isActive === false) {
        clearAuthCookies(res, req);
        return next(httpError(401, "Account not found or inactive."));
      }

      const newRefreshToken = generateOpaqueToken();
      const newHash = hashToken(newRefreshToken);
      const accessToken = signAccessToken(user);

      await RefreshTokenModel.updateOne(
        { _id: tokenDoc._id },
        { $set: { revokedAt: new Date(), replacedByTokenHash: newHash } }
      );

      await RefreshTokenModel.create({
        userId: user._id,
        workspaceId: user.workspaceId,
        tokenHash: newHash,
        familyId: tokenDoc.familyId,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
        revokedAt: null,
        createdByIp: String(req.ip || "").slice(0, 100),
        userAgent: String(req.headers?.["user-agent"] || "").slice(0, 500),
      });

      const workspace = await WorkspaceModel.findById(user.workspaceId).lean();
      setAuthCookies(res, req, { accessToken, refreshToken: newRefreshToken });

      await recordAudit({
        AuditLogModel,
        workspaceId: user.workspaceId,
        userId: user._id,
        action: "auth.refresh",
        resourceType: "user",
        resourceId: user._id,
        req,
      });

      return res.json({ user: toPublicUser(user, workspace) });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const rawToken = req.cookies?.[REFRESH_COOKIE_NAME];
      if (rawToken) {
        const tokenHash = hashToken(rawToken);
        const tokenDoc = await RefreshTokenModel.findOne({ tokenHash }).lean();
        if (tokenDoc && !tokenDoc.revokedAt) {
          await RefreshTokenModel.updateOne(
            { _id: tokenDoc._id },
            { $set: { revokedAt: new Date() } }
          );
          await recordAudit({
            AuditLogModel,
            workspaceId: tokenDoc.workspaceId,
            userId: tokenDoc.userId,
            action: "auth.logout",
            resourceType: "user",
            resourceId: tokenDoc.userId,
            req,
          });
        }
      }
      clearAuthCookies(res, req);
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  if (authMiddleware) {
    const { requireAuth, requireRole, scopeToWorkspace } = authMiddleware;

    router.get("/me", requireAuth, (req, res) => {
      return res.json({ user: req.auth.user });
    });

    router.get("/usage", requireAuth, async (req, res, next) => {
      try {
        const usage = await getQuotaStatus({
          UserModel,
          WorkspaceModel,
          AuditLogModel,
          userId: req.auth.userId,
          workspaceId: req.auth.workspaceId,
        });
        return res.json(usage);
      } catch (error) {
        return next(error);
      }
    });

    router.get(
      "/users",
      requireAuth,
      requireRole("admin", "manager"),
      scopeToWorkspace,
      async (req, res, next) => {
        try {
          const users = await UserModel.find({ workspaceId: req.workspaceId })
            .sort({ createdAt: 1 })
            .lean();
          return res.json(users.map((u) => toPublicUser(u)));
        } catch (error) {
          return next(error);
        }
      }
    );

    router.post(
      "/users",
      requireAuth,
      requireRole("admin"),
      scopeToWorkspace,
      validateBody(CreateWorkspaceUserSchema),
      async (req, res, next) => {
        try {
          const { name, email, password, role, assignedProjectIds } = req.body;
          const existing = await UserModel.findOne({ email }).lean();
          if (existing) {
            return next(httpError(409, "An account with this email already exists."));
          }

          const passwordHash = await hashPassword(password);
          const user = await UserModel.create({
            name,
            email,
            passwordHash,
            role,
            workspaceId: req.workspaceId,
            assignedProjectIds: Array.isArray(assignedProjectIds) ? assignedProjectIds : [],
          });

          await recordAudit({
            AuditLogModel,
            workspaceId: req.workspaceId,
            userId: req.auth.userId,
            action: "auth.user_created",
            resourceType: "user",
            resourceId: user._id,
            req,
            metadata: { email: user.email, role: user.role },
          });

          return res.status(201).json({ user: toPublicUser(user) });
        } catch (error) {
          return next(error);
        }
      }
    );

    router.patch(
      "/users/:id",
      requireAuth,
      requireRole("admin"),
      scopeToWorkspace,
      validateBody(UpdateUserSchema),
      async (req, res, next) => {
        try {
          if (!mongoose.isValidObjectId(req.params.id)) {
            return next(httpError(404, "User not found."));
          }
          const target = await UserModel.findOne({
            _id: req.params.id,
            workspaceId: req.workspaceId,
          }).lean();
          if (!target) {
            return next(httpError(404, "User not found."));
          }

          const updates = {};
          if (req.body.role !== undefined) updates.role = req.body.role;
          if (req.body.isActive !== undefined) updates.isActive = req.body.isActive;
          if (req.body.assignedProjectIds !== undefined) {
            updates.assignedProjectIds = req.body.assignedProjectIds;
          }

          await UserModel.updateOne({ _id: target._id }, { $set: updates });
          const updated = await UserModel.findById(target._id).lean();

          await recordAudit({
            AuditLogModel,
            workspaceId: req.workspaceId,
            userId: req.auth.userId,
            action: "auth.user_updated",
            resourceType: "user",
            resourceId: target._id,
            req,
            metadata: updates,
          });

          return res.json({ user: toPublicUser(updated) });
        } catch (error) {
          return next(error);
        }
      }
    );
  }

  return router;
}
