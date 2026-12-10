import crypto from "node:crypto";
import { validateSafeHttpUrl } from "./ssrf.js";

export const RETRY_BACKOFF_MS = [60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000]; // 1m, 5m, 15m

// --- API Key Helpers ---

export function hashApiKey(rawKey) {
  return crypto.createHash("sha256").update(String(rawKey || "")).digest("hex");
}

export function generateApiKeyPair() {
  const random = crypto.randomBytes(24).toString("base64url");
  const plaintext = `ra_live_${random}`;
  return {
    plaintext,
    keyPrefix: plaintext.slice(0, 14),
    keyHash: hashApiKey(plaintext),
  };
}

// --- Email Configuration & Unsubscribe Tokens ---

export function isEmailConfigured(env = process.env) {
  const provider = String(env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (provider === "resend" && Boolean(env.RESEND_API_KEY) && Boolean(env.SMTP_FROM)) {
    return true;
  }
  if (provider === "smtp" && Boolean(env.SMTP_HOST) && Boolean(env.SMTP_FROM)) {
    return true;
  }
  if (Boolean(env.RESEND_API_KEY) && Boolean(env.SMTP_FROM)) return true;
  if (Boolean(env.SMTP_HOST) && Boolean(env.SMTP_FROM)) return true;
  return false;
}

export function createUnsubscribeToken({ userId, workspaceId }, secret = process.env.JWT_SECRET) {
  const signingKey = secret || "req-analyzer-unsub-secret";
  const payload = Buffer.from(JSON.stringify({ u: String(userId), w: String(workspaceId) })).toString(
    "base64url"
  );
  const sig = crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyUnsubscribeToken(token, secret = process.env.JWT_SECRET) {
  const signingKey = secret || "req-analyzer-unsub-secret";
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

export async function defaultSendEmail({
  to,
  subject,
  text,
  env = process.env,
  fetchFn = fetch,
}) {
  if (!isEmailConfigured(env)) return { sent: false, reason: "not_configured" };
  const from = env.SMTP_FROM || "noreply@requirement-analyzer.local";

  if (env.RESEND_API_KEY) {
    const res = await fetchFn("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
    });
    if (!res.ok) {
      throw new Error(`Resend API error (${res.status})`);
    }
    return { sent: true, provider: "resend" };
  }

  if (env.SMTP_HOST) {
    const nodemailer = await import("nodemailer");
    const transporter = nodemailer.default.createTransport({
      host: env.SMTP_HOST,
      port: Number(env.SMTP_PORT || 587),
      secure: Number(env.SMTP_PORT) === 465,
      auth: env.SMTP_USER
        ? { user: env.SMTP_USER, pass: env.SMTP_PASS || "" }
        : undefined,
    });
    await transporter.sendMail({ from, to, subject, text });
    return { sent: true, provider: "smtp" };
  }

  return { sent: false, reason: "not_configured" };
}

export function shouldSendNotificationEmail(user, eventType) {
  const prefs = user?.notificationPreferences || {};
  const isCritical = eventType === "quota.near_limit";
  if (!isCritical && prefs.unsubscribedNonCritical) {
    return false;
  }
  if (eventType === "clarification.answered" && prefs.emailOnClarification === false) return false;
  if (
    (eventType === "approval.approved" ||
      eventType === "approval.changes_requested" ||
      eventType === "approval.submitted") &&
    prefs.emailOnApproval === false
  ) {
    return false;
  }
  if (eventType === "analysis.finished" && prefs.emailOnAnalysis === false) return false;
  if (eventType === "quota.near_limit" && prefs.emailOnQuota === false) return false;
  if (eventType === "share.opened" && prefs.unsubscribedNonCritical) return false;
  return true;
}

// --- Webhook Signing & Replay Protection ---

export function signWebhookPayload({
  payloadString,
  secret,
  timestampSeconds = Math.floor(Date.now() / 1000),
}) {
  const ts = Math.floor(Number(timestampSeconds));
  const signedBase = `${ts}.${String(payloadString)}`;
  const sig = crypto.createHmac("sha256", String(secret)).update(signedBase).digest("hex");
  return {
    timestamp: ts,
    signatureHeader: `t=${ts},v1=${sig}`,
    v1: sig,
  };
}

export function verifyWebhookSignature({
  payloadString,
  signatureHeader,
  secret,
  toleranceSeconds = 300,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  const parts = String(signatureHeader || "").split(",");
  const tsPart = parts.find((p) => p.startsWith("t="));
  const v1Part = parts.find((p) => p.startsWith("v1="));
  if (!tsPart || !v1Part) {
    return { valid: false, reason: "Malformed signature header." };
  }
  const ts = Number(tsPart.slice(2));
  const providedSig = v1Part.slice(3);
  if (!Number.isFinite(ts)) {
    return { valid: false, reason: "Invalid timestamp." };
  }
  if (Math.abs(Number(nowSeconds) - ts) > toleranceSeconds) {
    return { valid: false, reason: "Signature timestamp outside replay tolerance window." };
  }

  const expected = crypto
    .createHmac("sha256", String(secret))
    .update(`${ts}.${String(payloadString)}`)
    .digest("hex");

  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, reason: "Signature mismatch." };
  }
  return { valid: true };
}

export async function attemptWebhookDelivery({
  webhook,
  delivery,
  WebhookDeliveryModel,
  fetchFn = fetch,
  dnsLookup,
  now = new Date(),
}) {
  const payloadString = JSON.stringify(delivery.payload);
  const { timestamp, signatureHeader } = signWebhookPayload({
    payloadString,
    secret: webhook.secret,
    timestampSeconds: Math.floor(now.getTime() / 1000),
  });

  let statusCode = null;
  let errMsg = "";
  let delivered = false;

  try {
    await validateSafeHttpUrl(webhook.url, { dnsLookup });
    const res = await fetchFn(webhook.url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      headers: {
        "Content-Type": "application/json",
        "X-RA-Event": delivery.event,
        "X-RA-Timestamp": String(timestamp),
        "X-RA-Signature": signatureHeader,
      },
      body: payloadString,
    });
    statusCode = res.status;
    delivered = res.ok;
    if (!res.ok) errMsg = `HTTP ${res.status}`;
  } catch (err) {
    errMsg = err?.message || "Webhook delivery failed";
  }

  const nextAttempts = Number(delivery.attempts || 0) + 1;
  const maxAttempts = Number(delivery.maxAttempts || 4);

  if (delivered) {
    await WebhookDeliveryModel.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status: "delivered",
          attempts: nextAttempts,
          lastStatusCode: statusCode,
          lastError: "",
          deliveredAt: now,
          nextRetryAt: null,
        },
      }
    );
    return { status: "delivered", statusCode };
  }

  const exhausted = nextAttempts >= maxAttempts;
  const backoff = RETRY_BACKOFF_MS[Math.min(nextAttempts - 1, RETRY_BACKOFF_MS.length - 1)];
  const nextRetryAt = exhausted ? null : new Date(now.getTime() + backoff);

  await WebhookDeliveryModel.updateOne(
    { _id: delivery._id },
    {
      $set: {
        status: exhausted ? "failed" : "retrying",
        attempts: nextAttempts,
        lastStatusCode: statusCode,
        lastError: errMsg.slice(0, 900),
        nextRetryAt,
      },
    }
  );
  return { status: exhausted ? "failed" : "retrying", statusCode, error: errMsg, nextRetryAt };
}

export async function processDueWebhookRetries({
  WebhookEndpointModel,
  WebhookDeliveryModel,
  fetchFn = fetch,
  dnsLookup,
  now = new Date(),
  limit = 25,
}) {
  const due = await WebhookDeliveryModel.find({
    status: { $in: ["pending", "retrying"] },
    $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
  })
    .limit(limit)
    .lean();

  let processed = 0;
  let deliveredCount = 0;

  for (const delivery of due) {
    const endpoint = await WebhookEndpointModel.findOne({
      _id: delivery.webhookId,
      isActive: true,
    }).lean();
    if (!endpoint) {
      await WebhookDeliveryModel.updateOne(
        { _id: delivery._id },
        { $set: { status: "failed", lastError: "Webhook disabled or deleted", nextRetryAt: null } }
      );
      continue;
    }
    const res = await attemptWebhookDelivery({
      webhook: endpoint,
      delivery,
      WebhookDeliveryModel,
      fetchFn,
      dnsLookup,
      now,
    });
    processed += 1;
    if (res.status === "delivered") deliveredCount += 1;
  }

  return { processed, delivered: deliveredCount };
}

export function createNotificationDispatcher({
  NotificationModel,
  UserModel,
  WebhookEndpointModel,
  WebhookDeliveryModel,
  sendEmailFn = defaultSendEmail,
  fetchFn = fetch,
  dnsLookup,
  env = process.env,
} = {}) {
  return async function dispatchEvent({
    workspaceId,
    projectId = null,
    userId = null,
    type,
    title,
    message = "",
    linkPath = "",
    payload = {},
  }) {
    if (!workspaceId || !type || !title) return null;

    // 1. In-app Notification record
    const notif = await NotificationModel.create({
      workspaceId,
      userId,
      projectId,
      type,
      title,
      message,
      linkPath: linkPath || (projectId ? `/projects/${projectId}` : "/"),
      readByUserIds: [],
    });

    // 2. Email notifications respecting user preferences & unsubscribes
    if (isEmailConfigured(env) || sendEmailFn !== defaultSendEmail) {
      const usersQuery = userId
        ? { _id: userId, workspaceId, isActive: { $ne: false } }
        : { workspaceId, role: { $in: ["admin", "manager", "analyst"] }, isActive: { $ne: false } };
      const recipients = await UserModel.find(usersQuery).lean();
      const baseUrl = String(env.APP_BASE_URL || "http://localhost:5173").replace(/\/$/, "");

      for (const u of recipients) {
        if (!u.email || !shouldSendNotificationEmail(u, type)) continue;
        const unsubToken = createUnsubscribeToken({ userId: u._id, workspaceId });
        const emailBody = `${title}\n\n${message}\n\nView project: ${baseUrl}${notif.linkPath}\nUnsubscribe from non-critical alerts: ${baseUrl}/api/notifications/unsubscribe?token=${unsubToken}`;
        await sendEmailFn({
          to: u.email,
          subject: `[Requirement Analyzer] ${title}`,
          text: emailBody,
          env,
          fetchFn,
        }).catch(() => {});
      }
    }

    // 3. Matching Webhooks (inline first attempt; failure marks for cron/next-request retry)
    const webhooks = await WebhookEndpointModel.find({
      workspaceId,
      isActive: true,
      events: type,
    }).lean();

    for (const wh of webhooks) {
      const eventEnvelope = {
        id: String(notif._id),
        event: type,
        workspaceId: String(workspaceId),
        projectId: projectId ? String(projectId) : null,
        title,
        message,
        data: payload,
        createdAt: new Date().toISOString(),
      };
      const delivery = await WebhookDeliveryModel.create({
        workspaceId,
        webhookId: wh._id,
        event: type,
        payload: eventEnvelope,
        status: "pending",
        attempts: 0,
      });
      await attemptWebhookDelivery({
        webhook: wh,
        delivery,
        WebhookDeliveryModel,
        fetchFn,
        dnsLookup,
      });
    }

    return notif;
  };
}
