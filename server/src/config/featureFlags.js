export const FEATURE_FLAGS = [
  "FEATURE_BACKLOG",
  "FEATURE_PRICING",
  "FEATURE_PROPOSAL",
  "FEATURE_DIAGRAMS",
  "FEATURE_QUALITY",
  "FEATURE_ASSISTANT",
  "FEATURE_MULTISOURCE",
  "FEATURE_APPROVALS",
  "FEATURE_NOTIFICATIONS",
  "FEATURE_TEMPLATES",
];

function parseFlagValue(value, defaultValue = true) {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }
  if (typeof value === "boolean") return value;
  const normalized = String(value).trim().toLowerCase();
  if (["false", "0", "no", "off", "disabled"].includes(normalized)) return false;
  if (["true", "1", "yes", "on", "enabled"].includes(normalized)) return true;
  return defaultValue;
}

export function getFeatureFlags(overridesOrEnv = {}) {
  const flags = {};
  for (const flag of FEATURE_FLAGS) {
    const hasOverride =
      overridesOrEnv && Object.prototype.hasOwnProperty.call(overridesOrEnv, flag);
    const raw = hasOverride ? overridesOrEnv[flag] : process.env[flag];
    flags[flag] = parseFlagValue(raw, true);
  }
  return flags;
}

export function isFeatureEnabled(flagName, overridesOrEnv = {}) {
  if (!FEATURE_FLAGS.includes(flagName)) return false;
  const hasOverride =
    overridesOrEnv && Object.prototype.hasOwnProperty.call(overridesOrEnv, flagName);
  const raw = hasOverride ? overridesOrEnv[flagName] : process.env[flagName];
  return parseFlagValue(raw, true);
}

export function requireFeature(flagName, overridesOrEnv = {}) {
  return (req, res, next) => {
    const resolvedOverrides =
      typeof overridesOrEnv === "function" ? overridesOrEnv(req) : overridesOrEnv;
    if (!isFeatureEnabled(flagName, resolvedOverrides)) {
      return res.status(404).json({ error: "Not found" });
    }
    return next();
  };
}
