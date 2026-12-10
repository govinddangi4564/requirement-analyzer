import { useEffect, useMemo, useState } from "react";
import {
  documentExportUrl,
  generateProjectDocumentApi,
  listProjectDocuments,
  saveDocumentRevision,
} from "../api.js";

export default function DocumentsTab({ projectId, version, canEdit }) {
  const versionId = version?.id || null;

  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [generatingType, setGeneratingType] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selectedDocId, setSelectedDocId] = useState("");
  const [mode, setMode] = useState("preview"); // "preview" | "edit"
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSections, setDraftSections] = useState([]);

  useEffect(() => {
    if (!projectId || !versionId) return undefined;
    let cancelled = false;
    listProjectDocuments(projectId, versionId)
      .then((data) => {
        if (cancelled) return;
        const docs = Array.isArray(data.documents) ? data.documents : [];
        setDocuments(docs);
        if (docs.length > 0) {
          setSelectedDocId(docs[0].id);
          setDraftTitle(docs[0].title);
          setDraftSections(structuredClone(docs[0].sections || []));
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
  }, [projectId, versionId]);

  const activeDoc = useMemo(
    () => documents.find((d) => d.id === selectedDocId) || documents[0] || null,
    [documents, selectedDocId]
  );

  function selectDocument(doc) {
    setSelectedDocId(doc.id);
    setDraftTitle(doc.title);
    setDraftSections(structuredClone(doc.sections || []));
    setMode("preview");
  }

  async function handleGenerate(docType) {
    if (!versionId) return;
    setGeneratingType(docType);
    setError("");
    try {
      const res = await generateProjectDocumentApi(projectId, versionId, { docType });
      const created = res.document;
      setDocuments((prev) => [created, ...prev]);
      selectDocument(created);
    } catch (err) {
      setError(err.message);
    } finally {
      setGeneratingType("");
    }
  }

  async function handleSaveRevision(e) {
    e.preventDefault();
    if (!activeDoc || !versionId) return;
    setSaving(true);
    setError("");
    try {
      const res = await saveDocumentRevision(projectId, versionId, activeDoc.id, {
        title: draftTitle,
        sections: draftSections,
      });
      const created = res.document;
      setDocuments((prev) => [created, ...prev]);
      selectDocument(created);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  if (!versionId) {
    return (
      <div className="card">
        <h2>Proposals, SOW &amp; SRS Documents</h2>
        <p className="muted">Run a requirement analysis first to draft client documents.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading documents...</span>
        </div>
      </div>
    );
  }

  const brand = activeDoc?.brandingSnapshot || {};
  const accentColor = brand.primaryColor || "#173b67";

  return (
    <div className="tab-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Client Documents (Proposal, SOW, SRS)</h2>
            <p className="small-note">
              Timeline and financial numbers are pulled directly from Milestones and R2 Pricing.
            </p>
          </div>
          {canEdit && (
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={Boolean(generatingType)}
                onClick={() => handleGenerate("proposal")}
              >
                {generatingType === "proposal" ? "Drafting..." : "Generate Proposal"}
              </button>
              <button
                type="button"
                className="button"
                disabled={Boolean(generatingType)}
                onClick={() => handleGenerate("sow")}
              >
                {generatingType === "sow" ? "Drafting..." : "Generate SOW"}
              </button>
              <button
                type="button"
                className="button"
                disabled={Boolean(generatingType)}
                onClick={() => handleGenerate("srs")}
              >
                {generatingType === "srs" ? "Drafting..." : "Generate SRS"}
              </button>
            </div>
          )}
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {documents.length === 0 ? (
          <p className="muted">No documents generated yet for Brief v{version.versionNumber}.</p>
        ) : (
          <div className="backlog-toolbar">
            <div className="form-field" style={{ minWidth: 280 }}>
              <label htmlFor="doc-version-select">Document &amp; revision</label>
              <select
                id="doc-version-select"
                value={activeDoc?.id || ""}
                onChange={(e) => {
                  const found = documents.find((d) => d.id === e.target.value);
                  if (found) selectDocument(found);
                }}
              >
                {documents.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.docType.toUpperCase()} v{d.docVersion} — {d.title} ({d.source})
                  </option>
                ))}
              </select>
            </div>

            {activeDoc && (
              <div className="actions">
                <button
                  type="button"
                  className={`button button-sm ${mode === "preview" ? "primary-link" : ""}`}
                  onClick={() => setMode("preview")}
                >
                  Preview
                </button>
                {canEdit && (
                  <button
                    type="button"
                    className={`button button-sm ${mode === "edit" ? "primary-link" : ""}`}
                    onClick={() => {
                      setDraftTitle(activeDoc.title);
                      setDraftSections(structuredClone(activeDoc.sections || []));
                      setMode("edit");
                    }}
                  >
                    Edit sections (new version)
                  </button>
                )}
                <a
                  className="button button-sm"
                  href={documentExportUrl(projectId, versionId, activeDoc.id, "pdf")}
                >
                  Export PDF
                </a>
                <a
                  className="button button-sm"
                  href={documentExportUrl(projectId, versionId, activeDoc.id, "docx")}
                >
                  Export DOCX
                </a>
                <a
                  className="button button-sm"
                  href={documentExportUrl(projectId, versionId, activeDoc.id, "md")}
                >
                  Export MD
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      {activeDoc && mode === "preview" && (
        <article className="card document-preview" style={{ borderTop: `5px solid ${accentColor}` }}>
          <div className="page-header-row">
            <div>
              {brand.companyName && <p className="eyebrow">{brand.companyName}</p>}
              <h2 style={{ color: accentColor }}>
                {activeDoc.title} (v{activeDoc.docVersion})
              </h2>
            </div>
            <span className={`source-pill source-${activeDoc.source === "manual_edit" ? "inferred" : "ai_suggested"}`}>
              {activeDoc.source}
            </span>
          </div>

          <div className="story-stack">
            {(activeDoc.sections || []).map((sec) => (
              <section key={sec.key} className="story-card">
                <div className="project-card-top">
                  <strong style={{ color: accentColor }}>{sec.title}</strong>
                  <div className="badge-group">
                    {sec.dataBacked && <span className="tag-chip">Data-backed</span>}
                    {sec.requiresLegalReview && (
                      <span className="risk-pill risk-medium">Requires legal review</span>
                    )}
                  </div>
                </div>
                <pre className="message-preview-box">{sec.body}</pre>
              </section>
            ))}
          </div>

          {brand.footerText && (
            <p className="small-note" style={{ marginTop: 18 }}>
              {brand.footerText}
            </p>
          )}
        </article>
      )}

      {activeDoc && mode === "edit" && (
        <form onSubmit={handleSaveRevision} className="card auth-form">
          <h3>Create new document revision (from v{activeDoc.docVersion})</h3>
          <div className="form-field">
            <label htmlFor="doc-edit-title">Document title</label>
            <input
              id="doc-edit-title"
              type="text"
              required
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
            />
          </div>

          {draftSections.map((sec, idx) => (
            <div key={sec.key} className="form-field">
              <label htmlFor={`doc-sec-${sec.key}`}>
                {sec.title} {sec.requiresLegalReview ? "(Requires legal review)" : ""}
              </label>
              <textarea
                id={`doc-sec-${sec.key}`}
                className="compact-textarea"
                rows={4}
                value={sec.body}
                onChange={(e) => {
                  const next = [...draftSections];
                  next[idx] = { ...next[idx], body: e.target.value };
                  setDraftSections(next);
                }}
              />
            </div>
          ))}

          <div className="submit-row">
            <button type="submit" className="primary" disabled={saving}>
              {saving ? "Saving revision..." : `Save as v${activeDoc.docVersion + 1}`}
            </button>
            <button type="button" className="button" onClick={() => setMode("preview")}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
