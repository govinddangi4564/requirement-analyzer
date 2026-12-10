import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { scanAndRedactPII } from "../src/services/pii.js";
import { runEvaluation } from "../scripts/eval-fixtures.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  makeAnalysis,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

test("PII scanner detects and redacts API keys, JWTs, passwords, private keys, and Luhn cards", () => {
  const sample = [
    "Connect using sk-abcdefghijklmnopqrstuvwxyz1234",
    "password=SuperSecretPass123",
    "Card 4532-0151-1283-0366 for billing",
    "Non-card order id 12345678901234",
    "Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signaturepart123",
  ].join("\n");

  const res = scanAndRedactPII(sample);
  assert.equal(res.hasSensitiveData, true);
  assert.ok(res.findings.some((f) => f.type === "api_key"));
  assert.ok(res.findings.some((f) => f.type === "password_assignment"));
  assert.ok(res.findings.some((f) => f.type === "payment_card" && f.count === 1));
  assert.ok(res.findings.some((f) => f.type === "jwt"));
  assert.match(res.redactedText, /\[REDACTED_API_KEY\]/);
  assert.match(res.redactedText, /\[REDACTED_SECRET\]/);
  assert.match(res.redactedText, /\[REDACTED_CARD\]/);
  assert.match(res.redactedText, /12345678901234/);
});

test("SSE streaming progress emits live stages, tokenUsage, and redacts PII before calling AI", async () => {
  const models = createMemoryModels();
  let capturedSource = "";

  const analyzeMock = async (sourceText, options) => {
    capturedSource = sourceText;
    options.onProgress?.("extracting", "Extracting objectives...");
    options.onProgress?.("planning", "Building phases...");
    options.onProgress?.("validating", "Validating schema...");
    options.onTokenUsage?.({ promptTokens: 120, outputTokens: 240, totalTokens: 360 });
    return makeAnalysis();
  };

  const logs = [];
  const app = createApp({
    models,
    services: {
      analyze: analyzeMock,
      getDbStatus: () => ({ status: "connected", readyState: 1 }),
    },
    rateLimits: { disabled: true },
    requestLogger: { enabled: true, logger: { info: (line) => logs.push(JSON.parse(line)) } },
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // Health endpoint includes DB status and request ID
    const healthRes = await fetch(`${base}/api/health`, {
      headers: { "x-request-id": "req-health-123" },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get("x-request-id"), "req-health-123");
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.db.status, "connected");
    assert.ok(logs.some((l) => l.requestId === "req-health-123" && l.status === 200));

    const reg = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "SSE PM",
        email: "sse@studio.test",
        password: "Password123",
        workspaceName: "SSE Studio",
      }),
    });
    const cookie = formatCookieHeader(extractCookies(reg).jar);

    // SSE stream request with redactPii: true
    const sseRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Cookie: cookie,
      },
      body: JSON.stringify({
        name: "Stream App",
        budget: { status: "provided", amount: 250000, currency: "INR" },
        redactPii: true,
        initialAnalysis: {
          text: "Users must log in. Key sk-secretkeyvalue1234567890",
        },
      }),
    });

    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type"), /text\/event-stream/);

    const rawBody = await sseRes.text();
    assert.match(rawBody, /event: progress/);
    assert.match(rawBody, /"stage":"reading"/);
    assert.match(rawBody, /"stage":"extracting"/);
    assert.match(rawBody, /"stage":"planning"/);
    assert.match(rawBody, /"stage":"validating"/);
    assert.match(rawBody, /event: complete/);

    assert.doesNotMatch(capturedSource, /sk-secretkeyvalue/);
    assert.match(capturedSource, /\[REDACTED_API_KEY\]/);
    assert.equal(models.ProjectVersion.docs[0].tokenUsage.totalTokens, 360);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("daily per-user and per-workspace quotas are enforced with 429 and usage endpoint reports counts", async () => {
  const models = createMemoryModels();
  const app = createApp({
    models,
    services: { analyze: async () => makeAnalysis() },
    rateLimits: { disabled: true },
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
        name: "Quota Admin",
        email: "quota@studio.test",
        password: "Password123",
        workspaceName: "Quota Org",
      }),
    });
    const regBody = await reg.json();
    const adminCookie = formatCookieHeader(extractCookies(reg).jar);

    // Lower user quota to 1 and workspace quota to 2
    await models.User.updateOne({ _id: regBody.user.id }, { $set: { dailyAnalysisQuota: 1 } });
    await models.Workspace.updateOne(
      { _id: regBody.user.workspaceId },
      { $set: { dailyAnalysisQuota: 2 } }
    );

    // First analysis succeeds (userUsed=1, workspaceUsed=1)
    const first = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        name: "Proj 1",
        budget: { status: "provided", amount: 100000, currency: "INR" },
        initialAnalysis: { text: "Users must log in." },
      }),
    });
    assert.equal(first.status, 201);

    const usageRes = await fetch(`${base}/api/auth/usage`, {
      headers: { Cookie: adminCookie },
    });
    const usage = await usageRes.json();
    assert.equal(usage.userUsed, 1);
    assert.equal(usage.userLimit, 1);
    assert.equal(usage.workspaceUsed, 1);
    assert.equal(usage.workspaceLimit, 2);

    // Second analysis by same user hits user daily quota (429)
    const userBlocked = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        name: "Proj 2",
        budget: { status: "provided", amount: 100000, currency: "INR" },
        initialAnalysis: { text: "Users must log in." },
      }),
    });
    assert.equal(userBlocked.status, 429);
    assert.match((await userBlocked.json()).error, /Daily user analysis quota reached/);

    // Create second user in same workspace (manager) -> succeeds once, then hits workspace quota 2
    await fetch(`${base}/api/auth/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        name: "Manager 2",
        email: "m2@studio.test",
        password: "Password123",
        role: "manager",
      }),
    });
    const m2Cookie = formatCookieHeader(
      extractCookies(
        await fetch(`${base}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "m2@studio.test", password: "Password123" }),
        })
      ).jar
    );

    const m2First = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: m2Cookie },
      body: JSON.stringify({
        name: "Proj M2",
        budget: { status: "provided", amount: 100000, currency: "INR" },
        initialAnalysis: { text: "Users must log in." },
      }),
    });
    assert.equal(m2First.status, 201);

    const wsBlocked = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: m2Cookie },
      body: JSON.stringify({
        name: "Proj M2 Blocked",
        budget: { status: "provided", amount: 100000, currency: "INR" },
        initialAnalysis: { text: "Users must log in." },
      }),
    });
    assert.equal(wsBlocked.status, 429);
    assert.match((await wsBlocked.json()).error, /Daily workspace analysis quota reached/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("evaluation harness validates schema, grounding, and phase dependencies across all fixtures", async () => {
  const summary = await runEvaluation({ logger: { log() {} } });
  assert.equal(summary.totalFixtures, 3);
  assert.equal(summary.schemaValidityRate, 1);
  assert.equal(summary.groundingRate, 1);
  assert.equal(summary.phaseDependencyValidityRate, 1);
});
