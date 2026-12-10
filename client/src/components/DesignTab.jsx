import { useEffect, useState } from "react";
import {
  generateVersionDesign,
  getVersionDesign,
  updateVersionDesign,
} from "../api.js";
import MermaidDiagram from "./MermaidDiagram.jsx";

const SUB_VIEWS = [
  { id: "architecture", label: "Architecture" },
  { id: "er", label: "ER Diagram" },
  { id: "sequence", label: "Sequence" },
  { id: "api", label: "API Endpoints" },
  { id: "data", label: "Database Entities" },
];

export default function DesignTab({ projectId, version, canEdit }) {
  const versionId = version?.id || null;
  const [design, setDesign] = useState(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [subView, setSubView] = useState("architecture");
  const [editingMermaidKey, setEditingMermaidKey] = useState("");
  const [mermaidDraft, setMermaidDraft] = useState("");

  useEffect(() => {
    if (!projectId || !versionId) return undefined;
    let cancelled = false;
    getVersionDesign(projectId, versionId)
      .then((data) => {
        if (!cancelled) setDesign(data.design || null);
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
  }, [projectId, versionId]);

  async function handleGenerate() {
    if (!versionId) return;
    setGenerating(true);
    setError("");
    try {
      const data = await generateVersionDesign(projectId, versionId, {});
      setDesign(data.design);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveMermaid(key) {
    if (!versionId || !design) return;
    setSaving(true);
    setError("");
    try {
      const data = await updateVersionDesign(projectId, versionId, {
        mermaid: { ...design.mermaid, [key]: mermaidDraft },
      });
      setDesign(data.design);
      setEditingMermaidKey("");
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteEndpoint(idx) {
    if (!versionId || !design) return;
    setSaving(true);
    setError("");
    try {
      const nextEndpoints = design.endpoints.filter((_, i) => i !== idx);
      if (nextEndpoints.length === 0) return;
      const data = await updateVersionDesign(projectId, versionId, { endpoints: nextEndpoints });
      setDesign(data.design);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!versionId) {
    return (
      <div className="card">
        <h2>Architecture &amp; Data Design</h2>
        <p className="muted">Run an analysis first to generate architecture and database diagrams.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading design views...</span>
        </div>
      </div>
    );
  }

  const archTable = design && (
    <table>
      <thead>
        <tr>
          <th>Component</th>
          <th>Layer</th>
          <th>Connects To</th>
        </tr>
      </thead>
      <tbody>
        {(design.architecture?.nodes || []).map((n) => (
          <tr key={n.id}>
            <td>{n.label}</td>
            <td>{n.layer}</td>
            <td>
              {(design.architecture?.edges || [])
                .filter((e) => e.from === n.id)
                .map((e) => `${e.to}${e.label ? ` (${e.label})` : ""}`)
                .join(", ") || "—"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  const entityTable = design && (
    <table>
      <thead>
        <tr>
          <th>Entity</th>
          <th>Fields</th>
          <th>Relationships</th>
          <th>Source</th>
        </tr>
      </thead>
      <tbody>
        {(design.entities || []).map((ent) => (
          <tr key={ent.name}>
            <td>
              <strong>{ent.name}</strong>
              {ent.description && <div className="small-note">{ent.description}</div>}
            </td>
            <td>
              {(ent.fields || []).map((f) => `${f.name}: ${f.type}${f.key ? ` (${f.key})` : ""}`).join(", ")}
            </td>
            <td>
              {(ent.relationships || []).map((r) => `${r.type} ${r.target} (${r.label})`).join("; ") || "—"}
            </td>
            <td>
              <span className="source-pill source-ai_suggested">{ent.source || "ai_suggested"}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="tab-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Architecture &amp; Data Design</h2>
            <p className="small-note">
              Generated from Brief v{version.versionNumber} using local Mermaid rendering.
              {design && (
                <>
                  {" "}
                  <span className="source-pill source-ai_suggested">ai_suggested</span>
                </>
              )}
            </p>
          </div>
          {canEdit && (
            <button type="button" className="primary" onClick={handleGenerate} disabled={generating}>
              {generating
                ? "Generating diagrams..."
                : design
                ? "Regenerate design"
                : "Generate architecture & ER"}
            </button>
          )}
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {!design ? (
          <p className="muted">No design diagrams generated for Brief v{version.versionNumber} yet.</p>
        ) : (
          <>
            <div className="subtab-bar" role="tablist" aria-label="Design sub-views">
              {SUB_VIEWS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="tab"
                  aria-selected={subView === v.id}
                  className={`tab-button ${subView === v.id ? "active" : ""}`}
                  onClick={() => {
                    setSubView(v.id);
                    setEditingMermaidKey("");
                  }}
                >
                  {v.label}
                </button>
              ))}
            </div>

            {["architecture", "er", "sequence"].includes(subView) && (
              <div>
                <MermaidDiagram
                  title={
                    subView === "architecture"
                      ? "System Architecture"
                      : subView === "er"
                      ? "Entity-Relationship Diagram"
                      : design.sequences?.[0]?.title || "Sequence Diagram"
                  }
                  definition={design.mermaid?.[subView] || ""}
                  fallbackContent={subView === "architecture" ? archTable : subView === "er" ? entityTable : null}
                />

                {canEdit && (
                  <div style={{ marginTop: 14 }}>
                    {editingMermaidKey === subView ? (
                      <div className="auth-form">
                        <label htmlFor="edit-mmd-source">Edit Mermaid source</label>
                        <textarea
                          id="edit-mmd-source"
                          rows={6}
                          value={mermaidDraft}
                          onChange={(e) => setMermaidDraft(e.target.value)}
                        />
                        <div className="actions">
                          <button
                            type="button"
                            className="primary button-sm"
                            disabled={saving}
                            onClick={() => handleSaveMermaid(subView)}
                          >
                            {saving ? "Saving..." : "Save diagram"}
                          </button>
                          <button
                            type="button"
                            className="button button-sm"
                            onClick={() => setEditingMermaidKey("")}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="button button-sm"
                        onClick={() => {
                          setMermaidDraft(design.mermaid?.[subView] || "");
                          setEditingMermaidKey(subView);
                        }}
                      >
                        Edit Mermaid source
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {subView === "api" && (
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Path</th>
                    <th>Purpose</th>
                    <th>Auth</th>
                    <th>Source</th>
                    {canEdit && <th>Remove</th>}
                  </tr>
                </thead>
                <tbody>
                  {(design.endpoints || []).map((ep, idx) => (
                    <tr key={`${ep.method}-${ep.path}-${idx}`}>
                      <td><span className="code-id">{ep.method}</span></td>
                      <td><code>{ep.path}</code></td>
                      <td>{ep.purpose}</td>
                      <td>{ep.auth}</td>
                      <td><span className="source-pill source-ai_suggested">{ep.source || "ai_suggested"}</span></td>
                      {canEdit && (
                        <td>
                          <button
                            type="button"
                            className="button button-sm danger"
                            disabled={design.endpoints.length <= 1}
                            onClick={() => handleDeleteEndpoint(idx)}
                          >
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {subView === "data" && entityTable}
          </>
        )}
      </div>
    </div>
  );
}
