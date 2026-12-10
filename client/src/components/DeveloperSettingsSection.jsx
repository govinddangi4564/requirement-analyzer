import { useEffect, useState } from "react";
import {
  createApiKey,
  createWebhook,
  deleteWebhook,
  listApiKeys,
  listWebhooks,
  revokeApiKey,
  testWebhook,
} from "../api.js";

const WEBHOOK_EVENT_OPTIONS = [
  "analysis.finished",
  "clarification.answered",
  "approval.approved",
  "approval.changes_requested",
  "share.opened",
  "quota.near_limit",
];

export default function DeveloperSettingsSection({ canManage }) {
  const [apiKeys, setApiKeys] = useState([]);
  const [webhooks, setWebhooks] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [error, setError] = useState("");
  const [newKeySecret, setNewKeySecret] = useState("");
  const [newHookSecret, setNewHookSecret] = useState("");

  const [keyName, setKeyName] = useState("");
  const [keyWriteScope, setKeyWriteScope] = useState(false);

  const [hookUrl, setHookUrl] = useState("");
  const [hookEvents, setHookEvents] = useState(["approval.approved", "clarification.answered"]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!canManage) return undefined;
    let cancelled = false;
    Promise.all([listApiKeys(), listWebhooks()])
      .then(([kData, wData]) => {
        if (cancelled) return;
        setApiKeys(kData.apiKeys || []);
        setWebhooks(wData.webhooks || []);
        setDeliveries(wData.deliveries || []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [canManage]);

  if (!canManage) return null;

  async function handleCreateKey(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNewKeySecret("");
    try {
      const res = await createApiKey({
        name: keyName,
        scopes: keyWriteScope ? ["read", "write"] : ["read"],
      });
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setNewKeySecret(res.plaintextKey);
      setKeyName("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeKey(keyId) {
    setError("");
    try {
      const res = await revokeApiKey(keyId);
      setApiKeys((prev) => prev.map((k) => (k.id === keyId ? res.apiKey : k)));
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCreateWebhook(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setNewHookSecret("");
    try {
      const res = await createWebhook({ url: hookUrl, events: hookEvents });
      setWebhooks((prev) => [res.webhook, ...prev]);
      setNewHookSecret(res.signingSecret);
      setHookUrl("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTestWebhook(id) {
    setError("");
    try {
      await testWebhook(id);
      const wData = await listWebhooks();
      setDeliveries(wData.deliveries || []);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteWebhook(id) {
    setError("");
    try {
      await deleteWebhook(id);
      setWebhooks((prev) => prev.filter((w) => w.id !== id));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <section className="card">
        <h2>API Keys (Programmatic Access)</h2>
        <p className="small-note">
          Keys are hashed at rest (SHA-256) and shown once on creation. Pass as{" "}
          <code>Authorization: Bearer ra_live_...</code>.
        </p>

        <form onSubmit={handleCreateKey} className="auth-form" style={{ marginBottom: 16 }}>
          <div className="form-grid-3">
            <div className="form-field">
              <label htmlFor="ak-name">Key label</label>
              <input
                id="ak-name"
                type="text"
                required
                placeholder="e.g. CI Pipeline Integration"
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
              />
            </div>
            <div className="form-field">
              <label className="radio-label" style={{ marginTop: 28 }}>
                <input
                  type="checkbox"
                  checked={keyWriteScope}
                  onChange={(e) => setKeyWriteScope(e.target.checked)}
                />
                Allow write actions (otherwise read-only)
              </label>
            </div>
            <div className="submit-row" style={{ marginTop: 22 }}>
              <button type="submit" className="primary" disabled={busy}>
                Generate API key
              </button>
            </div>
          </div>
        </form>

        {newKeySecret && (
          <div className="answer-box" role="status" style={{ marginBottom: 14 }}>
            <strong>Copy your new API key now — it will never be shown again:</strong>{" "}
            <code>{newKeySecret}</code>
          </div>
        )}

        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Prefix</th>
              <th>Scopes</th>
              <th>Last Used</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {apiKeys.length === 0 ? (
              <tr>
                <td colSpan={6} className="muted">No API keys created yet.</td>
              </tr>
            ) : (
              apiKeys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td><code>{k.keyPrefix}…</code></td>
                  <td>{(k.scopes || []).join(", ")}</td>
                  <td>{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString() : "Never"}</td>
                  <td>{k.revokedAt ? "Revoked" : "Active"}</td>
                  <td>
                    {!k.revokedAt && (
                      <button
                        type="button"
                        className="button button-sm danger"
                        onClick={() => handleRevokeKey(k.id)}
                      >
                        Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>Webhooks &amp; Delivery Log</h2>
        <p className="small-note">
          Payloads are HMAC-SHA256 signed (<code>X-RA-Signature</code>) with timestamp replay protection. Retries run on failed deliveries up to 4 attempts via cron/subsequent events.
        </p>

        <form onSubmit={handleCreateWebhook} className="auth-form" style={{ marginBottom: 16 }}>
          <div className="form-field">
            <label htmlFor="wh-url">HTTPS Endpoint URL</label>
            <input
              id="wh-url"
              type="url"
              required
              placeholder="https://example.com/webhooks/requirement-analyzer"
              value={hookUrl}
              onChange={(e) => setHookUrl(e.target.value)}
            />
          </div>
          <div className="checkbox-row">
            {WEBHOOK_EVENT_OPTIONS.map((ev) => (
              <label key={ev} className="radio-label">
                <input
                  type="checkbox"
                  checked={hookEvents.includes(ev)}
                  onChange={() =>
                    setHookEvents((prev) =>
                      prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]
                    )
                  }
                />
                {ev}
              </label>
            ))}
          </div>
          <div className="submit-row">
            <button type="submit" className="primary" disabled={busy || hookEvents.length === 0}>
              Add webhook
            </button>
          </div>
        </form>

        {newHookSecret && (
          <div className="answer-box" role="status" style={{ marginBottom: 14 }}>
            <strong>Webhook signing secret (save once):</strong> <code>{newHookSecret}</code>
          </div>
        )}

        <table>
          <thead>
            <tr>
              <th>URL</th>
              <th>Events</th>
              <th>Secret Prefix</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {webhooks.length === 0 ? (
              <tr>
                <td colSpan={4} className="muted">No webhooks registered.</td>
              </tr>
            ) : (
              webhooks.map((w) => (
                <tr key={w.id}>
                  <td><code>{w.url}</code></td>
                  <td>{(w.events || []).join(", ")}</td>
                  <td><code>{w.secretPrefix}…</code></td>
                  <td>
                    <div className="actions">
                      <button
                        type="button"
                        className="button button-sm"
                        onClick={() => handleTestWebhook(w.id)}
                      >
                        Send test
                      </button>
                      <button
                        type="button"
                        className="button button-sm danger"
                        onClick={() => handleDeleteWebhook(w.id)}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>

        <h3 style={{ marginTop: 18 }}>Recent Delivery Attempts ({deliveries.length})</h3>
        {deliveries.length === 0 ? (
          <p className="muted">No webhook deliveries logged yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Event</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>HTTP / Error</th>
              </tr>
            </thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <td>{new Date(d.createdAt).toLocaleString()}</td>
                  <td>{d.event}</td>
                  <td>
                    <span className={`status-pill status-${d.status === "delivered" ? "active" : d.status === "failed" ? "archived" : "in_review"}`}>
                      {d.status}
                    </span>
                  </td>
                  <td>{d.attempts}</td>
                  <td>{d.lastStatusCode || "—"} {d.lastError ? `(${d.lastError})` : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
