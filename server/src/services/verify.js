function normalize(text) {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

/**
 * Legacy v1 helper: returns a problem description for every feature whose quote is not copied from source.
 */
export function findUngroundedFeatures(result, sourceText) {
  const features = Array.isArray(result?.features)
    ? result.features
    : Array.isArray(result?.features?.requested)
      ? result.features.requested
      : [];
  return findUngroundedRequestedFeatures(features, sourceText);
}

/**
 * Verifies every requested feature has a verbatim quote present in sourceText.
 * Suggested features carry no sourceQuote and are intentionally excluded.
 */
export function findUngroundedRequestedFeatures(requestedFeatures = [], sourceText = "") {
  const haystack = normalize(sourceText);
  const problems = [];

  for (const feature of requestedFeatures) {
    const quote = normalize(feature.sourceQuote);
    if (!quote) {
      problems.push(`feature '${feature.name}' has an empty source quote`);
    } else if (!haystack.includes(quote)) {
      problems.push(`feature '${feature.name}' source quote is not copied verbatim from the input`);
    }
  }

  return problems;
}

/**
 * Verifies that relatedExistingFeatureId and impactOnExisting references point to actual existing features.
 */
export function validateExistingFeatureReferences(stageA, projectExistingFeatures = []) {
  const problems = [];
  const validIds = new Set();

  for (const ef of projectExistingFeatures || []) {
    if (ef?.featureId) validIds.add(String(ef.featureId));
    if (ef?.id) validIds.add(String(ef.id));
  }
  for (const ef of stageA?.features?.existing || []) {
    if (ef?.id) validIds.add(String(ef.id));
  }

  for (const req of stageA?.features?.requested || []) {
    if (req.relatedExistingFeatureId) {
      if (!validIds.has(String(req.relatedExistingFeatureId))) {
        problems.push(
          `feature '${req.name}' references unknown existing feature id '${req.relatedExistingFeatureId}'`
        );
      }
    } else if (
      validIds.size > 0 &&
      ["extension_of_existing", "modification", "duplicate_of_existing"].includes(req.relation)
    ) {
      problems.push(
        `feature '${req.name}' has relation '${req.relation}' but missing relatedExistingFeatureId`
      );
    }
  }

  for (const imp of stageA?.impactOnExisting || []) {
    if (!validIds.has(String(imp.existingFeatureId))) {
      problems.push(
        `impactOnExisting references unknown existing feature id '${imp.existingFeatureId}'`
      );
    }
  }

  return problems;
}

/**
 * Validates milestone phase orders, dependency references, detects cycles,
 * and collects warnings for zero-duration phases.
 */
export function validateMilestones(phases = []) {
  const errors = [];
  const warnings = [];
  const orderCounts = new Map();
  const validOrders = new Set();

  for (const phase of phases) {
    const order = Number(phase.order);
    orderCounts.set(order, (orderCounts.get(order) || 0) + 1);
    validOrders.add(order);
    if (Number(phase.durationDays) === 0) {
      warnings.push(`Phase ${order} ('${phase.name}') has zero duration (0 days).`);
    }
  }

  for (const [order, count] of orderCounts.entries()) {
    if (count > 1) {
      errors.push(`duplicate milestone phase order ${order}`);
    }
  }

  const adj = new Map();
  for (const phase of phases) {
    const order = Number(phase.order);
    const deps = [];
    for (const dep of phase.dependsOn || []) {
      const depOrder = Number(dep);
      if (depOrder === 0) continue; // 0 denotes project start
      if (depOrder === order) {
        errors.push(`milestone phase ${order} cannot depend on itself`);
        continue;
      }
      if (!validOrders.has(depOrder)) {
        errors.push(`milestone phase ${order} depends on missing phase order ${depOrder}`);
        continue;
      }
      deps.push(depOrder);
    }
    adj.set(order, deps);
  }

  // DFS 3-color cycle detection: 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Map();
  let cycleReported = false;

  function dfs(node) {
    state.set(node, 1);
    for (const dep of adj.get(node) || []) {
      const depState = state.get(dep) || 0;
      if (depState === 1 && !cycleReported) {
        errors.push(`milestone dependency cycle detected involving phase ${node} and ${dep}`);
        cycleReported = true;
      } else if (depState === 0) {
        dfs(dep);
      }
    }
    state.set(node, 2);
  }

  for (const order of validOrders) {
    if ((state.get(order) || 0) === 0) {
      dfs(order);
    }
  }

  return { errors, warnings };
}
