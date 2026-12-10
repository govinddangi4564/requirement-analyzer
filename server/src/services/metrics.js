export function computePercentile(values, percentile) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return Math.round(sorted[idx] * 100) / 100;
}

export function createMetricsCollector({
  maxSamples = 200,
  logger = console,
  logEnabled = process.env.NODE_ENV !== "test" && !process.env.NODE_TEST_CONTEXT,
} = {}) {
  const buckets = new Map();

  function recordTiming(operation, durationMs, metadata = {}) {
    const key = String(operation || "unknown");
    const ms = Math.max(0, Number(durationMs) || 0);
    const list = buckets.get(key) || [];
    list.push(ms);
    if (list.length > maxSamples) list.shift();
    buckets.set(key, list);

    const p50Ms = computePercentile(list, 50);
    const p95Ms = computePercentile(list, 95);

    if (logEnabled) {
      logger.info?.(
        JSON.stringify({
          level: "info",
          type: "perf_metric",
          timestamp: new Date().toISOString(),
          operation: key,
          durationMs: Math.round(ms),
          p50Ms,
          p95Ms,
          sampleCount: list.length,
          ...metadata,
        })
      );
    }

    return { operation: key, durationMs: Math.round(ms), p50Ms, p95Ms, sampleCount: list.length };
  }

  function getSummary() {
    const out = {};
    for (const [op, list] of buckets.entries()) {
      out[op] = {
        count: list.length,
        lastMs: list.length ? Math.round(list[list.length - 1]) : 0,
        p50Ms: computePercentile(list, 50),
        p95Ms: computePercentile(list, 95),
        maxMs: list.length ? Math.round(Math.max(...list)) : 0,
      };
    }
    return out;
  }

  return { recordTiming, getSummary };
}
