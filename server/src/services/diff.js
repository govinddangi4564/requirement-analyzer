function normalizeKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function extractFeatures(result) {
  if (!result || typeof result !== "object") return [];
  if (Array.isArray(result.features)) {
    return result.features.map((f, index) => ({
      id: f.id || `F-${index + 1}`,
      name: String(f.name || ""),
      priority: f.priority || "",
      description: f.description || "",
      relation: f.relation || "new",
    }));
  }
  if (result.features && Array.isArray(result.features.requested)) {
    return result.features.requested.map((f, index) => ({
      id: f.id || `F-${index + 1}`,
      name: String(f.name || ""),
      priority: f.priority || "",
      description: f.description || "",
      relation: f.relation || "new",
    }));
  }
  return [];
}

function extractPhases(result) {
  if (!result || typeof result !== "object") return { totalDurationDays: null, phases: [] };
  if (result.milestones && Array.isArray(result.milestones.phases)) {
    const phases = result.milestones.phases.map((p) => ({
      order: Number(p.order || 0),
      name: String(p.name || ""),
      durationDays: Number(p.durationDays || 0),
    }));
    const total =
      typeof result.milestones.totalDurationDays === "number"
        ? result.milestones.totalDurationDays
        : phases.reduce((acc, p) => acc + p.durationDays, 0);
    return { totalDurationDays: total, phases };
  }
  if (Array.isArray(result.milestones)) {
    return {
      totalDurationDays: null,
      phases: result.milestones.map((m, idx) => ({
        order: idx + 1,
        name: String(m),
        durationDays: 0,
      })),
    };
  }
  return { totalDurationDays: null, phases: [] };
}

function extractObjectives(result) {
  if (!result || typeof result !== "object") return { primary: "", secondary: [] };
  if (result.objectives && !Array.isArray(result.objectives)) {
    return {
      primary: String(result.objectives.primary?.statement || ""),
      secondary: Array.isArray(result.objectives.secondary)
        ? result.objectives.secondary.map((s) => String(s?.statement || s || ""))
        : [],
    };
  }
  if (Array.isArray(result.objectives)) {
    return {
      primary: String(result.objectives[0] || ""),
      secondary: result.objectives.slice(1).map(String),
    };
  }
  return { primary: "", secondary: [] };
}

function extractClarifications(result) {
  if (!result || typeof result !== "object") return { total: 0, open: 0, answered: 0 };
  if (Array.isArray(result.clarifications)) {
    const total = result.clarifications.length;
    const answered = result.clarifications.filter((c) => c.status === "answered").length;
    const open = result.clarifications.filter((c) => (c.status || "open") === "open").length;
    return { total, open, answered };
  }
  if (Array.isArray(result.clarificationQuestions)) {
    const total = result.clarificationQuestions.length;
    return { total, open: total, answered: 0 };
  }
  return { total: 0, open: 0, answered: 0 };
}

function extractBudget(result) {
  const b = result?.budgetAnalysis;
  if (!b || typeof b !== "object") {
    return { stated: null, estimatedRange: null, feasibility: "unknown", notes: "" };
  }
  return {
    stated: b.stated ?? null,
    estimatedRange: b.estimatedRange ?? null,
    feasibility: b.feasibility ?? "unknown",
    notes: b.notes ?? "",
  };
}

/**
 * Computes a structured diff between two ProjectVersion documents.
 */
export function diffProjectVersions(fromVersion, toVersion) {
  const fromFeatures = extractFeatures(fromVersion.result);
  const toFeatures = extractFeatures(toVersion.result);

  const fromMap = new Map(fromFeatures.map((f) => [normalizeKey(f.name), f]));
  const toMap = new Map(toFeatures.map((f) => [normalizeKey(f.name), f]));

  const addedFeatures = [];
  const removedFeatures = [];
  const changedFeatures = [];

  for (const [key, toItem] of toMap.entries()) {
    const prev = fromMap.get(key);
    if (!prev) {
      addedFeatures.push(toItem);
    } else if (prev.priority !== toItem.priority || prev.description !== toItem.description) {
      const changes = [];
      if (prev.priority !== toItem.priority) {
        changes.push(`priority: ${prev.priority || "none"} -> ${toItem.priority || "none"}`);
      }
      if (prev.description !== toItem.description) {
        changes.push("description updated");
      }
      changedFeatures.push({
        id: toItem.id,
        name: toItem.name,
        fromPriority: prev.priority,
        toPriority: toItem.priority,
        changes,
      });
    }
  }

  for (const [key, prevItem] of fromMap.entries()) {
    if (!toMap.has(key)) {
      removedFeatures.push(prevItem);
    }
  }

  const fromTimeline = extractPhases(fromVersion.result);
  const toTimeline = extractPhases(toVersion.result);
  const fromPhaseMap = new Map(fromTimeline.phases.map((p) => [normalizeKey(p.name), p]));
  const toPhaseMap = new Map(toTimeline.phases.map((p) => [normalizeKey(p.name), p]));

  const phasesAdded = [];
  const phasesRemoved = [];
  const phasesChanged = [];

  for (const [key, toPhase] of toPhaseMap.entries()) {
    const prevPhase = fromPhaseMap.get(key);
    if (!prevPhase) {
      phasesAdded.push(toPhase);
    } else if (prevPhase.durationDays !== toPhase.durationDays) {
      phasesChanged.push({
        order: toPhase.order,
        name: toPhase.name,
        fromDays: prevPhase.durationDays,
        toDays: toPhase.durationDays,
        deltaDays: toPhase.durationDays - prevPhase.durationDays,
      });
    }
  }

  for (const [key, prevPhase] of fromPhaseMap.entries()) {
    if (!toPhaseMap.has(key)) {
      phasesRemoved.push(prevPhase);
    }
  }

  const deltaDays =
    fromTimeline.totalDurationDays != null && toTimeline.totalDurationDays != null
      ? toTimeline.totalDurationDays - fromTimeline.totalDurationDays
      : null;

  const fromObj = extractObjectives(fromVersion.result);
  const toObj = extractObjectives(toVersion.result);
  const fromBudget = extractBudget(fromVersion.result);
  const toBudget = extractBudget(toVersion.result);
  const fromClar = extractClarifications(fromVersion.result);
  const toClar = extractClarifications(toVersion.result);

  return {
    from: {
      id: String(fromVersion._id),
      versionNumber: fromVersion.versionNumber,
      mode: fromVersion.mode,
      createdAt: fromVersion.createdAt,
    },
    to: {
      id: String(toVersion._id),
      versionNumber: toVersion.versionNumber,
      mode: toVersion.mode,
      createdAt: toVersion.createdAt,
    },
    features: {
      added: addedFeatures,
      removed: removedFeatures,
      changed: changedFeatures,
    },
    timelineDelta: {
      fromDays: fromTimeline.totalDurationDays,
      toDays: toTimeline.totalDurationDays,
      deltaDays,
      phasesAdded,
      phasesRemoved,
      phasesChanged,
    },
    budgetDelta: {
      fromStated: fromBudget.stated,
      toStated: toBudget.stated,
      fromEstimatedRange: fromBudget.estimatedRange,
      toEstimatedRange: toBudget.estimatedRange,
      fromFeasibility: fromBudget.feasibility,
      toFeasibility: toBudget.feasibility,
      changed:
        fromBudget.stated !== toBudget.stated ||
        fromBudget.estimatedRange !== toBudget.estimatedRange ||
        fromBudget.feasibility !== toBudget.feasibility,
    },
    objectivesDelta: {
      primaryChanged: normalizeKey(fromObj.primary) !== normalizeKey(toObj.primary),
      fromPrimary: fromObj.primary,
      toPrimary: toObj.primary,
    },
    clarificationsDelta: {
      fromOpen: fromClar.open,
      toOpen: toClar.open,
      openDelta: toClar.open - fromClar.open,
      fromAnswered: fromClar.answered,
      toAnswered: toClar.answered,
    },
  };
}
