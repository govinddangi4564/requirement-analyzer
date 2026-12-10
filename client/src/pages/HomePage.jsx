import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  createProjectWithAnalysis,
  getProject,
  getUsageQuota,
  listAnalyses,
  listProjects,
  listProjectVersions,
  listTemplates,
  runChangeRequestAnalysis,
} from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import { useFeatureFlags } from "../context/FeatureFlagsContext.jsx";
import MultiSourcePanel from "../components/MultiSourcePanel.jsx";
import { scanAndRedactPII } from "../utils/piiScan.js";

const STAGE_PROGRESS = {
  reading: 25,
  extracting: 55,
  planning: 80,
  validating: 95,
};

function extractMilestonesSummary(version) {
  const res = version?.result;
  if (!res) return [];
  if (Array.isArray(res.milestones?.phases)) {
    return res.milestones.phases.map((p) => `${p.name} (${p.durationDays}d)`);
  }
  if (Array.isArray(res.milestones)) {
    return res.milestones;
  }
  return [];
}

function extractOpenClarifications(version) {
  const res = version?.result;
  if (!res) return [];
  if (Array.isArray(res.clarifications)) {
    return res.clarifications.filter((c) => (c.status || "open") === "open");
  }
  if (Array.isArray(res.clarificationQuestions)) {
    return res.clarificationQuestions.map((q) => ({ question: q, severity: "important" }));
  }
  return [];
}

export default function HomePage() {
  const navigate = useNavigate();
  const { canEdit } = useAuth();
  const { isEnabled } = useFeatureFlags();

  // Intake flow mode: "" (step 1) | "new" | "existing"
  const [flow, setFlow] = useState("");
  const [newSubStep, setNewSubStep] = useState("budget"); // "budget" | "source"

  // New project fields
  const [projectName, setProjectName] = useState("");
  const [clientName, setClientName] = useState("");
  const [clientEmail, setClientEmail] = useState("");
  const [budgetProvided, setBudgetProvided] = useState("provided");
  const [budgetMode, setBudgetMode] = useState("exact"); // "exact" | "range"
  const [budgetAmount, setBudgetAmount] = useState("");
  const [budgetMin, setBudgetMin] = useState("");
  const [budgetMax, setBudgetMax] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [flexibility, setFlexibility] = useState("flexible");
  const [paymentModel, setPaymentModel] = useState("fixed_price");
  const [targetDeadline, setTargetDeadline] = useState("");

  // Existing project search & selection
  const [projectQuery, setProjectQuery] = useState("");
  const [projectOptions, setProjectOptions] = useState([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [selectedProject, setSelectedProject] = useState(null);
  const [selectedVersions, setSelectedVersions] = useState([]);
  const [loadingProject, setLoadingProject] = useState(false);

  // Source inputs (shared between new & existing change request)
  const [text, setText] = useState("");
  const [changeSummary, setChangeSummary] = useState("");
  const [files, setFiles] = useState([]);
  const [redactPii, setRedactPii] = useState(false);

  // R10 Templates & customization
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [language, setLanguage] = useState("");
  const [workspaceCustomization, setWorkspaceCustomization] = useState(null);

  const [loading, setLoading] = useState(false);
  const [liveStage, setLiveStage] = useState({
    stage: "reading",
    message: "Preparing requirement intake...",
  });
  const [quota, setQuota] = useState(null);
  const [error, setError] = useState("");

  const [recentProjects, setRecentProjects] = useState([]);
  const [legacyRecent, setLegacyRecent] = useState([]);

  const piiScan = useMemo(() => scanAndRedactPII(text), [text]);

  useEffect(() => {
    let cancelled = false;
    listProjects()
      .then((data) => {
        if (!cancelled) {
          setRecentProjects(data);
          setProjectOptions(data);
        }
      })
      .catch(() => {});
    listAnalyses()
      .then((data) => {
        if (!cancelled) setLegacyRecent(data);
      })
      .catch(() => {});
    getUsageQuota()
      .then((q) => {
        if (!cancelled) setQuota(q);
      })
      .catch(() => {});
    if (isEnabled("FEATURE_TEMPLATES")) {
      listTemplates()
        .then((res) => {
          if (cancelled) return;
          setTemplates(res.templates || []);
          if (res.customization) {
            setWorkspaceCustomization(res.customization);
            if (res.customization.defaultCurrency) {
              setCurrency((prev) => (prev === "INR" ? res.customization.defaultCurrency : prev));
            }
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [isEnabled]);

  useEffect(() => {
    if (flow !== "existing") return undefined;
    let cancelled = false;
    listProjects({ q: projectQuery })
      .then((data) => {
        if (!cancelled) setProjectOptions(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [flow, projectQuery]);

  useEffect(() => {
    if (!selectedProjectId) return undefined;
    let cancelled = false;
    Promise.all([getProject(selectedProjectId), listProjectVersions(selectedProjectId)])
      .then(([proj, vers]) => {
        if (!cancelled) {
          setSelectedProject(proj);
          setSelectedVersions(vers);
          setLoadingProject(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message);
          setLoadingProject(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProjectId]);

  function handleSelectProject(id) {
    setError("");
    setSelectedProject(null);
    setSelectedVersions([]);
    setSelectedProjectId(id);
    if (id) setLoadingProject(true);
  }

  function handleFilesChange(event) {
    const incoming = Array.from(event.target.files || []);
    if (incoming.length === 0) return;
    setFiles((prev) => [...prev, ...incoming]);
    event.target.value = "";
  }

  function removeFile(index) {
    setFiles((prev) => prev.filter((_, idx) => idx !== index));
  }

  function buildBudgetPayload() {
    if (budgetProvided === "not_provided") {
      return {
        status: "not_provided",
        currency,
        flexibility: "unknown",
        paymentModel: "unknown",
      };
    }
    return {
      status: "provided",
      amount: budgetMode === "exact" && budgetAmount ? Number(budgetAmount) : null,
      min: budgetMode === "range" && budgetMin ? Number(budgetMin) : null,
      max: budgetMode === "range" && budgetMax ? Number(budgetMax) : null,
      currency,
      flexibility,
      paymentModel,
    };
  }

  function validateBudgetStep() {
    if (!projectName.trim()) {
      setError("Enter a project name to continue.");
      return false;
    }
    if (budgetProvided === "provided") {
      if (budgetMode === "exact" && (!budgetAmount || Number(budgetAmount) <= 0)) {
        setError("Enter a budget amount greater than 0, or mark budget as not provided.");
        return false;
      }
      if (budgetMode === "range") {
        const minN = budgetMin ? Number(budgetMin) : null;
        const maxN = budgetMax ? Number(budgetMax) : null;
        if (minN == null && maxN == null) {
          setError("Enter a minimum or maximum budget range.");
          return false;
        }
        if (minN != null && maxN != null && maxN < minN) {
          setError("Maximum budget must be at least the minimum budget.");
          return false;
        }
      }
    }
    setError("");
    return true;
  }

  async function handleNewProjectSubmit(event) {
    event.preventDefault();
    if (!validateBudgetStep()) return;
    if (!text.trim() && files.length === 0) {
      setError("Paste requirements or upload at least one document.");
      return;
    }

    setError("");
    setLiveStage({ stage: "reading", message: "Reading and validating requirement documents..." });
    setLoading(true);
    try {
      const created = await createProjectWithAnalysis({
        name: projectName.trim(),
        clientName: clientName.trim(),
        clientEmail: clientEmail.trim(),
        budget: buildBudgetPayload(),
        targetDeadline: targetDeadline || null,
        text: text.trim(),
        files,
        redactPii,
        templateId,
        language,
        onProgress: (prog) => setLiveStage(prog),
      });
      navigate(`/projects/${created.id}?tab=brief`);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }

  async function handleExistingProjectSubmit(event) {
    event.preventDefault();
    if (!selectedProjectId) {
      setError("Select an existing project first.");
      return;
    }
    if (!text.trim() && files.length === 0) {
      setError("Describe the requested change/feature or attach a document.");
      return;
    }

    setError("");
    setLiveStage({ stage: "reading", message: "Reading existing project scope and change request..." });
    setLoading(true);
    try {
      await runChangeRequestAnalysis(selectedProjectId, {
        text: text.trim(),
        changeSummary: changeSummary.trim() || "Change request analysis",
        files,
        redactPii,
        templateId,
        language,
        onProgress: (prog) => setLiveStage(prog),
      });
      navigate(`/projects/${selectedProjectId}?tab=brief`);
    } catch (err) {
      setError(err.message);
      setLoading(false);
    }
  }

  const milestones = extractMilestonesSummary(selectedProject?.currentVersion);
  const openClarifications = extractOpenClarifications(selectedProject?.currentVersion);

  return (
    <div className="home-page">
      <section className="page-intro">
        <p className="eyebrow">Project intake wizard</p>
        <h1>
          Turn client input into <span className="highlight-text">clear project direction.</span>
        </h1>
        <p className="intro-copy">
          Start a new client brief with budget checks or analyze a change request against an
          existing project&apos;s scope and history.
        </p>
      </section>

      {!canEdit ? (
        <div className="card">
          <p className="muted">
            Your role is read-only. Browse existing projects from the{" "}
            <Link className="text-link" to="/projects">
              Projects dashboard
            </Link>
            .
          </p>
        </div>
      ) : (
        <div className="intake-layout">
          <div className="card intake-card">
            <div className="wizard-question">
              <p className="eyebrow">Step 1 · Project context</p>
              <h2>Is this an existing project or a new project?</h2>
              <div className="choice-grid">
                <button
                  type="button"
                  className={`choice-card ${flow === "new" ? "selected" : ""}`}
                  onClick={() => {
                    setFlow("new");
                    setNewSubStep("budget");
                    setError("");
                  }}
                  disabled={loading}
                >
                  <strong>New project</strong>
                  <span>Capture budget &amp; deadline first, then analyze client requirements.</span>
                </button>
                <button
                  type="button"
                  className={`choice-card ${flow === "existing" ? "selected" : ""}`}
                  onClick={() => {
                    setFlow("existing");
                    setError("");
                  }}
                  disabled={loading}
                >
                  <strong>Existing project</strong>
                  <span>Review prior scope &amp; features, then run a change-request analysis.</span>
                </button>
              </div>
            </div>

            {flow === "new" && (
              <form onSubmit={handleNewProjectSubmit} className="wizard-form">
                <div className="wizard-step-bar">
                  <button
                    type="button"
                    className={`step-pill ${newSubStep === "budget" ? "active" : ""}`}
                    onClick={() => setNewSubStep("budget")}
                    disabled={loading}
                  >
                    1. Client budget &amp; meta
                  </button>
                  <button
                    type="button"
                    className={`step-pill ${newSubStep === "source" ? "active" : ""}`}
                    onClick={() => {
                      if (validateBudgetStep()) setNewSubStep("source");
                    }}
                    disabled={loading}
                  >
                    2. Requirements source
                  </button>
                </div>

                {newSubStep === "budget" && (
                  <div className="wizard-section">
                    <div className="form-grid-3">
                      <div className="form-field">
                        <label htmlFor="new-proj-name">Project name *</label>
                        <input
                          id="new-proj-name"
                          type="text"
                          required
                          value={projectName}
                          onChange={(e) => setProjectName(e.target.value)}
                          placeholder="D2C Storefront Redesign"
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="new-client-name">Client name</label>
                        <input
                          id="new-client-name"
                          type="text"
                          value={clientName}
                          onChange={(e) => setClientName(e.target.value)}
                          placeholder="Acme Retail"
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor="new-client-email">Client email</label>
                        <input
                          id="new-client-email"
                          type="email"
                          value={clientEmail}
                          onChange={(e) => setClientEmail(e.target.value)}
                          placeholder="stakeholder@acme.com"
                        />
                      </div>
                    </div>

                    <fieldset className="budget-fieldset">
                      <legend>Client budget requirements</legend>
                      <div className="radio-row">
                        <label className="radio-label">
                          <input
                            type="radio"
                            name="budgetProvided"
                            checked={budgetProvided === "provided"}
                            onChange={() => setBudgetProvided("provided")}
                          />
                          Budget provided
                        </label>
                        <label className="radio-label">
                          <input
                            type="radio"
                            name="budgetProvided"
                            checked={budgetProvided === "not_provided"}
                            onChange={() => setBudgetProvided("not_provided")}
                          />
                          Budget declined or unknown
                        </label>
                      </div>

                      {budgetProvided === "not_provided" ? (
                        <p className="warning-banner">
                          A <strong>blocking clarification</strong> for Client Budget will be added
                          automatically to the brief.
                        </p>
                      ) : (
                        <>
                          <div className="form-grid-3">
                            <div className="form-field">
                              <label htmlFor="budget-currency">Currency</label>
                              <select
                                id="budget-currency"
                                value={currency}
                                onChange={(e) => setCurrency(e.target.value)}
                              >
                                <option value="INR">INR (₹)</option>
                                <option value="USD">USD ($)</option>
                                <option value="EUR">EUR (€)</option>
                                <option value="GBP">GBP (£)</option>
                              </select>
                            </div>
                            <div className="form-field">
                              <label htmlFor="budget-mode">Format</label>
                              <select
                                id="budget-mode"
                                value={budgetMode}
                                onChange={(e) => setBudgetMode(e.target.value)}
                              >
                                <option value="exact">Exact amount</option>
                                <option value="range">Min – Max range</option>
                              </select>
                            </div>
                            <div className="form-field">
                              <label htmlFor="budget-flex">Flexibility</label>
                              <select
                                id="budget-flex"
                                value={flexibility}
                                onChange={(e) => setFlexibility(e.target.value)}
                              >
                                <option value="fixed">Fixed</option>
                                <option value="flexible">Flexible</option>
                                <option value="unknown">Unknown</option>
                              </select>
                            </div>
                          </div>

                          <div className="form-grid-3">
                            {budgetMode === "exact" ? (
                              <div className="form-field">
                                <label htmlFor="budget-amount">Budget amount *</label>
                                <input
                                  id="budget-amount"
                                  type="number"
                                  min="1"
                                  value={budgetAmount}
                                  onChange={(e) => setBudgetAmount(e.target.value)}
                                  placeholder="500000"
                                />
                              </div>
                            ) : (
                              <>
                                <div className="form-field">
                                  <label htmlFor="budget-min">Min budget</label>
                                  <input
                                    id="budget-min"
                                    type="number"
                                    min="0"
                                    value={budgetMin}
                                    onChange={(e) => setBudgetMin(e.target.value)}
                                    placeholder="300000"
                                  />
                                </div>
                                <div className="form-field">
                                  <label htmlFor="budget-max">Max budget</label>
                                  <input
                                    id="budget-max"
                                    type="number"
                                    min="0"
                                    value={budgetMax}
                                    onChange={(e) => setBudgetMax(e.target.value)}
                                    placeholder="500000"
                                  />
                                </div>
                              </>
                            )}
                            <div className="form-field">
                              <label htmlFor="payment-model">Payment model</label>
                              <select
                                id="payment-model"
                                value={paymentModel}
                                onChange={(e) => setPaymentModel(e.target.value)}
                              >
                                <option value="fixed_price">Fixed price</option>
                                <option value="time_and_material">Time &amp; material</option>
                                <option value="unknown">Unknown</option>
                              </select>
                            </div>
                            <div className="form-field">
                              <label htmlFor="target-deadline">Target deadline</label>
                              <input
                                id="target-deadline"
                                type="date"
                                value={targetDeadline}
                                onChange={(e) => setTargetDeadline(e.target.value)}
                              />
                            </div>
                          </div>
                        </>
                      )}
                    </fieldset>

                    {error && <p className="error" role="alert">{error}</p>}

                    <div className="submit-row">
                      <button
                        type="button"
                        className="primary"
                        onClick={() => {
                          if (validateBudgetStep()) setNewSubStep("source");
                        }}
                      >
                        Continue to requirements →
                      </button>
                    </div>
                  </div>
                )}

                {newSubStep === "source" && (
                  <div className="wizard-section">
                    {isEnabled("FEATURE_TEMPLATES") && (
                      <div className="form-grid-2" style={{ marginBottom: "0.75rem" }}>
                        <div className="form-field">
                          <label htmlFor="new-analysis-template">Analysis template (optional)</label>
                          <select
                            id="new-analysis-template"
                            value={templateId}
                            onChange={(e) => setTemplateId(e.target.value)}
                            disabled={loading}
                          >
                            <option value="">Default (no template)</option>
                            {templates.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name} ({t.projectType})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-field">
                          <label htmlFor="new-analysis-language">Output language</label>
                          <select
                            id="new-analysis-language"
                            value={language}
                            onChange={(e) => setLanguage(e.target.value)}
                            disabled={loading}
                          >
                            <option value="">
                              Workspace default ({workspaceCustomization?.outputLanguage || "English"})
                            </option>
                            <option value="English">English</option>
                            <option value="Hindi">Hindi</option>
                          </select>
                        </div>
                      </div>
                    )}
                    {isEnabled("FEATURE_MULTISOURCE") && (
                      <MultiSourcePanel
                        disabled={loading}
                        onAppendBundledText={(bundled) =>
                          setText((prev) => (prev.trim() ? `${prev.trim()}\n\n${bundled}` : bundled))
                        }
                      />
                    )}
                    <label htmlFor="requirements">Client conversation or requirement notes</label>
                    <textarea
                      id="requirements"
                      rows={9}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      disabled={loading}
                      placeholder="Paste meeting notes, WhatsApp/email threads, or requirements..."
                    />
                    <p className="input-meta">
                      <span>Combine pasted text and/or multiple uploaded documents.</span>
                      <span>{text.trim().length.toLocaleString()} characters</span>
                    </p>

                    <div className="upload-row">
                      <div>
                        <label htmlFor="new-files">Attach documents (multiple allowed)</label>
                        <p className="field-hint">PDF, DOCX, or TXT · max 4 MB per file</p>
                      </div>
                      <label className="file-button" htmlFor="new-files">
                        <span aria-hidden="true">+</span> Add files
                        <input
                          id="new-files"
                          type="file"
                          multiple
                          accept=".pdf,.docx,.txt"
                          onChange={handleFilesChange}
                          disabled={loading}
                        />
                      </label>
                    </div>

                    {files.length > 0 && (
                      <ul className="file-chip-list">
                        {files.map((f, idx) => (
                          <li key={`${f.name}-${idx}`} className="file-chip">
                            <span>{f.name}</span>
                            <button
                              type="button"
                              className="button-sm"
                              onClick={() => removeFile(idx)}
                              disabled={loading}
                              aria-label={`Remove ${f.name}`}
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}

                    {piiScan.hasSensitiveData && (
                      <div className="warning-banner pii-warning" role="status">
                        <div>
                          <strong>Sensitive data detected before AI submission:</strong>{" "}
                          {piiScan.findings.map((f) => `${f.label} (${f.count})`).join(", ")}.
                        </div>
                        <button
                          type="button"
                          className="button button-sm"
                          onClick={() => setText(piiScan.redactedText)}
                        >
                          Redact secrets &amp; cards now
                        </button>
                      </div>
                    )}

                    <label className="radio-label">
                      <input
                        type="checkbox"
                        checked={redactPii}
                        onChange={(e) => setRedactPii(e.target.checked)}
                        disabled={loading}
                      />
                      Auto-redact secrets, tokens, and payment card numbers on server
                    </label>

                    {error && <p className="error" role="alert">{error}</p>}

                    {loading && (
                      <div className="progress-panel" role="status" aria-live="polite">
                        <div className="progress-head">
                          <span className="loading-dot" aria-hidden="true" />
                          <span>{liveStage.message}</span>
                        </div>
                        <div className="progress-track" aria-hidden="true">
                          <div
                            className="progress-fill"
                            style={{ width: `${STAGE_PROGRESS[liveStage.stage] || 40}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="submit-row">
                      <button
                        type="button"
                        className="button"
                        onClick={() => setNewSubStep("budget")}
                        disabled={loading}
                      >
                        ← Back to budget
                      </button>
                      <button type="submit" className="primary" disabled={loading}>
                        {loading ? "Analyzing project..." : "Create project brief"}
                      </button>
                    </div>
                  </div>
                )}
              </form>
            )}

            {flow === "existing" && (
              <form onSubmit={handleExistingProjectSubmit} className="wizard-form">
                <div className="form-field">
                  <label htmlFor="existing-search">Search existing projects</label>
                  <input
                    id="existing-search"
                    type="text"
                    value={projectQuery}
                    onChange={(e) => setProjectQuery(e.target.value)}
                    placeholder="Type project or client name..."
                  />
                </div>

                <div className="form-field">
                  <label htmlFor="existing-select">Select project</label>
                  <select
                    id="existing-select"
                    value={selectedProjectId}
                    onChange={(e) => handleSelectProject(e.target.value)}
                    disabled={loading}
                  >
                    <option value="">-- Choose a project --</option>
                    {projectOptions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.clientName ? `(${p.clientName})` : ""} [{p.status}]
                      </option>
                    ))}
                  </select>
                </div>

                {loadingProject && (
                  <div className="loading-state">
                    <span className="loading-dot" aria-hidden="true" /> Loading project context
                  </div>
                )}

                {selectedProject && (
                  <div className="context-panel">
                    <div className="page-header-row">
                      <div>
                        <p className="eyebrow">Previous project context</p>
                        <h3>{selectedProject.name}</h3>
                      </div>
                      <Link className="text-link" to={`/projects/${selectedProject.id}`}>
                        Open full project →
                      </Link>
                    </div>

                    <dl className="overview-dl">
                      <div>
                        <dt>Client &amp; Status</dt>
                        <dd>
                          {selectedProject.clientName || "Unspecified"} · {selectedProject.status}
                        </dd>
                      </div>
                      <div>
                        <dt>Budget &amp; Deadline</dt>
                        <dd>
                          {selectedProject.budget?.status === "provided"
                            ? `${selectedProject.budget.currency} ${
                                selectedProject.budget.amount ??
                                `${selectedProject.budget.min ?? "?"}–${selectedProject.budget.max ?? "?"}`
                              }`
                            : "Not provided"}{" "}
                          ·{" "}
                          {selectedProject.targetDeadline
                            ? new Date(selectedProject.targetDeadline).toLocaleDateString()
                            : "No deadline"}
                        </dd>
                      </div>
                      <div>
                        <dt>Primary objective</dt>
                        <dd>{selectedProject.primaryObjective || "None recorded"}</dd>
                      </div>
                      <div>
                        <dt>Versions &amp; Assets</dt>
                        <dd>
                          {selectedVersions.length} version(s) · {selectedProject.assets?.length || 0}{" "}
                          asset(s)
                        </dd>
                      </div>
                    </dl>

                    {selectedProject.existingFeatures?.length > 0 && (
                      <div className="context-subblock">
                        <strong>Existing features ({selectedProject.existingFeatures.length})</strong>
                        <ul className="compact-list">
                          {selectedProject.existingFeatures.map((f, i) => (
                            <li key={f.featureId || i}>
                              <span>{f.name}</span>{" "}
                              <span className={`status-pill status-${f.status}`}>{f.status}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {milestones.length > 0 && (
                      <div className="context-subblock">
                        <strong>Current milestones</strong>
                        <ul className="compact-list">
                          {milestones.slice(0, 6).map((m, i) => (
                            <li key={i}>{m}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {openClarifications.length > 0 && (
                      <div className="context-subblock">
                        <strong>Open clarifications ({openClarifications.length})</strong>
                        <ul className="compact-list">
                          {openClarifications.slice(0, 4).map((c, i) => (
                            <li key={i}>{c.question}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {selectedProject.assets?.length > 0 && (
                      <div className="context-subblock">
                        <strong>Uploaded assets ({selectedProject.assets.length})</strong>
                        <ul className="compact-list">
                          {selectedProject.assets.slice(0, 5).map((a) => (
                            <li key={a.id}>
                              {a.originalName} ({a.type.replace(/_/g, " ")}) — {a.status}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {selectedVersions.length > 0 && (
                      <div className="context-subblock">
                        <strong>Version history ({selectedVersions.length})</strong>
                        <ul className="compact-list">
                          {selectedVersions.slice(0, 5).map((v) => (
                            <li key={v.id}>
                              v{v.versionNumber} ({v.mode.replace(/_/g, " ")}) ·{" "}
                              {new Date(v.createdAt).toLocaleDateString()}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {selectedProject && (
                  <div className="wizard-section">
                    {isEnabled("FEATURE_TEMPLATES") && (
                      <div className="form-grid-2" style={{ marginBottom: "0.75rem" }}>
                        <div className="form-field">
                          <label htmlFor="existing-analysis-template">Analysis template (optional)</label>
                          <select
                            id="existing-analysis-template"
                            value={templateId}
                            onChange={(e) => setTemplateId(e.target.value)}
                            disabled={loading}
                          >
                            <option value="">Default (no template)</option>
                            {templates.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name} ({t.projectType})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="form-field">
                          <label htmlFor="existing-analysis-language">Output language</label>
                          <select
                            id="existing-analysis-language"
                            value={language}
                            onChange={(e) => setLanguage(e.target.value)}
                            disabled={loading}
                          >
                            <option value="">
                              Workspace default ({workspaceCustomization?.outputLanguage || "English"})
                            </option>
                            <option value="English">English</option>
                            <option value="Hindi">Hindi</option>
                          </select>
                        </div>
                      </div>
                    )}
                    {isEnabled("FEATURE_MULTISOURCE") && (
                      <MultiSourcePanel
                        disabled={loading}
                        onAppendBundledText={(bundled) =>
                          setText((prev) => (prev.trim() ? `${prev.trim()}\n\n${bundled}` : bundled))
                        }
                      />
                    )}
                    <label htmlFor="change-request-text">
                      What feature or change do you want?
                    </label>
                    <textarea
                      id="change-request-text"
                      rows={7}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      disabled={loading}
                      placeholder="Describe the new feature request, modification, or paste the client message..."
                    />

                    <div className="form-field">
                      <label htmlFor="change-summary">Short version note (optional)</label>
                      <input
                        id="change-summary"
                        type="text"
                        value={changeSummary}
                        onChange={(e) => setChangeSummary(e.target.value)}
                        disabled={loading}
                        placeholder="e.g., Added Razorpay checkout and GST invoicing"
                      />
                    </div>

                    <div className="upload-row">
                      <div>
                        <label htmlFor="existing-files">Attach supporting documents</label>
                        <p className="field-hint">PDF, DOCX, or TXT · max 4 MB per file</p>
                      </div>
                      <label className="file-button" htmlFor="existing-files">
                        <span aria-hidden="true">+</span> Add files
                        <input
                          id="existing-files"
                          type="file"
                          multiple
                          accept=".pdf,.docx,.txt"
                          onChange={handleFilesChange}
                          disabled={loading}
                        />
                      </label>
                    </div>

                    {files.length > 0 && (
                      <ul className="file-chip-list">
                        {files.map((f, idx) => (
                          <li key={`${f.name}-${idx}`} className="file-chip">
                            <span>{f.name}</span>
                            <button
                              type="button"
                              className="button-sm"
                              onClick={() => removeFile(idx)}
                              disabled={loading}
                              aria-label={`Remove ${f.name}`}
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}

                    {piiScan.hasSensitiveData && (
                      <div className="warning-banner pii-warning" role="status">
                        <div>
                          <strong>Sensitive data detected before AI submission:</strong>{" "}
                          {piiScan.findings.map((f) => `${f.label} (${f.count})`).join(", ")}.
                        </div>
                        <button
                          type="button"
                          className="button button-sm"
                          onClick={() => setText(piiScan.redactedText)}
                        >
                          Redact secrets &amp; cards now
                        </button>
                      </div>
                    )}

                    <label className="radio-label">
                      <input
                        type="checkbox"
                        checked={redactPii}
                        onChange={(e) => setRedactPii(e.target.checked)}
                        disabled={loading}
                      />
                      Auto-redact secrets, tokens, and payment card numbers on server
                    </label>

                    {error && <p className="error" role="alert">{error}</p>}

                    {loading && (
                      <div className="progress-panel" role="status" aria-live="polite">
                        <div className="progress-head">
                          <span className="loading-dot" aria-hidden="true" />
                          <span>{liveStage.message}</span>
                        </div>
                        <div className="progress-track" aria-hidden="true">
                          <div
                            className="progress-fill"
                            style={{ width: `${STAGE_PROGRESS[liveStage.stage] || 40}%` }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="submit-row">
                      <button type="submit" className="primary" disabled={loading}>
                        {loading ? "Analyzing change request..." : "Run change-request analysis"}
                      </button>
                    </div>
                  </div>
                )}

                {!selectedProject && error && <p className="error" role="alert">{error}</p>}
              </form>
            )}
          </div>

          <aside className="brief-preview" aria-label="What your project brief includes">
            <p className="eyebrow">Enterprise workflow</p>
            <h2>From conversation to versioned delivery plan.</h2>
            <ul className="benefit-list">
              <li>
                <span className="benefit-icon">01</span>
                <div>
                  <strong>Budget &amp; scope alignment</strong>
                  <small>Flags missing budgets as blocking clarifications automatically.</small>
                </div>
              </li>
              <li>
                <span className="benefit-icon">02</span>
                <div>
                  <strong>Change-request awareness</strong>
                  <small>Compares new requests against existing features without overwriting history.</small>
                </div>
              </li>
              <li>
                <span className="benefit-icon">03</span>
                <div>
                  <strong>Multi-document intake</strong>
                  <small>Combine pasted notes with multiple PDF, DOCX, or TXT files.</small>
                </div>
              </li>
            </ul>
            <div className="preview-note">
              <span aria-hidden="true">✓</span> Every brief is stored as an immutable project version.
            </div>
            {quota && (
              <p className="quota-note">
                Daily quota: {quota.userUsed}/{quota.userLimit} user · {quota.workspaceUsed}/
                {quota.workspaceLimit} workspace
              </p>
            )}
          </aside>
        </div>
      )}

      {recentProjects.length > 0 && (
        <section className="card recent-card">
          <div className="page-header-row compact-heading">
            <div>
              <p className="eyebrow">Portfolio</p>
              <h2>Recent projects</h2>
            </div>
            <Link className="text-link" to="/projects">
              View all →
            </Link>
          </div>
          <ul className="recent">
            {recentProjects.slice(0, 6).map((item) => (
              <li key={item.id}>
                <Link to={`/projects/${item.id}`}>
                  {item.name}
                  <span aria-hidden="true">→</span>
                </Link>
                <span className="muted">
                  {item.clientName || "Unspecified client"} ·{" "}
                  {new Date(item.updatedAt).toLocaleDateString()}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {legacyRecent.length > 0 && (
        <section className="card recent-card">
          <div className="card-heading compact-heading">
            <div>
              <p className="eyebrow">Legacy briefs</p>
              <h2>Standalone analyses</h2>
            </div>
          </div>
          <ul className="recent">
            {legacyRecent.slice(0, 5).map((item) => (
              <li key={item.id}>
                <Link to={`/analyses/${item.id}`}>
                  {item.title}
                  <span aria-hidden="true">→</span>
                </Link>
                <span className="muted">{new Date(item.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
