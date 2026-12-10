import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { ApprovalRecord } from "../src/models/ApprovalRecord.js";
import { toMinorUnits } from "../src/services/pricing.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

async function withServer(appOptions, run) {
  const models = appOptions.models || createMemoryModels();
  const app = createApp({
    models,
    rateLimits: { disabled: true },
    ...appOptions,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await run({ base, models });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function registerUser(base, { name, email, workspaceName }) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, email, password: "Password123", workspaceName }),
  });
  return { cookies: formatCookieHeader(extractCookies(res).jar), data: await res.json() };
}

test("R8 Mongoose ApprovalRecord schema blocks updates for strict immutability", async () => {
  let errCaught = null;
  try {
    await ApprovalRecord.findOneAndUpdate({ _id: "507f1f77bcf86cd799439011" }, { $set: { status: "approved" } });
  } catch (err) {
    errCaught = err;
  }
  assert.ok(errCaught);
  assert.match(errCaught.message, /immutable/i);
});

test("R8 approval workflow locks baseline, blocks in-place mutation of approved version, computes CR deltas, and hides internal fields on share links", async () => {
  await withServer({ featureFlags: { FEATURE_APPROVALS: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "ooff@r8.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/projects/507f1f77bcf86cd799439011/approvals`, {
      headers: { Cookie: cookies },
    });
    assert.equal(res.status, 404);
  });

  await withServer({}, async ({ base, models }) => {
    const wsA = await registerUser(base, {
      name: "Admin A",
      email: "admina@r8.test",
      workspaceName: "Alpha",
    });
    const wsB = await registerUser(base, {
      name: "Admin B",
      email: "adminb@r8.test",
      workspaceName: "Beta",
    });

    await models.RateCard.create({
      workspaceId: wsA.data.user.workspaceId,
      role: "Engineer",
      billingUnit: "daily",
      hoursPerDay: 8,
      rateMinor: toMinorUnits(10000),
      currency: "INR",
      isDefault: true,
    });

    const proj = await models.Project.create({
      workspaceId: wsA.data.user.workspaceId,
      name: "Client Portal",
      createdBy: wsA.data.user.id,
      status: "active",
    });

    const v1 = await models.ProjectVersion.create({
      workspaceId: wsA.data.user.workspaceId,
      projectId: proj._id,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "Build auth",
      result: {
        schemaVersion: 2,
        mode: "new_project",
        summary: "v1 summary",
        objectives: { primary: { statement: "Launch auth", successMetrics: [], source: "client_stated" }, secondary: [] },
        features: {
          requested: [{ id: "F-001", name: "Login", priority: "Must", sourceQuote: "Need login" }],
          existing: [],
          suggested: [{ id: "S-001", name: "SSO", description: "SSO", decision: "pending", effortDays: 2, complexity: "S" }],
        },
        milestones: { totalDurationDays: 5, phases: [{ order: 1, name: "Build", durationDays: 5, ownerRole: "Engineer" }] },
        risks: [{ risk: "INTERNAL RISK DO NOT EXPOSE", likelihood: "high", impact: "high", mitigation: "Secret" }],
        clarifications: [{ id: "C-001", question: "Custom domain?", status: "open" }],
      },
    });
    await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: v1._id } });

    // Submit v1 for review
    const subRes = await fetch(`${base}/api/projects/${proj._id}/versions/${v1._id}/submit-review`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({ notes: "Ready for client signoff" }),
    });
    assert.equal(subRes.status, 201);

    // Create client share link keeping risks/budget/internal hidden
    const shareRes = await fetch(`${base}/api/projects/${proj._id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({ includeInternal: false, includeRisks: false, includeBudget: false }),
    });
    const shareCreated = await shareRes.json();

    // Client approves through public share link
    const approveRes = await fetch(`${base}/api/share/${shareCreated.token}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        reviewerName: "Client VP",
        reviewerEmail: "vp@client.test",
        decision: "approved",
        notes: "Approved MVP baseline",
      }),
    });
    assert.equal(approveRes.status, 201);
    const approveData = await approveRes.json();
    assert.equal(approveData.approval.status, "approved");
    assert.equal(approveData.approval.baselineLocked, true);
    assert.match(approveData.approval.approvalNotice, /not a legal e-signature/i);
    // Strict client share redaction: internal risk / budget / email / ipHash must NOT leak
    assert.deepEqual(approveData.payload.result.risks, []);
    assert.equal("reviewerEmail" in approveData.approval, false);
    assert.equal("ipHash" in approveData.approval, false);

    // Verify stored ApprovalRecord is immutable even on direct model calls
    const storedRec = models.ApprovalRecord.docs.find((d) => d.status === "approved");
    assert.ok(storedRec.ipHash && storedRec.ipHash.length > 20);
    await assert.rejects(
      () => models.ApprovalRecord.updateOne({ _id: storedRec._id }, { $set: { status: "changes_requested" } }),
      /immutable/i
    );

    // Attempting to mutate approved baseline version in-place must return 409 Conflict
    const mutateClarRes = await fetch(
      `${base}/api/projects/${proj._id}/versions/${v1._id}/clarifications/C-001`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ status: "answered", answer: "Try mutating locked baseline" }),
      }
    );
    assert.equal(mutateClarRes.status, 409);

    // Creating a new version v2 and logging a Change Request against baseline calculates accurate delta
    const v2 = await models.ProjectVersion.create({
      workspaceId: wsA.data.user.workspaceId,
      projectId: proj._id,
      versionNumber: 2,
      schemaVersion: 2,
      mode: "change_request",
      sourceText: "Add dashboard",
      result: {
        schemaVersion: 2,
        mode: "change_request",
        summary: "v2 summary",
        objectives: { primary: { statement: "Launch auth + dash", successMetrics: [], source: "client_stated" }, secondary: [] },
        features: {
          requested: [
            { id: "F-001", name: "Login", priority: "Must", sourceQuote: "Need login" },
            { id: "F-002", name: "Analytics Dashboard", priority: "Must", sourceQuote: "Add dashboard" },
          ],
          existing: [],
          suggested: [],
        },
        milestones: { totalDurationDays: 9, phases: [{ order: 1, name: "Build", durationDays: 9, ownerRole: "Engineer" }] },
      },
    });

    const crRes = await fetch(`${base}/api/projects/${proj._id}/change-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
      body: JSON.stringify({
        targetVersionId: String(v2._id),
        title: "CR-1: Add Dashboard",
        description: "Client requested analytics widget post-baseline",
      }),
    });
    assert.equal(crRes.status, 201);
    const cr = (await crRes.json()).changeRequest;
    assert.equal(cr.scopeDeltaSummary.addedFeaturesCount, 1);
    assert.equal(cr.timeImpactDays, 4);
    assert.ok(cr.costImpactMinor > 0);

    // Scope growth series & IDOR verification
    const summaryRes = await fetch(`${base}/api/projects/${proj._id}/approvals`, {
      headers: { Cookie: wsA.cookies },
    });
    const summaryData = await summaryRes.json();
    assert.equal(summaryData.baselineVersionNumber, 1);
    assert.equal(summaryData.scopeGrowthSeries.length, 2);
    assert.equal(summaryData.scopeGrowthSeries[1].scopeDelta, 1);

    const idorRes = await fetch(`${base}/api/projects/${proj._id}/approvals`, {
      headers: { Cookie: wsB.cookies },
    });
    assert.equal(idorRes.status, 404);
  });
});
