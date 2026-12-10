import { AuditLog } from "../models/AuditLog.js";

/**
 * Persists an audit trail entry for security and workspace activity events.
 */
export async function recordAudit({
  AuditLogModel = AuditLog,
  workspaceId = null,
  userId = null,
  projectId = null,
  action,
  resourceType = "",
  resourceId = "",
  req = null,
  metadata = {},
} = {}) {
  if (!action) return null;
  try {
    const ip = req ? String(req.ip || req.headers?.["x-forwarded-for"] || "").slice(0, 100) : "";
    const userAgent = req ? String(req.headers?.["user-agent"] || "").slice(0, 500) : "";

    return await AuditLogModel.create({
      workspaceId,
      userId,
      projectId,
      action,
      resourceType,
      resourceId: resourceId ? String(resourceId) : "",
      ip,
      userAgent,
      metadata,
    });
  } catch (err) {
    console.error("Audit log error:", err?.message || err);
    return null;
  }
}
