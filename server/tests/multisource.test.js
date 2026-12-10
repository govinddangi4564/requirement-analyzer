import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import {
  isPrivateOrReservedIp,
  safeFetchWebsiteSummary,
  validateSafeHttpUrl,
} from "../src/services/ssrf.js";
import {
  bundleMultiSources,
  extractImageRequirements,
  parseEmailThread,
  transcribeAudioBuffer,
} from "../src/services/multisource.js";
import {
  createMemoryModels,
  extractCookies,
  formatCookieHeader,
} from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";
process.env.ASSET_SIGNING_SECRET = process.env.ASSET_SIGNING_SECRET || "test-secret-r7";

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

test("R7 SSRF guard blocks private IPs, IPv6 mapped loopback, DNS rebinding, and malicious redirects", async () => {
  assert.equal(isPrivateOrReservedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrReservedIp("10.10.1.5"), true);
  assert.equal(isPrivateOrReservedIp("192.168.1.1"), true);
  assert.equal(isPrivateOrReservedIp("172.16.0.10"), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

  // Localhost / metadata / file scheme rejected immediately
  for (const bad of [
    "file:///etc/passwd",
    "http://localhost:8080/secret",
    "http://169.254.169.254/latest/meta-data",
    "http://user:pass@example.com/",
    "http://internal.service.local/api",
  ]) {
    await assert.rejects(() => validateSafeHttpUrl(bad), /private|loopback|restricted|allowed|credentials/i);
  }

  // DNS-rebinding test: public domain resolving to 127.0.0.1 is blocked
  await assert.rejects(
    () =>
      validateSafeHttpUrl("https://rebind.attacker.test", {
        dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
    /private|restricted/i
  );

  // Redirect SSRF test: public URL 302-redirects to 169.254.169.254
  await assert.rejects(
    () =>
      safeFetchWebsiteSummary("https://public.example.com/start", {
        dnsLookup: async (host) => {
          if (host === "public.example.com") return [{ address: "93.184.216.34", family: 4 }];
          return [{ address: "169.254.169.254", family: 4 }];
        },
        fetchFn: async () =>
          new Response("", {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data" },
          }),
      }),
    /restricted|private/i
  );

  // Happy path public website summary
  const okRes = await safeFetchWebsiteSummary("https://public.example.com", {
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchFn: async () =>
      new Response(
        "<html><head><title>Acme Store</title></head><body><h1>Shop</h1><script>evil()</script><p>Buy items fast.</p></body></html>",
        { status: 200, headers: { "content-type": "text/html" } }
      ),
  });
  assert.equal(okRes.title, "Acme Store");
  assert.ok(okRes.extractedText.includes("Buy items fast."));
  assert.equal(okRes.extractedText.includes("evil()"), false);
});

test("R7 email parser strips signatures and quoted replies cleanly, and bundler labels sources", () => {
  const rawEmail = [
    "From: client@acme.com",
    "Subject: Portal Requirements",
    "",
    "Hi team,",
    "Please add dark mode and CSV export.",
    "",
    "Thanks & regards,",
    "Jane Doe",
    "On Mon, Jan 1 wrote:",
    "> Previous quoted text that should be stripped",
  ].join("\n");

  const parsed = parseEmailThread(rawEmail);
  assert.equal(parsed.subject, "Portal Requirements");
  assert.ok(parsed.cleanedText.includes("Please add dark mode and CSV export."));
  assert.equal(parsed.cleanedText.includes("Previous quoted text"), false);
  assert.equal(parsed.cleanedText.includes("Jane Doe"), false);

  const bundled = bundleMultiSources([
    { sourceType: "email", label: "Email: Portal Requirements", content: parsed.cleanedText },
    { sourceType: "audio", label: "Audio: kickoff.mp3", content: "[00:05] Client: Need login." },
  ]);
  assert.ok(bundled.includes("[SOURCE: Email: Portal Requirements]"));
  assert.ok(bundled.includes("[SOURCE: Audio: kickoff.mp3]"));
});

test("R7 audio & image helpers enforce size & MIME limits cleanly", async () => {
  await assert.rejects(
    () => transcribeAudioBuffer({ filename: "evil.exe", mimeType: "application/x-msdownload", buffer: Buffer.from("x") }),
    /Unsupported audio type/i
  );
  await assert.rejects(
    () => extractImageRequirements({ filename: "vec.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") }),
    /Unsupported image type/i
  );

  const audioOut = await transcribeAudioBuffer({
    filename: "call.mp3",
    mimeType: "audio/mpeg",
    buffer: Buffer.from("fake-mp3"),
    generateMedia: async () =>
      JSON.stringify({ segments: [{ timestamp: "00:10", speaker: "Client", text: "Need SSO." }] }),
  });
  assert.ok(audioOut.transcript.includes("[00:10] Client: Need SSO."));
});

test("R7 HTTP multi-source endpoints enforce feature flag, RBAC, workspace delete isolation, and SSRF", async () => {
  await withServer({ featureFlags: { FEATURE_MULTISOURCE: false } }, async ({ base }) => {
    const { cookies } = await registerUser(base, {
      name: "Admin Off",
      email: "moff@r7.test",
      workspaceName: "OffCo",
    });
    const res = await fetch(`${base}/api/intake/sources/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookies },
      body: JSON.stringify({ rawEmail: "Hello" }),
    });
    assert.equal(res.status, 404);
  });

  await withServer(
    {
      services: {
        transcribeAudio: async ({ filename }) => ({
          segments: [{ timestamp: "00:01", speaker: "Client", text: `From ${filename}` }],
          transcript: `[00:01] Client: From ${filename}`,
        }),
        extractImage: async ({ filename }) => ({
          imageType: "wireframe",
          summary: `Mock UI from ${filename}`,
          extractedText: "Button: Checkout",
        }),
      },
    },
    async ({ base }) => {
      const wsA = await registerUser(base, {
        name: "Admin A",
        email: "admina@r7.test",
        workspaceName: "Alpha",
      });
      const wsB = await registerUser(base, {
        name: "Admin B",
        email: "adminb@r7.test",
        workspaceName: "Beta",
      });

      // Audio upload & transcription + delete scoping
      const audioForm = new FormData();
      audioForm.append("audio", new Blob(["fake-audio"], { type: "audio/mpeg" }), "kickoff.mp3");
      const audioRes = await fetch(`${base}/api/intake/sources/audio`, {
        method: "POST",
        headers: { Cookie: wsA.cookies },
        body: audioForm,
      });
      assert.equal(audioRes.status, 201);
      const audioData = await audioRes.json();
      assert.ok(audioData.storageKey);

      // Workspace B cannot delete Workspace A's audio
      const idorDel = await fetch(`${base}/api/intake/sources/audio`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Cookie: wsB.cookies },
        body: JSON.stringify({ storageKey: audioData.storageKey }),
      });
      assert.equal(idorDel.status, 403);

      // Workspace A deletes own audio cleanly
      const okDel = await fetch(`${base}/api/intake/sources/audio`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ storageKey: audioData.storageKey }),
      });
      assert.equal(okDel.status, 204);

      // Image upload & vision extract
      const imgForm = new FormData();
      imgForm.append("image", new Blob(["fake-png"], { type: "image/png" }), "wireframe.png");
      const imgRes = await fetch(`${base}/api/intake/sources/image`, {
        method: "POST",
        headers: { Cookie: wsA.cookies },
        body: imgForm,
      });
      assert.equal(imgRes.status, 201);
      assert.equal((await imgRes.json()).extractedText, "Button: Checkout");

      // Email parse + Bundle
      const emailRes = await fetch(`${base}/api/intake/sources/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ rawEmail: "Subject: App\n\nBuild dashboard.\n-- \nSignature" }),
      });
      assert.equal(emailRes.status, 200);
      const emailData = await emailRes.json();
      assert.equal(emailData.cleanedText, "Build dashboard.");

      // SSRF blocked over HTTP route
      const ssrfRes = await fetch(`${base}/api/intake/sources/url`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: wsA.cookies },
        body: JSON.stringify({ url: "http://127.0.0.1:8080/admin" }),
      });
      assert.equal(ssrfRes.status, 403);
    }
  );
});
