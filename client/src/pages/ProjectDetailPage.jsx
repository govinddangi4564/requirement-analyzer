import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  archiveProject,
  deleteProject,
  diffProjectVersions,
  getIntegrationsStatus,
  getProject,
  getProjectActivity,
  getProjectVersion,
  listProjectVersions,
  listTemplates,
  pushVersionToIntegration,
  updateProject,
  versionExportUrl,
} from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useFeatureFlags } from "../context/FeatureFlagsContext.jsx";
import ResultView from "../components/ResultView.jsx";
import ClarificationsPanel from "../components/ClarificationsPanel.jsx";
import AssetsPanel from "../components/AssetsPanel.jsx";
import BriefEditor from "../components/BriefEditor.jsx";
import SharePanel from "../components/SharePanel.jsx";
import CommentsPanel from "../components/CommentsPanel.jsx";
import { normalizeResultForDisplay } from "../utils/normalizeResult.js";

const BacklogTab = lazy(() => import("../components/BacklogTab.jsx"));
const PricingTab = lazy(() => import("../components/PricingTab.jsx"));
const DocumentsTab = lazy(() => import("../components/DocumentsTab.jsx"));
const DesignTab = lazy(() => import("../components/DesignTab.jsx"));
const QualityTab = lazy(() => import("../components/QualityTab.jsx"));
const ApprovalsTab = lazy(() => import("../components/ApprovalsTab.jsx"));
const AssistantPanel = lazy(() => import("../components/AssistantPanel.jsx"));

const BASE_TABS = [
  { id: "overview", label: "Overview" },
  { id: "brief", label: "Brief" },
  { id: "versions", label: "Versions" },
  { id: "assets", label: "Assets" },
  { id: "clarifications", label: "Clarifications" },
  { id: "activity", label: "Activity" },
];

export default function ProjectDetailPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { canEdit, canDelete } = useAuth();
  const { isEnabled } = useFeatureFlags();

  const visibleTabs = useMemo(() => {
    const extra = [];
    if (isEnabled("FEATURE_BACKLOG")) {
      extra.push({ id: "backlog", label: "Backlog" });
    }
    if (isEnabled("FEATURE_PRICING")) {
      extra.push({ id: "pricing", label: "Pricing" });
    }
    if (isEnabled("FEATURE_PROPOSAL")) {
      extra.push({ id: "documents", label: "Documents" });
    }
    if (isEnabled("FEATURE_DIAGRAMS")) {
      extra.push({ id: "design", label: "Design" });
    }
    if (isEnabled("FEATURE_QUALITY")) {
      extra.push({ id: "quality", label: "Quality" });
    }
    if (isEnabled("FEATURE_APPROVALS")) {
      extra.push({ id: "approvals", label: "Approvals & Changes" });
    }
    return [
      BASE_TABS[0],
      BASE_TABS[1],
      ...extra,
      ...BASE_TABS.slice(2),
    ];
  }, [isEnabled]);

  const [activeTab, setActiveTab] = useState(searchParams.get("tab") || "overview");
  const [project, setProject] = useState(null);
  const [versions, setVersions] = useState([]);
  const [selectedVersion, setSelectedVersion] = useState(null);
  const [activity, setActivity] = useState([]);
  const [diffFrom, setDiffFrom] = useState("");
  const [diffTo, setDiffTo] = useState("");
  const [diffResult, setDiffResult] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [editingMeta, setEditingMeta] = useState(false);
  const [editingBrief, setEditingBrief] = useState(false);
  const [showSharePanel, setShowSharePanel] = useState(false);
  const [showAssistant, setShowAssistant] = useState(false);
  const [integrations, setIntegrations] = useState({ jira: false, trello: false, notion: false, linear: false });
  const [integrationMsg, setIntegrationMsg] = useState("");
  const [terminologyLabel, setTerminologyLabel] = useState("phase");
  const [metaForm, setMetaForm] = useState({ name: "", clientName: "", status: "active" });

  const loadData = useCallback(async () => {
    const [projData, versionList, actList] = await Promise.all([
      getProject(id),
      listProjectVersions(id),
      getProjectActivity(id),
    ]);
    setProject(projData);
    setMetaForm({
      name: projData.name,
      clientName: projData.clientName || "",
      status: projData.status,
    });
    setVersions(versionList);
    setSelectedVersion(projData.currentVersion || null);
    setActivity(actList);
    if (versionList.length >= 2) {
      setDiffTo(versionList[0].id);
      setDiffFrom(versionList[1].id);
    }
  }, [id]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      getProject(id),
      listProjectVersions(id),
      getProjectActivity(id),
      getIntegrationsStatus().catch(() => ({ jira: false, trello: false, notion: false, linear: false })),
      isEnabled("FEATURE_TEMPLATES") ? listTemplates().catch(() => null) : Promise.resolve(null),
    ])
      .then(([projData, versionList, actList, intStatus, tplData]) => {
        if (cancelled) return;
        setProject(projData);
        setMetaForm({
          name: projData.name,
          clientName: projData.clientName || "",
          status: projData.status,
        });
        setVersions(versionList);
        setSelectedVersion(projData.currentVersion || null);
        setActivity(actList);
        setIntegrations(intStatus);
        if (tplData?.customization?.terminologyLabel) {
          setTerminologyLabel(tplData.customization.terminologyLabel);
        }
        if (versionList.length >= 2) {
          setDiffTo(versionList[0].id);
          setDiffFrom(versionList[1].id);
        }
        setError("");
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
  }, [id, isEnabled]);

  async function handleInspectVersion(vid) {
    setError("");
    try {
      const data = await getProjectVersion(id, vid);
      setSelectedVersion(data);
      setActiveTab("brief");
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRunDiff() {
    if (!diffFrom || !diffTo) return;
    setError("");
    try {
      const result = await diffProjectVersions(id, diffFrom, diffTo);
      setDiffResult(result);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleSaveMeta(event) {
    event.preventDefault();
    setError("");
    try {
      await updateProject(id, metaForm);
      setEditingMeta(false);
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleArchive() {
    if (!window.confirm("Archive this project?")) return;
    try {
      await archiveProject(id);
      await loadData();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDelete() {
    if (!window.confirm("Permanently delete this project and all versions?")) return;
    try {
      await deleteProject(id);
      navigate("/projects", { replace: true });
    } catch (err) {
      setError(err.message);
    }
  }

  if (loading) {
    return (
      <div className="loading-state">
        <span className="loading-dot" aria-hidden="true" /> Loading project workspace
      </div>
    );
  }

  if (error && !project) {
    return (
      <div className="empty-state card">
        <p className="error">{error}</p>
        <Link className="text-link" to="/projects">
          ← Back to projects
        </Link>
      </div>
    );
  }

  const activeVersion = selectedVersion || project?.currentVersion || null;
  const normalizedBrief = normalizeResultForDisplay(activeVersion?.result);
  const clarificationsList = normalizedBrief?.clarifications || [];
  const openBlocking = clarificationsList.filter(
    (c) => (c.status || "open") === "open" && c.severity === "blocking"
  );

  function handleVersionUpdate(updatedVer) {
    setSelectedVersion(updatedVer);
    setProject((prev) =>
      prev && String(prev.currentVersion?.id) === String(updatedVer.id)
        ? { ...prev, currentVersion: updatedVer }
        : prev
    );
  }

  async function handleReanalysedResponse(response) {
    setProject((prev) => ({
      ...(prev || {}),
      ...response.project,
      currentVersion: response.version,
    }));
    setSelectedVersion(response.version);
    setVersions((prev) => [response.version, ...prev.filter((v) => v.id !== response.version.id)]);
    setEditingBrief(false);
    setActiveTab("brief");
  }

  async function handlePushIntegration(provider) {
    if (!selectedVersion) return;
    setError("");
    setIntegrationMsg("");
    try {
      const res = await pushVersionToIntegration(project.id, selectedVersion.id, provider);
      setIntegrationMsg(`Exported ${res.count} feature(s) to ${provider}.`);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="project-detail-page">
      <div className="toolbar no-print">
        <Link className="back-link" to="/projects">
          ← All projects
        </Link>
        <div className="actions">
          {isEnabled("FEATURE_ASSISTANT") && (
            <button
              type="button"
              className={`button ${showAssistant ? "primary-link" : ""}`}
              onClick={() => setShowAssistant((v) => !v)}
            >
              {showAssistant ? "Hide assistant" : "Ask the brief"}
            </button>
          )}
          <button
            type="button"
            className="button"
            onClick={() => setShowSharePanel((v) => !v)}
          >
            {showSharePanel ? "Close share" : "Share with client"}
          </button>
          {canEdit && project.status !== "archived" && canDelete && (
            <button type="button" className="button" onClick={handleArchive}>
              Archive
            </button>
          )}
          {canDelete && (
            <button type="button" className="danger" onClick={handleDelete}>
              Delete
            </button>
          )}
        </div>
      </div>

      <div className="analysis-heading">
        <div className="project-head-meta">
          <span className={`status-pill status-${project.status}`}>
            {project.status.replace("_", " ")}
          </span>
          {project.clientName && <span className="muted">Client: {project.clientName}</span>}
          <span className="muted">{versions.length} versions</span>
        </div>
        <h1>{project.name}</h1>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {showSharePanel && (
        <div className="no-print">
          <SharePanel
            projectId={project.id}
            versionId={activeVersion?.id || null}
            canEdit={canEdit}
          />
        </div>
      )}

      {showAssistant && isEnabled("FEATURE_ASSISTANT") && (
        <div className="no-print">
          <Suspense fallback={<div className="card">Loading brief assistant...</div>}>
            <AssistantPanel
              projectId={project.id}
              version={activeVersion}
              canEdit={canEdit}
              onNavigateTab={(tab) => setActiveTab(tab)}
              onClarificationAdded={loadData}
            />
          </Suspense>
        </div>
      )}

      {openBlocking.length > 0 && (
        <div className="blocking-banner no-print" role="status">
          <div>
            <strong>
              {openBlocking.length} blocking question{openBlocking.length > 1 ? "s" : ""} open
            </strong>
            <p className="small-note">
              {openBlocking[0].question}
              {openBlocking.length > 1 ? ` (+${openBlocking.length - 1} more)` : ""}
            </p>
          </div>
          <button
            type="button"
            className="button button-sm"
            onClick={() => setActiveTab("clarifications")}
          >
            Resolve questions →
          </button>
        </div>
      )}

      <div className="tab-bar no-print" role="tablist" aria-label="Project sections">
        {visibleTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`tab-button ${activeTab === tab.id ? "active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {activeTab === "overview" && (
        <div className="tab-panel">
          <div className="card">
            <div className="page-header-row">
              <h2>Project overview</h2>
              {canEdit && (
                <button
                  type="button"
                  className="button button-sm"
                  onClick={() => setEditingMeta((v) => !v)}
                >
                  {editingMeta ? "Cancel" : "Edit details"}
                </button>
              )}
            </div>

            {editingMeta ? (
              <form onSubmit={handleSaveMeta} className="auth-form">
                <div className="form-grid-3">
                  <div className="form-field">
                    <label htmlFor="edit-proj-name">Name</label>
                    <input
                      id="edit-proj-name"
                      type="text"
                      required
                      value={metaForm.name}
                      onChange={(e) => setMetaForm((f) => ({ ...f, name: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="edit-proj-client">Client</label>
                    <input
                      id="edit-proj-client"
                      type="text"
                      value={metaForm.clientName}
                      onChange={(e) => setMetaForm((f) => ({ ...f, clientName: e.target.value }))}
                    />
                  </div>
                  <div className="form-field">
                    <label htmlFor="edit-proj-status">Status</label>
                    <select
                      id="edit-proj-status"
                      value={metaForm.status}
                      onChange={(e) => setMetaForm((f) => ({ ...f, status: e.target.value }))}
                    >
                      <option value="draft">Draft</option>
                      <option value="active">Active</option>
                      <option value="in_review">In review</option>
                      <option value="approved">Approved</option>
                      <option value="archived">Archived</option>
                    </select>
                  </div>
                </div>
                <div className="submit-row">
                  <button type="submit" className="primary">
                    Save project details
                  </button>
                </div>
              </form>
            ) : (
              <dl className="overview-dl">
                <div>
                  <dt>Primary objective</dt>
                  <dd>{project.primaryObjective || "Not yet defined"}</dd>
                </div>
                <div>
                  <dt>Budget</dt>
                  <dd>
                    {project.budget?.status === "provided"
                      ? `${project.budget.currency} ${
                          project.budget.amount ??
                          `${project.budget.min ?? "?"}–${project.budget.max ?? "?"}`
                        } (${project.budget.flexibility}, ${project.budget.paymentModel})`
                      : "Not provided"}
                  </dd>
                </div>
                <div>
                  <dt>Target deadline</dt>
                  <dd>
                    {project.targetDeadline
                      ? new Date(project.targetDeadline).toLocaleDateString()
                      : "Not specified"}
                  </dd>
                </div>
                <div>
                  <dt>Client contact</dt>
                  <dd>{project.clientEmail || "Not specified"}</dd>
                </div>
              </dl>
            )}
          </div>

          <div className="card">
            <h2>Existing features ({project.existingFeatures?.length || 0})</h2>
            {!project.existingFeatures?.length ? (
              <p className="muted">No existing features recorded yet.</p>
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
                  {project.existingFeatures.map((f, idx) => (
                    <tr key={f.featureId || idx}>
                      <td>{f.featureId}</td>
                      <td>{f.name}</td>
                      <td>
                        <span className={`status-pill status-${f.status}`}>
                          {f.status.replace("_", " ")}
                        </span>
                      </td>
                      <td>{f.notes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {activeTab === "brief" && (
        <div className="tab-panel">
          {selectedVersion ? (
            <>
              <div className="card version-banner">
                <span>
                  Viewing <strong>Version {selectedVersion.versionNumber}</strong> (
                  {selectedVersion.mode.replace("_", " ")}) · Schema v{selectedVersion.schemaVersion}
                </span>
                <div className="actions no-print">
                  {canEdit && (
                    <button
                      type="button"
                      className="button button-sm"
                      onClick={() => setEditingBrief((v) => !v)}
                    >
                      {editingBrief ? "Close editor" : "Edit brief"}
                    </button>
                  )}
                  <a
                    className="button button-sm"
                    href={versionExportUrl(project.id, selectedVersion.id, "md")}
                    download
                  >
                    MD
                  </a>
                  <a
                    className="button button-sm"
                    href={versionExportUrl(project.id, selectedVersion.id, "pdf")}
                    download
                  >
                    PDF
                  </a>
                  <a
                    className="button button-sm"
                    href={versionExportUrl(project.id, selectedVersion.id, "docx")}
                    download
                  >
                    DOCX
                  </a>
                  <a
                    className="button button-sm"
                    href={versionExportUrl(project.id, selectedVersion.id, "csv")}
                    download
                  >
                    CSV
                  </a>
                  <button type="button" className="button button-sm" onClick={() => window.print()}>
                    Print
                  </button>
                  {canEdit &&
                    Object.entries(integrations)
                      .filter(([, enabled]) => enabled)
                      .map(([provider]) => (
                        <button
                          key={provider}
                          type="button"
                          className="button button-sm"
                          onClick={() => handlePushIntegration(provider)}
                        >
                          Push to {provider}
                        </button>
                      ))}
                </div>
              </div>
              {integrationMsg && (
                <p className="answer-box" role="status">
                  {integrationMsg}
                </p>
              )}
              {editingBrief ? (
                <BriefEditor
                  projectId={project.id}
                  version={selectedVersion}
                  onSaved={handleReanalysedResponse}
                  onCancel={() => setEditingBrief(false)}
                />
              ) : (
                <>
                  <ResultView
                    result={selectedVersion.result}
                    projectId={project.id}
                    versionId={selectedVersion.id}
                    sourceText={selectedVersion.sourceText || ""}
                    canEdit={canEdit}
                    terminologyLabel={terminologyLabel}
                    onVersionUpdated={handleVersionUpdate}
                    onReanalysed={handleReanalysedResponse}
                  />
                  <CommentsPanel
                    projectId={project.id}
                    versionId={selectedVersion.id}
                    comments={selectedVersion.comments || []}
                    canEdit={canEdit}
                    onCommentsUpdated={(nextComments) => {
                      setSelectedVersion((prev) =>
                        prev ? { ...prev, comments: nextComments } : prev
                      );
                    }}
                  />
                </>
              )}
            </>
          ) : (
            <div className="card">
              <p className="muted">No brief versions generated for this project yet.</p>
            </div>
          )}
        </div>
      )}

      {activeTab === "versions" && (
        <div className="tab-panel">
          <div className="card">
            <h2>Version history</h2>
            {versions.length === 0 ? (
              <p className="muted">No versions recorded yet.</p>
            ) : (
              <ul className="recent">
                {versions.map((v) => (
                  <li key={v.id}>
                    <div>
                      <strong>Version {v.versionNumber}</strong>{" "}
                      <span className="role-badge">{v.mode.replace("_", " ")}</span>
                      {v.changeSummary && <p className="field-hint">{v.changeSummary}</p>}
                    </div>
                    <div className="actions">
                      <span className="muted">{new Date(v.createdAt).toLocaleString()}</span>
                      <button
                        type="button"
                        className="button button-sm"
                        onClick={() => handleInspectVersion(v.id)}
                      >
                        View
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {versions.length >= 2 && (
            <div className="card">
              <h2>Compare versions</h2>
              <div className="diff-controls">
                <div className="form-field">
                  <label htmlFor="diff-from">From version</label>
                  <select
                    id="diff-from"
                    value={diffFrom}
                    onChange={(e) => setDiffFrom(e.target.value)}
                  >
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.versionNumber} ({v.mode})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="diff-to">To version</label>
                  <select id="diff-to" value={diffTo} onChange={(e) => setDiffTo(e.target.value)}>
                    {versions.map((v) => (
                      <option key={v.id} value={v.id}>
                        v{v.versionNumber} ({v.mode})
                      </option>
                    ))}
                  </select>
                </div>
                <button type="button" className="primary" onClick={handleRunDiff}>
                  Compare
                </button>
              </div>

              {diffResult && (
                <div className="diff-summary">
                  <h3>
                    Delta: v{diffResult.from.versionNumber} → v{diffResult.to.versionNumber}
                  </h3>
                  <div className="diff-grid">
                    <div>
                      <strong>Features added ({diffResult.features.added.length})</strong>
                      <ul>
                        {diffResult.features.added.map((f, i) => (
                          <li key={i} className="diff-added">
                            + {f.name} ({f.priority})
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <strong>Features removed ({diffResult.features.removed.length})</strong>
                      <ul>
                        {diffResult.features.removed.map((f, i) => (
                          <li key={i} className="diff-removed">
                            − {f.name} ({f.priority})
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <strong>Features changed ({diffResult.features.changed.length})</strong>
                      <ul>
                        {diffResult.features.changed.map((f, i) => (
                          <li key={i} className="diff-changed">
                            ~ {f.name}: {f.changes.join(", ")}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                  <p className="project-meta-line">
                    Timeline delta:{" "}
                    {diffResult.timelineDelta.deltaDays == null
                      ? "N/A"
                      : `${diffResult.timelineDelta.deltaDays >= 0 ? "+" : ""}${diffResult.timelineDelta.deltaDays} days (${diffResult.timelineDelta.fromDays} → ${diffResult.timelineDelta.toDays} days)`}
                  </p>
                  <p className="project-meta-line">
                    Budget feasibility: {diffResult.budgetDelta.fromFeasibility} →{" "}
                    {diffResult.budgetDelta.toFeasibility}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeTab === "assets" && (
        <div className="tab-panel">
          <AssetsPanel
            projectId={project.id}
            assetRequests={normalizedBrief?.assetRequests || []}
            assets={project.assets || []}
            canEdit={canEdit}
            onRefresh={loadData}
          />
        </div>
      )}

      {activeTab === "clarifications" && (
        <div className="tab-panel">
          <div className="card">
            <h2>Clarifications ({clarificationsList.length})</h2>
            <ClarificationsPanel
              clarifications={clarificationsList}
              projectId={project.id}
              versionId={activeVersion?.id || null}
              canEdit={canEdit}
              onVersionUpdated={handleVersionUpdate}
              onReanalysed={handleReanalysedResponse}
            />
          </div>
        </div>
      )}

      {activeTab === "activity" && (
        <div className="tab-panel">
          <div className="card">
            <h2>Activity feed</h2>
            {activity.length === 0 ? (
              <p className="muted">No activity recorded yet.</p>
            ) : (
              <ul className="recent">
                {activity.map((entry) => (
                  <li key={entry.id}>
                    <span>
                      <strong>{entry.action}</strong>
                      {entry.resourceType ? ` (${entry.resourceType})` : ""}
                    </span>
                    <span className="muted">{new Date(entry.createdAt).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {activeTab === "backlog" && isEnabled("FEATURE_BACKLOG") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading backlog tab...</span>
              </div>
            </div>
          }
        >
          <BacklogTab
            projectId={project.id}
            version={activeVersion}
            normalizedBrief={normalizedBrief}
            canEdit={canEdit}
            terminologyLabel={terminologyLabel}
          />
        </Suspense>
      )}

      {activeTab === "pricing" && isEnabled("FEATURE_PRICING") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading pricing tab...</span>
              </div>
            </div>
          }
        >
          <PricingTab
            projectId={project.id}
            projectCurrency={project.budget?.currency || "INR"}
            version={activeVersion}
            canEdit={canEdit}
          />
        </Suspense>
      )}

      {activeTab === "documents" && isEnabled("FEATURE_PROPOSAL") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading documents tab...</span>
              </div>
            </div>
          }
        >
          <DocumentsTab
            projectId={project.id}
            version={activeVersion}
            canEdit={canEdit}
          />
        </Suspense>
      )}

      {activeTab === "design" && isEnabled("FEATURE_DIAGRAMS") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading design tab...</span>
              </div>
            </div>
          }
        >
          <DesignTab
            projectId={project.id}
            version={activeVersion}
            canEdit={canEdit}
          />
        </Suspense>
      )}

      {activeTab === "quality" && isEnabled("FEATURE_QUALITY") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading quality tab...</span>
              </div>
            </div>
          }
        >
          <QualityTab
            projectId={project.id}
            version={activeVersion}
            canEdit={canEdit}
          />
        </Suspense>
      )}

      {activeTab === "approvals" && isEnabled("FEATURE_APPROVALS") && (
        <Suspense
          fallback={
            <div className="card">
              <div className="loading-state">
                <div className="loading-dot" />
                <span>Loading approvals tab...</span>
              </div>
            </div>
          }
        >
          <ApprovalsTab
            projectId={project.id}
            activeVersion={activeVersion}
            versions={versions}
            canEdit={canEdit}
            canDecideCr={canDelete}
            onRefresh={loadData}
          />
        </Suspense>
      )}
    </div>
  );
}
