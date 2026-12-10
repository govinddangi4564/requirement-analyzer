import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { createMemoryModels, extractCookies, formatCookieHeader, makeAnalysis } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

let server;
let base;
let authCookie = "";

before(async () => {
  const models = createMemoryModels();
  const app = createApp({
    models,
    services: {
      analyze: async () => makeAnalysis(),
    },
    rateLimits: { disabled: true },
  });

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  base = `http://127.0.0.1:${port}`;

  const regRes = await fetch(`${base}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "App Tester",
      email: "apptester@example.com",
      password: "Password123",
      workspaceName: "App Test Workspace",
    }),
  });
  assert.equal(regRes.status, 201);
  authCookie = formatCookieHeader(extractCookies(regRes).jar);
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("unknown route returns JSON 404", async () => {
  const res = await fetch(`${base}/api/nope`);
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Not found" });
});

test("API responses are not cached or returned as 304", async () => {
  const res = await fetch(`${base}/api/health`, {
    headers: { "If-None-Match": '"cached-response"' },
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("etag"), null);
});

test("anonymous requests to protected routes return 401", async () => {
  const checks = await Promise.all([
    fetch(`${base}/api/auth/me`),
    fetch(`${base}/api/analyses`),
    fetch(`${base}/api/analyses/not-an-id`),
    fetch(`${base}/api/analyses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Build an app" }),
    }),
    fetch(`${base}/api/analyses/507f1f77bcf86cd799439011`, { method: "DELETE" }),
  ]);

  for (const res of checks) {
    assert.equal(res.status, 401);
  }
});

test("invalid analysis id returns 404 without querying the database", async () => {
  const res = await fetch(`${base}/api/analyses/not-an-id`, {
    headers: { Cookie: authCookie },
  });
  assert.equal(res.status, 404);
});

test("creating an analysis with no text returns 400", async () => {
  const res = await fetch(`${base}/api/analyses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: authCookie },
    body: JSON.stringify({ text: "   " }),
  });
  assert.equal(res.status, 400);
  assert.ok((await res.json()).error);
});

test("malformed JSON body returns 400", async () => {
  const res = await fetch(`${base}/api/analyses`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: authCookie },
    body: "{bad json",
  });
  assert.equal(res.status, 400);
});

test("multipart upload exceeding 4 MB returns 413", async () => {
  const form = new FormData();
  const oversized = new Blob([Buffer.alloc(4 * 1024 * 1024 + 64, "a")], { type: "text/plain" });
  form.append("file", oversized, "oversized.txt");

  const res = await fetch(`${base}/api/analyses`, {
    method: "POST",
    headers: { Cookie: authCookie },
    body: form,
  });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "File is too large (max 4 MB)." });
});

test("multipart empty text file is handled by multer and rejected as 400", async () => {
  const form = new FormData();
  const emptyTxt = new Blob(["   "], { type: "text/plain" });
  form.append("file", emptyTxt, "empty.txt");

  const res = await fetch(`${base}/api/analyses`, {
    method: "POST",
    headers: { Cookie: authCookie },
    body: form,
  });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "The file has no readable text." });
});
