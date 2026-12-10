import { useState } from "react";
import { editProjectVersion } from "../api.js";
import { normalizeResultForDisplay } from "../utils/normalizeResult.js";

export default function BriefEditor({ projectId, version, onSaved, onCancel }) {
  const initial = normalizeResultForDisplay(version.result);

  const [summary, setSummary] = useState(initial.summary || "");
  const [primaryStatement, setPrimaryStatement] = useState(
    initial.objectives.primary.statement || ""
  );
  const [kpisText, setKpisText] = useState(
    (initial.objectives.primary.successMetrics || []).join("\n")
  );
  const [features, setFeatures] = useState(initial.features.requested || []);
  const [phases, setPhases] = useState(initial.milestones.phases || []);
  const [changeSummary, setChangeSummary] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function updateFeature(index, patch) {
    setFeatures((prev) => prev.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  }

  function updatePhase(index, patch) {
    setPhases((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSaving(true);
    try {
      const payload = {
        summary,
        objectives: {
          primary: {
            statement: primaryStatement,
            successMetrics: kpisText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean),
            source: initial.objectives.primary.source || "inferred",
          },
          secondary: initial.objectives.secondary || [],
        },
        requestedFeatures: features.map((f) => ({
          ...f,
          priority: f.priority || "Must",
        })),
        phases: phases.map((p) => ({
          ...p,
          order: Number(p.order),
          durationDays: Number(p.durationDays || 0),
          dependsOn: Array.isArray(p.dependsOn) ? p.dependsOn.map(Number) : [0],
        })),
        changeSummary: changeSummary.trim() || undefined,
      };
      const res = await editProjectVersion(projectId, version.id, payload);
      onSaved?.(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="card brief-editor">
      <div className="page-header-row">
        <div>
          <p className="eyebrow">Manual brief revision</p>
          <h2>Edit brief (creates new version)</h2>
        </div>
        <button type="button" className="button button-sm" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>

      <div className="form-field">
        <label htmlFor="edit-summary">Executive summary</label>
        <textarea
          id="edit-summary"
          className="compact-textarea"
          rows={3}
          required
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </div>

      <div className="form-field">
        <label htmlFor="edit-primary-obj">Primary SMART objective</label>
        <input
          id="edit-primary-obj"
          type="text"
          required
          value={primaryStatement}
          onChange={(e) => setPrimaryStatement(e.target.value)}
        />
      </div>

      <div className="form-field">
        <label htmlFor="edit-kpis">Success metrics / KPIs (one per line)</label>
        <textarea
          id="edit-kpis"
          className="compact-textarea"
          rows={3}
          value={kpisText}
          onChange={(e) => setKpisText(e.target.value)}
        />
      </div>

      <div className="editor-section">
        <h3>Requested features ({features.length})</h3>
        {features.map((f, idx) => (
          <div key={f.id || idx} className="editor-row-feature">
            <input
              aria-label={`Feature ${idx + 1} name`}
              type="text"
              required
              value={f.name}
              onChange={(e) => updateFeature(idx, { name: e.target.value })}
            />
            <select
              aria-label={`Feature ${idx + 1} priority`}
              value={f.priority}
              onChange={(e) => updateFeature(idx, { priority: e.target.value })}
            >
              <option value="Must">Must</option>
              <option value="Should">Should</option>
              <option value="Could">Could</option>
              <option value="Won't">Won&apos;t</option>
            </select>
          </div>
        ))}
      </div>

      <div className="editor-section">
        <h3>Milestones &amp; durations ({phases.length})</h3>
        {phases.map((p, idx) => (
          <div key={p.order || idx} className="editor-row-phase">
            <span className="code-id">P{p.order}</span>
            <input
              aria-label={`Phase ${p.order} name`}
              type="text"
              required
              value={p.name}
              onChange={(e) => updatePhase(idx, { name: e.target.value })}
            />
            <input
              aria-label={`Phase ${p.order} duration in days`}
              type="number"
              min="0"
              required
              value={p.durationDays}
              onChange={(e) => updatePhase(idx, { durationDays: Number(e.target.value) })}
            />
          </div>
        ))}
      </div>

      <div className="form-field">
        <label htmlFor="edit-change-summary">Revision note</label>
        <input
          id="edit-change-summary"
          type="text"
          value={changeSummary}
          onChange={(e) => setChangeSummary(e.target.value)}
          placeholder="Adjusted priorities and frontend sprint duration"
        />
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="actions">
        <button type="submit" className="primary" disabled={saving}>
          {saving ? "Saving new version..." : "Save as new version"}
        </button>
      </div>
    </form>
  );
}
