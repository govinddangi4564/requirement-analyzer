import { useState } from "react";
import { reanalyseProject, updateClarification } from "../api.js";

function buildClientMessage(clarifications) {
  const openItems = (clarifications || []).filter((c) => (c.status || "open") === "open");
  if (openItems.length === 0) return "";

  const groups = {
    blocking: [],
    important: [],
    nice_to_have: [],
  };

  for (const item of openItems) {
    const sev = groups[item.severity] ? item.severity : "important";
    groups[sev].push(item);
  }

  const lines = [
    "Hi,",
    "Before we finalize the scope and timeline, could you please confirm the following points?",
    "",
  ];

  const labels = [
    ["blocking", "Blocking (Required before development)"],
    ["important", "Important"],
    ["nice_to_have", "Nice to have"],
  ];

  for (const [key, title] of labels) {
    if (groups[key].length === 0) continue;
    lines.push(`${title}:`);
    groups[key].forEach((c, idx) => {
      const def = c.suggestedDefault ? ` (Default if unconfirmed: ${c.suggestedDefault})` : "";
      lines.push(`${idx + 1}. [${c.category || "scope"}] ${c.question}${def}`);
    });
    lines.push("");
  }

  lines.push("Thank you!");
  return lines.join("\n");
}

function ClarificationCard({ item, index, projectId, versionId, canEdit, onVersionUpdated }) {
  const cid = item.id || String(index);
  const [answer, setAnswer] = useState(item.answer || "");
  const [status, setStatus] = useState(item.status || "open");
  const [severity, setSeverity] = useState(item.severity || "important");
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState("");

  async function handleSave(event) {
    event.preventDefault();
    if (!projectId || !versionId) return;
    setError("");
    setSaving(true);
    setSavedNotice(false);
    try {
      const nextStatus = answer.trim() && status === "open" ? "answered" : status;
      const res = await updateClarification(projectId, versionId, cid, {
        answer,
        status: nextStatus,
        severity,
      });
      setStatus(res.clarification.status);
      onVersionUpdated?.(res.version);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="clarification-card">
      <div className="suggestion-top">
        <div>
          {item.id && <span className="code-id">{item.id}</span>}{" "}
          <strong>{item.question}</strong>
        </div>
        <div className="badge-group">
          <span className="tag-chip">{item.category || "scope"}</span>
          <span className={`risk-pill severity-${severity}`}>
            {severity.replace(/_/g, " ")}
          </span>
          <span className={`status-pill clarification-${status}`}>{status}</span>
        </div>
      </div>

      {item.whyItMatters && (
        <p className="small-note">
          <strong>Why it matters:</strong> {item.whyItMatters}
        </p>
      )}
      {item.suggestedDefault && (
        <p className="small-note">
          <strong>Suggested default:</strong> {item.suggestedDefault}
        </p>
      )}

      {projectId && versionId && canEdit ? (
        <form onSubmit={handleSave} className="clarification-form">
          <div className="clarification-controls">
            <div className="form-field">
              <label htmlFor={`clar-status-${cid}`}>Status</label>
              <select
                id={`clar-status-${cid}`}
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                disabled={saving}
              >
                <option value="open">Open</option>
                <option value="answered">Answered</option>
                <option value="assumed">Assumed (use default)</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor={`clar-sev-${cid}`}>Severity</label>
              <select
                id={`clar-sev-${cid}`}
                value={severity}
                onChange={(e) => setSeverity(e.target.value)}
                disabled={saving}
              >
                <option value="blocking">Blocking</option>
                <option value="important">Important</option>
                <option value="nice_to_have">Nice to have</option>
              </select>
            </div>
          </div>

          <div className="form-field">
            <label htmlFor={`clar-ans-${cid}`}>Client answer / resolution</label>
            <textarea
              id={`clar-ans-${cid}`}
              className="compact-textarea"
              rows={2}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
              disabled={saving}
              placeholder="Record client response or accepted assumption..."
            />
          </div>

          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <div className="actions">
            <button type="submit" className="button button-sm" disabled={saving}>
              {saving ? "Saving..." : savedNotice ? "Saved ✓" : "Save answer"}
            </button>
          </div>
        </form>
      ) : (
        item.answer && (
          <p className="answer-box">
            <strong>Answer:</strong> {item.answer}
          </p>
        )
      )}
    </div>
  );
}

export default function ClarificationsPanel({
  clarifications = [],
  projectId = null,
  versionId = null,
  canEdit = false,
  onVersionUpdated = null,
  onReanalysed = null,
}) {
  const [copied, setCopied] = useState(false);
  const [reanalysing, setReanalysing] = useState(false);
  const [reanalyseStage, setReanalyseStage] = useState("");
  const [reanalyseError, setReanalyseError] = useState("");
  const [showMessagePreview, setShowMessagePreview] = useState(false);

  const clientMessage = buildClientMessage(clarifications);
  const openCount = clarifications.filter((c) => (c.status || "open") === "open").length;
  const resolvedCount = clarifications.length - openCount;

  async function handleCopyMessage() {
    if (!clientMessage) return;
    await navigator.clipboard?.writeText(clientMessage);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleReanalyse() {
    if (!projectId) return;
    setReanalyseError("");
    setReanalyseStage("Starting re-analysis...");
    setReanalysing(true);
    try {
      const response = await reanalyseProject(projectId, { versionId }, (prog) => {
        if (prog?.message) setReanalyseStage(prog.message);
      });
      if (onReanalysed) {
        onReanalysed(response);
      } else if (onVersionUpdated) {
        onVersionUpdated(response.version);
      }
    } catch (err) {
      setReanalyseError(err.message);
    } finally {
      setReanalysing(false);
      setReanalyseStage("");
    }
  }

  return (
    <div className="clarifications-panel">
      <div className="clarifications-toolbar no-print">
        <div className="badge-group">
          <span className="tag-chip">{openCount} open</span>
          <span className="tag-chip">{resolvedCount} answered / assumed</span>
        </div>

        <div className="actions">
          {clientMessage && (
            <>
              <button
                type="button"
                className="button button-sm"
                onClick={() => setShowMessagePreview((v) => !v)}
              >
                {showMessagePreview ? "Hide message" : "Preview client message"}
              </button>
              <button type="button" className="button button-sm" onClick={handleCopyMessage}>
                {copied ? "Copied message ✓" : "Copy message to client"}
              </button>
            </>
          )}
          {projectId && canEdit && (
            <button
              type="button"
              className="primary button-sm"
              onClick={handleReanalyse}
              disabled={reanalysing}
            >
              {reanalysing ? "Re-analysing..." : "Re-analyse with answers"}
            </button>
          )}
        </div>
      </div>

      {reanalyseError && (
        <p className="error" role="alert">
          {reanalyseError}
        </p>
      )}

      {reanalysing && reanalyseStage && (
        <div className="progress-panel" role="status" aria-live="polite">
          <div className="progress-head">
            <span className="loading-dot" aria-hidden="true" />
            <span>{reanalyseStage}</span>
          </div>
        </div>
      )}

      {showMessagePreview && clientMessage && (
        <pre className="message-preview-box no-print">{clientMessage}</pre>
      )}

      {clarifications.length === 0 ? (
        <p className="muted">No clarifications recorded.</p>
      ) : (
        <div className="clarification-list">
          {clarifications.map((item, idx) => (
            <ClarificationCard
              key={`${versionId || "v"}-${item.id || idx}-${item.status}-${item.answer}`}
              item={item}
              index={idx}
              projectId={projectId}
              versionId={versionId}
              canEdit={canEdit}
              onVersionUpdated={onVersionUpdated}
            />
          ))}
        </div>
      )}
    </div>
  );
}
