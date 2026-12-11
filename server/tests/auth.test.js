import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { createLoginThrottle, ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME } from "../src/services/auth.js";
import { seedAdmin } from "../scripts/seed-admin.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
  makeAnalysis,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

async function withServer(appOptions, run) {
  const models = appOptions.models || createMemoryModels();
  const app = createApp({
    models,
    services: { analyze: async () => makeAnalysis() },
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

async function registerUser(base, { name, email, password = "Password123", workspaceName, headers = {} }) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ name, email, password, workspaceName }),
  });
  const cookies = extractCookies(res);
  const data = await res.json();
  return { res, data, cookies };
}

test("register hashes password with bcrypt cost 12, sets HttpOnly/SameSite/Secure cookies, and logs audit", async () => {
  await withServer({ rateLimits: { disabled: true } }, async ({ base, models }) => {
    const { res, data, cookies } = await registerUser(base, {
      name: "Admin One",
      email: "admin1@acme.test",
      workspaceName: "Acme",
      headers: { "x-forwarded-proto": "https" },
    });

    assert.equal(res.status, 201);
    assert.equal(data.user.role, "admin");
    assert.equal(data.user.workspaceName, "Acme");
    assert.ok(cookies.jar[ACCESS_COOKIE_NAME]);
    assert.ok(cookies.jar[REFRESH_COOKIE_NAME]);

    for (const rawCookie of cookies.raw) {
      assert.match(rawCookie, /HttpOnly/i);
      assert.match(rawCookie, /SameSite=Lax/i);
      assert.match(rawCookie, /Secure/i);
    }

    // Stored password hash uses bcrypt cost 12 ($2b$12$ or $2a$12$)
    assert.match(models.User.docs[0].passwordHash, /^\$2[ab]\$12\$/);
    assert.equal(models.AuditLog.docs.some((l) => l.action === "auth.register"), true);

    // Duplicate email returns 409
    const dup = await registerUser(base, {
      name: "Admin Dup",
      email: "admin1@acme.test",
    });
    assert.equal(dup.res.status, 409);
  });
});

test("refresh rotates token and revokes entire family on reuse", async () => {
  await withServer({ rateLimits: { disabled: true } }, async ({ base, models }) => {
    const { cookies: initial } = await registerUser(base, {
      name: "Rotator",
      email: "rotate@acme.test",
    });

    // /me succeeds with access token
    const meRes = await fetch(`${base}/api/auth/me`, {
      headers: { Cookie: formatCookieHeader(initial.jar) },
    });
    assert.equal(meRes.status, 200);
    assert.equal((await meRes.json()).user.email, "rotate@acme.test");

    // First refresh succeeds and issues a new refresh token
    const ref1 = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(initial.jar) },
    });
    assert.equal(ref1.status, 200);
    const ref1Cookies = extractCookies(ref1);
    assert.notEqual(ref1Cookies.jar[REFRESH_COOKIE_NAME], initial.jar[REFRESH_COOKIE_NAME]);

    // Replay of the already-rotated old refresh token triggers reuse detection (401)
    const replay = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(initial.jar) },
    });
    assert.equal(replay.status, 401);
    assert.equal(
      models.AuditLog.docs.some((l) => l.action === "auth.refresh_reuse_detected"),
      true
    );

    // And the legitimate newer token in the same family is now also revoked!
    const afterReuse = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(ref1Cookies.jar) },
    });
    assert.equal(afterReuse.status, 401);
  });
});

test("login throttles repeated failures and logout revokes refresh token", async () => {
  const loginThrottle = createLoginThrottle({ maxAttempts: 2, windowMs: 60000 });
  await withServer({ rateLimits: { disabled: true }, loginThrottle }, async ({ base }) => {
    await registerUser(base, {
      name: "User",
      email: "throttle@acme.test",
    });

    for (let i = 0; i < 2; i++) {
      const bad = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "throttle@acme.test", password: "WrongPassword1" }),
      });
      assert.equal(bad.status, 401);
    }

    const blocked = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "throttle@acme.test", password: "Password123" }),
    });
    assert.equal(blocked.status, 429);

    // Clear throttle and verify normal login + logout
    loginThrottle.clear("throttle@acme.test", "::ffff:127.0.0.1");
    loginThrottle.clear("throttle@acme.test", "127.0.0.1");

    const ok = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "throttle@acme.test", password: "Password123" }),
    });
    assert.equal(ok.status, 200);
    const loginJar = extractCookies(ok).jar;

    const logoutRes = await fetch(`${base}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(loginJar) },
    });
    assert.equal(logoutRes.status, 204);

    // Refresh after logout is rejected
    const refreshAfterLogout = await fetch(`${base}/api/auth/refresh`, {
      method: "POST",
      headers: { Cookie: formatCookieHeader(loginJar) },
    });
    assert.equal(refreshAfterLogout.status, 401);
  });
});

test("IDOR isolation: Workspace B cannot list, read, export, or delete Workspace A resources", async () => {
  await withServer({ rateLimits: { disabled: true } }, async ({ base }) => {
    const wsA = await registerUser(base, {
      name: "Alice",
      email: "alice@ws-a.test",
      workspaceName: "Workspace A",
    });
    const wsB = await registerUser(base, {
      name: "Bob",
      email: "bob@ws-b.test",
      workspaceName: "Workspace B",
    });

    const cookieA = formatCookieHeader(wsA.cookies.jar);
    const cookieB = formatCookieHeader(wsB.cookies.jar);

    // Workspace A creates an analysis
    const createRes = await fetch(`${base}/api/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieA },
      body: JSON.stringify({ text: "Users must log in with email and password." }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    // Workspace B list does not include Workspace A's analysis
    const listB = await fetch(`${base}/api/analyses`, { headers: { Cookie: cookieB } });
    assert.equal(listB.status, 200);
    assert.deepEqual(await listB.json(), []);

    // Workspace B cannot read, export, or delete Workspace A's analysis
    assert.equal(
      (await fetch(`${base}/api/analyses/${created.id}`, { headers: { Cookie: cookieB } })).status,
      404
    );
    assert.equal(
      (
        await fetch(`${base}/api/analyses/${created.id}/export.md`, {
          headers: { Cookie: cookieB },
        })
      ).status,
      404
    );
    assert.equal(
      (
        await fetch(`${base}/api/analyses/${created.id}`, {
          method: "DELETE",
          headers: { Cookie: cookieB },
        })
      ).status,
      404
    );

    // Workspace B cannot spoof x-workspace-id to Workspace A
    const spoof = await fetch(`${base}/api/analyses`, {
      headers: { Cookie: cookieB, "x-workspace-id": wsA.data.user.workspaceId },
    });
    assert.equal(spoof.status, 403);

    // Workspace B admin cannot modify Workspace A user
    const patchUser = await fetch(`${base}/api/auth/users/${wsA.data.user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookieB },
      body: JSON.stringify({ role: "viewer" }),
    });
    assert.equal(patchUser.status, 404);
  });
});

test("RBAC enforces admin, manager, analyst, and viewer restrictions", async () => {
  await withServer({ rateLimits: { disabled: true } }, async ({ base }) => {
    const admin = await registerUser(base, {
      name: "Admin",
      email: "admin@rbac.test",
      workspaceName: "RBAC Org",
    });
    const adminCookie = formatCookieHeader(admin.cookies.jar);

    async function createAndLogin(role, email) {
      const created = await fetch(`${base}/api/auth/users`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ name: role, email, password: "Password123", role }),
      });
      assert.equal(created.status, 201);
      const login = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password: "Password123" }),
      });
      assert.equal(login.status, 200);
      return formatCookieHeader(extractCookies(login).jar);
    }

    const viewerCookie = await createAndLogin("viewer", "viewer@rbac.test");
    const analystCookie = await createAndLogin("analyst", "analyst@rbac.test");
    const managerCookie = await createAndLogin("manager", "manager@rbac.test");

    // Analyst creates an analysis; viewer cannot
    const viewerCreate = await fetch(`${base}/api/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: viewerCookie },
      body: JSON.stringify({ text: "Users must log in." }),
    });
    assert.equal(viewerCreate.status, 403);

    const analystCreate = await fetch(`${base}/api/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: analystCookie },
      body: JSON.stringify({ text: "Users must log in." }),
    });
    assert.equal(analystCreate.status, 201);
    const { id } = await analystCreate.json();

    // Viewer can read and export, cannot list workspace users
    assert.equal(
      (await fetch(`${base}/api/analyses/${id}`, { headers: { Cookie: viewerCookie } })).status,
      200
    );
    assert.equal(
      (await fetch(`${base}/api/analyses/${id}/export.md`, { headers: { Cookie: viewerCookie } }))
        .status,
      200
    );
    assert.equal(
      (await fetch(`${base}/api/auth/users`, { headers: { Cookie: viewerCookie } })).status,
      403
    );

    // Analyst cannot delete or create workspace users
    assert.equal(
      (
        await fetch(`${base}/api/analyses/${id}`, {
          method: "DELETE",
          headers: { Cookie: analystCookie },
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${base}/api/auth/users`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: analystCookie },
          body: JSON.stringify({
            name: "X",
            email: "x@rbac.test",
            password: "Password123",
            role: "viewer",
          }),
        })
      ).status,
      403
    );

    // Manager can list users and delete analyses, cannot create users
    assert.equal(
      (await fetch(`${base}/api/auth/users`, { headers: { Cookie: managerCookie } })).status,
      200
    );
    assert.equal(
      (
        await fetch(`${base}/api/auth/users`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: managerCookie },
          body: JSON.stringify({
            name: "Y",
            email: "y@rbac.test",
            password: "Password123",
            role: "viewer",
          }),
        })
      ).status,
      403
    );
    assert.equal(
      (
        await fetch(`${base}/api/analyses/${id}`, {
          method: "DELETE",
          headers: { Cookie: managerCookie },
        })
      ).status,
      204
    );
  });
});

test("rate limiters return 429 on auth and analyze endpoints, and CORS rejects disallowed origins", async () => {
  await withServer(
    {
      corsOrigin: "https://app.example.com",
      rateLimits: { authMax: 2, analyzeMax: 1, generalMax: 50 },
    },
    async ({ base }) => {
      // Helmet sets security headers
      const health = await fetch(`${base}/api/health`);
      assert.equal(health.headers.get("x-content-type-options"), "nosniff");

      // Disallowed CORS origin rejected with 403
      const badCors = await fetch(`${base}/api/health`, {
        headers: { Origin: "https://evil.example.com" },
      });
      assert.equal(badCors.status, 403);

      // Allowed CORS origin succeeds
      const goodCors = await fetch(`${base}/api/health`, {
        headers: { Origin: "https://app.example.com" },
      });
      assert.equal(goodCors.status, 200);
      assert.equal(goodCors.headers.get("access-control-allow-origin"), "https://app.example.com");

      // Same-origin browser requests succeed automatically (e.g., on Vercel deployments)
      const sameOriginRes = await fetch(`${base}/api/health`, {
        headers: { Origin: base },
      });
      assert.equal(sameOriginRes.status, 200);

      // Trailing slashes in CORS_ORIGIN are normalized properly
      await withServer({ corsOrigin: "https://trailing.example.com/" }, async ({ base: b2 }) => {
        const res2 = await fetch(`${b2}/api/health`, {
          headers: { Origin: "https://trailing.example.com" },
        });
        assert.equal(res2.status, 200);
      });

      // Auth rate limit (authMax=2) triggers 429 on 3rd request
      const reg = await registerUser(base, {
        name: "Rate User",
        email: "rate@example.com",
      });
      assert.equal(reg.res.status, 201);
      const cookie = formatCookieHeader(reg.cookies.jar);

      const login2 = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "rate@example.com", password: "Password123" }),
      });
      assert.equal(login2.status, 200);

      const auth3 = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "rate@example.com", password: "Password123" }),
      });
      assert.equal(auth3.status, 429);

      // Analyze rate limit (analyzeMax=1) triggers 429 on 2nd request
      const analyze1 = await fetch(`${base}/api/analyses`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ text: "Analyze one" }),
      });
      assert.equal(analyze1.status, 201);

      const analyze2 = await fetch(`${base}/api/analyses`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ text: "Analyze two" }),
      });
      assert.equal(analyze2.status, 429);
    }
  );
});

test("seedAdmin creates initial admin idempotently from parameters/env", async () => {
  const models = createMemoryModels();
  const quiet = { info() {} };

  const first = await seedAdmin({
    UserModel: models.User,
    WorkspaceModel: models.Workspace,
    AuditLogModel: models.AuditLog,
    email: "boss@company.test",
    password: "Password123",
    name: "Boss",
    workspaceName: "HQ",
    logger: quiet,
  });
  assert.equal(first.created, true);
  assert.equal(models.User.docs.length, 1);
  assert.equal(models.User.docs[0].role, "admin");

  const second = await seedAdmin({
    UserModel: models.User,
    WorkspaceModel: models.Workspace,
    AuditLogModel: models.AuditLog,
    email: "boss@company.test",
    password: "Password123",
    name: "Boss",
    workspaceName: "HQ",
    logger: quiet,
  });
  assert.equal(second.created, false);
  assert.equal(models.User.docs.length, 1);
});
