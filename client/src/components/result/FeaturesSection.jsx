import { useState } from "react";
import { updateSuggestionDecision } from "../../api.js";

function resolveQuoteSource(sourceText, quote) {
  if (!sourceText || !quote) return "";
  const norm = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
  const target = norm(quote);
  if (!target) return "";
  const blockRx = /\[SOURCE:\s*([^\]]+)\]([\s\S]*?)\[\/SOURCE\]/g;
  let match;
  while ((match = blockRx.exec(sourceText)) !== null) {
    if (norm(match[2]).includes(target)) {
      return match[1].trim();
    }
  }
  return "";
}

function priorityClass(priority) {
  const slug = String(priority || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `priority priority-${slug}` : "priority";
}

export default function FeaturesSection({
  data,
  projectId,
  versionId,
  sourceText = "",
  canEdit,
  onVersionUpdated,
}) {
  const [tab, setTab] = useState("requested");
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");

  const { requested, existing, suggested } = data.features;

  async function handleDecision(suggestionId, decision) {
    if (!projectId || !versionId) return;
    setActionError("");
    setBusyId(suggestionId);
    try {
      const updated = await updateSuggestionDecision(projectId, versionId, suggestionId, decision);
      onVersionUpdated?.(updated.version);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setBusyId("");
    }
  }

  return (
    <>
      <section className="result-section feature-section">
        <div className="result-heading">
          <span className="result-index">03</span>
          <h2>Features</h2>
        </div>

        <div className="subtab-bar no-print" role="tablist" aria-label="Feature categories">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "requested"}
            className={`tab-button ${tab === "requested" ? "active" : ""}`}
            onClick={() => setTab("requested")}
          >
            Requested ({requested.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "existing"}
            className={`tab-button ${tab === "existing" ? "active" : ""}`}
            onClick={() => setTab("existing")}
          >
            Existing ({existing.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "suggested"}
            className={`tab-button ${tab === "suggested" ? "active" : ""}`}
            onClick={() => setTab("suggested")}
          >
            AI Suggested ({suggested.length})
          </button>
        </div>

        {actionError && (
          <p className="error" role="alert">
            {actionError}
          </p>
        )}

        <div className={`feature-pane ${tab === "requested" ? "is-active" : "print-only-pane"}`}>
          <h3 className="print-subheading">Requested features ({requested.length})</h3>
          {requested.length === 0 ? (
            <p className="muted">No requested features extracted.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>ID &amp; Feature</th>
                  <th>Priority</th>
                  <th>Relation</th>
                  <th>Source quote from client</th>
                </tr>
              </thead>
              <tbody>
                {requested.map((feature, index) => (
                  <tr key={feature.id || index}>
                    <td>
                      <div className="feature-name-cell">
                        <span className="code-id">{feature.id}</span> {feature.name}
                      </div>
                      {feature.description && <p className="small-note">{feature.description}</p>}
                      {feature.acceptanceCriteria?.length > 0 && (
                        <ul className="mini-list">
                          {feature.acceptanceCriteria.map((ac, i) => (
                            <li key={i}>{ac}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td>
                      <span className={priorityClass(feature.priority)}>{feature.priority}</span>
                    </td>
                    <td>
                      <span className="tag-chip">{(feature.relation || "new").replace(/_/g, " ")}</span>
                      {feature.relatedExistingFeatureId && (
                        <div className="small-note">Ref: {feature.relatedExistingFeatureId}</div>
                      )}
                    </td>
                    <td className="source-quote">
                      <span>“{feature.sourceQuote}”</span>
                      {(() => {
                        const src = resolveQuoteSource(sourceText, feature.sourceQuote);
                        return src ? <div className="small-note">From: {src}</div> : null;
                      })()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className={`feature-pane ${tab === "existing" ? "is-active" : "print-only-pane"}`}>
          <h3 className="print-subheading">Existing project features ({existing.length})</h3>
          {existing.length === 0 ? (
            <p className="muted">No prior features recorded for this project.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Feature</th>
                  <th>Status</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {existing.map((item, idx) => (
                  <tr key={item.id || idx}>
                    <td>{item.id}</td>
                    <td>{item.name}</td>
                    <td>
                      <span className={`status-pill status-${item.status}`}>
                        {item.status.replace("_", " ")}
                      </span>
                    </td>
                    <td>{item.notes || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className={`feature-pane ${tab === "suggested" ? "is-active" : "print-only-pane"}`}>
          <h3 className="print-subheading">AI-suggested improvements ({suggested.length})</h3>
          {suggested.length === 0 ? (
            <p className="muted">No AI feature suggestions generated.</p>
          ) : (
            <div className="suggestion-list">
              {suggested.map((item, idx) => {
                const sid = item.id || `S-${idx + 1}`;
                const decision = item.decision || "pending";
                return (
                  <article key={sid} className="suggestion-card">
                    <div className="suggestion-top">
                      <div>
                        <span className="source-pill source-ai_suggested">AI suggested</span>{" "}
                        <span className="code-id">{sid}</span> <strong>{item.name}</strong>
                      </div>
                      <div className="badge-group">
                        <span className="tag-chip">Complexity: {item.complexity}</span>
                        <span className="tag-chip">{item.effortDays}d est.</span>
                        <span className={`status-pill decision-${decision}`}>{decision}</span>
                      </div>
                    </div>
                    <p>{item.description}</p>
                    {item.businessValue && (
                      <p className="small-note">
                        <strong>Business value:</strong> {item.businessValue}
                      </p>
                    )}
                    {item.userStories?.length > 0 && (
                      <div className="small-note">
                        <strong>User stories:</strong> {item.userStories.join(" | ")}
                      </div>
                    )}
                    {item.acceptanceCriteria?.length > 0 && (
                      <ul className="mini-list">
                        {item.acceptanceCriteria.map((ac, i) => (
                          <li key={i}>{ac}</li>
                        ))}
                      </ul>
                    )}
                    {projectId && versionId && canEdit && (
                      <div className="decision-actions no-print">
                        {["accepted", "deferred", "rejected"].map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            className={`button-sm ${decision === opt ? "primary" : ""}`}
                            disabled={busyId === sid}
                            onClick={() => handleDecision(sid, opt)}
                          >
                            {opt.charAt(0).toUpperCase() + opt.slice(1)}
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="result-section impact-section">
        <div className="result-heading">
          <span className="result-index">04</span>
          <h2>Impact on existing features</h2>
        </div>
        {data.impactOnExisting.length === 0 ? (
          <p className="muted">
            {data.mode === "change_request"
              ? "No conflicts or breaking impacts flagged on existing features."
              : "Not applicable for a new project."}
          </p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Existing feature</th>
                <th>Impact assessment</th>
                <th>Risk</th>
              </tr>
            </thead>
            <tbody>
              {data.impactOnExisting.map((imp, idx) => (
                <tr key={idx}>
                  <td>{imp.existingFeatureId}</td>
                  <td>{imp.impact}</td>
                  <td>
                    <span className={`risk-pill risk-${imp.risk}`}>{imp.risk}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
