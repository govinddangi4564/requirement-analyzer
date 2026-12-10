import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { httpError } from "../utils/httpError.js";

export const BCRYPT_COST = 12;
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const ACCESS_COOKIE_NAME = "ra_access_token";
export const REFRESH_COOKIE_NAME = "ra_refresh_token";

export const PasswordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long.")
  .max(128, "Password must be at most 128 characters long.")
  .refine((val) => /[a-zA-Z]/.test(val) && /\d/.test(val), {
    message: "Password must include at least one letter and one number.",
  });

export const RegisterSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(120),
  email: z.string().trim().toLowerCase().email("Valid email is required.").max(200),
  password: PasswordSchema,
  workspaceName: z.string().trim().min(1).max(120).optional(),
});

export const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Valid email is required.").max(200),
  password: z.string().min(1, "Password is required.").max(128),
});

export const CreateWorkspaceUserSchema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(120),
  email: z.string().trim().toLowerCase().email("Valid email is required.").max(200),
  password: PasswordSchema,
  role: z.enum(["admin", "manager", "analyst", "viewer"]),
  assignedProjectIds: z.array(z.string()).optional(),
});

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 16) {
    throw httpError(500, "JWT_SECRET is not configured properly.");
  }
  return secret;
}

export function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function verifyPassword(password, passwordHash) {
  return bcrypt.compare(password, passwordHash);
}

export function hashToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

export function generateOpaqueToken() {
  return crypto.randomBytes(48).toString("base64url");
}

export function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      workspaceId: String(user.workspaceId),
      role: user.role,
    },
    getJwtSecret(),
    { expiresIn: ACCESS_TOKEN_TTL_SECONDS }
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, getJwtSecret());
}

export function shouldUseSecureCookie(req) {
  if (process.env.COOKIE_SECURE === "true") return true;
  if (process.env.COOKIE_SECURE === "false") return false;
  if (process.env.NODE_ENV === "production") return true;
  if (req?.secure) return true;
  const proto = req?.headers?.["x-forwarded-proto"];
  if (typeof proto === "string" && proto.split(",")[0].trim() === "https") return true;
  return false;
}

export function setAuthCookies(res, req, { accessToken, refreshToken }) {
  const secure = shouldUseSecureCookie(req);
  res.cookie(ACCESS_COOKIE_NAME, accessToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/api",
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/api/auth",
    maxAge: REFRESH_TOKEN_TTL_MS,
  });
}

export function clearAuthCookies(res, req) {
  const secure = shouldUseSecureCookie(req);
  res.clearCookie(ACCESS_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/api",
  });
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/api/auth",
  });
}

export function toPublicUser(user, workspace = null) {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
    workspaceId: String(user.workspaceId),
    workspaceName: workspace?.name || undefined,
    assignedProjectIds: Array.isArray(user.assignedProjectIds)
      ? user.assignedProjectIds.map(String)
      : [],
  };
}

export function slugifyWorkspace(name) {
  const base = String(name || "workspace")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  const suffix = crypto.randomBytes(3).toString("hex");
  return `${base || "workspace"}-${suffix}`;
}

/**
 * In-memory per-account/IP login attempt throttle for brute-force mitigation.
 */
export function createLoginThrottle({
  maxAttempts = Number(process.env.LOGIN_MAX_ATTEMPTS) || 5,
  windowMs = 15 * 60 * 1000,
} = {}) {
  const attempts = new Map();

  function makeKey(email, ip) {
    return `${String(email || "").toLowerCase()}::${String(ip || "unknown")}`;
  }

  function prune(entry, now) {
    if (!entry) return null;
    if (now > entry.resetAt) return null;
    return entry;
  }

  return {
    check(email, ip, now = Date.now()) {
      const key = makeKey(email, ip);
      const entry = prune(attempts.get(key), now);
      if (!entry) {
        attempts.delete(key);
        return { blocked: false, remaining: maxAttempts };
      }
      if (entry.count >= maxAttempts) {
        return {
          blocked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
        };
      }
      return { blocked: false, remaining: maxAttempts - entry.count };
    },
    recordFailure(email, ip, now = Date.now()) {
      const key = makeKey(email, ip);
      const current = prune(attempts.get(key), now);
      const next = current
        ? { count: current.count + 1, resetAt: current.resetAt }
        : { count: 1, resetAt: now + windowMs };
      attempts.set(key, next);
      return next;
    },
    clear(email, ip) {
      attempts.delete(makeKey(email, ip));
    },
  };
}
