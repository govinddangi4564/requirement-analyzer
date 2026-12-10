import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

test("answering clarifications and re-analysing produces a new version with fewer open items", async () => {
  const models = createMemoryModels();
  let callCount = 0;
  let capturedReanalyseOptions = null;

  const analyzeMock = async (sourceText, options) => {
    callCount += 1;
    if (callCount === 1) {
      return {
        schemaVersion: 2,
        mode: "new_project",
        summary: "Initial booking portal brief",
        objectives: { primary: { statement: "Launch booking portal", successMetrics: [], source: "inferred" }, secondary: [] },
        features: {
          requested: [{ id: "F-001", name: "Booking", priority: "Must", sourceQuote: "online booking", relation: "new", relatedExistingFeatureId: null, acceptanceCriteria: [] }],
          existing: [],
          suggested: [{ id: "S-001", name: "Calendar Sync", description: "Sync Google Calendar", businessValue: "Saves time", userStories: [], acceptanceCriteria: [], complexity: "M", effortDays: 3, dependencies: [], risks: [], decision: "pending" }],
        },
        impactOnExisting: [],
        technicalRequirements: [],
        stack: [],
        milestones: { phases: [{ order: 1, name: "Discovery", durationDays: 3, dependsOn: [0], tasks: [] }], assumedTeam: [], totalDurationDays: 3, totalEffortPersonDays: 3 },
        assetRequests: [],
        budgetAnalysis: { stated: null, estimatedRange: "TBD", feasibility: "unknown", notes: "" },
        risks: [],
        assumptions: [],
        clarifications: [
          { id: "C-001", question: "What is the approved budget?", category: "budget", whyItMatters: "Scope control", severity: "blocking", suggestedDefault: "MVP", status: "open", answer: "" },
          { id: "C-002", question: "Which SMS provider?", category: "integrations", whyItMatters: "OTP", severity: "important", suggestedDefault: "Twilio", status: "open", answer: "" },
        ],
        confidence: { score: 70, reasons: ["Pending budget & SMS provider"] },
      };
    }

    capturedReanalyseOptions = options;
    // Model consumes authoritative answers and drops resolved open items
    const unresolved = [];
    if (!options.answers.some((a) => a.id === "C-002")) {
      unresolved.push({
        id: "C-002",
        question: "Which SMS provider?",
        category: "integrations",
        whyItMatters: "OTP",
        severity: "important",
        suggestedDefault: "Twilio",
        status: "open",
        answer: "",
      });
    }
    return {
      schemaVersion: 2,
      mode: "new_project",
      summary: "Updated booking portal brief with confirmed budget and Calendar Sync",
      objectives: { primary: { statement: "Launch booking portal", successMetrics: [], source: "inferred" }, secondary: [] },
      features: {
        requested: [{ id: "F-001", name: "Booking", priority: "Must", sourceQuote: "online booking", relation: "new", relatedExistingFeatureId: null, acceptanceCriteria: [] }],
        existing: [],
        suggested: [],
      },
      impactOnExisting: [],
      technicalRequirements: [],
      stack: [],
      milestones: { phases: [{ order: 1, name: "Discovery & Calendar Sync", durationDays: 5, dependsOn: [0], tasks: [] }], assumedTeam: [], totalDurationDays: 5, totalEffortPersonDays: 5 },
      assetRequests: [],
      budgetAnalysis: { stated: "INR 400,000", estimatedRange: "INR 350k-450k", feasibility: "feasible", notes: "" },
      risks: [],
      assumptions: [],
      clarifications: unresolved,
      confidence: { score: 90, reasons: ["Budget and SMS confirmed"] },
    };
  };

  const app = createApp({
    models,
    services: { analyze: analyzeMock },
    rateLimits: { disabled: true },
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const regRes = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "PM", email: "pm@clar.test", password: "Password123", workspaceName: "Clar Org" }),
    });
    const cookie = formatCookieHeader(extractCookies(regRes).jar);

    // Create project with skipped budget -> v1 has 2 open clarifications
    const createRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        name: "Clinic Booking",
        budget: { status: "not_provided", currency: "INR" },
        initialAnalysis: { text: "Need online booking portal." },
      }),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();
    const v1Id = project.currentVersion.id;
    assert.equal(project.currentVersion.result.clarifications.length, 2);

    // Accept S-001 suggestion
    const sugRes = await fetch(`${base}/api/projects/${project.id}/versions/${v1Id}/suggestions/S-001`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ decision: "accepted" }),
    });
    assert.equal(sugRes.status, 200);

    // Answer both clarifications
    const c1Res = await fetch(`${base}/api/projects/${project.id}/versions/${v1Id}/clarifications/C-001`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ answer: "Approved INR 400,000 fixed budget", status: "answered" }),
    });
    assert.equal(c1Res.status, 200);
    assert.equal((await c1Res.json()).clarification.status, "answered");

    const c2Res = await fetch(`${base}/api/projects/${project.id}/versions/${v1Id}/clarifications/C-002`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ answer: "Use MSG91 for SMS OTP", severity: "nice_to_have" }),
    });
    assert.equal(c2Res.status, 200);
    const c2Data = await c2Res.json();
    assert.equal(c2Data.clarification.status, "answered");
    assert.equal(c2Data.clarification.severity, "nice_to_have");

    // Re-analyse with answers -> creates v2 with 0 open clarifications
    const reRes = await fetch(`${base}/api/projects/${project.id}/reanalyse`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(reRes.status, 201);
    const reData = await reRes.json();

    assert.equal(reData.version.versionNumber, 2);
    assert.equal(reData.version.mode, "reanalysis");
    assert.equal(reData.version.parentVersionId, v1Id);
    assert.equal(reData.version.result.clarifications.length, 0);
    assert.equal(capturedReanalyseOptions.answers.length, 2);
    assert.equal(capturedReanalyseOptions.acceptedSuggestions.length, 1);
    assert.equal(capturedReanalyseOptions.acceptedSuggestions[0].id, "S-001");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
