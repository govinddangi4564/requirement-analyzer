import rateLimit from "express-rate-limit";

function buildLimiter({ windowMs, max, message, skip }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip,
    handler: (req, res) => {
      res.status(429).json({ error: message });
    },
  });
}

export function createRateLimiters(overrides = {}) {
  const disable = overrides.disabled === true;
  const skip = disable ? () => true : undefined;

  const generalLimiter = buildLimiter({
    windowMs: overrides.generalWindowMs ?? 15 * 60 * 1000,
    max: overrides.generalMax ?? 300,
    message: "Too many requests. Please slow down and try again shortly.",
    skip,
  });

  const authLimiter = buildLimiter({
    windowMs: overrides.authWindowMs ?? 15 * 60 * 1000,
    max: overrides.authMax ?? 20,
    message: "Too many authentication attempts. Please wait a few minutes and try again.",
    skip,
  });

  const analyzeLimiter = buildLimiter({
    windowMs: overrides.analyzeWindowMs ?? 15 * 60 * 1000,
    max: overrides.analyzeMax ?? 25,
    message: "Too many analysis requests in a short window. Please wait before submitting another.",
    skip,
  });

  return { generalLimiter, authLimiter, analyzeLimiter };
}
