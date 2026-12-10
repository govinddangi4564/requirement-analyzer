import { useEffect, useMemo, useState } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  calculateVersionPricing,
  getVersionPricing,
  updateVersionPricing,
} from "../api.js";
import ChartAccessibilitySummary from "./ChartAccessibilitySummary.jsx";

const CURRENCY_LOCALES = { INR: "en-IN", USD: "en-US", EUR: "de-DE", GBP: "en-GB" };

function formatMinor(minor, currency = "INR") {
  const code = CURRENCY_LOCALES[currency] ? currency : "INR";
  const value = Math.round(Number(minor || 0)) / 100;
  try {
    return new Intl.NumberFormat(CURRENCY_LOCALES[code], {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
      minimumFractionDigits: value % 1 === 0 ? 0 : 2,
    }).format(value);
  } catch {
    return `${code} ${value.toFixed(2)}`;
  }
}

export default function PricingTab({ projectId, projectCurrency, version, canEdit }) {
  const versionId = version?.id || null;

  const [pricing, setPricing] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [currency, setCurrency] = useState(projectCurrency || "INR");
  const [contingencyPercent, setContingencyPercent] = useState(15);
  const [taxPercent, setTaxPercent] = useState(0);
  const [discountPercent, setDiscountPercent] = useState(0);
  const [activeScenario, setActiveScenario] = useState("standard");
  const [scheduleDraft, setScheduleDraft] = useState([]);

  useEffect(() => {
    if (!projectId || !versionId) return undefined;
    let cancelled = false;
    getVersionPricing(projectId, versionId)
      .then((data) => {
        if (cancelled) return;
        const doc = data.pricing;
        setPricing(doc || null);
        if (doc) {
          setCurrency(doc.currency);
          setContingencyPercent(doc.contingencyPercent);
          setTaxPercent(doc.taxPercent);
          setDiscountPercent(doc.discountPercent);
          setActiveScenario(doc.activeScenario);
          setScheduleDraft(doc.paymentSchedule || []);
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

  async function handleCalculate() {
    if (!versionId) return;
    setSaving(true);
    setError("");
    try {
      const data = await calculateVersionPricing(projectId, versionId, {
        currency,
        contingencyPercent: Number(contingencyPercent || 0),
        taxPercent: Number(taxPercent || 0),
        discountPercent: Number(discountPercent || 0),
        activeScenario,
      });
      setPricing(data.pricing);
      setScheduleDraft(data.pricing.paymentSchedule || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateConfig(e) {
    e.preventDefault();
    if (!versionId || !pricing) return;
    setSaving(true);
    setError("");
    try {
      const data = await updateVersionPricing(projectId, versionId, {
        currency,
        contingencyPercent: Number(contingencyPercent || 0),
        taxPercent: Number(taxPercent || 0),
        discountPercent: Number(discountPercent || 0),
        activeScenario,
        paymentSchedule: scheduleDraft.map((item, idx) => ({
          order: item.order ?? idx + 1,
          name: item.name,
          percentage: Number(item.percentage || 0),
        })),
      });
      setPricing(data.pricing);
      setScheduleDraft(data.pricing.paymentSchedule || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const scheduleSum = useMemo(
    () =>
      Math.round(
        scheduleDraft.reduce((sum, item) => sum + Number(item.percentage || 0), 0) * 100
      ) / 100,
    [scheduleDraft]
  );

  const phaseChartData = useMemo(
    () =>
      (pricing?.costByPhase || []).map((p) => ({
        name: p.name.length > 18 ? `${p.name.slice(0, 18)}…` : p.name,
        cost: Math.round(Number(p.baseCostMinor || 0)) / 100,
      })),
    [pricing]
  );

  const roleChartData = useMemo(
    () =>
      (pricing?.costByRole || []).map((r) => ({
        role: r.role,
        cost: Math.round(Number(r.baseCostMinor || 0)) / 100,
      })),
    [pricing]
  );

  const budgetChartData = useMemo(() => {
    if (!pricing) return [];
    const budgetVal =
      pricing.budgetComparison?.clientBudgetMinor != null
        ? pricing.budgetComparison.clientBudgetMinor / 100
        : 0;
    return (pricing.scenarios || []).map((s) => ({
      name: s.label,
      estimate: s.totalMinor / 100,
      budget: budgetVal,
    }));
  }, [pricing]);

  const scheduleChartData = useMemo(
    () =>
      (pricing?.paymentSchedule || []).map((p) => ({
        milestone: p.name.length > 20 ? `${p.name.slice(0, 20)}…` : p.name,
        amount: Math.round(Number(p.amountMinor || 0)) / 100,
        percentage: p.percentage,
      })),
    [pricing]
  );

  if (!versionId) {
    return (
      <div className="card">
        <h2>Cost &amp; pricing estimate</h2>
        <p className="muted">Run a requirement analysis first to compute phase cost estimates.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading pricing model...</span>
        </div>
      </div>
    );
  }

  const activeCurrency = pricing?.currency || currency;

  return (
    <div className="tab-panel pricing-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Cost &amp; pricing scenarios (Estimates)</h2>
            <p className="small-note">
              Computed deterministically from Brief v{version.versionNumber} milestone effort and workspace rate cards.
            </p>
          </div>
          {canEdit && (
            <button type="button" className="primary" onClick={handleCalculate} disabled={saving}>
              {saving
                ? "Calculating..."
                : pricing
                ? "Recalculate from rate cards"
                : "Generate pricing estimate"}
            </button>
          )}
        </div>

        <p className="warning-banner" role="note">
          <strong>Disclaimer:</strong> All pricing numbers shown here are internal planning{" "}
          <strong>estimates only</strong> — not a binding quote or commercial contract.
        </p>

        {error && (
          <p className="error" role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}

        {pricing && (
          <form onSubmit={handleUpdateConfig} className="auth-form">
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="pricing-currency">Display currency</label>
                <select
                  id="pricing-currency"
                  disabled={!canEdit}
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
                <label htmlFor="pricing-scenario">Active payment scenario</label>
                <select
                  id="pricing-scenario"
                  disabled={!canEdit}
                  value={activeScenario}
                  onChange={(e) => setActiveScenario(e.target.value)}
                >
                  <option value="lean_mvp">Lean MVP</option>
                  <option value="standard">Standard</option>
                  <option value="premium">Premium</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="pricing-contingency">Contingency %</label>
                <input
                  id="pricing-contingency"
                  type="number"
                  min="0"
                  max="100"
                  disabled={!canEdit}
                  value={contingencyPercent}
                  onChange={(e) => setContingencyPercent(e.target.value)}
                />
              </div>
            </div>

            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="pricing-discount">Discount %</label>
                <input
                  id="pricing-discount"
                  type="number"
                  min="0"
                  max="100"
                  disabled={!canEdit}
                  value={discountPercent}
                  onChange={(e) => setDiscountPercent(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label htmlFor="pricing-tax">Tax / GST % (off by default)</label>
                <input
                  id="pricing-tax"
                  type="number"
                  min="0"
                  max="100"
                  disabled={!canEdit}
                  value={taxPercent}
                  onChange={(e) => setTaxPercent(e.target.value)}
                />
              </div>
              <div className="form-field">
                <label>Client stated budget</label>
                <input
                  type="text"
                  readOnly
                  value={pricing.budgetComparison?.formattedClientBudget || "Not provided"}
                />
              </div>
            </div>

            <h3>Scenario comparison (Estimates)</h3>
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Est. Days</th>
                  <th>Base Estimate</th>
                  <th>Contingency</th>
                  <th>Discount</th>
                  <th>Tax</th>
                  <th>Estimated Total</th>
                  <th>Budget Fit</th>
                </tr>
              </thead>
              <tbody>
                {(pricing.scenarios || []).map((sc) => (
                  <tr key={sc.key}>
                    <td>
                      <strong>{sc.label}</strong>
                      {sc.key === pricing.activeScenario && (
                        <>
                          {" "}
                          <span className="status-pill status-active">Selected</span>
                        </>
                      )}
                      <div className="small-note">{sc.description}</div>
                    </td>
                    <td>{sc.estimatedDays}d</td>
                    <td>{formatMinor(sc.baseCostMinor, activeCurrency)}</td>
                    <td>{formatMinor(sc.contingencyMinor, activeCurrency)}</td>
                    <td>-{formatMinor(sc.discountMinor, activeCurrency)}</td>
                    <td>{formatMinor(sc.taxMinor, activeCurrency)}</td>
                    <td>
                      <strong>{formatMinor(sc.totalMinor, activeCurrency)}</strong>
                    </td>
                    <td>
                      <span className={`risk-pill feasibility-${sc.budgetFit?.feasibility === "within_budget" ? "feasible" : sc.budgetFit?.feasibility === "over_budget" ? "unrealistic" : "tight"}`}>
                        {sc.budgetFit?.feasibility?.replace("_", " ") || "unknown"}
                      </span>
                      <div className="small-note">{sc.budgetFit?.formattedGap}</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="context-panel">
              <h3>Explicit scope differences across scenarios</h3>
              {(pricing.scenarios || []).map((sc) => (
                <div key={sc.key} className="context-subblock">
                  <strong>{sc.label}:</strong>
                  <span className="small-note">
                    Included: {(sc.includedFeatures || []).length} feature(s)
                    {sc.excludedFeatures?.length > 0 &&
                      ` · Cut/deferred: ${sc.excludedFeatures.map((f) => `${f.id} ${f.name}`).join(", ")}`}
                    {sc.addedFeatures?.length > 0 &&
                      ` · Added (ai_suggested): ${sc.addedFeatures.map((f) => `${f.id} ${f.name} (+${f.effortDays}d)`).join(", ")}`}
                  </span>
                </div>
              ))}
            </div>

            <h3>Payment schedule tied to milestones (Total: {scheduleSum}%)</h3>
            <table>
              <thead>
                <tr>
                  <th>Milestone / Tranche</th>
                  <th>Percentage (%)</th>
                  <th>Estimated Amount</th>
                  {canEdit && <th>Remove</th>}
                </tr>
              </thead>
              <tbody>
                {scheduleDraft.map((item, idx) => (
                  <tr key={idx}>
                    <td>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={item.name}
                        aria-label={`Payment milestone ${idx + 1} name`}
                        onChange={(e) => {
                          const next = [...scheduleDraft];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setScheduleDraft(next);
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        disabled={!canEdit}
                        value={item.percentage}
                        aria-label={`Payment milestone ${idx + 1} percentage`}
                        onChange={(e) => {
                          const next = [...scheduleDraft];
                          next[idx] = { ...next[idx], percentage: e.target.value };
                          setScheduleDraft(next);
                        }}
                      />
                    </td>
                    <td>{formatMinor(item.amountMinor, activeCurrency)}</td>
                    {canEdit && (
                      <td>
                        <button
                          type="button"
                          className="button button-sm danger"
                          disabled={scheduleDraft.length <= 1}
                          onClick={() =>
                            setScheduleDraft((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>

            {canEdit && (
              <div className="submit-row">
                <button
                  type="button"
                  className="button"
                  onClick={() =>
                    setScheduleDraft((prev) => [
                      ...prev,
                      { order: prev.length + 1, name: "New Milestone Tranche", percentage: 0, amountMinor: 0 },
                    ])
                  }
                >
                  + Add payment tranche
                </button>
                <button type="submit" className="primary" disabled={saving || Math.abs(scheduleSum - 100) > 0.001}>
                  {saving ? "Saving..." : "Apply pricing & schedule"}
                </button>
                {Math.abs(scheduleSum - 100) > 0.001 && (
                  <span className="error">Schedule must sum to exactly 100% (currently {scheduleSum}%).</span>
                )}
              </div>
            )}
          </form>
        )}
      </div>

      {pricing && (
        <div className="card">
          <h2>Pricing charts (Estimates)</h2>
          <div className="chart-grid-2">
            <div className="chart-card">
              <h3>Base cost by phase ({activeCurrency})</h3>
              <div className="chart-box" role="img" aria-label={`Bar chart of base cost by phase in ${activeCurrency}`}>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={phaseChartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip />
                    <Bar dataKey="cost" name="Estimate" fill="#173b67" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ChartAccessibilitySummary
                title="Base cost by phase"
                columns={[
                  { key: "name", label: "Phase" },
                  { key: "cost", label: `Estimate (${activeCurrency})` },
                ]}
                rows={phaseChartData}
              />
            </div>

            <div className="chart-card">
              <h3>Base cost by role ({activeCurrency})</h3>
              <div className="chart-box" role="img" aria-label={`Bar chart of base cost by role in ${activeCurrency}`}>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={roleChartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="role" fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip />
                    <Bar dataKey="cost" name="Estimate" fill="#25856b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ChartAccessibilitySummary
                title="Base cost by role"
                columns={[
                  { key: "role", label: "Role" },
                  { key: "cost", label: `Estimate (${activeCurrency})` },
                ]}
                rows={roleChartData}
              />
            </div>

            <div className="chart-card">
              <h3>Budget vs Scenarios ({activeCurrency})</h3>
              <div className="chart-box" role="img" aria-label={`Bar chart comparing scenarios vs budget in ${activeCurrency}`}>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={budgetChartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="name" fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="estimate" name="Estimated Total" fill="#173b67" />
                    <Bar dataKey="budget" name="Client Budget" fill="#b17a2b" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ChartAccessibilitySummary
                title="Budget vs Scenarios"
                columns={[
                  { key: "name", label: "Scenario" },
                  { key: "estimate", label: `Estimate (${activeCurrency})` },
                  { key: "budget", label: `Budget (${activeCurrency})` },
                ]}
                rows={budgetChartData}
              />
            </div>

            <div className="chart-card">
              <h3>Payment schedule timeline ({activeCurrency})</h3>
              <div className="chart-box" role="img" aria-label={`Bar chart of payment schedule tranches in ${activeCurrency}`}>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={scheduleChartData}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="milestone" fontSize={11} />
                    <YAxis fontSize={11} />
                    <Tooltip />
                    <Bar dataKey="amount" name="Tranche Estimate" fill="#336ca5" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <ChartAccessibilitySummary
                title="Payment schedule"
                columns={[
                  { key: "milestone", label: "Milestone" },
                  { key: "percentage", label: "%" },
                  { key: "amount", label: `Amount (${activeCurrency})` },
                ]}
                rows={scheduleChartData}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
