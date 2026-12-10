import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { answerSharedClarification, fetchSharedBrief, submitSharedApproval } from "../api.js";
import { useFeatureFlags } from "../context/FeatureFlagsContext.jsx";
import ResultView from "../components/ResultView.jsx";

export default function ShareViewPage() {
  const { token } = useParams();
  const { isEnabled } = useFeatureFlags();
  const [payload, setPayload] = useState(null);
  const [password, setPassword] = useState("");
  const [verifiedPassword, setVerifiedPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const [responderName, setResponderName] = useState("");
  const [draftAnswers, setDraftAnswers] = useState({});
  const [submittingId, setSubmittingId] = useState("");
  const [feedback, setFeedback] = useState("");

  // R8 client approval state
  const [approvalName, setApprovalName] = useState("");
  const [approvalEmail, setApprovalEmail] = useState("");
  const [approvalNotes, setApprovalNotes] = useState("");
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalResult, setApprovalResult] = useState(null);

  useEffect(() => {
    let cancelled = false;
    fetchSharedBrief(token)
      .then((data) => {
        if (!cancelled) {
          setPayload(data);
          setNeedsPassword(false);
          setError("");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err.passwordRequired) {
          setNeedsPassword(true);
          setError("");
        } else {
          setError(err.message);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleUnlock(event) {
    event.preventDefault();
    setError("");
    setLoading(true);
    try {
      const data = await fetchSharedBrief(token, password);
      setPayload(data);
      setVerifiedPassword(password);
      setNeedsPassword(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function handleClientAnswer(event, cid) {
    event.preventDefault();
    const answer = (draftAnswers[cid] || "").trim();
    if (!answer) return;
    setError("");
    setFeedback("");
    setSubmittingId(cid);
    try {
      const updated = await answerSharedClarification(token, cid, {
        answer,
        responderName: responderName.trim() || "Client",
        password: verifiedPassword,
      });
      setPayload(updated);
      setDraftAnswers((prev) => ({ ...prev, [cid]: "" }));
      setFeedback("Thank you! Your response has been recorded.");
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmittingId("");
    }
  }

  async function handleClientApproval(decision) {
    setError("");
    setApprovalBusy(true);
    try {
      const res = await submitSharedApproval(token, {
        reviewerName: approvalName,
        reviewerEmail: approvalEmail,
        decision,
        notes: approvalNotes,
        password: verifiedPassword,
      });
      setApprovalResult(res.approval);
      if (res.payload) setPayload(res.payload);
    } catch (err) {
      setError(err.message);
    } finally {
      setApprovalBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="loading-state">
        <span className="loading-dot" aria-hidden="true" /> Loading shared project brief
      </div>
    );
  }

  if (needsPassword) {
    return (
      <div className="auth-shell">
        <div className="card auth-card">
          <p className="eyebrow">Protected client brief</p>
          <h1>Enter access password</h1>
          <form onSubmit={handleUnlock} className="auth-form">
            <div className="form-field">
              <label htmlFor="share-pw">Link password</label>
              <input
                id="share-pw"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password shared with you"
              />
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" className="primary">
              View brief
            </button>
          </form>
        </div>
      </div>
    );
  }

  if (error && !payload) {
    return (
      <div className="empty-state card">
        <p className="error">{error}</p>
        <p className="muted">This link may have expired, been revoked, or does not exist.</p>
      </div>
    );
  }

  const openClarifications = (payload?.result?.clarifications || []).filter(
    (c) => (c.status || "open") === "open"
  );

  return (
    <div className="share-view-page">
      <div className="analysis-heading">
        <p className="eyebrow">Shared client brief · Version {payload.version.versionNumber}</p>
        <h1>{payload.project.name}</h1>
        {payload.project.clientName && (
          <p className="muted">Prepared for {payload.project.clientName}</p>
        )}
      </div>

      {payload.permissions.allowClarificationAnswers && openClarifications.length > 0 && (
        <section className="card share-clarify-card no-print">
          <h2>Open questions for your input ({openClarifications.length})</h2>
          <p className="field-hint">
            You can reply to any open clarification below without creating an account.
          </p>
          <div className="form-field">
            <label htmlFor="client-responder-name">Your name</label>
            <input
              id="client-responder-name"
              type="text"
              value={responderName}
              onChange={(e) => setResponderName(e.target.value)}
              placeholder="e.g., Riya Patel"
            />
          </div>

          {feedback && <p className="answer-box" role="status">{feedback}</p>}
          {error && <p className="error" role="alert">{error}</p>}

          <div className="clarification-list">
            {openClarifications.map((item, idx) => {
              const cid = item.id || String(idx);
              return (
                <form
                  key={cid}
                  onSubmit={(e) => handleClientAnswer(e, cid)}
                  className="clarification-card"
                >
                  <div className="suggestion-top">
                    <strong>{item.question}</strong>
                    <span className={`risk-pill severity-${item.severity || "important"}`}>
                      {(item.severity || "important").replace(/_/g, " ")}
                    </span>
                  </div>
                  {item.whyItMatters && <p className="small-note">{item.whyItMatters}</p>}
                  <textarea
                    rows={2}
                    className="compact-textarea"
                    aria-label={`Answer for ${item.question}`}
                    value={draftAnswers[cid] || ""}
                    onChange={(e) =>
                      setDraftAnswers((prev) => ({ ...prev, [cid]: e.target.value }))
                    }
                    placeholder="Type your response..."
                    disabled={submittingId === cid}
                  />
                  <div className="actions">
                    <button
                      type="submit"
                      className="primary button-sm"
                      disabled={submittingId === cid || !(draftAnswers[cid] || "").trim()}
                    >
                      {submittingId === cid ? "Submitting..." : "Submit answer"}
                    </button>
                  </div>
                </form>
              );
            })}
          </div>
        </section>
      )}

      <ResultView result={payload.result} canEdit={false} />

      {isEnabled("FEATURE_APPROVALS") && payload.permissions?.allowApproval !== false && (
        <section className="card share-clarify-card no-print" aria-label="Client brief approval">
          <h2>Client Review &amp; Approval (Version v{payload.version.versionNumber})</h2>
          <p className="warning-banner">
            <strong>Notice:</strong> Submitting below creates an auditable{" "}
            <strong>approval record only, not a legal e-signature</strong>.
          </p>

          {approvalResult ? (
            <div className="answer-box" role="status">
              Recorded <strong>{approvalResult.status.replace("_", " ")}</strong> by{" "}
              {approvalResult.reviewerName} for v{approvalResult.versionNumber} at{" "}
              {new Date(approvalResult.createdAt).toLocaleString()}.
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleClientApproval("approved");
              }}
              className="auth-form"
            >
              <div className="form-grid-3">
                <div className="form-field">
                  <label htmlFor="app-name">Your full name</label>
                  <input
                    id="app-name"
                    type="text"
                    required
                    value={approvalName}
                    onChange={(e) => setApprovalName(e.target.value)}
                    placeholder="Alex Morgan"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="app-email">Your email</label>
                  <input
                    id="app-email"
                    type="email"
                    required
                    value={approvalEmail}
                    onChange={(e) => setApprovalEmail(e.target.value)}
                    placeholder="alex@client.com"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="app-notes">Comments (optional)</label>
                  <input
                    id="app-notes"
                    type="text"
                    value={approvalNotes}
                    onChange={(e) => setApprovalNotes(e.target.value)}
                    placeholder="Notes or requested changes..."
                  />
                </div>
              </div>
              {error && <p className="error" role="alert">{error}</p>}
              <div className="actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={approvalBusy || !approvalName.trim() || !approvalEmail.trim()}
                >
                  Approve brief
                </button>
                <button
                  type="button"
                  className="button"
                  disabled={approvalBusy || !approvalName.trim() || !approvalEmail.trim()}
                  onClick={() => handleClientApproval("changes_requested")}
                >
                  Request changes
                </button>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
