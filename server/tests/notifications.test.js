import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import {
  createUnsubscribeToken,
  hashApiKey,
  signWebhookPayload,
  verifyUnsubscribeToken,
  verifyWebhookSignature,
} from "../src/services/notifications.js";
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

test("R9 webhook HMAC signing verifies valid timestamps and rejects tampering & replay outside tolerance window", () => {
  const payload = JSON.stringify({ event: "approval.approved", version: 1 });
  const secret = "whsec_test_secret";
  const nowSec = 1700000000;

  const { signatureHeader } = signWebhookPayload({
    payloadString: payload,
    secret,
    timestampSeconds: nowSec,
  });

  assert.equal(
    verifyWebhookSignature({ payloadString: payload, signatureHeader, secret, nowSeconds: nowSec + 100 }).valid,
    true
  );

  // Tampered body
  assert.equal(
    verifyWebhookSignature({
      payloadString: JSON.stringify({ event: "approval.approved", version: 99 }),
      signatureHeader,
      secret,
      nowSeconds: nowSec + 100,
    }).valid,
    false
  );

  // Replay outside 5-minute tolerance window (400s old)
  const replay = verifyWebhookSignature({
    payloadString: payload,
    signatureHeader,
    secret,
    toleranceSeconds: 300,
    nowSeconds: nowSec + 400,
  });
  assert.equal(replay.valid, false);
  assert.match(replay.reason, /tolerance/i);
});

test("R9 unsubscribe token signing verifies cleanly and rejects tampering", () => {
  const tok = createUnsubscribeToken({ userId: "u1", workspaceId: "w1" });
  const parsed = verifyUnsubscribeToken(tok);
  assert.equal(parsed.u, "u1");
  assert.equal(parsed.w, "w1");
  assert.equal(verifyUnsubscribeToken(`${tok}tamper`), null);
});

test("R9 notifications, email preferences, API key hashing/scopes, and webhook retries work end to end", async () => {
  await withServer({ featureFlags: { FEATURE_NOTIFICATIONS: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "noff@r9.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/notifications`, { headers: { Cookie: cookies } });
    assert.equal(res.status, 404);
  });

  const sentEmails = [];
  const deliveredWebhooks = [];
  let webhookFailNext = true;

  await withServer(
    {
      services: {
        dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        notificationEnv: {
          RESEND_API_KEY: "test_resend_key",
          SMTP_FROM: "alerts@acme.test",
          APP_BASE_URL: "https://app.acme.test",
          CRON_SECRET: "cron-test-secret",
        },
        sendEmailFn: async (mail) => {
          sentEmails.push(mail);
          return { sent: true };
        },
        webhookFetchFn: async (url, init) => {
          if (webhookFailNext) {
            return new Response("Upstream temporarily down", { status: 503 });
          }
          deliveredWebhooks.push({ url, headers: init.headers, body: init.body });
          return new Response("OK", { status: 200 });
        },
      },
    },
    async ({ base, models }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r9.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r9.test",
        workspaceName: "Beta",
      });

      // 1. Create READ-only API key -> verify hashed at rest & write routes blocked with 403
      const readKeyRes = await fetch(`${base}/api/api-keys`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ name: "CI Read Key", scopes: ["read"] }),
      });
      assert.equal(readKeyRes.status, 201);
      const { plaintextKey, apiKey } = await readKeyRes.json();
      assert.ok(plaintextKey.startsWith("ra_live_"));
      assert.equal(models.ApiKey.docs[0].keyHash, hashApiKey(plaintextKey));

      // Use read-only API key on GET /api/projects (200) vs POST /api/projects (403)
      const apiReadRes = await fetch(`${base}/api/projects`, {
        headers: { Authorization: `Bearer ${plaintextKey}` },
      });
      assert.equal(apiReadRes.status, 200);
      assert.ok(models.ApiKey.docs[0].lastUsedAt);

      const apiWriteBlocked = await fetch(`${base}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${plaintextKey}` },
        body: JSON.stringify({ name: "Blocked" }),
      });
      assert.equal(apiWriteBlocked.status, 403);

      // Revoking key blocks subsequent GET with 401
      await fetch(`${base}/api/api-keys/${apiKey.id}`, {
        method: "DELETE",
        headers: { Cookie: wsA.cookies },
      });
      const revokedAttempt = await fetch(`${base}/api/projects`, {
        headers: { Authorization: `Bearer ${plaintextKey}` },
      });
      assert.equal(revokedAttempt.status, 401);

      // 2. Register Webhook endpoint (SSRF blocked for private URL, allowed for public)
      const ssrfWh = await fetch(`${base}/api/webhooks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ url: "http://127.0.0.1:9999/hook", events: ["approval.approved"] }),
      });
      assert.equal(ssrfWh.status, 403);

      const okWhRes = await fetch(`${base}/api/webhooks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({
          url: "https://hooks.partner.test/ra",
          events: ["clarification.answered", "approval.approved", "share.opened"],
        }),
      });
      assert.equal(okWhRes.status, 201);
      const { signingSecret } = await okWhRes.json();

      // 3. Seed project + share link -> opening & answering sends notification + failed webhook queues retry
      const proj = await models.Project.create({
        workspaceId: wsA.data.user.workspaceId,
        name: "Notif App",
        createdBy: wsA.data.user.id,
        status: "active",
      });
      const ver = await models.ProjectVersion.create({
        workspaceId: wsA.data.user.workspaceId,
        projectId: proj._id,
        versionNumber: 1,
        schemaVersion: 2,
        mode: "new_project",
        sourceText: "Build portal",
        result: {
          schemaVersion: 2,
          mode: "new_project",
          summary: "Summary",
          objectives: { primary: { statement: "Goal", successMetrics: [], source: "client_stated" }, secondary: [] },
          features: { requested: [], existing: [], suggested: [] },
          clarifications: [{ id: "C-001", question: "SSO needed?", status: "open" }],
        },
      });
      await models.Project.updateOne({ _id: proj._id }, { $set: { currentVersionId: ver._id } });
      const shareRes = await fetch(`${base}/api/projects/${proj._id}/share`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({}),
      });
      const { token } = await shareRes.json();

      await fetch(`${base}/api/share/${token}`);
      assert.ok(sentEmails.some((e) => e.subject.includes("Shared client link opened")));

      // Verify failed webhook entered retrying state
      assert.equal(models.WebhookDelivery.docs.length, 1);
      assert.equal(models.WebhookDelivery.docs[0].status, "retrying");

      // Simulate time advancing past retry window and cron retry succeeds!
      models.WebhookDelivery.docs[0].nextRetryAt = new Date(Date.now() - 1000);
      webhookFailNext = false;
      const retryRes = await fetch(`${base}/api/webhooks/process-retries`, {
        method: "POST",
        headers: { Authorization: "Bearer cron-test-secret" },
      });
      assert.equal(retryRes.status, 200);
      assert.equal((await retryRes.json()).delivered, 1);
      assert.equal(deliveredWebhooks.length, 1);

      // Verify HMAC signature of delivered payload
      const checkSig = verifyWebhookSignature({
        payloadString: deliveredWebhooks[0].body,
        signatureHeader: deliveredWebhooks[0].headers["X-RA-Signature"],
        secret: signingSecret,
      });
      assert.equal(checkSig.valid, true);

      // 4. Unsubscribe / email preferences mute non-critical emails
      const emailCountBefore = sentEmails.length;
      const unsubTok = createUnsubscribeToken({
        userId: wsA.data.user.id,
        workspaceId: wsA.data.user.workspaceId,
      });
      const unsubRes = await fetch(`${base}/api/notifications/unsubscribe?token=${encodeURIComponent(unsubTok)}`);
      assert.equal(unsubRes.status, 200);

      await fetch(`${base}/api/share/${token}/clarifications/C-001`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer: "Yes Okta", responderName: "Client Bob" }),
      });
      // Non-critical clarification email should NOT have been sent after unsubscribe
      assert.equal(sentEmails.length, emailCountBefore);

      // 5. In-app Notification Center list + read + workspace isolation (Workspace B sees 0)
      const listA = await (
        await fetch(`${base}/api/notifications`, { headers: { Cookie: wsA.cookies } })
      ).json();
      assert.ok(listA.unreadCount >= 2);
      assert.equal(listA.emailConfigured, true);

      const readAll = await fetch(`${base}/api/notifications/read-all`, {
        method: "POST",
        headers: { Cookie: wsA.cookies },
      });
      assert.equal(readAll.status, 200);
      const listAfter = await (
        await fetch(`${base}/api/notifications`, { headers: { Cookie: wsA.cookies } })
      ).json();
      assert.equal(listAfter.unreadCount, 0);

      const listB = await (
        await fetch(`${base}/api/notifications`, { headers: { Cookie: wsB.cookies } })
      ).json();
      assert.equal(listB.notifications.length, 0);
    }
  );
});
