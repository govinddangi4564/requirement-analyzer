import { useEffect, useMemo, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import {
  analyzeVersionQuality,
  getVersionQuality,
  listTemplates,
  updateQualityFindingDecision,
} from "../api.js";
import { useFeatureFlags } from "../context/FeatureFlagsContext.jsx";
import ChartAccessibilitySummary from "./ChartAccessibilitySummary.jsx";

const PROJECT_TYPE_OPTIONS = [
  { id: "web_app", label: "Web Application" },
  { id: "mobile_app", label: "Mobile App" },
  { id: "ecommerce", label: "E-Commerce" },
  { id: "saas", label: "B2B SaaS" },
  { id: "internal_tool", label: "Internal Tool" },
  { id: "ai_ml", label: "AI / ML Product" },
];

function ScoreGauge({ percent = 0 }) {
  const safe = Math.max(0, Math.min(100, Number(percent || 0)));
  const r = 42;
  const circumference = 2 * Math.PI * r;
  const strokeDashoffset = circumference - (safe / 100) * circumference;

  return (
    <div className="gauge-wrap" aria-label={`Completeness score ${safe}%`}>
      <svg width="110" height="110" viewBox="0 0 110 110">
        <circle cx="55" cy="55" r={r} fill="none" stroke="var(--border)" strokeWidth="10" />
        <circle
          cx="55"
          cy="55"
          r={r}
          fill="none"
          stroke={safe >= 75 ? "#25856b" : safe >= 50 ? "#b17a2b" : "#a5342a"}
          strokeWidth="10"
          strokeDasharray={circumference}
          strokeDashoffset={strokeDashoffset}
          strokeLinecap="round"
          transform="rotate(-90 55 55)"
        />
        <text x="55" y="61" textAnchor="middle" fontSize="20" fontWeight="700" fill="currentColor">
          {safe}%
        </text>
      </svg>
    </div>
  );
}

export default function QualityTab({ projectId, version, canEdit }) {
  const { isEnabled } = useFeatureFlags();
  const templatesEnabled = isEnabled("FEATURE_TEMPLATES");
  const versionId = version?.id || null;
  const [quality, setQuality] = useState(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");
  const [projectType, setProjectType] = useState("web_app");
  const [templates, setTemplates] = useState([]);
  const [templateId, setTemplateId] = useState("");
  const [reasonDrafts, setReasonDrafts] = useState({});

  useEffect(() => {
    if (!templatesEnabled) return undefined;
    let cancelled = false;
    listTemplates()
      .then((res) => {
        if (!cancelled) setTemplates(res.templates || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [templatesEnabled]);

  useEffect(() => {
    if (!projectId || !versionId) return undefined;
    let cancelled = false;
    getVersionQuality(projectId, versionId)
      .then((data) => {
        if (!cancelled && data.quality) {
          setQuality(data.quality);
          setProjectType(data.quality.projectType || "web_app");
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

  async function handleRunQuality() {
    if (!versionId) return;
    setAnalyzing(true);
    setError("");
    try {
      const data = await analyzeVersionQuality(projectId, versionId, {
        projectType,
        ...(templateId ? { templateId } : {}),
        useAi: true,
      });
      setQuality(data.quality);
    } catch (err) {
      setError(err.message);
    } finally {
      setAnalyzing(false);
    }
  }

  async function handleFindingDecision(findingKey, status) {
    if (!versionId) return;
    setError("");
    try {
      const reason = reasonDrafts[findingKey] || "";
      const data = await updateQualityFindingDecision(projectId, versionId, findingKey, {
        status,
        reason,
      });
      setQuality(data.quality);
    } catch (err) {
      setError(err.message);
    }
  }

  const allFindings = useMemo(() => {
    if (!quality) return [];
    return [...(quality.ambiguityFindings || []), ...(quality.conflictFindings || [])];
  }, [quality]);

  const chartFindingsByType = useMemo(() => {
    if (!quality) return [];
    const ambCount = (quality.ambiguityFindings || []).length;
    const conflictCount = (quality.conflictFindings || []).filter((f) => f.type === "conflict").length;
    const dupCount = (quality.conflictFindings || []).filter((f) => f.type === "duplicate").length;
    const gapCount = (quality.traceabilityMatrix || []).filter((r) => r.gaps?.length > 0).length;
    return [
      { type: "Ambiguity", count: ambCount },
      { type: "Conflict", count: conflictCount },
      { type: "Duplicate", count: dupCount },
      { type: "Trace Gap", count: gapCount },
    ];
  }, [quality]);

  const chartCompletenessAreas = useMemo(
    () =>
      (quality?.completeness?.areas || []).map((a) => ({
        area: a.label.length > 16 ? `${a.label.slice(0, 16)}…` : a.label,
        covered: a.covered ? 1 : 0,
      })),
    [quality]
  );

  if (!versionId) {
    return (
      <div className="card">
        <h2>Requirement Quality &amp; Traceability</h2>
        <p className="muted">Run a requirement analysis first to audit quality and traceability.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading quality report...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="tab-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Requirement Quality &amp; Traceability</h2>
            <p className="small-note">
              Deterministic ambiguity/conflict detection, completeness checklist, traceability matrix, and AI-suggested test cases.
            </p>
          </div>
          {canEdit && (
            <div className="actions">
              <select
                aria-label="Project type checklist"
                value={projectType}
                onChange={(e) => setProjectType(e.target.value)}
                style={{ width: "auto" }}
              >
                {PROJECT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {templatesEnabled && templates.length > 0 && (
                <select
                  aria-label="Template checklist override"
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  style={{ width: "auto" }}
                >
                  <option value="">Checklist: Project type default</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      Template: {t.name}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="primary" onClick={handleRunQuality} disabled={analyzing}>
                {analyzing ? "Auditing quality..." : quality ? "Re-run quality check" : "Run quality check"}
              </button>
            </div>
          )}
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {!quality ? (
          <p className="muted">No quality check run yet for Brief v{version.versionNumber}.</p>
        ) : (
          <>
            <div className="quality-summary-row">
              <div className="kpi-tile kpi-highlight" style={{ display: "flex", alignItems: "center", gap: 16 }}>
                <ScoreGauge percent={quality.completeness?.scorePercent} />
                <div>
                  <span>Completeness Score ({quality.projectType})</span>
                  <strong>
                    {quality.completeness?.coveredCount ?? 0} / {quality.completeness?.totalAreas ?? 0} standard areas covered
                  </strong>
                </div>
              </div>
              <div className="kpi-tile">
                <span>Open Findings</span>
                <strong>{allFindings.filter((f) => f.status === "open").length}</strong>
              </div>
              <div className="kpi-tile">
                <span>Suggested Tests</span>
                <strong>{(quality.testCases || []).length}</strong>
              </div>
            </div>

            <div className="chart-grid-2" style={{ marginTop: 16 }}>
              <div className="chart-card">
                <h3>Findings by type</h3>
                <div className="chart-box" role="img" aria-label="Bar chart of quality findings by type">
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={chartFindingsByType}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="type" fontSize={12} />
                      <YAxis allowDecimals={false} fontSize={12} />
                      <Tooltip />
                      <Bar dataKey="count" name="Findings" fill="#b17a2b" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <ChartAccessibilitySummary
                  title="Findings by type"
                  columns={[
                    { key: "type", label: "Finding Type" },
                    { key: "count", label: "Count" },
                  ]}
                  rows={chartFindingsByType}
                />
              </div>

              <div className="chart-card">
                <h3>Completeness by checklist area (1 = covered, 0 = missing)</h3>
                <div className="chart-box" role="img" aria-label="Bar chart of checklist area completeness">
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={chartCompletenessAreas}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="area" fontSize={10} />
                      <YAxis domain={[0, 1]} ticks={[0, 1]} fontSize={12} />
                      <Tooltip />
                      <Bar dataKey="covered" name="Covered" fill="#25856b" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <ChartAccessibilitySummary
                  title="Checklist completeness"
                  columns={[
                    { key: "area", label: "Area" },
                    { key: "covered", label: "Covered (1/0)" },
                  ]}
                  rows={chartCompletenessAreas}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {quality && (
        <>
          <div className="card">
            <h3>Ambiguities, Conflicts &amp; Duplicates ({allFindings.length})</h3>
            {allFindings.length === 0 ? (
              <p className="muted">No ambiguity, conflict, or duplicate issues flagged.</p>
            ) : (
              <div className="story-stack">
                {allFindings.map((f) => (
                  <div key={f.findingKey} className="story-card">
                    <div className="project-card-top">
                      <div className="badge-group">
                        <span className={`risk-pill risk-${f.severity || "medium"}`}>{f.type}</span>
                        {f.vagueTerm && <span className="code-id">&ldquo;{f.vagueTerm}&rdquo;</span>}
                        <span className={`status-pill status-${f.status === "resolved" ? "active" : f.status === "ignored" ? "archived" : "in_review"}`}>
                          {f.status}
                        </span>
                      </div>
                      <span className="code-id">{f.itemId || `${f.itemA?.id} ↔ ${f.itemB?.id}`}</span>
                    </div>

                    <p style={{ margin: 0 }}>{f.reason}</p>
                    {f.originalText && <p className="small-note">Source text: &ldquo;{f.originalText}&rdquo;</p>}
                    {f.itemA && f.itemB && (
                      <p className="small-note">
                        Items: <strong>{f.itemA.id}</strong> ({f.itemA.name}) ↔ <strong>{f.itemB.id}</strong> ({f.itemB.name})
                      </p>
                    )}
                    {f.suggestedRewrite && (
                      <div className="answer-box">
                        Suggested measurable rewrite{" "}
                        <span className="source-pill source-ai_suggested">
                          {f.rewriteSource || "ai_suggested"}
                        </span>
                        : {f.suggestedRewrite}
                      </div>
                    )}
                    {f.decisionReason && (
                      <p className="small-note">Decision note: {f.decisionReason}</p>
                    )}

                    {canEdit && (
                      <div className="actions">
                        <input
                          type="text"
                          placeholder="Reason for resolving or ignoring..."
                          aria-label={`Reason for ${f.findingKey}`}
                          value={reasonDrafts[f.findingKey] ?? f.decisionReason ?? ""}
                          onChange={(e) =>
                            setReasonDrafts((prev) => ({ ...prev, [f.findingKey]: e.target.value }))
                          }
                          style={{ maxWidth: 280 }}
                        />
                        <button
                          type="button"
                          className="button button-sm"
                          onClick={() => handleFindingDecision(f.findingKey, "resolved")}
                        >
                          Resolve
                        </button>
                        <button
                          type="button"
                          className="button button-sm"
                          onClick={() => handleFindingDecision(f.findingKey, "ignored")}
                        >
                          Ignore across versions
                        </button>
                        {f.status !== "open" && (
                          <button
                            type="button"
                            className="button button-sm"
                            onClick={() => handleFindingDecision(f.findingKey, "open")}
                          >
                            Reopen
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card">
            <h3>Traceability Matrix</h3>
            <table>
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Milestone Phases</th>
                  <th>Backlog Stories</th>
                  <th>Suggested Tests</th>
                  <th>Coverage Gaps</th>
                </tr>
              </thead>
              <tbody>
                {(quality.traceabilityMatrix || []).map((row) => (
                  <tr key={row.featureId}>
                    <td>
                      <span className="code-id">{row.featureId}</span> {row.featureName}
                    </td>
                    <td>
                      {row.phases?.length
                        ? row.phases.map((p) => `P${p.order}: ${p.name}`).join(", ")
                        : "—"}
                    </td>
                    <td>
                      {row.stories?.length
                        ? row.stories.map((s) => `${s.id} (${s.storyPoints}p)`).join(", ")
                        : "—"}
                    </td>
                    <td>{row.testCaseIds?.length ? row.testCaseIds.join(", ") : "—"}</td>
                    <td>
                      {row.gaps?.length ? (
                        <span className="risk-pill risk-high">{row.gaps.join(", ")}</span>
                      ) : (
                        <span className="status-pill status-active">Complete</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="card">
            <div className="page-header-row">
              <h3>Suggested Test Cases ({(quality.testCases || []).length})</h3>
              <span className="source-pill source-ai_suggested">ai_suggested</span>
            </div>
            {!(quality.testCases || []).length ? (
              <p className="muted">No test cases generated yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Feature</th>
                    <th>Type</th>
                    <th>Title &amp; Steps</th>
                    <th>Expected Result</th>
                  </tr>
                </thead>
                <tbody>
                  {quality.testCases.map((tc) => (
                    <tr key={tc.id}>
                      <td><span className="code-id">{tc.id}</span></td>
                      <td>{tc.featureId}</td>
                      <td><span className="tag-chip">{tc.category}</span></td>
                      <td>
                        <strong>{tc.title}</strong>
                        <div className="small-note">{tc.steps}</div>
                      </td>
                      <td>{tc.expectedResult}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
