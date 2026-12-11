import crypto from "node:crypto";
import { httpError } from "../utils/httpError.js";

function getSigningSecret() {
  return (
    process.env.ASSET_SIGNING_SECRET ||
    process.env.JWT_SECRET ||
    "ephemeral-dev-signing-secret"
  );
}

export function signDownloadToken(payload, expiresInSeconds = 300) {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const encoded = Buffer.from(JSON.stringify({ ...payload, exp })).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  return { token: `${encoded}.${sig}`, expiresAt: new Date(exp * 1000) };
}

export function verifyDownloadToken(token) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    throw httpError(403, "Invalid download token.");
  }
  const [encoded, sig] = token.split(".");
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    throw httpError(403, "Download signature mismatch.");
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw httpError(403, "Malformed download token.");
  }
  if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
    throw httpError(410, "Download link has expired.");
  }
  return parsed;
}

/**
 * In-memory StorageProvider (used in unit tests and serverless dev without external object storage).
 */
export function createMemoryStorageProvider() {
  const store = new Map();

  return {
    name: "memory",
    async upload({ key, buffer, mimeType, filename }) {
      store.set(key, {
        buffer: Buffer.from(buffer),
        mimeType,
        filename,
      });
      return { storageKey: key, provider: "memory" };
    },
    async getSignedDownloadUrl({ storageKey, filename, mimeType, expiresInSeconds = 300 }) {
      const { token, expiresAt } = signDownloadToken(
        { storageKey, filename, mimeType },
        expiresInSeconds
      );
      return {
        url: `/api/assets/download?token=${encodeURIComponent(token)}`,
        expiresAt: expiresAt.toISOString(),
      };
    },
    async getObject(storageKey) {
      return store.get(storageKey) || null;
    },
    async delete({ storageKey }) {
      store.delete(storageKey);
    },
  };
}

/**
 * S3-compatible StorageProvider using AWS SigV4 (works with AWS S3, Cloudflare R2, MinIO).
 */
export function createS3StorageProvider({
  bucket = process.env.AWS_S3_BUCKET,
  region = process.env.AWS_S3_REGION || "us-east-1",
  accessKeyId = process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY,
  endpoint = process.env.AWS_S3_ENDPOINT,
  fetchFn = fetch,
} = {}) {
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("S3 storage requires AWS_S3_BUCKET, AWS_ACCESS_KEY_ID, and AWS_SECRET_ACCESS_KEY.");
  }

  const baseEndpoint = endpoint
    ? endpoint.replace(/\/+$/, "")
    : `https://${bucket}.s3.${region}.amazonaws.com`;

  function hmac(key, data) {
    return crypto.createHmac("sha256", key).update(data).digest();
  }

  function signingKey(dateStamp) {
    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, "s3");
    return hmac(kService, "aws4_request");
  }

  function buildTarget(key) {
    const encodedKey = key.split("/").map(encodeURIComponent).join("/");
    const url = endpoint
      ? new URL(`${baseEndpoint}/${encodeURIComponent(bucket)}/${encodedKey}`)
      : new URL(`${baseEndpoint}/${encodedKey}`);
    return url;
  }

  function signHeaders({ method, url, payloadHash, contentType = "" }) {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const headers = {
      host: url.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) headers["content-type"] = contentType;

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join("");
    const signedHeaders = sortedKeys.join(";");
    const canonicalRequest = [
      method,
      url.pathname,
      url.search ? url.search.slice(1) : "",
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join("\n");

    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      scope,
      crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
    ].join("\n");

    const signature = crypto
      .createHmac("sha256", signingKey(dateStamp))
      .update(stringToSign)
      .digest("hex");

    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  return {
    name: "s3",
    async upload({ key, buffer, mimeType }) {
      const url = buildTarget(key);
      const payloadHash = crypto.createHash("sha256").update(buffer).digest("hex");
      const headers = signHeaders({
        method: "PUT",
        url,
        payloadHash,
        contentType: mimeType || "application/octet-stream",
      });
      const res = await fetchFn(url.toString(), { method: "PUT", headers, body: buffer });
      if (!res.ok) {
        throw httpError(502, `S3 upload failed (${res.status}).`);
      }
      return { storageKey: key, provider: "s3" };
    },
    async getSignedDownloadUrl({ storageKey, filename, expiresInSeconds = 300 }) {
      const url = buildTarget(storageKey);
      const now = new Date();
      const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
      const dateStamp = amzDate.slice(0, 8);
      const scope = `${dateStamp}/${region}/s3/aws4_request`;

      url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
      url.searchParams.set("X-Amz-Credential", `${accessKeyId}/${scope}`);
      url.searchParams.set("X-Amz-Date", amzDate);
      url.searchParams.set("X-Amz-Expires", String(expiresInSeconds));
      url.searchParams.set("X-Amz-SignedHeaders", "host");
      url.searchParams.set(
        "response-content-disposition",
        `attachment; filename="${filename.replace(/"/g, "")}"`
      );

      const sortedParams = [...url.searchParams.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join("&");

      const canonicalRequest = [
        "GET",
        url.pathname,
        sortedParams,
        `host:${url.host}\n`,
        "host",
        "UNSIGNED-PAYLOAD",
      ].join("\n");

      const stringToSign = [
        "AWS4-HMAC-SHA256",
        amzDate,
        scope,
        crypto.createHash("sha256").update(canonicalRequest).digest("hex"),
      ].join("\n");

      const signature = crypto
        .createHmac("sha256", signingKey(dateStamp))
        .update(stringToSign)
        .digest("hex");

      url.searchParams.set("X-Amz-Signature", signature);
      return {
        url: url.toString(),
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
      };
    },
    async delete({ storageKey }) {
      const url = buildTarget(storageKey);
      const payloadHash = crypto.createHash("sha256").update("").digest("hex");
      const headers = signHeaders({ method: "DELETE", url, payloadHash });
      const res = await fetchFn(url.toString(), { method: "DELETE", headers });
      if (!res.ok && res.status !== 404) {
        throw httpError(502, `S3 delete failed (${res.status}).`);
      }
    },
  };
}

/**
 * Cloudinary StorageProvider using signed REST API calls.
 */
export function createCloudinaryStorageProvider({
  cloudName = process.env.CLOUDINARY_CLOUD_NAME,
  apiKey = process.env.CLOUDINARY_API_KEY,
  apiSecret = process.env.CLOUDINARY_API_SECRET,
  fetchFn = fetch,
} = {}) {
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error(
      "Cloudinary storage requires CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET."
    );
  }

  function signParams(params) {
    const query = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== "")
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    return crypto.createHash("sha1").update(`${query}${apiSecret}`).digest("hex");
  }

  return {
    name: "cloudinary",
    async upload({ key, buffer, mimeType, filename }) {
      const timestamp = Math.floor(Date.now() / 1000);
      const publicId = key.replace(/[^a-zA-Z0-9/._-]/g, "_");
      const signature = signParams({ public_id: publicId, timestamp, type: "authenticated" });

      const form = new FormData();
      form.append("file", new Blob([buffer], { type: mimeType || "application/octet-stream" }), filename);
      form.append("public_id", publicId);
      form.append("timestamp", String(timestamp));
      form.append("type", "authenticated");
      form.append("api_key", apiKey);
      form.append("signature", signature);

      const res = await fetchFn(`https://api.cloudinary.com/v1_1/${cloudName}/raw/upload`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        throw httpError(502, `Cloudinary upload failed (${res.status}).`);
      }
      const data = await res.json().catch(() => null);
      return { storageKey: data?.public_id || publicId, provider: "cloudinary" };
    },
    async getSignedDownloadUrl({ storageKey, expiresInSeconds = 300 }) {
      const nowUnix = Math.floor(Date.now() / 1000);
      const expiresAtUnix = nowUnix + expiresInSeconds;
      const signature = signParams({
        attachment: "true",
        public_id: storageKey,
        timestamp: nowUnix,
        type: "authenticated",
      });
      const url = `https://api.cloudinary.com/v1_1/${cloudName}/raw/download?attachment=true&public_id=${encodeURIComponent(
        storageKey
      )}&timestamp=${nowUnix}&type=authenticated&api_key=${encodeURIComponent(
        apiKey
      )}&signature=${signature}`;
      return {
        url,
        expiresAt: new Date(expiresAtUnix * 1000).toISOString(),
      };
    },
    async delete({ storageKey }) {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = signParams({ public_id: storageKey, timestamp, type: "authenticated" });
      const form = new FormData();
      form.append("public_id", storageKey);
      form.append("timestamp", String(timestamp));
      form.append("type", "authenticated");
      form.append("api_key", apiKey);
      form.append("signature", signature);

      await fetchFn(`https://api.cloudinary.com/v1_1/${cloudName}/raw/destroy`, {
        method: "POST",
        body: form,
      });
    },
  };
}

export function createStorageProviderFromEnv(env = process.env) {
  const mode = String(env.ASSET_STORAGE_PROVIDER || "").toLowerCase();
  if (mode === "s3" || (!mode && env.AWS_S3_BUCKET && env.AWS_ACCESS_KEY_ID)) {
    return createS3StorageProvider({
      bucket: env.AWS_S3_BUCKET,
      region: env.AWS_S3_REGION || "us-east-1",
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
      endpoint: env.AWS_S3_ENDPOINT,
    });
  }
  if (mode === "cloudinary" || (!mode && env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY)) {
    return createCloudinaryStorageProvider({
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      apiSecret: env.CLOUDINARY_API_SECRET,
    });
  }
  return createMemoryStorageProvider();
}
