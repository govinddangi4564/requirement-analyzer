import crypto from "node:crypto";

export function parseSentryDsn(dsn) {
  if (!dsn || typeof dsn !== "string" || !dsn.trim()) return null;
  try {
    const parsed = new URL(dsn.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const publicKey = decodeURIComponent(parsed.username || "");
    const projectId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
    if (!publicKey || !projectId) return null;
    const storeUrl = `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`;
    return {
      dsn: dsn.trim(),
      publicKey,
      projectId,
      storeUrl,
    };
  } catch {
    return null;
  }
}

export function createErrorReporter({
  dsn = process.env.SENTRY_DSN || process.env.ERROR_REPORTING_DSN || "",
  environment = process.env.NODE_ENV || "development",
  fetchFn = fetch,
  timeoutMs = 1500,
} = {}) {
  const parsed = parseSentryDsn(dsn);

  function isEnabled() {
    return Boolean(parsed);
  }

  async function captureException(error, context = {}) {
    if (!parsed) {
      return { reported: false, reason: "not_configured" };
    }

    const eventId = crypto.randomUUID().replace(/-/g, "");
    const payload = {
      event_id: eventId,
      timestamp: Math.floor(Date.now() / 1000),
      platform: "node",
      level: "error",
      environment,
      message: String(error?.message || error || "Unhandled error").slice(0, 500),
      exception: {
        values: [
          {
            type: error?.name || "Error",
            value: String(error?.message || error || "Error").slice(0, 500),
          },
        ],
      },
      tags: {
        ...(context.method ? { method: String(context.method) } : {}),
        ...(context.path ? { path: String(context.path).split("?")[0].slice(0, 200) } : {}),
      },
      extra: {
        ...(context.requestId ? { requestId: String(context.requestId) } : {}),
      },
    };

    try {
      const authHeader = `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=requirement-analyzer/2.0`;
      const res = await fetchFn(parsed.storeUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sentry-Auth": authHeader,
        },
        body: JSON.stringify(payload),
        signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined,
      });
      return { reported: res.ok, eventId, status: res.status };
    } catch (err) {
      return { reported: false, eventId, reason: err?.message || "transport_error" };
    }
  }

  return { isEnabled, captureException };
}
