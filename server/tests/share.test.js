import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { finalizeAnalysisV2 } from "../src/schemas/analysisV2.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

function makeV2() {
  const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/d2c-hinglish-new.json", import.meta.url), "utf8")
  );
  return finalizeAnalysisV2({
    stageA: fixture.stageA,
    stageB: fixture.stageB,
    stageC: fixture.stageC,
    mode: fixture.mode,
  });
}

async function setupProjectFixture() {
  const models = createMemoryModels();
  const app = createApp({ models, rateLimits: { disabled: true } });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const reg = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Owner", email: "owner@share.test", password: "Password123", workspaceName: "Share Org" }),
  });
  const ownerData = await reg.json();
  const cookie = formatCookieHeader(extractCookies(reg).jar);

  const pRes = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      name: "D2C Storefront",
      clientName: "Ethnic Brand",
      budget: { status: "provided", amount: 350000, currency: "INR" },
    }),
  });
  const project = await pRes.json();

  const ver = await models.ProjectVersion.create({
    projectId: project.id,
    workspaceId: project.workspaceId,
    versionNumber: 1,
    schemaVersion: 2,
    mode: "new_project",
    sourceText: "CONFIDENTIAL INTERNAL TRANSCRIPT",
    result: makeV2(),
    createdBy: ownerData.user.id,
  });
  await models.Project.updateOne({ _id: project.id }, { $set: { currentVersionId: ver._id } });

  return { server, base, models, cookie, project, version: ver };
}

test("share link redacts internal fields, enforces password/expiry/revocation, and accepts client clarification answers", async () => {
  const { server, base, models, cookie, project, version } = await setupProjectFixture();
  try {
    // Add an internal section comment first
    const commentRes = await fetch(
      `${base}/api/projects/${project.id}/versions/${version._id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ section: "budget", body: "Internal margin is 35%" }),
      }
    );
    assert.equal(commentRes.status, 201);

    // Create default restricted share link (no risks, no budget, no internal)
    const createShare = await fetch(`${base}/api/projects/${project.id}/share`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ expiresInDays: 7 }),
    });
    assert.equal(createShare.status, 201);
    const { token, shareLink } = await createShare.json();
    assert.ok(token.length >= 32);

    // Public GET succeeds without auth and NEVER leaks internal fields
    const pubRes = await fetch(`${base}/api/share/${token}`);
    assert.equal(pubRes.status, 200);
    const pubData = await pubRes.json();

    assert.equal(pubData.project.name, "D2C Storefront");
    assert.equal(pubData.project.budget, undefined);
    assert.equal(pubData.result.budgetAnalysis.stated, null);
    assert.deepEqual(pubData.result.risks, []);
    assert.deepEqual(pubData.result.features.suggested, []);
    assert.deepEqual(pubData.result.assumptions, []);
    assert.equal(pubData.version.sourceText, undefined);
    assert.equal(pubData.version.comments, undefined);
    assert.equal(JSON.stringify(pubData).includes("CONFIDENTIAL INTERNAL TRANSCRIPT"), false);
    assert.equal(JSON.stringify(pubData).includes("Internal margin is 35%"), false);

    // Client answers clarification C-001 without logging in
    const ansRes = await fetch(`${base}/api/share/${token}/clarifications/C-001`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ answer: "We use MSG91 account.", responderName: "Riya" }),
    });
    assert.equal(ansRes.status, 200);
    const ansData = await ansRes.json();
    assert.equal(ansData.result.clarifications[0].status, "answered");
    assert.equal(ansData.result.clarifications[0].answer, "We use MSG91 account.");

    // Revoking link causes 410 Gone
    const revRes = await fetch(`${base}/api/projects/${project.id}/share/${shareLink.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(revRes.status, 200);

    const afterRevoke = await fetch(`${base}/api/share/${token}`);
    assert.equal(afterRevoke.status, 410);

    // Expired link returns 410
    const expShare = await (
      await fetch(`${base}/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ expiresInDays: 1 }),
      })
    ).json();
    await models.ShareLink.updateOne(
      { _id: expShare.shareLink.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } }
    );
    assert.equal((await fetch(`${base}/api/share/${expShare.token}`)).status, 410);

    // Unknown token returns 404
    assert.equal((await fetch(`${base}/api/share/does-not-exist-token`)).status, 404);

    // Password-protected link requires password
    const pwShare = await (
      await fetch(`${base}/api/projects/${project.id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ password: "client-secret", includeBudget: true, includeRisks: true }),
      })
    ).json();

    const noPw = await fetch(`${base}/api/share/${pwShare.token}`);
    assert.equal(noPw.status, 401);
    assert.equal((await noPw.json()).passwordRequired, true);

    const wrongPw = await fetch(`${base}/api/share/${pwShare.token}/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "wrong" }),
    });
    assert.equal(wrongPw.status, 401);

    const rightPw = await fetch(`${base}/api/share/${pwShare.token}/access`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "client-secret" }),
    });
    assert.equal(rightPw.status, 200);
    const unlocked = await rightPw.json();
    assert.ok(unlocked.project.budget);
    assert.ok(unlocked.result.risks.length > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("internal comments, RBAC, and audit log endpoints behave accurately", async () => {
  const { server, base, cookie, project, version } = await setupProjectFixture();
  try {
    // Create an analyst and viewer
    await fetch(`${base}/api/auth/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Viewer", email: "v@share.test", password: "Password123", role: "viewer" }),
    });
    const viewerCookie = formatCookieHeader(
      extractCookies(
        await fetch(`${base}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "v@share.test", password: "Password123" }),
        })
      ).jar
    );

    // Viewer cannot post internal comments or read workspace audit logs
    const vPost = await fetch(
      `${base}/api/projects/${project.id}/versions/${version._id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: viewerCookie },
        body: JSON.stringify({ section: "summary", body: "Test" }),
      }
    );
    assert.equal(vPost.status, 403);
    assert.equal(
      (await fetch(`${base}/api/audit-logs`, { headers: { Cookie: viewerCookie } })).status,
      403
    );

    // Admin adds & deletes comment and views audit logs
    const cRes = await fetch(
      `${base}/api/projects/${project.id}/versions/${version._id}/comments`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ section: "milestones", body: "Check phase 3 dependencies" }),
      }
    );
    assert.equal(cRes.status, 201);
    const { comment } = await cRes.json();

    const delRes = await fetch(
      `${base}/api/projects/${project.id}/versions/${version._id}/comments/${comment.commentId}`,
      { method: "DELETE", headers: { Cookie: cookie } }
    );
    assert.equal(delRes.status, 200);
    assert.equal((await delRes.json()).comments.length, 0);

    const auditRes = await fetch(`${base}/api/audit-logs`, { headers: { Cookie: cookie } });
    assert.equal(auditRes.status, 200);
    const logs = await auditRes.json();
    assert.ok(logs.some((l) => l.action === "version.comment_added"));
    assert.ok(logs.some((l) => l.action === "version.comment_deleted"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
