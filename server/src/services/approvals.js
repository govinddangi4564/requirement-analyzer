import crypto from "node:crypto";
import { diffProjectVersions } from "./diff.js";
import { calculateProjectPricing } from "./pricing.js";

export function hashReviewerIp(rawIp = "") {
  const secret = process.env.JWT_SECRET || "req-analyzer-ip-hash-salt";
  return crypto
    .createHmac("sha256", secret)
    .update(String(rawIp || "unknown"))
    .digest("hex");
}

function countFeatures(version) {
  const res = version?.result;
  if (!res) return 0;
  if (Array.isArray(res.features?.requested)) {
    return res.features.requested.length;
  }
  if (Array.isArray(res.features)) {
    return res.features.length;
  }
  return 0;
}

function getDurationDays(version) {
  const res = version?.result;
  if (!res) return 0;
  if (typeof res.milestones?.totalDurationDays === "number") {
    return res.milestones.totalDurationDays;
  }
  if (Array.isArray(res.milestones?.phases)) {
    return res.milestones.phases.reduce((m, p) => Math.max(m, Number(p.endDay || p.durationDays || 0)), 0);
  }
  return 0;
}

export function buildScopeGrowthSeries(versions = [], baselineVersionNumber = null) {
  const sorted = [...versions].sort((a, b) => a.versionNumber - b.versionNumber);
  const baselineVersion =
    (baselineVersionNumber != null
      ? sorted.find((v) => v.versionNumber === baselineVersionNumber)
      : sorted[0]) || sorted[0];
  const baseCount = baselineVersion ? countFeatures(baselineVersion) : 0;

  return sorted.map((v) => {
    const featureCount = countFeatures(v);
    const durationDays = getDurationDays(v);
    return {
      versionLabel: `v${v.versionNumber}`,
      versionNumber: v.versionNumber,
      featureCount,
      baselineFeatures: baseCount,
      scopeDelta: featureCount - baseCount,
      durationDays,
      isBaseline: v.versionNumber === baselineVersionNumber,
    };
  });
}

export function computeChangeImpact({
  project,
  baselineVersion,
  targetVersion,
  baselinePricing = null,
  targetPricing = null,
  rateCards = [],
} = {}) {
  const diff = diffProjectVersions(baselineVersion, targetVersion);
  const scopeDeltaSummary = {
    addedFeaturesCount: diff.features.added.length,
    removedFeaturesCount: diff.features.removed.length,
    modifiedFeaturesCount: diff.features.changed.length,
  };

  const baseDays = getDurationDays(baselineVersion);
  const targetDays = getDurationDays(targetVersion);
  const timeImpactDays =
    typeof diff.timelineDelta.deltaDays === "number"
      ? diff.timelineDelta.deltaDays
      : targetDays - baseDays;

  const currency = targetPricing?.currency || baselinePricing?.currency || project?.budget?.currency || "INR";

  const pickScenarioTotal = (pricingDoc) => {
    if (!pricingDoc || !Array.isArray(pricingDoc.scenarios) || pricingDoc.scenarios.length === 0) {
      return null;
    }
    const sc =
      pricingDoc.scenarios.find((s) => s.key === pricingDoc.activeScenario) ||
      pricingDoc.scenarios[0];
    return sc?.totalMinor ?? 0;
  };

  let baseTotalMinor = pickScenarioTotal(baselinePricing);
  let targetTotalMinor = pickScenarioTotal(targetPricing);

  if (baseTotalMinor === null || targetTotalMinor === null) {
    const computedBase = calculateProjectPricing({
      project,
      version: baselineVersion,
      rateCards,
      currency,
    });
    const computedTarget = calculateProjectPricing({
      project,
      version: targetVersion,
      rateCards,
      currency,
    });
    baseTotalMinor = pickScenarioTotal(computedBase) ?? 0;
    targetTotalMinor = pickScenarioTotal(computedTarget) ?? 0;
  }

  return {
    scopeDeltaSummary,
    timeImpactDays,
    costImpactMinor: targetTotalMinor - baseTotalMinor,
    currency,
  };
}
