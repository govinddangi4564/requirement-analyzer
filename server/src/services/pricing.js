import { normalizeLegacyResult } from "../schemas/analysisV2.js";

const CURRENCY_LOCALES = {
  INR: "en-IN",
  USD: "en-US",
  EUR: "de-DE",
  GBP: "en-GB",
};

// Conservative static reference rates relative to INR for cross-currency budget comparison notes.
const FX_TO_INR = {
  INR: 1,
  USD: 84,
  EUR: 91,
  GBP: 106,
};

export function toMinorUnits(majorAmount) {
  const num = Number(majorAmount || 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function fromMinorUnits(minorAmount) {
  return Math.round(Number(minorAmount || 0)) / 100;
}

export function percentOfMinor(minorAmount, percent) {
  const base = Math.round(Number(minorAmount || 0));
  const pct = Number(percent || 0);
  return Math.round((base * pct) / 100);
}

export function formatMoney(minorAmount, currency = "INR") {
  const code = CURRENCY_LOCALES[currency] ? currency : "INR";
  const locale = CURRENCY_LOCALES[code];
  const value = fromMinorUnits(minorAmount);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
      minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    }).format(value);
  } catch {
    return `${code} ${value.toFixed(2)}`;
  }
}

export function dailyRateMinorFromCard(card) {
  if (!card) return 0;
  const raw = Math.round(Number(card.rateMinor || 0));
  if (card.billingUnit === "hourly") {
    const hoursPerDay = Math.max(1, Number(card.hoursPerDay || 8));
    return Math.round(raw * hoursPerDay);
  }
  return raw;
}

export function convertMinorCurrency(amountMinor, fromCurrency, toCurrency) {
  const from = FX_TO_INR[fromCurrency] ? fromCurrency : "INR";
  const to = FX_TO_INR[toCurrency] ? toCurrency : "INR";
  if (from === to) return Math.round(amountMinor);
  const inrMinor = amountMinor * FX_TO_INR[from];
  return Math.round(inrMinor / FX_TO_INR[to]);
}

function normalizeRoleKey(role) {
  return String(role || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ");
}

function findRateCardForRole(ownerRole, rateCards = []) {
  if (!Array.isArray(rateCards) || rateCards.length === 0) return null;
  const target = normalizeRoleKey(ownerRole);

  const exact = rateCards.find((c) => normalizeRoleKey(c.role) === target);
  if (exact) return exact;

  const partial = rateCards.find((c) => {
    const key = normalizeRoleKey(c.role);
    return key && target && (target.includes(key) || key.includes(target));
  });
  if (partial) return partial;

  const explicitDefault = rateCards.find((c) => c.isDefault);
  return explicitDefault || rateCards[0];
}

function resolveClientBudgetMinor(projectBudget, targetCurrency) {
  if (!projectBudget || projectBudget.status !== "provided") {
    return { status: "not_provided", budgetMinor: null, statedFormatted: null };
  }
  const sourceCurrency = projectBudget.currency || targetCurrency;
  let rawMajor = null;
  if (typeof projectBudget.amount === "number" && projectBudget.amount > 0) {
    rawMajor = projectBudget.amount;
  } else if (typeof projectBudget.max === "number" && projectBudget.max > 0) {
    rawMajor = projectBudget.max;
  } else if (typeof projectBudget.min === "number" && projectBudget.min > 0) {
    rawMajor = projectBudget.min;
  }

  if (rawMajor == null) {
    return { status: "not_provided", budgetMinor: null, statedFormatted: null };
  }

  const budgetMinorSource = toMinorUnits(rawMajor);
  const budgetMinor = convertMinorCurrency(budgetMinorSource, sourceCurrency, targetCurrency);
  return {
    status: "provided",
    budgetMinor,
    sourceCurrency,
    budgetMinorSource,
    statedFormatted: formatMoney(budgetMinor, targetCurrency),
  };
}

function evaluateScenarioTotals({
  baseCostMinor,
  contingencyPercent,
  discountPercent,
  taxPercent,
}) {
  const baseMinor = Math.max(0, Math.round(baseCostMinor));
  const contingencyMinor = percentOfMinor(baseMinor, contingencyPercent);
  const preDiscountMinor = baseMinor + contingencyMinor;
  const rawDiscountMinor = percentOfMinor(preDiscountMinor, discountPercent);
  const discountMinor = Math.min(preDiscountMinor, Math.max(0, rawDiscountMinor));
  const taxableMinor = preDiscountMinor - discountMinor;
  const taxMinor = percentOfMinor(taxableMinor, taxPercent);
  const totalMinor = taxableMinor + taxMinor;

  return {
    baseCostMinor: baseMinor,
    contingencyMinor,
    discountMinor,
    taxMinor,
    totalMinor,
  };
}

function buildDefaultPaymentSchedule(phases = [], totalMinor = 0) {
  if (!Array.isArray(phases) || phases.length === 0) {
    return allocateScheduleAmounts(
      [
        { order: 1, name: "Project Kickoff & Milestone 1", percentage: 40 },
        { order: 2, name: "Core Delivery Review", percentage: 30 },
        { order: 3, name: "Final Sign-off & Launch", percentage: 30 },
      ],
      totalMinor
    );
  }

  // Tie up to 4 evenly weighted milestones summing to exactly 100%
  const picks = [];
  if (phases.length === 1) {
    picks.push({ order: phases[0].order, name: phases[0].name, percentage: 100 });
  } else if (phases.length === 2) {
    picks.push({ order: phases[0].order, name: phases[0].name, percentage: 50 });
    picks.push({ order: phases[1].order, name: phases[1].name, percentage: 50 });
  } else {
    const first = phases[0];
    const mid = phases[Math.floor(phases.length / 2)];
    const last = phases[phases.length - 1];
    picks.push({ order: first.order, name: `${first.name} (Deposit)`, percentage: 30 });
    picks.push({ order: mid.order, name: `${mid.name} (Mid-delivery)`, percentage: 40 });
    picks.push({ order: last.order, name: `${last.name} (Completion)`, percentage: 30 });
  }

  return allocateScheduleAmounts(picks, totalMinor);
}

export function validatePaymentSchedulePercentages(items = []) {
  if (!Array.isArray(items) || items.length === 0) {
    return { valid: false, totalPercentage: 0, error: "Payment schedule must have at least one item." };
  }
  let sum = 0;
  for (const item of items) {
    const pct = Number(item.percentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { valid: false, totalPercentage: sum, error: "Each payment percentage must be between 0 and 100." };
    }
    sum += pct;
  }
  const rounded = Math.round(sum * 100) / 100;
  if (Math.abs(rounded - 100) > 0.001) {
    return {
      valid: false,
      totalPercentage: rounded,
      error: `Payment schedule percentages must sum to 100% (currently ${rounded}%).`,
    };
  }
  return { valid: true, totalPercentage: 100 };
}

export function allocateScheduleAmounts(scheduleItems = [], totalMinor = 0) {
  const target = Math.max(0, Math.round(totalMinor));
  let allocated = 0;
  return scheduleItems.map((item, idx) => {
    const isLast = idx === scheduleItems.length - 1;
    const pct = Number(item.percentage || 0);
    const amountMinor = isLast ? Math.max(0, target - allocated) : percentOfMinor(target, pct);
    allocated += amountMinor;
    return {
      order: item.order ?? idx + 1,
      name: String(item.name || `Milestone ${idx + 1}`),
      percentage: pct,
      amountMinor,
    };
  });
}

function assessBudgetFit(totalMinor, budgetInfo, currency) {
  if (budgetInfo.status !== "provided" || budgetInfo.budgetMinor == null) {
    return {
      feasibility: "unknown",
      gapMinor: null,
      formattedGap: "Budget not provided",
    };
  }
  const gapMinor = budgetInfo.budgetMinor - totalMinor;
  const threshold = percentOfMinor(budgetInfo.budgetMinor, 15);
  let feasibility = "within_budget";
  if (gapMinor < 0) {
    feasibility = Math.abs(gapMinor) <= threshold ? "tight" : "over_budget";
  } else if (gapMinor < percentOfMinor(budgetInfo.budgetMinor, 5)) {
    feasibility = "tight";
  }

  return {
    feasibility,
    gapMinor,
    formattedGap:
      gapMinor >= 0
        ? `${formatMoney(gapMinor, currency)} under budget`
        : `${formatMoney(Math.abs(gapMinor), currency)} over budget`,
  };
}

/**
 * Computes full integer-minor-unit pricing scenarios, phase/role breakdowns, budget fit,
 * and payment schedule from project milestones and workspace rate cards.
 */
export function calculateProjectPricing({
  project,
  version,
  rateCards = [],
  currency = "INR",
  contingencyPercent = 15,
  taxPercent = 0,
  discountPercent = 0,
  activeScenario = "standard",
  paymentSchedule = null,
} = {}) {
  const normalized = normalizeLegacyResult(version?.result);
  const phases =
    normalized?.milestones?.phases?.length > 0
      ? normalized.milestones.phases
      : Array.isArray(version?.result?.milestones?.phases)
      ? version.result.milestones.phases
      : [];
  const requested =
    normalized?.features?.requested?.length > 0
      ? normalized.features.requested
      : Array.isArray(version?.result?.features?.requested)
      ? version.result.features.requested
      : [];
  const suggested =
    normalized?.features?.suggested?.length > 0
      ? normalized.features.suggested
      : Array.isArray(version?.result?.features?.suggested)
      ? version.result.features.suggested
      : [];

  const targetCurrency = CURRENCY_LOCALES[currency]
    ? currency
    : project?.budget?.currency || "INR";

  const effectiveRateCards =
    Array.isArray(rateCards) && rateCards.length > 0
      ? rateCards
      : [
          {
            role: "Default Blended Rate",
            billingUnit: "daily",
            hoursPerDay: 8,
            rateMinor: convertMinorCurrency(toMinorUnits(12000), "INR", targetCurrency),
            currency: targetCurrency,
            isDefault: true,
          },
        ];

  const normalizedCards = effectiveRateCards.map((c) => {
    const rawDaily = dailyRateMinorFromCard(c);
    const convertedDaily = convertMinorCurrency(rawDaily, c.currency || targetCurrency, targetCurrency);
    return {
      role: c.role,
      billingUnit: c.billingUnit || "daily",
      hoursPerDay: c.hoursPerDay || 8,
      sourceCurrency: c.currency || targetCurrency,
      dailyRateMinor: convertedDaily,
      isDefault: Boolean(c.isDefault),
    };
  });

  const costByPhase = [];
  const roleMap = new Map();
  let standardBaseMinor = 0;
  let totalPersonDays = 0;

  for (const phase of phases) {
    const tasks = Array.isArray(phase.tasks) ? phase.tasks : [];
    const taskEffort = tasks.reduce((sum, t) => sum + Math.max(0, Number(t.effortPersonDays || 0)), 0);
    const effortPersonDays =
      taskEffort > 0 ? Math.round(taskEffort * 100) / 100 : Math.max(0, Number(phase.durationDays || 0));

    const matchedCard = findRateCardForRole(phase.ownerRole, normalizedCards);
    const dailyRateMinor = matchedCard ? matchedCard.dailyRateMinor : 0;
    const phaseBaseMinor = Math.round(effortPersonDays * dailyRateMinor);

    standardBaseMinor += phaseBaseMinor;
    totalPersonDays += effortPersonDays;

    costByPhase.push({
      order: Number(phase.order || costByPhase.length + 1),
      name: String(phase.name || "Phase"),
      ownerRole: String(phase.ownerRole || matchedCard?.role || "Team"),
      matchedRateRole: matchedCard?.role || "Default",
      effortPersonDays,
      dailyRateMinor,
      baseCostMinor: phaseBaseMinor,
    });

    const roleKey = String(phase.ownerRole || matchedCard?.role || "Engineering");
    if (!roleMap.has(roleKey)) {
      roleMap.set(roleKey, {
        role: roleKey,
        matchedRateRole: matchedCard?.role || "Default",
        effortPersonDays: 0,
        dailyRateMinor,
        baseCostMinor: 0,
      });
    }
    const rBucket = roleMap.get(roleKey);
    rBucket.effortPersonDays = Math.round((rBucket.effortPersonDays + effortPersonDays) * 100) / 100;
    rBucket.baseCostMinor += phaseBaseMinor;
  }

  const costByRole = Array.from(roleMap.values());

  // Feature classification per scenario so scope differences are completely explicit
  const mustFeatures = requested.filter((f) => f.priority === "Must");
  const shouldCouldFeatures = requested.filter(
    (f) => f.priority === "Should" || f.priority === "Could"
  );
  const acceptedSuggested = suggested.filter((s) => s.decision === "accepted");
  const extraSuggested = suggested.filter(
    (s) => s.decision === "pending" || s.decision === "deferred"
  );

  // Lean MVP proportion based on Must count vs total included requested/accepted features
  const standardFeatureCount = Math.max(1, requested.length + acceptedSuggested.length);
  const mustCount = Math.max(1, mustFeatures.length);
  const leanRatio =
    mustFeatures.length === 0 || shouldCouldFeatures.length + acceptedSuggested.length === 0
      ? 1
      : Math.max(0.5, Math.min(0.85, mustCount / standardFeatureCount));

  const leanBaseMinor = Math.round(standardBaseMinor * leanRatio);

  // Premium adds unrejected AI-suggested feature effort at average blended daily rate
  const avgDailyMinor =
    totalPersonDays > 0
      ? Math.round(standardBaseMinor / totalPersonDays)
      : normalizedCards[0]?.dailyRateMinor || 0;
  const extraSuggestedDays = extraSuggested.reduce(
    (sum, s) => sum + Math.max(1, Number(s.effortDays || 2)),
    0
  );
  const premiumAddonMinor = Math.round(extraSuggestedDays * avgDailyMinor);
  const premiumBaseMinor = standardBaseMinor + premiumAddonMinor;

  const budgetInfo = resolveClientBudgetMinor(project?.budget, targetCurrency);

  const scenarioConfigs = [
    {
      key: "lean_mvp",
      label: "Lean MVP",
      description: "Must-have requested features only; defers Should/Could and optional add-ons.",
      baseMinor: leanBaseMinor,
      estimatedDays: Math.round(totalPersonDays * leanRatio),
      includedFeatures: mustFeatures.map((f) => ({ id: f.id, name: f.name, priority: f.priority })),
      excludedFeatures: [
        ...shouldCouldFeatures.map((f) => ({ id: f.id, name: f.name, reason: `Deferred (${f.priority})` })),
        ...acceptedSuggested.map((s) => ({ id: s.id, name: s.name, reason: "Deferred to post-MVP" })),
      ],
      addedFeatures: [],
    },
    {
      key: "standard",
      label: "Standard",
      description: "Full requested scope plus accepted suggested features matched to milestone effort.",
      baseMinor: standardBaseMinor,
      estimatedDays: Math.round(totalPersonDays),
      includedFeatures: [
        ...requested.filter((f) => f.priority !== "Won't").map((f) => ({ id: f.id, name: f.name, priority: f.priority })),
        ...acceptedSuggested.map((s) => ({ id: s.id, name: s.name, priority: "AI Accepted" })),
      ],
      excludedFeatures: extraSuggested.map((s) => ({
        id: s.id,
        name: s.name,
        reason: `Unselected suggestion (${s.decision})`,
      })),
      addedFeatures: [],
    },
    {
      key: "premium",
      label: "Premium",
      description: "Standard scope plus all remaining AI-suggested enhancements and buffer polish.",
      baseMinor: premiumBaseMinor,
      estimatedDays: Math.round(totalPersonDays + extraSuggestedDays),
      includedFeatures: [
        ...requested.filter((f) => f.priority !== "Won't").map((f) => ({ id: f.id, name: f.name, priority: f.priority })),
        ...acceptedSuggested.map((s) => ({ id: s.id, name: s.name, priority: "AI Accepted" })),
      ],
      excludedFeatures: [],
      addedFeatures: extraSuggested.map((s) => ({
        id: s.id,
        name: s.name,
        effortDays: Math.max(1, Number(s.effortDays || 2)),
        source: "ai_suggested",
      })),
    },
  ];

  const scenarios = scenarioConfigs.map((cfg) => {
    const totals = evaluateScenarioTotals({
      baseCostMinor: cfg.baseMinor,
      contingencyPercent,
      discountPercent,
      taxPercent,
    });
    const budgetFit = assessBudgetFit(totals.totalMinor, budgetInfo, targetCurrency);
    return {
      key: cfg.key,
      label: cfg.label,
      description: cfg.description,
      estimatedDays: cfg.estimatedDays,
      ...totals,
      formattedTotal: formatMoney(totals.totalMinor, targetCurrency),
      includedFeatures: cfg.includedFeatures,
      excludedFeatures: cfg.excludedFeatures,
      addedFeatures: cfg.addedFeatures,
      budgetFit,
    };
  });

  const selectedScenario =
    scenarios.find((s) => s.key === activeScenario) ||
    scenarios.find((s) => s.key === "standard") ||
    scenarios[0];

  let resolvedSchedule;
  if (Array.isArray(paymentSchedule) && paymentSchedule.length > 0) {
    const validation = validatePaymentSchedulePercentages(paymentSchedule);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
    resolvedSchedule = allocateScheduleAmounts(paymentSchedule, selectedScenario.totalMinor);
  } else {
    resolvedSchedule = buildDefaultPaymentSchedule(phases, selectedScenario.totalMinor);
  }

  return {
    currency: targetCurrency,
    contingencyPercent: Number(contingencyPercent || 0),
    taxPercent: Number(taxPercent || 0),
    discountPercent: Number(discountPercent || 0),
    activeScenario: selectedScenario.key,
    rateCardSnapshot: normalizedCards,
    scenarios,
    costByPhase,
    costByRole,
    paymentSchedule: resolvedSchedule,
    budgetComparison: {
      status: budgetInfo.status,
      clientBudgetMinor: budgetInfo.budgetMinor,
      formattedClientBudget: budgetInfo.statedFormatted,
    },
    labelNotice:
      "Estimate only — calculated from milestone effort and workspace rate cards, not a formal commercial quote.",
  };
}
