import { useEffect, useState } from "react";
import { createShareLink, listShareLinks, revokeShareLink } from "../api.js";

export default function SharePanel({ projectId, versionId, canEdit }) {
  const [links, setLinks] = useState([]);
  const [expiresInDays, setExpiresInDays] = useState("14");
  const [password, setPassword] = useState("");
  const [includeBudget, setIncludeBudget] = useState(false);
  const [includeRisks, setIncludeRisks] = useState(false);
  const [includeInternal, setIncludeInternal] = useState(false);
  const [allowClarificationAnswers, setAllowClarificationAnswers] = useState(true);
  const [createdUrl, setCreatedUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    listShareLinks(projectId)
      .then((data) => {
        if (!cancelled) setLinks(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function handleCreate(event) {
    event.preventDefault();
    setError("");
    setCreatedUrl("");
    setBusy(true);
    try {
      const res = await createShareLink(projectId, {
        versionId: versionId || undefined,
        expiresInDays: expiresInDays ? Number(expiresInDays) : null,
        password: password.trim() || undefined,
        includeBudget,
        includeRisks,
        includeInternal,
        allowClarificationAnswers,
      });
      const fullUrl = `${window.location.origin}${res.sharePath}`;
      setCreatedUrl(fullUrl);
      setPassword("");
      setLinks((prev) => [res.shareLink, ...prev]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(shareId) {
    setError("");
    setBusy(true);
    try {
      await revokeShareLink(projectId, shareId);
      const updated = await listShareLinks(projectId);
      setLinks(updated);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function copyUrl() {
    if (!createdUrl) return;
    await navigator.clipboard?.writeText(createdUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="share-panel card">
      <h2>Client share links</h2>
      <p className="field-hint">
        Share a read-only brief with clients. Internal comments are always excluded; budget and risk
        register stay hidden unless explicitly enabled.
      </p>

      {canEdit && (
        <form onSubmit={handleCreate} className="auth-form">
          <div className="form-grid-3">
            <div className="form-field">
              <label htmlFor="share-expiry">Expires in (days, blank = never)</label>
              <input
                id="share-expiry"
                type="number"
                min="1"
                max="365"
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="form-field">
              <label htmlFor="share-pass">Optional password (min 4 chars)</label>
              <input
                id="share-pass"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy}
                placeholder="Optional"
              />
            </div>
          </div>

          <div className="checkbox-row">
            <label className="radio-label">
              <input
                type="checkbox"
                checked={allowClarificationAnswers}
                onChange={(e) => setAllowClarificationAnswers(e.target.checked)}
              />
              Allow client clarification answers
            </label>
            <label className="radio-label">
              <input
                type="checkbox"
                checked={includeBudget}
                onChange={(e) => setIncludeBudget(e.target.checked)}
              />
              Include budget estimates
            </label>
            <label className="radio-label">
              <input
                type="checkbox"
                checked={includeRisks}
                onChange={(e) => setIncludeRisks(e.target.checked)}
              />
              Include risk register
            </label>
            <label className="radio-label">
              <input
                type="checkbox"
                checked={includeInternal}
                onChange={(e) => setIncludeInternal(e.target.checked)}
              />
              Include internal notes &amp; AI suggestions
            </label>
          </div>

          <div className="actions">
            <button type="submit" className="primary button-sm" disabled={busy || !versionId}>
              {busy ? "Creating link..." : "Generate share link"}
            </button>
          </div>
        </form>
      )}

      {createdUrl && (
        <div className="answer-box share-created-box">
          <span>{createdUrl}</span>
          <button type="button" className="button button-sm" onClick={copyUrl}>
            {copied ? "Copied ✓" : "Copy link"}
          </button>
        </div>
      )}

      {error && <p className="error" role="alert">{error}</p>}

      {links.length > 0 && (
        <ul className="recent">
          {links.map((link) => (
            <li key={link.id}>
              <div>
                <span className="code-id">{link.tokenPrefix}...</span>{" "}
                <span className={`status-pill ${link.revokedAt ? "status-archived" : "status-active"}`}>
                  {link.revokedAt ? "Revoked" : "Active"}
                </span>{" "}
                <span className="muted small-text">
                  {link.accessCount} view(s)
                  {link.hasPassword ? " · Password protected" : ""}
                  {link.expiresAt
                    ? ` · Expires ${new Date(link.expiresAt).toLocaleDateString()}`
                    : ""}
                </span>
              </div>
              {canEdit && !link.revokedAt && (
                <button
                  type="button"
                  className="danger button-sm"
                  disabled={busy}
                  onClick={() => handleRevoke(link.id)}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
