export function parseClientSentryDsn(dsn) {
  if (!dsn || typeof dsn !== "string" || !dsn.trim()) return null;
  try {
    const parsed = new URL(dsn.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    const publicKey = decodeURIComponent(parsed.username || "");
    const projectId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
    if (!publicKey || !projectId) return null;
    return {
      publicKey,
      storeUrl: `${parsed.protocol}//${parsed.host}/api/${projectId}/store/`,
    };
  } catch {
    return null;
  }
}

export function captureClientError(error, dsn = import.meta.env?.VITE_SENTRY_DSN || "") {
  const parsed = parseClientSentryDsn(dsn);
  if (!parsed || typeof fetch !== "function") return;

  const payload = {
    timestamp: Math.floor(Date.now() / 1000),
    platform: "javascript",
    level: "error",
    message: String(error?.message || error || "Client runtime error").slice(0, 500),
    tags: { path: typeof window !== "undefined" ? window.location.pathname : "" },
  };

  fetch(parsed.storeUrl, {
    method: "POST",
    keepalive: true,
    headers: {
      "Content-Type": "application/json",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${parsed.publicKey}, sentry_client=requirement-analyzer-ui/2.0`,
    },
    body: JSON.stringify(payload),
  }).catch(() => {});
}

export function initClientErrorReporting(dsn = import.meta.env?.VITE_SENTRY_DSN || "") {
  if (!parseClientSentryDsn(dsn) || typeof window === "undefined") return false;
  window.addEventListener("error", (event) => {
    captureClientError(event.error || event.message, dsn);
  });
  window.addEventListener("unhandledrejection", (event) => {
    captureClientError(event.reason, dsn);
  });
  return true;
}
