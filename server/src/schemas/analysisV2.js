import { z } from "zod";

const PRIORITY_ALIASES = new Map([
  ["must", "Must"],
  ["should", "Should"],
  ["could", "Could"],
  ["won't", "Won't"],
  ["wont", "Won't"],
]);

const REQ_PRIORITY_ALIASES = new Map([
  ["must", "Must"],
  ["should", "Should"],
  ["could", "Could"],
]);

const TECH_CATEGORY_ALIASES = new Map([
  ["functional", "functional"],
  ["non-functional", "non_functional"],
  ["non_functional", "non_functional"],
  ["nonfunctional", "non_functional"],
  ["security", "security_compliance"],
  ["security and compliance", "security_compliance"],
  ["security_compliance", "security_compliance"],
  ["security/compliance", "security_compliance"],
  ["integrations", "integrations_apis"],
  ["integrations/apis", "integrations_apis"],
  ["integrations_apis", "integrations_apis"],
  ["data", "data_storage"],
  ["data and storage", "data_storage"],
  ["data_storage", "data_storage"],
  ["infrastructure", "infrastructure_devops"],
  ["infrastructure and devops", "infrastructure_devops"],
  ["infrastructure_devops", "infrastructure_devops"],
  ["devops", "infrastructure_devops"],
  ["accessibility", "accessibility"],
  ["browser", "browser_device_support"],
  ["browser/device support", "browser_device_support"],
  ["browser_device_support", "browser_device_support"],
]);

const CLARIFICATION_CATEGORY_ALIASES = new Map([
  ["scope", "scope"],
  ["budget", "budget"],
  ["timeline", "timeline"],
  ["design", "design"],
  ["integrations", "integrations"],
  ["data", "data"],
  ["security", "security/compliance"],
  ["security/compliance", "security/compliance"],
  ["security_compliance", "security/compliance"],
  ["users", "users/roles"],
  ["users/roles", "users/roles"],
  ["users_roles", "users/roles"],
  ["hosting", "hosting"],
  ["other", "other"],
]);

export const PriorityEnum = z
  .string()
  .transform((v) => PRIORITY_ALIASES.get(v.trim().toLowerCase()) ?? v)
  .pipe(z.enum(["Must", "Should", "Could", "Won't"]));

export const TechPriorityEnum = z
  .string()
  .transform((v) => REQ_PRIORITY_ALIASES.get(v.trim().toLowerCase()) ?? v)
  .pipe(z.enum(["Must", "Should", "Could"]));

export const TechCategoryEnum = z
  .string()
  .transform((v) => TECH_CATEGORY_ALIASES.get(v.trim().toLowerCase()) ?? "functional")
  .pipe(
    z.enum([
      "functional",
      "non_functional",
      "security_compliance",
      "integrations_apis",
      "data_storage",
      "infrastructure_devops",
      "accessibility",
      "browser_device_support",
    ])
  );

export const ClarificationCategoryEnum = z
  .string()
  .transform((v) => CLARIFICATION_CATEGORY_ALIASES.get(v.trim().toLowerCase()) ?? "other")
  .pipe(
    z.enum([
      "scope",
      "budget",
      "timeline",
      "design",
      "integrations",
      "data",
      "security/compliance",
      "users/roles",
      "hosting",
      "other",
    ])
  );

export const RequestedFeatureV2Schema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  priority: PriorityEnum,
  sourceQuote: z.string(),
  relation: z
    .enum(["new", "extension_of_existing", "modification", "duplicate_of_existing"])
    .default("new"),
  relatedExistingFeatureId: z.string().nullable().default(null),
  acceptanceCriteria: z.array(z.string()).default([]),
});

export const ExistingFeatureV2Schema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  status: z.enum(["planned", "in_progress", "delivered"]).default("planned"),
  notes: z.string().default(""),
});

export const SuggestedFeatureV2Schema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  description: z.string().default(""),
  businessValue: z.string().default(""),
  userStories: z.array(z.string()).default([]),
  acceptanceCriteria: z.array(z.string()).default([]),
  complexity: z.enum(["S", "M", "L", "XL"]).default("M"),
  effortDays: z.number().nonnegative().default(2),
  dependencies: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  decision: z.enum(["pending", "accepted", "rejected", "deferred"]).default("pending"),
});

export const ClarificationV2Schema = z.object({
  id: z.string().optional(),
  question: z.string().min(1),
  category: ClarificationCategoryEnum.default("other"),
  whyItMatters: z.string().default(""),
  severity: z.enum(["blocking", "important", "nice_to_have"]).default("important"),
  suggestedDefault: z.string().default(""),
  status: z.enum(["open", "answered", "assumed"]).default("open"),
  answer: z.string().default(""),
});

export const AssetRequestV2Schema = z.object({
  id: z.string().optional(),
  type: z
    .enum([
      "design",
      "logo",
      "brand_guide",
      "wireframe",
      "figma_link",
      "photo",
      "video",
      "document",
      "existing_site",
      "other",
    ])
    .default("other"),
  reason: z.string().min(1),
  necessity: z.enum(["required", "nice_to_have"]).default("required"),
  status: z.enum(["requested", "received", "not_applicable"]).default("requested"),
});

// Stage A: Summary, Objectives, Features, Impact, Clarifications, Assets
export const StageASchema = z.object({
  summary: z.string().min(1),
  objectives: z.object({
    primary: z.object({
      statement: z.string().min(1),
      successMetrics: z.array(z.string()).default([]),
      source: z.enum(["client_stated", "inferred"]).default("inferred"),
    }),
    secondary: z
      .array(
        z.object({
          statement: z.string().min(1),
          source: z.enum(["client_stated", "inferred"]).default("inferred"),
        })
      )
      .max(4)
      .default([]),
  }),
  features: z.object({
    requested: z.array(RequestedFeatureV2Schema).default([]),
    existing: z.array(ExistingFeatureV2Schema).default([]),
    suggested: z.array(SuggestedFeatureV2Schema).default([]),
  }),
  impactOnExisting: z
    .array(
      z.object({
        existingFeatureId: z.string().min(1),
        impact: z.string().min(1),
        risk: z.enum(["low", "medium", "high"]).default("medium"),
      })
    )
    .default([]),
  assetRequests: z.array(AssetRequestV2Schema).default([]),
  clarifications: z.array(ClarificationV2Schema).default([]),
});

// Stage B: Technical Requirements, Stack, Budget Analysis, Risks, Assumptions, Confidence
export const StageBSchema = z.object({
  technicalRequirements: z
    .array(
      z.object({
        category: TechCategoryEnum,
        requirement: z.string().min(1),
        rationale: z.string().default(""),
        priority: TechPriorityEnum.default("Must"),
        source: z.enum(["client_stated", "inferred", "ai_suggested"]).default("inferred"),
      })
    )
    .default([]),
  stack: z
    .array(
      z.object({
        layer: z
          .enum([
            "frontend",
            "backend",
            "database",
            "auth",
            "hosting",
            "ci_cd",
            "monitoring",
            "integrations",
            "other",
          ])
          .default("other"),
        choice: z.string().min(1),
        reason: z.string().default(""),
        alternatives: z.array(z.string()).default([]),
      })
    )
    .default([]),
  budgetAnalysis: z.object({
    stated: z.string().nullable().default(null),
    estimatedRange: z.string().default("To be estimated"),
    feasibility: z.enum(["feasible", "tight", "unrealistic", "unknown"]).default("unknown"),
    notes: z.string().default(""),
  }),
  risks: z
    .array(
      z.object({
        risk: z.string().min(1),
        likelihood: z.enum(["low", "medium", "high"]).default("medium"),
        impact: z.enum(["low", "medium", "high"]).default("medium"),
        mitigation: z.string().default(""),
      })
    )
    .default([]),
  assumptions: z.array(z.string()).default([]),
  confidence: z.object({
    score: z.number().min(0).max(100),
    reasons: z.array(z.string()).default([]),
  }),
});

export const MilestoneTaskSchema = z.object({
  title: z.string().min(1),
  effortPersonDays: z.number().nonnegative().default(1),
});

export const MilestonePhaseSchema = z.object({
  order: z.number().int().positive(),
  name: z.string().min(1),
  description: z.string().default(""),
  durationDays: z.number().nonnegative(),
  dependsOn: z.array(z.number().int().nonnegative()).default([]),
  deliverables: z.array(z.string()).default([]),
  tasks: z.array(MilestoneTaskSchema).default([]),
  ownerRole: z.string().default("Full-stack Engineer"),
  acceptanceCriteria: z.array(z.string()).default([]),
  risks: z.array(z.string()).default([]),
  clientDependencies: z.array(z.string()).default([]),
  startDay: z.number().nonnegative().optional(),
  endDay: z.number().nonnegative().optional(),
});

// Stage C: Milestones & Assumed Team
export const StageCSchema = z.object({
  milestones: z.object({
    phases: z.array(MilestonePhaseSchema).default([]),
    assumedTeam: z
      .array(
        z.object({
          role: z.string().min(1),
          count: z.number().int().positive().default(1),
        })
      )
      .default([]),
    totalDurationDays: z.number().nonnegative().optional(),
    totalEffortPersonDays: z.number().nonnegative().optional(),
    frontendSummary: z.string().optional(),
  }),
});

export const AnalysisV2Schema = StageASchema.merge(StageBSchema).merge(StageCSchema).extend({
  schemaVersion: z.literal(2),
  mode: z.enum(["new_project", "change_request"]),
  validationWarnings: z.array(z.string()).optional(),
});

/**
 * Computes deterministic startDay, endDay, totalDurationDays, totalEffortPersonDays,
 * and frontendSummary from milestone phases in code (never relying on model arithmetic).
 */
export function computeMilestoneSchedule(milestones) {
  const rawPhases = Array.isArray(milestones?.phases) ? milestones.phases : [];
  const sorted = [...rawPhases].sort((a, b) => a.order - b.order);
  const byOrder = new Map(sorted.map((p) => [p.order, { ...p }]));
  const endDays = new Map();

  function resolvePhaseTiming(order, visiting = new Set()) {
    if (endDays.has(order)) return endDays.get(order);
    const phase = byOrder.get(order);
    if (!phase) return 0;
    if (visiting.has(order)) {
      throw new Error(`Milestone dependency cycle detected at phase ${order}`);
    }
    visiting.add(order);

    const deps = (phase.dependsOn || []).filter((d) => d > 0 && byOrder.has(d));
    let startDay = 0;
    for (const depOrder of deps) {
      const depEnd = resolvePhaseTiming(depOrder, visiting);
      if (depEnd > startDay) startDay = depEnd;
    }

    // Sequential default if dependsOn was omitted on phases > 1 when previous phase exists
    if (deps.length === 0 && (phase.dependsOn || []).length === 0 && phase.order > 1) {
      const prev = sorted.find((p) => p.order < phase.order);
      if (prev && phase.dependsOn === undefined) {
        startDay = resolvePhaseTiming(prev.order, visiting);
      }
    }

    visiting.delete(order);
    const endDay = startDay + Number(phase.durationDays || 0);
    phase.startDay = startDay;
    phase.endDay = endDay;
    byOrder.set(order, phase);
    endDays.set(order, endDay);
    return endDay;
  }

  for (const p of sorted) {
    resolvePhaseTiming(p.order);
  }

  const computedPhases = sorted.map((p) => byOrder.get(p.order));
  const totalDurationDays = computedPhases.reduce(
    (max, p) => Math.max(max, Number(p.endDay || 0)),
    0
  );
  const totalEffortPersonDays = computedPhases.reduce((sum, p) => {
    const taskSum = (p.tasks || []).reduce((tSum, t) => tSum + Number(t.effortPersonDays || 0), 0);
    return sum + (taskSum > 0 ? taskSum : Number(p.durationDays || 0));
  }, 0);

  const frontendPhase = computedPhases.find((p) => /frontend/i.test(p.name));
  const frontendSummary = frontendPhase
    ? `Frontend work completed in ${frontendPhase.durationDays} days`
    : null;

  return {
    phases: computedPhases,
    assumedTeam: Array.isArray(milestones?.assumedTeam) ? milestones.assumedTeam : [],
    totalDurationDays,
    totalEffortPersonDays,
    frontendSummary,
  };
}

/**
 * Assigns deterministic IDs and computes schedule totals on merged v2 results.
 */
export function finalizeAnalysisV2({ stageA, stageB, stageC, mode, warnings = [] }) {
  const requested = (stageA.features.requested || []).map((f, idx) => ({
    ...f,
    id: `F-${String(idx + 1).padStart(3, "0")}`,
  }));
  const suggested = (stageA.features.suggested || []).map((f, idx) => ({
    ...f,
    id: `S-${String(idx + 1).padStart(3, "0")}`,
    decision: f.decision || "pending",
  }));
  const clarifications = (stageA.clarifications || []).map((c, idx) => ({
    ...c,
    id: `C-${String(idx + 1).padStart(3, "0")}`,
    status: c.status || "open",
    answer: c.answer || "",
  }));
  const assetRequests = (stageA.assetRequests || []).map((a, idx) => ({
    ...a,
    id: `A-${String(idx + 1).padStart(3, "0")}`,
    status: a.status || "requested",
  }));

  const milestones = computeMilestoneSchedule(stageC.milestones);

  return {
    schemaVersion: 2,
    mode,
    summary: stageA.summary,
    objectives: stageA.objectives,
    features: {
      requested,
      existing: stageA.features.existing || [],
      suggested,
    },
    impactOnExisting: stageA.impactOnExisting || [],
    technicalRequirements: stageB.technicalRequirements || [],
    stack: stageB.stack || [],
    milestones,
    assetRequests,
    budgetAnalysis: stageB.budgetAnalysis,
    risks: stageB.risks || [],
    assumptions: stageB.assumptions || [],
    clarifications,
    confidence: stageB.confidence,
    ...(warnings.length > 0 ? { validationWarnings: warnings } : {}),
  };
}

/**
 * Maps a legacy v1 analysis result into a v2-compatible view structure without mutating stored data.
 */
export function normalizeLegacyResult(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  if (raw.schemaVersion === 2 && raw.objectives && !Array.isArray(raw.objectives)) {
    return raw;
  }

  const objectivesList = Array.isArray(raw.objectives) ? raw.objectives : [];
  const primaryStatement = String(objectivesList[0] || "Deliver client project requirements.");
  const secondary = objectivesList.slice(1, 5).map((statement) => ({
    statement: String(statement),
    source: "client_stated",
  }));

  const requested = Array.isArray(raw.features)
    ? raw.features.map((f, idx) => ({
        id: `F-${String(idx + 1).padStart(3, "0")}`,
        name: String(f?.name || `Feature ${idx + 1}`),
        description: "",
        priority: PRIORITY_ALIASES.get(String(f?.priority || "").toLowerCase()) || "Must",
        sourceQuote: String(f?.sourceQuote || ""),
        relation: "new",
        relatedExistingFeatureId: null,
        acceptanceCriteria: [],
      }))
    : [];

  const technicalRequirements = Array.isArray(raw.technicalRequirements)
    ? raw.technicalRequirements.map((req) => ({
        category: "functional",
        requirement: String(req),
        rationale: "Imported from legacy brief",
        priority: "Must",
        source: "client_stated",
      }))
    : [];

  const stack = Array.isArray(raw.stackSuggestions)
    ? raw.stackSuggestions.map((choice) => ({
        layer: "other",
        choice: String(choice),
        reason: "Imported from legacy brief",
        alternatives: [],
      }))
    : [];

  const legacyMilestones = Array.isArray(raw.milestones)
    ? raw.milestones.map((m, idx) => ({
        order: idx + 1,
        name: String(m),
        description: String(m),
        durationDays: 0,
        dependsOn: idx === 0 ? [0] : [idx],
        deliverables: [],
        tasks: [],
        ownerRole: "Team",
        acceptanceCriteria: [],
        risks: [],
        clientDependencies: [],
      }))
    : [];

  const clarifications = Array.isArray(raw.clarificationQuestions)
    ? raw.clarificationQuestions.map((q, idx) => ({
        id: `C-${String(idx + 1).padStart(3, "0")}`,
        question: String(q),
        category: /budget/i.test(String(q)) ? "budget" : "scope",
        whyItMatters: "Imported from legacy brief",
        severity: /\[BLOCKING\]/i.test(String(q)) ? "blocking" : "important",
        suggestedDefault: "",
        status: "open",
        answer: "",
      }))
    : [];

  return {
    schemaVersion: 1,
    legacyNormalized: true,
    mode: "new_project",
    summary: primaryStatement,
    objectives: {
      primary: {
        statement: primaryStatement,
        successMetrics: [],
        source: "client_stated",
      },
      secondary,
    },
    features: {
      requested,
      existing: [],
      suggested: [],
    },
    impactOnExisting: [],
    technicalRequirements,
    stack,
    milestones: computeMilestoneSchedule({ phases: legacyMilestones, assumedTeam: [] }),
    assetRequests: [],
    budgetAnalysis: {
      stated: null,
      estimatedRange: "Not estimated in legacy v1 brief",
      feasibility: "unknown",
      notes: "",
    },
    risks: [],
    assumptions: [],
    clarifications,
    confidence: {
      score: 70,
      reasons: ["Normalized from legacy schema v1 brief."],
    },
  };
}
