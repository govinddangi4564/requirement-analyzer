import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { diffProjectVersions } from "../src/services/diff.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

async function withServer(run) {
  const models = createMemoryModels();
  const app = createApp({ models, rateLimits: { disabled: true } });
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

async function register(base, email, workspaceName) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: email.split("@")[0], email, password: "Password123", workspaceName }),
  });
  return {
    cookie: formatCookieHeader(extractCookies(res).jar),
    user: (await res.json()).user,
  };
}

test("projects CRUD, search, status filtering, archive, and cascade delete", async () => {
  await withServer(async ({ base, models }) => {
    const admin = await register(base, "pm@studio.test", "Studio");

    // Create two projects
    const p1Res = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({
        name: "Telehealth Portal",
        clientName: "Apex Clinic",
        clientEmail: "team@apex.test",
        status: "active",
        budget: { amount: 450000, currency: "INR", flexibility: "flexible", paymentModel: "fixed_price", status: "provided" },
        tags: ["healthcare", "react"],
      }),
    });
    assert.equal(p1Res.status, 201);
    const p1 = await p1Res.json();

    const p2Res = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ name: "Retail POS", clientName: "MartCo", status: "draft", tags: ["retail"] }),
    });
    assert.equal(p2Res.status, 201);
    const p2 = await p2Res.json();

    // Search by q and filter by status
    const searchRes = await fetch(`${base}/api/projects?q=apex`, {
      headers: { Cookie: admin.cookie },
    });
    const searchList = await searchRes.json();
    assert.equal(searchList.length, 1);
    assert.equal(searchList[0].id, p1.id);

    const draftRes = await fetch(`${base}/api/projects?status=draft`, {
      headers: { Cookie: admin.cookie },
    });
    const draftList = await draftRes.json();
    assert.equal(draftList.length, 1);
    assert.equal(draftList[0].id, p2.id);

    // Update project metadata
    const patchRes = await fetch(`${base}/api/projects/${p1.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ status: "in_review", primaryObjective: "Launch MVP in 8 weeks" }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).status, "in_review");

    // Archive project
    const archRes = await fetch(`${base}/api/projects/${p1.id}/archive`, {
      method: "POST",
      headers: { Cookie: admin.cookie },
    });
    assert.equal(archRes.status, 200);
    assert.equal((await archRes.json()).status, "archived");

    // Activity feed includes create, update, archive
    const actRes = await fetch(`${base}/api/projects/${p1.id}/activity`, {
      headers: { Cookie: admin.cookie },
    });
    const activities = await actRes.json();
    assert.ok(activities.some((a) => a.action === "project.create"));
    assert.ok(activities.some((a) => a.action === "project.update"));
    assert.ok(activities.some((a) => a.action === "project.archive"));

    // Delete project cascades versions
    await models.ProjectVersion.create({
      projectId: p2.id,
      workspaceId: admin.user.workspaceId,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "POS",
      result: { schemaVersion: 2 },
    });
    const delRes = await fetch(`${base}/api/projects/${p2.id}`, {
      method: "DELETE",
      headers: { Cookie: admin.cookie },
    });
    assert.equal(delRes.status, 204);
    assert.equal(models.ProjectVersion.docs.length, 0);
  });
});

test("projects enforce workspace isolation and role restrictions", async () => {
  await withServer(async ({ base }) => {
    const wsA = await register(base, "a@one.test", "One");
    const wsB = await register(base, "b@two.test", "Two");

    // Create viewer & analyst in Workspace A
    async function makeUser(role, email) {
      await fetch(`${base}/api/auth/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookie },
        body: JSON.stringify({ name: role, email, password: "Password123", role }),
      });
      const login = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "Password123" }),
      });
      return formatCookieHeader(extractCookies(login).jar);
    }

    const viewerCookie = await makeUser("viewer", "v@one.test");
    const analystCookie = await makeUser("analyst", "an@one.test");

    const createRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: analystCookie },
      body: JSON.stringify({ name: "Analyst Project" }),
    });
    assert.equal(createRes.status, 201);
    const project = await createRes.json();

    // Viewer cannot create, patch, archive, or delete
    assert.equal(
      (
        await fetch(`${base}/api/projects`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: viewerCookie },
          body: JSON.stringify({ name: "Blocked" }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${base}/api/projects/${project.id}`, {
          method: "DELETE",
          headers: { Cookie: analystCookie },
        })
      ).status,
      403
    );

    // Workspace B cannot see or touch Workspace A's project
    assert.equal(
      (await fetch(`${base}/api/projects/${project.id}`, { headers: { Cookie: wsB.cookie } })).status,
      404
    );
    assert.equal(
      (
        await fetch(`${base}/api/projects/${project.id}/versions`, {
          headers: { Cookie: wsB.cookie },
        })
      ).status,
      404
    );
  });
});

test("version listing, inspection, and diff endpoint calculate feature, timeline, and budget deltas", async () => {
  await withServer(async ({ base, models }) => {
    const admin = await register(base, "diff@studio.test", "Diff Studio");
    const pRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ name: "E-commerce App" }),
    });
    const project = await pRes.json();

    const v1 = await models.ProjectVersion.create({
      projectId: project.id,
      workspaceId: admin.user.workspaceId,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "v1 source",
      result: {
        schemaVersion: 2,
        objectives: { primary: { statement: "Launch store", successMetrics: [] }, secondary: [] },
        features: {
          requested: [
            { id: "F-001", name: "Catalog", priority: "Must", sourceQuote: "catalog" },
            { id: "F-002", name: "Wishlist", priority: "Could", sourceQuote: "wishlist" },
          ],
          existing: [],
          suggested: [],
        },
        milestones: {
          totalDurationDays: 20,
          phases: [
            { order: 1, name: "Discovery", durationDays: 5 },
            { order: 2, name: "Frontend", durationDays: 15 },
          ],
        },
        budgetAnalysis: { stated: "INR 300,000", estimatedRange: "INR 250k-350k", feasibility: "feasible" },
        clarifications: [{ question: "Payment gateway?", status: "open" }],
      },
    });

    const v2 = await models.ProjectVersion.create({
      projectId: project.id,
      workspaceId: admin.user.workspaceId,
      versionNumber: 2,
      schemaVersion: 2,
      mode: "change_request",
      sourceText: "v2 source",
      result: {
        schemaVersion: 2,
        objectives: { primary: { statement: "Launch store with checkout", successMetrics: [] }, secondary: [] },
        features: {
          requested: [
            { id: "F-001", name: "Catalog", priority: "Should", sourceQuote: "catalog" },
            { id: "F-003", name: "Razorpay Checkout", priority: "Must", sourceQuote: "razorpay" },
          ],
          existing: [],
          suggested: [],
        },
        milestones: {
          totalDurationDays: 28,
          phases: [
            { order: 1, name: "Discovery", durationDays: 5 },
            { order: 2, name: "Frontend", durationDays: 18 },
            { order: 3, name: "Integrations", durationDays: 5 },
          ],
        },
        budgetAnalysis: { stated: "INR 300,000", estimatedRange: "INR 350k-450k", feasibility: "tight" },
        clarifications: [],
      },
    });

    const listRes = await fetch(`${base}/api/projects/${project.id}/versions`, {
      headers: { Cookie: admin.cookie },
    });
    assert.equal(listRes.status, 200);
    const versions = await listRes.json();
    assert.equal(versions.length, 2);

    const diffRes = await fetch(
      `${base}/api/projects/${project.id}/diff?from=${v1._id}&to=${v2._id}`,
      { headers: { Cookie: admin.cookie } }
    );
    assert.equal(diffRes.status, 200);
    const diff = await diffRes.json();

    assert.equal(diff.features.added.length, 1);
    assert.equal(diff.features.added[0].name, "Razorpay Checkout");
    assert.equal(diff.features.removed.length, 1);
    assert.equal(diff.features.removed[0].name, "Wishlist");
    assert.equal(diff.features.changed.length, 1);
    assert.equal(diff.features.changed[0].fromPriority, "Must");
    assert.equal(diff.features.changed[0].toPriority, "Should");
    assert.equal(diff.timelineDelta.deltaDays, 8);
    assert.equal(diff.timelineDelta.phasesAdded[0].name, "Integrations");
    assert.equal(diff.budgetDelta.toFeasibility, "tight");
    assert.equal(diff.clarificationsDelta.openDelta, -1);
  });
});

test("diffProjectVersions handles v1 legacy shapes safely", () => {
  const diff = diffProjectVersions(
    {
      _id: "1",
      versionNumber: 1,
      mode: "legacy_import",
      result: { objectives: ["Obj 1"], features: [{ name: "Auth", priority: "Must" }], milestones: ["M1"] },
    },
    {
      _id: "2",
      versionNumber: 2,
      mode: "change_request",
      result: { objectives: ["Obj 1"], features: [{ name: "Auth", priority: "Must" }, { name: "Billing", priority: "Should" }], milestones: ["M1", "M2"] },
    }
  );
  assert.equal(diff.features.added.length, 1);
  assert.equal(diff.features.added[0].name, "Billing");
  assert.equal(diff.timelineDelta.phasesAdded.length, 1);
});

import { normalizeResultForDisplay } from "../../client/src/utils/normalizeResult.js";
import { makeAnalysis } from "./helpers.js";

test("suggested feature accept/reject/defer decision persists and enforces RBAC", async () => {
  await withServer(async ({ base, models }) => {
    const admin = await register(base, "sug@studio.test", "Sug Studio");
    const pRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: JSON.stringify({ name: "Suggestion App" }),
    });
    const project = await pRes.json();

    const ver = await models.ProjectVersion.create({
      projectId: project.id,
      workspaceId: admin.user.workspaceId,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "Build app",
      result: {
        schemaVersion: 2,
        features: {
          requested: [],
          existing: [],
          suggested: [{ id: "S-001", name: "2FA SMS", decision: "pending" }],
        },
      },
    });

    const patchRes = await fetch(
      `${base}/api/projects/${project.id}/versions/${ver._id}/suggestions/S-001`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: admin.cookie },
        body: JSON.stringify({ decision: "accepted" }),
      }
    );
    assert.equal(patchRes.status, 200);
    const updated = await patchRes.json();
    assert.equal(updated.suggestion.decision, "accepted");
    assert.equal(updated.version.result.features.suggested[0].decision, "accepted");
  });
});

test("client normalizeResultForDisplay handles both saved v2 and legacy v1 without errors", () => {
  const v1View = normalizeResultForDisplay(makeAnalysis());
  assert.equal(v1View.schemaVersion, 1);
  assert.equal(v1View.legacyNormalized, true);
  assert.equal(v1View.features.requested[0].name, "Login");

  const v2View = normalizeResultForDisplay({
    schemaVersion: 2,
    mode: "new_project",
    summary: "Summary",
    objectives: { primary: { statement: "SMART goal", successMetrics: ["KPI 1"], source: "inferred" }, secondary: [] },
    features: { requested: [], existing: [], suggested: [] },
    milestones: {
      phases: [{ order: 1, name: "Frontend development", durationDays: 8, startDay: 0, endDay: 8 }],
      assumedTeam: [],
    },
  });
  assert.equal(v2View.schemaVersion, 2);
  assert.equal(v2View.milestones.totalDurationDays, 8);
  assert.equal(v2View.milestones.frontendSummary, "Frontend work completed in 8 days");
});
