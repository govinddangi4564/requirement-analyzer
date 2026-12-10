export function normalizeResultForDisplay(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  if (raw.schemaVersion === 2 && raw.objectives && !Array.isArray(raw.objectives)) {
    const phases = Array.isArray(raw.milestones?.phases) ? raw.milestones.phases : [];
    const totalDurationDays =
      typeof raw.milestones?.totalDurationDays === "number"
        ? raw.milestones.totalDurationDays
        : phases.reduce((max, p) => Math.max(max, Number(p.endDay || p.durationDays || 0)), 0);
    const totalEffortPersonDays =
      typeof raw.milestones?.totalEffortPersonDays === "number"
        ? raw.milestones.totalEffortPersonDays
        : phases.reduce((sum, p) => sum + Number(p.durationDays || 0), 0);
    const frontendPhase = phases.find((p) => /frontend/i.test(String(p.name || "")));

    return {
      schemaVersion: 2,
      legacyNormalized: false,
      mode: raw.mode || "new_project",
      summary: raw.summary || "",
      objectives: {
        primary: {
          statement: raw.objectives?.primary?.statement || "",
          successMetrics: Array.isArray(raw.objectives?.primary?.successMetrics)
            ? raw.objectives.primary.successMetrics
            : [],
          source: raw.objectives?.primary?.source || "inferred",
        },
        secondary: Array.isArray(raw.objectives?.secondary) ? raw.objectives.secondary : [],
      },
      features: {
        requested: Array.isArray(raw.features?.requested) ? raw.features.requested : [],
        existing: Array.isArray(raw.features?.existing) ? raw.features.existing : [],
        suggested: Array.isArray(raw.features?.suggested) ? raw.features.suggested : [],
      },
      impactOnExisting: Array.isArray(raw.impactOnExisting) ? raw.impactOnExisting : [],
      technicalRequirements: Array.isArray(raw.technicalRequirements)
        ? raw.technicalRequirements
        : [],
      stack: Array.isArray(raw.stack) ? raw.stack : [],
      milestones: {
        phases,
        assumedTeam: Array.isArray(raw.milestones?.assumedTeam) ? raw.milestones.assumedTeam : [],
        totalDurationDays,
        totalEffortPersonDays,
        frontendSummary:
          raw.milestones?.frontendSummary ||
          (frontendPhase ? `Frontend work completed in ${frontendPhase.durationDays} days` : null),
      },
      assetRequests: Array.isArray(raw.assetRequests) ? raw.assetRequests : [],
      budgetAnalysis: raw.budgetAnalysis || {
        stated: null,
        estimatedRange: "Not estimated",
        feasibility: "unknown",
        notes: "",
      },
      risks: Array.isArray(raw.risks) ? raw.risks : [],
      assumptions: Array.isArray(raw.assumptions) ? raw.assumptions : [],
      clarifications: Array.isArray(raw.clarifications) ? raw.clarifications : [],
      confidence: raw.confidence || { score: 0, reasons: [] },
      validationWarnings: Array.isArray(raw.validationWarnings) ? raw.validationWarnings : [],
    };
  }

  // Legacy v1 normalization
  const objectivesList = Array.isArray(raw.objectives) ? raw.objectives : [];
  const requested = Array.isArray(raw.features)
    ? raw.features.map((f, idx) => ({
        id: `F-${String(idx + 1).padStart(3, "0")}`,
        name: String(f?.name || `Feature ${idx + 1}`),
        description: "",
        priority: String(f?.priority || "Must"),
        sourceQuote: String(f?.sourceQuote || ""),
        relation: "new",
        relatedExistingFeatureId: null,
        acceptanceCriteria: [],
      }))
    : [];

  const phases = Array.isArray(raw.milestones)
    ? raw.milestones.map((m, idx) => ({
        order: idx + 1,
        name: String(m),
        description: String(m),
        durationDays: 0,
        startDay: 0,
        endDay: 0,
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
        whyItMatters: "Captured from legacy brief",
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
    summary: objectivesList[0] ? String(objectivesList[0]) : "Legacy project brief.",
    objectives: {
      primary: {
        statement: objectivesList[0] ? String(objectivesList[0]) : "Deliver project goals.",
        successMetrics: [],
        source: "client_stated",
      },
      secondary: objectivesList.slice(1).map((s) => ({
        statement: String(s),
        source: "client_stated",
      })),
    },
    features: { requested, existing: [], suggested: [] },
    impactOnExisting: [],
    technicalRequirements: Array.isArray(raw.technicalRequirements)
      ? raw.technicalRequirements.map((req) => ({
          category: "functional",
          requirement: String(req),
          rationale: "Imported from legacy brief",
          priority: "Must",
          source: "client_stated",
        }))
      : [],
    stack: Array.isArray(raw.stackSuggestions)
      ? raw.stackSuggestions.map((choice) => ({
          layer: "other",
          choice: String(choice),
          reason: "Imported from legacy brief",
          alternatives: [],
        }))
      : [],
    milestones: {
      phases,
      assumedTeam: [],
      totalDurationDays: 0,
      totalEffortPersonDays: 0,
      frontendSummary: null,
    },
    assetRequests: [],
    budgetAnalysis: {
      stated: null,
      estimatedRange: "Not estimated in legacy brief",
      feasibility: "unknown",
      notes: "",
    },
    risks: [],
    assumptions: [],
    clarifications,
    confidence: {
      score: 70,
      reasons: ["Converted from legacy v1 brief."],
    },
    validationWarnings: [],
  };
}
