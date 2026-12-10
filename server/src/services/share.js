import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { normalizeLegacyResult } from "../schemas/analysisV2.js";

export function generateShareToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashShareToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken)).digest("hex");
}

export async function hashSharePassword(password) {
  return bcrypt.hash(String(password), 10);
}

export async function verifySharePassword(password, hash) {
  return bcrypt.compare(String(password), String(hash));
}

/**
 * Strips internal-only fields (comments, sourceText, internal notes, risks/budget unless opted in)
 * so public share links never leak confidential team data.
 */
export function buildClientSharePayload({ project, version, shareLink }) {
  const normalized = normalizeLegacyResult(version?.result);
  if (!normalized) {
    return null;
  }

  const includeRisks = Boolean(shareLink?.includeRisks);
  const includeBudget = Boolean(shareLink?.includeBudget);
  const includeInternal = Boolean(shareLink?.includeInternal);

  const sanitizedExisting = (normalized.features?.existing || []).map((ef) => ({
    id: ef.id,
    name: ef.name,
    status: ef.status,
    ...(includeInternal ? { notes: ef.notes || "" } : {}),
  }));

  const sanitizedMilestones = {
    phases: (normalized.milestones?.phases || []).map((p) => ({
      order: p.order,
      name: p.name,
      description: p.description,
      durationDays: p.durationDays,
      startDay: p.startDay,
      endDay: p.endDay,
      dependsOn: p.dependsOn || [],
      deliverables: p.deliverables || [],
      tasks: p.tasks || [],
      ownerRole: p.ownerRole,
      acceptanceCriteria: p.acceptanceCriteria || [],
      ...(includeRisks ? { risks: p.risks || [] } : {}),
      clientDependencies: p.clientDependencies || [],
    })),
    assumedTeam: normalized.milestones?.assumedTeam || [],
    totalDurationDays: normalized.milestones?.totalDurationDays ?? 0,
    totalEffortPersonDays: normalized.milestones?.totalEffortPersonDays ?? 0,
    frontendSummary: normalized.milestones?.frontendSummary ?? null,
  };

  const sanitizedResult = {
    schemaVersion: normalized.schemaVersion,
    legacyNormalized: normalized.legacyNormalized,
    mode: normalized.mode,
    summary: normalized.summary,
    objectives: normalized.objectives,
    features: {
      requested: normalized.features?.requested || [],
      existing: sanitizedExisting,
      suggested: includeInternal ? normalized.features?.suggested || [] : [],
    },
    impactOnExisting: normalized.impactOnExisting || [],
    technicalRequirements: normalized.technicalRequirements || [],
    stack: normalized.stack || [],
    milestones: sanitizedMilestones,
    assetRequests: normalized.assetRequests || [],
    clarifications: (normalized.clarifications || []).map((c) => ({
      id: c.id,
      question: c.question,
      category: c.category,
      whyItMatters: c.whyItMatters,
      severity: c.severity,
      suggestedDefault: c.suggestedDefault,
      status: c.status || "open",
      answer: c.answer || "",
    })),
    ...(includeBudget
      ? { budgetAnalysis: normalized.budgetAnalysis }
      : {
          budgetAnalysis: {
            stated: null,
            estimatedRange: "Shared privately with team",
            feasibility: "unknown",
            notes: "",
          },
        }),
    ...(includeRisks ? { risks: normalized.risks || [] } : { risks: [] }),
    ...(includeInternal
      ? {
          assumptions: normalized.assumptions || [],
          confidence: normalized.confidence,
        }
      : {
          assumptions: [],
          confidence: { score: 0, reasons: [] },
        }),
  };

  return {
    project: {
      name: project.name,
      clientName: project.clientName || "",
      status: project.status,
      targetDeadline: project.targetDeadline || null,
      ...(includeBudget ? { budget: project.budget } : {}),
    },
    version: {
      id: String(version._id),
      versionNumber: version.versionNumber,
      mode: version.mode,
      createdAt: version.createdAt,
    },
    permissions: {
      allowClarificationAnswers: shareLink.allowClarificationAnswers !== false,
      allowApproval: shareLink.allowApproval !== false,
      includeRisks,
      includeBudget,
      includeInternal,
    },
    result: sanitizedResult,
  };
}
