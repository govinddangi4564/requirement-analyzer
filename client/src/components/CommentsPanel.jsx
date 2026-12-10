import { useState } from "react";
import { addVersionComment, deleteVersionComment } from "../api.js";

const SECTIONS = [
  "summary",
  "objectives",
  "features",
  "technical",
  "stack",
  "milestones",
  "assets",
  "budget",
  "risks",
  "clarifications",
];

export default function CommentsPanel({
  projectId,
  versionId,
  comments = [],
  canEdit = false,
  onCommentsUpdated,
}) {
  const [section, setSection] = useState("summary");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleAdd(event) {
    event.preventDefault();
    if (!body.trim()) return;
    setError("");
    setBusy(true);
    try {
      const res = await addVersionComment(projectId, versionId, { section, body: body.trim() });
      setBody("");
      onCommentsUpdated?.(res.comments);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(commentId) {
    setError("");
    setBusy(true);
    try {
      const res = await deleteVersionComment(projectId, versionId, commentId);
      onCommentsUpdated?.(res.comments);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card internal-comments no-print">
      <div className="page-header-row">
        <div>
          <p className="eyebrow">Team only · Hidden from client share links</p>
          <h2>Internal section comments ({comments.length})</h2>
        </div>
      </div>

      {canEdit && (
        <form onSubmit={handleAdd} className="auth-form">
          <div className="comment-input-row">
            <select
              aria-label="Target section"
              value={section}
              onChange={(e) => setSection(e.target.value)}
              disabled={busy}
            >
              {SECTIONS.map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0).toUpperCase() + s.slice(1)}
                </option>
              ))}
            </select>
            <input
              aria-label="Internal comment"
              type="text"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              disabled={busy}
              placeholder="Add internal review note..."
            />
            <button type="submit" className="button button-sm" disabled={busy || !body.trim()}>
              Post note
            </button>
          </div>
        </form>
      )}

      {error && <p className="error" role="alert">{error}</p>}

      {comments.length === 0 ? (
        <p className="muted">No internal comments on this version.</p>
      ) : (
        <ul className="recent">
          {comments.map((c) => (
            <li key={c.commentId}>
              <div>
                <span className="tag-chip">{c.section}</span>{" "}
                <strong>{c.authorName}</strong>: {c.body}
                <div className="muted small-text">{new Date(c.createdAt).toLocaleString()}</div>
              </div>
              {canEdit && (
                <button
                  type="button"
                  className="button button-sm"
                  disabled={busy}
                  onClick={() => handleDelete(c.commentId)}
                >
                  Delete
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
