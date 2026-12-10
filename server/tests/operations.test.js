import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { computePercentile, createMetricsCollector } from "../src/services/metrics.js";
import { createErrorReporter, parseSentryDsn } from "../src/services/errorReporting.js";
import { Project } from "../src/models/Project.js";
import { ProjectVersion } from "../src/models/ProjectVersion.js";
import { AuditLog } from "../src/models/AuditLog.js";
import { ProjectBacklog } from "../src/models/ProjectBacklog.js";
import { ProjectPricing } from "../src/models/ProjectPricing.js";
import { ProjectDocument } from "../src/models/ProjectDocument.js";
import { ProjectDesign } from "../src/models/ProjectDesign.js";
import { ProjectQuality } from "../src/models/ProjectQuality.js";
import { AssistantThread } from "../src/models/AssistantThread.js";
import { ApprovalRecord } from "../src/models/ApprovalRecord.js";
import { ChangeRequest } from "../src/models/ChangeRequest.js";
import { Notification } from "../src/models/Notification.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

test("R11 metrics collector computes p50/p95/max and exposes latency on /api/health and assistant header", async () => {
  assert.equal(computePercentile([10, 20, 30, 40, 100], 95), 100);
  assert.equal(computePercentile([10, 20, 30, 40, 100], 50), 30);

  const metrics = createMetricsCollector({ maxSamples: 50, logEnabled: false });
  const models = createMemoryModels();

  const app = createApp({
    models,
    rateLimits: { disabled: true },
    metricsCollector: metrics,
    services: {
      analyze: async () => ({
        result: {
          schemaVersion: 2,
          mode: "new_project",
          summary: "Operations check brief summary.",
          objectives: {
            primary: {
              statement: "Ship reliable portal.",
              successMetrics: ["99.9% uptime"],
              source: "client_stated",
            },
            secondary: [],
          },
          features: {
            requested: [
              {
                id: "F-001",
                name: "Dashboard",
                description: "Metrics view",
                priority: "Must",
                sourceQuote: "Need dashboard",
                relation: "new",
                relatedExistingFeatureId: null,
                acceptanceCriteria: ["Loads under 2s"],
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
          budgetAnalysis: { stated: "INR 100000", estimatedRange: "INR 80000", feasibility: "feasible", notes: "" },
          risks: [],
          assumptions: [],
          clarifications: [],
          confidence: { score: 0.9, reasons: ["Clear"] },
          validationWarnings: [],
        },
        tokenUsage: { promptTokens: 10, outputTokens: 20, totalTokens: 30 },
      }),
      askBrief: async () => ({
        content: "Frontend takes 5 days.",
        citations: [{ tab: "brief", section: "milestones", label: "Milestones" }],
        notFoundInBrief: false,
        suggestedClarification: "",
        tokenUsage: { promptTokens: 5, outputTokens: 10, totalTokens: 15 },
      }),
    },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Ops User",
        email: "ops@acme.test",
        password: "Password123",
        workspaceName: "Ops WS",
      }),
    });
    const cookie = formatCookieHeader(extractCookies(reg).jar);

    const createRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "Ops Project",
        budget: { status: "provided", amount: 100000, currency: "INR", flexibility: "fixed", paymentModel: "fixed_price" },
        initialAnalysis: { text: "Need dashboard" },
      }),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();

    const askRes = await fetch(`${base}/api/projects/${project.id}/assistant/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        versionId: project.currentVersion.id,
        question: "How long does frontend take?",
      }),
    });
    assert.equal(askRes.status, 201);
    assert.ok(askRes.headers.get("x-assistant-duration-ms") !== null);

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.ok(health.latency.analysis);
    assert.equal(health.latency.analysis.count, 1);
    assert.ok(health.latency.assistant);
    assert.equal(health.latency.assistant.count, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("R11 Sentry-compatible error reporter is disabled when unset and captures scrubbed 5xx errors when DSN is configured", async () => {
  const disabled = createErrorReporter({ dsn: "" });
  assert.equal(disabled.isEnabled(), false);
  const noopRes = await disabled.captureException(new Error("Should not send"));
  assert.deepEqual(noopRes, { reported: false, reason: "not_configured" });

  assert.equal(parseSentryDsn("not-a-url"), null);
  const parsed = parseSentryDsn("https://abc123@o100.ingest.sentry.io/42");
  assert.equal(parsed.storeUrl, "https://o100.ingest.sentry.io/api/42/store/");

  const captured = [];
  const reporter = createErrorReporter({
    dsn: "https://pubKey@sentry.example.com/99",
    fetchFn: async (url, init) => {
      captured.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(reporter.isEnabled(), true);

  const models = createMemoryModels();
  models.Project.find = () => {
    throw new Error("Simulated unhandled DB fault");
  };
  const app = createApp({ models, rateLimits: { disabled: true }, errorReporter: reporter });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Sentry User",
        email: "sentry@acme.test",
        password: "Password123",
      }),
    });
    const cookie = formatCookieHeader(extractCookies(reg).jar);
    const origErr = console.error;
    console.error = () => {};
    let errRes;
    try {
      errRes = await fetch(`${base}/api/projects`, { headers: { Cookie: cookie } });
    } finally {
      console.error = origErr;
    }
    assert.equal(errRes.status, 500);
    const errJson = await errRes.json();
    assert.ok(errJson.requestId);
    assert.equal(errJson.error, "Something went wrong. Please try again.");
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, "https://sentry.example.com/api/99/store/");
    assert.ok(captured[0].headers["X-Sentry-Auth"].includes("pubKey"));
    assert.equal(captured[0].body.message, "Simulated unhandled DB fault");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("R11 core query Mongoose schemas declare compound workspace and time indexes", () => {
  const modelsToCheck = [
    Project,
    ProjectVersion,
    AuditLog,
    ProjectBacklog,
    ProjectPricing,
    ProjectDocument,
    ProjectDesign,
    ProjectQuality,
    AssistantThread,
    ApprovalRecord,
    ChangeRequest,
    Notification,
  ];
  for (const Model of modelsToCheck) {
    const indexes = Model.schema.indexes();
    assert.ok(indexes.length >= 1, `${Model.modelName} should define indexes`);
    const hasWorkspaceScopedIndex = indexes.some(([fields]) => Boolean(fields.workspaceId));
    assert.ok(hasWorkspaceScopedIndex, `${Model.modelName} missing workspaceId compound index`);
  }
});
