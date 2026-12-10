import { useEffect, useState } from "react";
import {
  createTemplate,
  deleteTemplate,
  importTemplateJson,
  listTemplates,
  templateExportUrl,
  updateWorkspaceCustomization,
} from "../api.js";

const PROJECT_TYPE_LABELS = {
  web_app: "Web Application",
  mobile_app: "Mobile App",
  ecommerce: "E-Commerce",
  saas: "B2B SaaS",
  internal_tool: "Internal Tool",
  erp_crm: "ERP / CRM",
  ai_ml: "AI / ML Product",
};

function parseListInput(value) {
  return String(value || "")
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseLineInput(value) {
  return String(value || "")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function TemplatesSettingsSection({ canManage }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  // Workspace customization state
  const [defaultCurrency, setDefaultCurrency] = useState("INR");
  const [defaultContingencyPercent, setDefaultContingencyPercent] = useState(15);
  const [preferredStackText, setPreferredStackText] = useState("");
  const [outputLanguage, setOutputLanguage] = useState("English");
  const [terminologyLabel, setTerminologyLabel] = useState("phase");

  // Create template form state
  const [tplName, setTplName] = useState("");
  const [tplType, setTplType] = useState("web_app");
  const [tplDescription, setTplDescription] = useState("");
  const [tplAreasText, setTplAreasText] = useState("");
  const [tplPhasesText, setTplPhasesText] = useState("");
  const [tplStackText, setTplStackText] = useState("");
  const [tplQuestionsText, setTplQuestionsText] = useState("");

  // Import JSON state
  const [importJsonText, setImportJsonText] = useState("");

  useEffect(() => {
    let cancelled = false;
    listTemplates()
      .then((data) => {
        if (cancelled) return;
        setTemplates(data.templates || []);
        if (data.customization) {
          setDefaultCurrency(data.customization.defaultCurrency || "INR");
          setDefaultContingencyPercent(
            data.customization.defaultContingencyPercent ?? 15
          );
          setPreferredStackText(
            Array.isArray(data.customization.preferredStack)
              ? data.customization.preferredStack.join(", ")
              : ""
          );
          setOutputLanguage(data.customization.outputLanguage || "English");
          setTerminologyLabel(data.customization.terminologyLabel || "phase");
        }
        setLoading(false);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err.message);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSaveCustomization(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setStatusMsg("");
    try {
      const res = await updateWorkspaceCustomization({
        defaultCurrency,
        defaultContingencyPercent: Number(defaultContingencyPercent),
        preferredStack: parseListInput(preferredStackText),
        outputLanguage,
        terminologyLabel,
      });
      if (res.customization) {
        setDefaultCurrency(res.customization.defaultCurrency);
        setDefaultContingencyPercent(res.customization.defaultContingencyPercent);
        setPreferredStackText((res.customization.preferredStack || []).join(", "));
        setOutputLanguage(res.customization.outputLanguage);
        setTerminologyLabel(res.customization.terminologyLabel);
      }
      setStatusMsg("Workspace customization saved.");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTemplate(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setStatusMsg("");
    try {
      const res = await createTemplate({
        name: tplName.trim(),
        projectType: tplType,
        description: tplDescription.trim(),
        checklistAreas: parseListInput(tplAreasText),
        defaultPhases: parseLineInput(tplPhasesText),
        defaultStackHints: parseListInput(tplStackText),
        questionBank: parseLineInput(tplQuestionsText),
      });
      setTemplates((prev) => [...prev, res.template]);
      setTplName("");
      setTplDescription("");
      setTplAreasText("");
      setTplPhasesText("");
      setTplStackText("");
      setTplQuestionsText("");
      setStatusMsg(`Template "${res.template.name}" created.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleImportFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setImportJsonText(content);
      setError("");
    } catch {
      setError("Could not read selected JSON file.");
    } finally {
      e.target.value = "";
    }
  }

  async function handleImportJson(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setStatusMsg("");
    try {
      let parsed;
      try {
        parsed = JSON.parse(importJsonText);
      } catch {
        throw new Error("Invalid JSON syntax. Fix JSON formatting before importing.");
      }
      const res = await importTemplateJson(parsed);
      setTemplates((prev) => [...prev, res.template]);
      setImportJsonText("");
      setStatusMsg(`Imported template "${res.template.name}".`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTemplate(tpl) {
    setBusy(true);
    setError("");
    setStatusMsg("");
    try {
      await deleteTemplate(tpl.id);
      setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
      setStatusMsg(`Deleted template "${tpl.name}".`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="templates-heading">
      <div className="page-header-row">
        <div>
          <p className="eyebrow">Templates &amp; customization</p>
          <h2 id="templates-heading">Workspace Defaults &amp; Analysis Templates</h2>
          <p className="muted">
            Configure default currency, contingency, terminology, preferred tech stack, output
            language, and reusable project-type analysis templates.
          </p>
        </div>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {statusMsg && (
        <p className="warning-banner" role="status">
          {statusMsg}
        </p>
      )}

      {loading ? (
        <p className="muted">Loading templates and workspace defaults...</p>
      ) : (
        <>
          <form onSubmit={handleSaveCustomization} className="wizard-form" style={{ marginTop: "1rem" }}>
            <h3>Workspace defaults</h3>
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="custom-currency">Default currency</label>
                <select
                  id="custom-currency"
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value)}
                  disabled={!canManage || busy}
                >
                  <option value="INR">INR (₹)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                  <option value="GBP">GBP (£)</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="custom-contingency">Default contingency (%)</label>
                <input
                  id="custom-contingency"
                  type="number"
                  min="0"
                  max="100"
                  step="1"
                  value={defaultContingencyPercent}
                  onChange={(e) => setDefaultContingencyPercent(e.target.value)}
                  disabled={!canManage || busy}
                />
              </div>
              <div className="form-field">
                <label htmlFor="custom-lang">Default output language</label>
                <select
                  id="custom-lang"
                  value={outputLanguage}
                  onChange={(e) => setOutputLanguage(e.target.value)}
                  disabled={!canManage || busy}
                >
                  <option value="English">English</option>
                  <option value="Hindi">Hindi</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="custom-terminology">Delivery unit terminology</label>
                <select
                  id="custom-terminology"
                  value={terminologyLabel}
                  onChange={(e) => setTerminologyLabel(e.target.value)}
                  disabled={!canManage || busy}
                >
                  <option value="phase">Phase (Phase 1, Phase 2...)</option>
                  <option value="sprint">Sprint (Sprint 1, Sprint 2...)</option>
                </select>
              </div>
              <div className="form-field" style={{ gridColumn: "span 2" }}>
                <label htmlFor="custom-stack">Preferred tech stack (comma-separated)</label>
                <input
                  id="custom-stack"
                  type="text"
                  value={preferredStackText}
                  onChange={(e) => setPreferredStackText(e.target.value)}
                  placeholder="React, Node.js, PostgreSQL, AWS"
                  disabled={!canManage || busy}
                />
              </div>
            </div>
            {canManage && (
              <div className="submit-row" style={{ marginTop: "0.75rem" }}>
                <button type="submit" className="primary" disabled={busy}>
                  Save workspace customization
                </button>
              </div>
            )}
          </form>

          <hr style={{ margin: "1.5rem 0", borderColor: "var(--border-subtle)" }} />

          <div>
            <h3>Available analysis templates ({templates.length})</h3>
            <div className="table-wrap" style={{ marginTop: "0.75rem" }}>
              <table>
                <thead>
                  <tr>
                    <th>Template</th>
                    <th>Project Type</th>
                    <th>Phases &amp; Checklist</th>
                    <th>Source</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map((tpl) => (
                    <tr key={tpl.id}>
                      <td>
                        <strong>{tpl.name}</strong>
                        {tpl.description && (
                          <div className="muted" style={{ fontSize: "0.85rem" }}>
                            {tpl.description}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className="badge">
                          {PROJECT_TYPE_LABELS[tpl.projectType] || tpl.projectType}
                        </span>
                      </td>
                      <td>
                        <div>{(tpl.defaultPhases || []).length} default phases</div>
                        <div className="muted" style={{ fontSize: "0.85rem" }}>
                          {(tpl.checklistAreas || []).length} checklist areas ·{" "}
                          {(tpl.questionBank || []).length} prompts
                        </div>
                      </td>
                      <td>{tpl.isBuiltIn ? "Built-in" : "Custom"}</td>
                      <td>
                        <div className="action-row">
                          <a
                            className="button button-sm"
                            href={templateExportUrl(tpl.id)}
                            download={`template-${tpl.projectType}.json`}
                          >
                            Export JSON
                          </a>
                          {!tpl.isBuiltIn && canManage && (
                            <button
                              type="button"
                              className="button button-sm danger"
                              disabled={busy}
                              onClick={() => handleDeleteTemplate(tpl)}
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {canManage && (
            <div className="form-grid-2" style={{ marginTop: "1.5rem", gap: "1.5rem" }}>
              <form onSubmit={handleCreateTemplate} className="wizard-form">
                <h3>Create custom template</h3>
                <div className="form-field">
                  <label htmlFor="tpl-name">Template name *</label>
                  <input
                    id="tpl-name"
                    type="text"
                    required
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    placeholder="FinTech Lending Portal"
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-type">Project type</label>
                  <select
                    id="tpl-type"
                    value={tplType}
                    onChange={(e) => setTplType(e.target.value)}
                    disabled={busy}
                  >
                    {Object.entries(PROJECT_TYPE_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-desc">Description</label>
                  <input
                    id="tpl-desc"
                    type="text"
                    value={tplDescription}
                    onChange={(e) => setTplDescription(e.target.value)}
                    placeholder="KYC onboarding, EMI schedules, and RBI audit trail."
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-areas">Checklist area keys (comma-separated)</label>
                  <input
                    id="tpl-areas"
                    type="text"
                    value={tplAreasText}
                    onChange={(e) => setTplAreasText(e.target.value)}
                    placeholder="authentication, authorization_roles, security_compliance, analytics_reporting"
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-phases">Default phases (one per line)</label>
                  <textarea
                    id="tpl-phases"
                    rows={3}
                    value={tplPhasesText}
                    onChange={(e) => setTplPhasesText(e.target.value)}
                    placeholder={"Discovery & KYC compliance\nFrontend borrower portal\nCore underwriting API"}
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-stack">Default stack hints (comma-separated)</label>
                  <input
                    id="tpl-stack"
                    type="text"
                    value={tplStackText}
                    onChange={(e) => setTplStackText(e.target.value)}
                    placeholder="React, Node.js, PostgreSQL"
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-questions">Standard clarification prompts (one per line)</label>
                  <textarea
                    id="tpl-questions"
                    rows={2}
                    value={tplQuestionsText}
                    onChange={(e) => setTplQuestionsText(e.target.value)}
                    placeholder="Which bureau/KYC vendor APIs are already contracted?"
                    disabled={busy}
                  />
                </div>
                <button type="submit" className="primary" disabled={busy}>
                  Create template
                </button>
              </form>

              <form onSubmit={handleImportJson} className="wizard-form">
                <h3>Import template JSON</h3>
                <p className="muted" style={{ fontSize: "0.9rem" }}>
                  Upload or paste a previously exported template JSON file. Invalid structures are
                  rejected cleanly.
                </p>
                <div className="form-field">
                  <label htmlFor="tpl-import-file">Load JSON file</label>
                  <input
                    id="tpl-import-file"
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportFileSelect}
                    disabled={busy}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="tpl-import-json">Template JSON payload *</label>
                  <textarea
                    id="tpl-import-json"
                    rows={10}
                    required
                    value={importJsonText}
                    onChange={(e) => setImportJsonText(e.target.value)}
                    placeholder={'{\n  "name": "Custom Template",\n  "projectType": "saas",\n  "checklistAreas": ["authentication", "billing_subscriptions"],\n  "defaultPhases": ["Discovery", "Build", "Launch"]\n}'}
                    disabled={busy}
                  />
                </div>
                <button type="submit" className="secondary" disabled={busy}>
                  Import &amp; validate JSON
                </button>
              </form>
            </div>
          )}
        </>
      )}
    </section>
  );
}
