import { httpError } from "../utils/httpError.js";

/**
 * Validates that a new-project analysis intake explicitly includes a budget
 * (either provided amount/range or explicit status: "not_provided").
 */
export function validateNewProjectBudget(budget) {
  if (!budget || typeof budget !== "object") {
    throw httpError(
      400,
      "Budget requirements are required for a new project (provide amount/range or mark as not provided)."
    );
  }

  if (budget.status === "not_provided") {
    return {
      amount: null,
      min: null,
      max: null,
      currency: budget.currency || "INR",
      flexibility: budget.flexibility || "unknown",
      paymentModel: budget.paymentModel || "unknown",
      status: "not_provided",
    };
  }

  if (budget.status === "provided") {
    const hasAmount = budget.amount != null && Number(budget.amount) > 0;
    const hasMin = budget.min != null && Number(budget.min) >= 0;
    const hasMax = budget.max != null && Number(budget.max) > 0;
    if (!hasAmount && !hasMin && !hasMax) {
      throw httpError(
        400,
        "Provide a budget amount or range, or mark budget status as 'not_provided'."
      );
    }
    if (budget.min != null && budget.max != null && Number(budget.max) < Number(budget.min)) {
      throw httpError(400, "budget.max must be greater than or equal to budget.min.");
    }
    return {
      amount: budget.amount ?? null,
      min: budget.min ?? null,
      max: budget.max ?? null,
      currency: budget.currency || "INR",
      flexibility: budget.flexibility || "flexible",
      paymentModel: budget.paymentModel || "unknown",
      status: "provided",
    };
  }

  throw httpError(400, "Invalid budget status.");
}

/**
 * Ensures that when client budget is not provided, "Client budget" is recorded
 * as a blocking clarification in either v2 or legacy v1 analysis results.
 */
export function ensureBudgetClarification(result, budget) {
  if (!result || typeof result !== "object") return result;
  if (!budget || budget.status !== "not_provided") return result;

  const cloned = structuredClone(result);

  if (Array.isArray(cloned.clarifications)) {
    const hasBudgetClarification = cloned.clarifications.some(
      (c) =>
        c?.category === "budget" ||
        /client budget|budget/i.test(String(c?.question || ""))
    );

    if (!hasBudgetClarification) {
      cloned.clarifications.unshift({
        question: "What is the client's approved budget range and preferred payment model?",
        category: "budget",
        whyItMatters:
          "Client budget was not provided. Confirmed budget bounds determine feature phasing, architecture complexity, and delivery scope.",
        severity: "blocking",
        suggestedDefault: "Assume an MVP-first scope with phased delivery pending budget confirmation.",
        status: "open",
        answer: "",
      });
    } else {
      cloned.clarifications = cloned.clarifications.map((c) =>
        c?.category === "budget" || /client budget|budget/i.test(String(c?.question || ""))
          ? { ...c, severity: "blocking", status: c.status || "open" }
          : c
      );
    }
    return cloned;
  }

  // Legacy v1 fallback shape
  const existing = Array.isArray(cloned.clarificationQuestions)
    ? cloned.clarificationQuestions
    : [];
  const hasBudgetQuestion = existing.some((q) => /budget/i.test(String(q)));
  if (!hasBudgetQuestion) {
    cloned.clarificationQuestions = [
      "[BLOCKING] Client budget: What is the approved budget range and preferred payment model?",
      ...existing,
    ];
  }
  return cloned;
}

export function extractPrimaryObjectiveText(result) {
  if (!result || typeof result !== "object") return "";
  if (result.objectives && !Array.isArray(result.objectives)) {
    return String(result.objectives.primary?.statement || "").slice(0, 1000);
  }
  if (Array.isArray(result.objectives)) {
    return String(result.objectives[0] || "").slice(0, 1000);
  }
  return "";
}

export function deriveProjectFeaturesFromResult(result, existingFeatures = []) {
  const byName = new Map(
    existingFeatures.map((ef) => [String(ef.name || "").trim().toLowerCase(), ef])
  );

  const requested = Array.isArray(result?.features?.requested)
    ? result.features.requested
    : Array.isArray(result?.features)
      ? result.features
      : [];

  let counter = existingFeatures.length;
  for (const item of requested) {
    const name = String(item?.name || "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!byName.has(key)) {
      counter += 1;
      byName.set(key, {
        featureId: item.id || `F-${String(counter).padStart(3, "0")}`,
        name: name.slice(0, 200),
        description: String(item.description || "").slice(0, 2000),
        status: "planned",
        notes: item.sourceQuote ? `Quote: "${String(item.sourceQuote).slice(0, 500)}"` : "",
      });
    }
  }

  return Array.from(byName.values());
}
