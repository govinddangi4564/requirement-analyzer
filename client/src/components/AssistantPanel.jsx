import { useEffect, useState } from "react";
import {
  addAssistantClarification,
  askBriefQuestion,
  clearAssistantThread,
  getAssistantThread,
} from "../api.js";

export default function AssistantPanel({
  projectId,
  version,
  canEdit,
  onNavigateTab,
  onClarificationAdded,
}) {
  const versionId = version?.id || null;
  const [messages, setMessages] = useState([]);
  const [suggestedPrompts, setSuggestedPrompts] = useState([]);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    getAssistantThread(projectId)
      .then((data) => {
        if (!cancelled) {
          setMessages(Array.isArray(data.messages) ? data.messages : []);
          setSuggestedPrompts(Array.isArray(data.suggestedPrompts) ? data.suggestedPrompts : []);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function submitQuestion(textToAsk) {
    const q = String(textToAsk || "").trim();
    if (!q || !versionId) return;
    setSending(true);
    setError("");
    try {
      const data = await askBriefQuestion(projectId, { versionId, question: q });
      setMessages(Array.isArray(data.messages) ? data.messages : []);
      setQuestion("");
    } catch (err) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function handleClear() {
    setError("");
    try {
      await clearAssistantThread(projectId);
      setMessages([]);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleAddClarification(msg) {
    if (!canEdit || !versionId || !msg.suggestedClarification) return;
    setError("");
    try {
      await addAssistantClarification(projectId, {
        versionId,
        question: msg.suggestedClarification,
        messageId: msg.id,
      });
      setMessages((prev) =>
        prev.map((m) => (m.id === msg.id ? { ...m, clarificationAdded: true } : m))
      );
      onClarificationAdded?.();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <section className="card assistant-panel" aria-label="Ask the brief assistant">
      <div className="page-header-row">
        <div>
          <h2>Ask the brief assistant</h2>
          <p className="small-note">
            Grounded strictly in Brief v{version?.versionNumber || 1} project data. Out-of-scope questions become clarifications.
          </p>
        </div>
        {messages.length > 0 && (
          <button type="button" className="button button-sm danger" onClick={handleClear}>
            Clear history
          </button>
        )}
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {suggestedPrompts.length > 0 && (
        <div className="tag-row" style={{ marginBottom: 12 }}>
          {suggestedPrompts.map((promptText) => (
            <button
              key={promptText}
              type="button"
              className="button button-sm"
              disabled={sending || !versionId}
              onClick={() => submitQuestion(promptText)}
            >
              {promptText}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <p className="muted">Loading conversation history...</p>
      ) : (
        <div className="assistant-messages">
          {messages.length === 0 ? (
            <p className="muted">Ask a question about scope, risks, timeline, open items, or pricing.</p>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`assistant-msg ${msg.role === "user" ? "assistant-user" : "assistant-bot"}`}
              >
                <div className="project-card-top">
                  <strong>{msg.role === "user" ? "You" : "Brief Assistant"}</strong>
                  <span className="small-text muted">
                    {msg.createdAt ? new Date(msg.createdAt).toLocaleTimeString() : ""}
                  </span>
                </div>
                <p style={{ margin: "4px 0 0" }}>{msg.content}</p>

                {msg.citations?.length > 0 && (
                  <div className="tag-row" style={{ marginTop: 8 }}>
                    {msg.citations.map((cit, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="tag-chip citation-btn"
                        onClick={() => onNavigateTab?.(cit.tab || "brief")}
                      >
                        Source: {cit.label} →
                      </button>
                    ))}
                  </div>
                )}

                {msg.notFoundInBrief && msg.suggestedClarification && (
                  <div className="warning-banner" style={{ marginTop: 8 }}>
                    <div>
                      <strong>Suggested clarification:</strong> {msg.suggestedClarification}
                    </div>
                    {canEdit && !msg.clarificationAdded && (
                      <button
                        type="button"
                        className="button button-sm"
                        style={{ marginTop: 6 }}
                        onClick={() => handleAddClarification(msg)}
                      >
                        + Add as clarification
                      </button>
                    )}
                    {msg.clarificationAdded && (
                      <span className="status-pill status-active" style={{ marginTop: 6 }}>
                        Added to clarifications
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitQuestion(question);
        }}
        className="assistant-form"
      >
        <input
          type="text"
          aria-label="Ask a question about this project brief"
          placeholder={versionId ? "Ask a question about features, timeline, risks, or pricing..." : "Run analysis first..."}
          disabled={!versionId || sending}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button type="submit" className="primary" disabled={!versionId || sending || !question.trim()}>
          {sending ? "Thinking..." : "Ask"}
        </button>
      </form>
    </section>
  );
}
