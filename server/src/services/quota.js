import { AuditLog } from "../models/AuditLog.js";
import { User } from "../models/User.js";
import { Workspace } from "../models/Workspace.js";
import { httpError } from "../utils/httpError.js";

export const ANALYSIS_AUDIT_ACTIONS = [
  "analysis.create",
  "version.create",
  "version.reanalyse",
  "backlog.generate",
  "document.generate",
  "design.generate",
  "quality.analyze",
  "assistant.ask",
  "multisource.audio",
  "multisource.image",
];

export function getStartOfUtcDay(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export function getNextUtcReset(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
}

export async function getQuotaStatus({
  UserModel = User,
  WorkspaceModel = Workspace,
  AuditLogModel = AuditLog,
  userId,
  workspaceId,
  env = process.env,
  now = new Date(),
}) {
  const startOfDay = getStartOfUtcDay(now);
  const [userDoc, workspaceDoc, userUsed, workspaceUsed] = await Promise.all([
    UserModel.findById(userId).lean(),
    WorkspaceModel.findById(workspaceId).lean(),
    AuditLogModel.countDocuments({
      userId,
      action: { $in: ANALYSIS_AUDIT_ACTIONS },
      createdAt: { $gte: startOfDay },
    }),
    AuditLogModel.countDocuments({
      workspaceId,
      action: { $in: ANALYSIS_AUDIT_ACTIONS },
      createdAt: { $gte: startOfDay },
    }),
  ]);

  const userLimit =
    Number(userDoc?.dailyAnalysisQuota) || Number(env.DEFAULT_USER_DAILY_QUOTA) || 30;
  const workspaceLimit =
    Number(workspaceDoc?.dailyAnalysisQuota) || Number(env.DEFAULT_WORKSPACE_DAILY_QUOTA) || 100;

  return {
    userUsed,
    userLimit,
    workspaceUsed,
    workspaceLimit,
    resetsAt: getNextUtcReset(now).toISOString(),
  };
}

export async function enforceAnalysisQuota(params) {
  const status = await getQuotaStatus(params);
  if (status.userUsed >= status.userLimit) {
    throw httpError(
      429,
      `Daily user analysis quota reached (${status.userUsed}/${status.userLimit} used today). Quota resets at ${status.resetsAt}.`
    );
  }
  if (status.workspaceUsed >= status.workspaceLimit) {
    throw httpError(
      429,
      `Daily workspace analysis quota reached (${status.workspaceUsed}/${status.workspaceLimit} used today). Contact a workspace admin or retry after ${status.resetsAt}.`
    );
  }
  return status;
}
