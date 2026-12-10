import crypto from "node:crypto";

export function createRequestLogger({
  logger = console,
  enabled = process.env.NODE_ENV !== "test" && !process.env.NODE_TEST_CONTEXT,
} = {}) {
  return (req, res, next) => {
    const incomingId = req.headers?.["x-request-id"];
    const requestId =
      typeof incomingId === "string" && incomingId.trim()
        ? incomingId.trim().slice(0, 100)
        : crypto.randomUUID();

    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    const start = Date.now();

    res.on("finish", () => {
      if (!enabled) return;
      const entry = {
        level: res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info",
        timestamp: new Date().toISOString(),
        requestId,
        method: req.method,
        path: req.originalUrl || req.url,
        status: res.statusCode,
        durationMs: Date.now() - start,
        ...(req.auth?.userId ? { userId: req.auth.userId } : {}),
        ...(req.auth?.workspaceId ? { workspaceId: req.auth.workspaceId } : {}),
      };
      logger.info?.(JSON.stringify(entry));
    });

    next();
  };
}
