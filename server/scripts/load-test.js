import http from "node:http";
import { createApp } from "../src/app.js";
import { computePercentile, createMetricsCollector } from "../src/services/metrics.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "../tests/helpers.js";

function parseArgs(argv) {
  const opts = {
    mode: "mock",
    url: "",
    requests: 12,
    concurrency: 4,
    email: process.env.LOADTEST_EMAIL || "",
    password: process.env.LOADTEST_PASSWORD || "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--mode" && argv[i + 1]) opts.mode = argv[++i];
    else if (a === "--url" && argv[i + 1]) opts.url = argv[++i].replace(/\/$/, "");
    else if (a === "--requests" && argv[i + 1]) opts.requests = Math.max(1, Number(argv[++i]) || 12);
    else if (a === "--concurrency" && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]) || 4);
    else if (a === "--email" && argv[i + 1]) opts.email = argv[++i];
    else if (a === "--password" && argv[i + 1]) opts.password = argv[++i];
  }
  return opts;
}

async function runPool(count, concurrency, fn) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= count) break;
      results.push(await fn(idx));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, () => worker()));
  return results;
}

function summarizeLatencies(samples) {
  const ok = samples.filter((s) => s.status >= 200 && s.status < 300);
  const statuses = {};
  for (const s of samples) {
    statuses[s.status] = (statuses[s.status] || 0) + 1;
  }
  const durs = samples.map((s) => s.durationMs);
  return {
    totalRequests: samples.length,
    succeeded: ok.length,
    statuses,
    minMs: durs.length ? Math.round(Math.min(...durs)) : 0,
    p50Ms: computePercentile(durs, 50),
    p95Ms: computePercentile(durs, 95),
    p99Ms: computePercentile(durs, 99),
    maxMs: durs.length ? Math.round(Math.max(...durs)) : 0,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let server = null;
  let baseUrl = opts.url;
  let cookie = "";
  let projectId = "";
  let versionId = "";

  if (opts.mode === "mock" || !baseUrl) {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "loadtest-jwt-secret-key-min-32-chars";
    const metrics = createMetricsCollector({ maxSamples: 500, logEnabled: false });
    const models = createMemoryModels();
    const app = createApp({
      models,
      metricsCollector: metrics,
      rateLimits: { disabled: true },
      services: {
        analyze: async (text) => ({
          result: {
            schemaVersion: 2,
            mode: "change_request",
            summary: "Load test summary.",
            objectives: {
              primary: { statement: "Handle concurrent analysis traffic cleanly.", successMetrics: ["p95 < 500ms mock"], source: "inferred" },
              secondary: [],
            },
            features: {
              requested: [
                {
                  id: "F-001",
                  name: "Concurrent Intake",
                  description: "Handles multi-user submissions",
                  priority: "Must",
                  sourceQuote: String(text || "Concurrent Intake").slice(0, 40),
                  relation: "new",
                  relatedExistingFeatureId: null,
                  acceptanceCriteria: ["Validates payload"],
                },
              ],
              existing: [],
              suggested: [],
            },
            impactOnExisting: [],
            technicalRequirements: [],
            stack: [],
            milestones: {
              phases: [
                {
                  order: 1,
                  name: "Frontend development",
                  description: "Build UI",
                  durationDays: 5,
                  startDay: 1,
                  endDay: 5,
                  dependsOn: [0],
                  deliverables: [],
                  tasks: [{ title: "UI", effortPersonDays: 5 }],
                  ownerRole: "Frontend",
                  acceptanceCriteria: [],
                  risks: [],
                  clientDependencies: [],
                },
              ],
              assumedTeam: [{ role: "Frontend", count: 1 }],
              totalDurationDays: 5,
              totalEffortPersonDays: 5,
              frontendSummary: "Frontend work completed in 5 days",
            },
            assetRequests: [],
            budgetAnalysis: { stated: "INR 500000", estimatedRange: "INR 300000", feasibility: "feasible", notes: "" },
            risks: [],
            assumptions: [],
            clarifications: [],
            confidence: { score: 0.9, reasons: ["Mock"] },
            validationWarnings: [],
          },
          tokenUsage: { promptTokens: 50, outputTokens: 80, totalTokens: 130 },
        }),
        askBrief: async () => ({
          content: "Mock assistant grounded reply.",
          citations: [{ tab: "brief", section: "objectives", label: "Objectives" }],
          notFoundInBrief: false,
          suggestedClarification: "",
          tokenUsage: { promptTokens: 20, outputTokens: 25, totalTokens: 45 },
        }),
      },
    });
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;

    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Load Tester",
        email: `load-${Date.now()}@acme.test`,
        password: "Password123",
        workspaceName: "Load WS",
      }),
    });
    cookie = formatCookieHeader(extractCookies(reg).jar);
  } else {
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: opts.email, password: opts.password }),
    });
    if (!login.ok) {
      throw new Error(`Login failed (${login.status}) against ${baseUrl}`);
    }
    cookie = formatCookieHeader(extractCookies(login).jar);
  }

  try {
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "Load Test Project",
        budget: { status: "provided", amount: 500000, currency: "INR", flexibility: "flexible", paymentModel: "fixed_price" },
        initialAnalysis: { text: "Concurrent Intake seed feature for load benchmark." },
      }),
    });
    const project = await createRes.json();
    projectId = project.id;
    versionId = project.currentVersion?.id;

    const analyzeSamples = await runPool(opts.requests, opts.concurrency, async (i) => {
      const start = performance.now();
      const res = await fetch(`${baseUrl}/api/projects/${projectId}/analyses`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          text: `Concurrent Intake feature variation ${i}`,
          changeSummary: `Load pass ${i}`,
        }),
      });
      return { status: res.status, durationMs: performance.now() - start };
    });

    const assistantSamples = await runPool(opts.requests, opts.concurrency, async (i) => {
      const start = performance.now();
      const res = await fetch(`${baseUrl}/api/projects/${projectId}/assistant/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
          versionId,
          question: `What is milestone plan #${i}?`,
        }),
      });
      return { status: res.status, durationMs: performance.now() - start };
    });

    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthJson = await healthRes.json();

    console.log(
      JSON.stringify(
        {
          mode: opts.mode,
          baseUrl,
          concurrency: opts.concurrency,
          requestsPerEndpoint: opts.requests,
          limits: {
            serverlessMaxDurationSeconds: 60,
            defaultAnalyzeRateLimitPer15Min: 25,
            defaultUserDailyQuota: Number(process.env.DEFAULT_USER_DAILY_QUOTA || 30),
            defaultWorkspaceDailyQuota: Number(process.env.DEFAULT_WORKSPACE_DAILY_QUOTA || 100),
          },
          analyzeEndpoint: summarizeLatencies(analyzeSamples),
          assistantEndpoint: summarizeLatencies(assistantSamples),
          serverHealthLatency: healthJson.latency || {},
        },
        null,
        2
      )
    );
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }
}

main().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});
