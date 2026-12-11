import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createApp } from "../src/app.js";
import { sanitizeFilename, validateAssetFile } from "../src/services/assets.js";
import {
  createCloudinaryStorageProvider,
  createMemoryStorageProvider,
  createS3StorageProvider,
  signDownloadToken,
  verifyDownloadToken,
} from "../src/services/storage.js";
import { createMemoryModels, extractCookies, formatCookieHeader } from "./helpers.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-key-for-unit-tests-only";

test("sanitizeFilename strips traversal and special chars", () => {
  assert.equal(sanitizeFilename("../../etc/passwd"), "passwd");
  assert.equal(sanitizeFilename("..my<logo>final?.png"), "my_logo_final_.png");
});

test("validateAssetFile rejects disallowed types, SVGs, executables, and oversized files", () => {
  assert.throws(
    () =>
      validateAssetFile({
        originalname: "malware.exe",
        mimetype: "application/x-msdownload",
        buffer: Buffer.from("MZ\x90\x00"),
      }),
    (err) => err.status === 400
  );

  assert.throws(
    () =>
      validateAssetFile({
        originalname: "xss.svg",
        mimetype: "image/svg+xml",
        buffer: Buffer.from("<svg><script>alert(1)</script></svg>"),
      }),
    (err) => err.status === 400
  );

  assert.throws(
    () =>
      validateAssetFile({
        originalname: "spoofed.png",
        mimetype: "image/png",
        buffer: Buffer.from("MZ\x90\x00spoof"),
      }),
    (err) => err.status === 400 && /unsafe executable/i.test(err.message)
  );

  assert.throws(
    () =>
      validateAssetFile({
        originalname: "huge.png",
        mimetype: "image/png",
        buffer: Buffer.alloc(4 * 1024 * 1024 + 10, 1),
      }),
    (err) => err.status === 413
  );
});

test("S3 and Cloudinary storage adapters sign and upload without local disk", async () => {
  const s3Calls = [];
  const s3 = createS3StorageProvider({
    bucket: "my-bucket",
    region: "ap-south-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "secret-key-123",
    fetchFn: async (url, init) => {
      s3Calls.push({ url, method: init.method, headers: init.headers });
      return new Response("", { status: 200 });
    },
  });

  const s3Up = await s3.upload({
    key: "ws/p/logo.png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    mimeType: "image/png",
    filename: "logo.png",
  });
  assert.equal(s3Up.provider, "s3");
  assert.equal(s3Calls[0].method, "PUT");
  const s3Url = await s3.getSignedDownloadUrl({
    storageKey: "ws/p/logo.png",
    filename: "logo.png",
  });
  assert.match(s3Url.url, /X-Amz-Signature=/);
  assert.match(s3Url.url, /response-content-disposition=attachment/);
  await s3.delete({ storageKey: "ws/p/logo.png" });
  assert.equal(s3Calls[1].method, "DELETE");

  const cloudCalls = [];
  const cloud = createCloudinaryStorageProvider({
    cloudName: "demo-cloud",
    apiKey: "12345",
    apiSecret: "secret",
    fetchFn: async (url, init) => {
      cloudCalls.push({ url, method: init.method });
      return new Response(JSON.stringify({ public_id: "ws_p_logo" }), { status: 200 });
    },
  });
  const cUp = await cloud.upload({
    key: "ws/p/logo.png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    mimeType: "image/png",
    filename: "logo.png",
  });
  assert.equal(cUp.provider, "cloudinary");
  const cSigned = await cloud.getSignedDownloadUrl({ storageKey: cUp.storageKey });
  assert.match(cSigned.url, /attachment=true/);
  assert.match(cSigned.url, /signature=/);
  const parsedUrl = new URL(cSigned.url);
  const expectedSig = (await import("node:crypto"))
    .createHash("sha1")
    .update(
      `attachment=true&public_id=${cUp.storageKey}&timestamp=${parsedUrl.searchParams.get("timestamp")}&type=authenticatedsecret`
    )
    .digest("hex");
  assert.equal(parsedUrl.searchParams.get("signature"), expectedSig);
});

test("download token signing rejects tampering and expired tokens", () => {
  const { token } = signDownloadToken({ storageKey: "k1", filename: "a.png" }, 60);
  assert.equal(verifyDownloadToken(token).storageKey, "k1");
  assert.throws(() => verifyDownloadToken(`${token}tamper`), (err) => err.status === 403);

  const expired = signDownloadToken({ storageKey: "k1" }, -10);
  assert.throws(() => verifyDownloadToken(expired.token), (err) => err.status === 410);
});

test("asset upload, link creation, checklist sync, signed download with safe headers, and delete work end to end", async () => {
  const models = createMemoryModels();
  const storageProvider = createMemoryStorageProvider();
  const app = createApp({
    models,
    services: { storageProvider },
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
        name: "Asset PM",
        email: "asset@studio.test",
        password: "Password123",
        workspaceName: "Asset Studio",
      }),
    });
    const cookie = formatCookieHeader(extractCookies(reg).jar);

    const pRes = await fetch(`${base}/api/projects`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: "Brand Site" }),
    });
    const project = await pRes.json();

    const ver = await models.ProjectVersion.create({
      projectId: project.id,
      workspaceId: project.workspaceId,
      versionNumber: 1,
      schemaVersion: 2,
      mode: "new_project",
      sourceText: "Need logo and Figma link",
      result: {
        schemaVersion: 2,
        assetRequests: [
          { id: "A-001", type: "logo", reason: "Header branding", necessity: "required", status: "requested" },
          { id: "A-002", type: "figma_link", reason: "Homepage mockup", necessity: "required", status: "requested" },
        ],
      },
    });
    await models.Project.updateOne({ _id: project.id }, { $set: { currentVersionId: ver._id } });

    // Upload valid PNG for A-001
    const form = new FormData();
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    form.append("file", new Blob([pngBytes], { type: "image/png" }), "../brand logo?.png");
    form.append("type", "logo");
    form.append("requestKey", "A-001");

    const upRes = await fetch(`${base}/api/projects/${project.id}/assets`, {
      method: "POST",
      headers: { Cookie: cookie },
      body: form,
    });
    assert.equal(upRes.status, 201);
    const uploaded = await upRes.json();
    assert.equal(uploaded.sanitizedName, "brand_logo_.png");

    // Verify A-001 assetRequest automatically transitioned to received
    const projAfterUpload = await (
      await fetch(`${base}/api/projects/${project.id}`, { headers: { Cookie: cookie } })
    ).json();
    assert.equal(projAfterUpload.currentVersion.result.assetRequests[0].status, "received");

    // Add Figma URL link
    const linkRes = await fetch(`${base}/api/projects/${project.id}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        kind: "link",
        type: "figma_link",
        name: "Homepage Figma",
        url: "https://www.figma.com/file/abc",
        requestKey: "A-002",
      }),
    });
    assert.equal(linkRes.status, 201);

    // Unsafe javascript: link rejected
    const badLink = await fetch(`${base}/api/projects/${project.id}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({
        kind: "link",
        type: "figma_link",
        name: "Bad",
        url: "javascript:alert(1)",
      }),
    });
    assert.equal(badLink.status, 400);

    // Get signed download URL and download with malware-safe headers
    const dlUrlRes = await fetch(`${base}/api/projects/${project.id}/assets/${uploaded.id}/download`, {
      headers: { Cookie: cookie },
    });
    assert.equal(dlUrlRes.status, 200);
    const { url } = await dlUrlRes.json();

    const fileRes = await fetch(`${base}${url}`);
    assert.equal(fileRes.status, 200);
    assert.equal(fileRes.headers.get("content-type"), "application/octet-stream");
    assert.match(fileRes.headers.get("content-disposition"), /^attachment;/);
    assert.equal(fileRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(fileRes.headers.get("content-security-policy"), /sandbox/);

    // Delete uploaded asset cleans up storage
    const delRes = await fetch(`${base}/api/projects/${project.id}/assets/${uploaded.id}`, {
      method: "DELETE",
      headers: { Cookie: cookie },
    });
    assert.equal(delRes.status, 204);

    // List now only has the Figma link
    const listRes = await fetch(`${base}/api/projects/${project.id}/assets`, {
      headers: { Cookie: cookie },
    });
    const list = await listRes.json();
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, "link");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
