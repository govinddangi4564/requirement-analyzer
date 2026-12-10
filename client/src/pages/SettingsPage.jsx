import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { useFeatureFlags } from "../context/FeatureFlagsContext.jsx";
import {
  createRateCard,
  deleteRateCard,
  getWorkspaceBranding,
  listRateCards,
  updateRateCard,
  updateWorkspaceBranding,
  uploadWorkspaceLogo,
} from "../api.js";
import DeveloperSettingsSection from "../components/DeveloperSettingsSection.jsx";
import TemplatesSettingsSection from "../components/TemplatesSettingsSection.jsx";

export default function SettingsPage() {
  const { user, canDelete } = useAuth(); // admin or manager
  const { isEnabled } = useFeatureFlags();
  const canManageRates = canDelete;

  const [rateCards, setRateCards] = useState([]);
  const [loading, setLoading] = useState(() => isEnabled("FEATURE_PRICING"));
  const [error, setError] = useState("");
  const [branding, setBranding] = useState({
    companyName: "",
    primaryColor: "#173b67",
    footerText: "",
    hasLogo: false,
    logoDownloadUrl: "",
  });
  const [brandingMsg, setBrandingMsg] = useState("");
  const [form, setForm] = useState({
    role: "",
    billingUnit: "daily",
    hoursPerDay: 8,
    rate: "",
    currency: "INR",
    isDefault: false,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (isEnabled("FEATURE_PRICING")) {
      listRateCards()
        .then((items) => {
          if (!cancelled) setRateCards(Array.isArray(items) ? items : []);
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    if (isEnabled("FEATURE_PROPOSAL")) {
      getWorkspaceBranding()
        .then((data) => {
          if (!cancelled && data?.branding) {
            setBranding(data.branding);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [isEnabled]);

  async function handleSaveBranding(e) {
    e.preventDefault();
    if (!canManageRates) return;
    setError("");
    setBrandingMsg("");
    try {
      const res = await updateWorkspaceBranding({
        companyName: branding.companyName,
        primaryColor: branding.primaryColor,
        footerText: branding.footerText,
      });
      setBranding((prev) => ({ ...prev, ...res.branding }));
      setBrandingMsg("Workspace branding updated.");
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleLogoUpload(e) {
    const file = e.target.files?.[0];
    if (!file || !canManageRates) return;
    setError("");
    setBrandingMsg("");
    try {
      const res = await uploadWorkspaceLogo(file);
      setBranding((prev) => ({ ...prev, ...res.branding }));
      setBrandingMsg("Logo uploaded.");
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCreateRate(e) {
    e.preventDefault();
    if (!canManageRates) return;
    setSaving(true);
    setError("");
    try {
      const created = await createRateCard({
        role: form.role,
        billingUnit: form.billingUnit,
        hoursPerDay: Number(form.hoursPerDay || 8),
        rate: Number(form.rate),
        currency: form.currency,
        isDefault: Boolean(form.isDefault),
      });
      setRateCards((prev) =>
        form.isDefault
          ? [created, ...prev.map((p) => ({ ...p, isDefault: false }))]
          : [...prev, created]
      );
      setForm({
        role: "",
        billingUnit: "daily",
        hoursPerDay: 8,
        rate: "",
        currency: "INR",
        isDefault: false,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleDefault(card) {
    if (!canManageRates) return;
    setError("");
    try {
      const updated = await updateRateCard(card.id, { isDefault: true });
      setRateCards((prev) =>
        prev.map((c) => (c.id === updated.id ? updated : { ...c, isDefault: false }))
      );
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteRate(rateId) {
    if (!canManageRates) return;
    setError("");
    try {
      await deleteRateCard(rateId);
      setRateCards((prev) => prev.filter((c) => c.id !== rateId));
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="settings-page">
      <div className="page-intro">
        <p className="eyebrow">Workspace Configuration</p>
        <h1>Workspace Settings</h1>
        <p className="intro-copy">
          Manage billing rate cards and delivery configuration for{" "}
          <strong>{user?.workspaceName || "your workspace"}</strong>.
        </p>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {isEnabled("FEATURE_PROPOSAL") && (
        <section className="card">
          <h2>Workspace branding (Proposals, SOW &amp; SRS)</h2>
          <p className="small-note">
            Customize client-facing document headers, accent color, logo, and footer text.
          </p>
          {brandingMsg && <p className="answer-box">{brandingMsg}</p>}
          <form onSubmit={handleSaveBranding} className="auth-form">
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="brand-name">Company name</label>
                <input
                  id="brand-name"
                  type="text"
                  disabled={!canManageRates}
                  value={branding.companyName}
                  onChange={(e) => setBranding((b) => ({ ...b, companyName: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="brand-color">Primary color (hex)</label>
                <input
                  id="brand-color"
                  type="text"
                  disabled={!canManageRates}
                  pattern="^#[0-9a-fA-F]{6}$"
                  value={branding.primaryColor}
                  onChange={(e) => setBranding((b) => ({ ...b, primaryColor: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="brand-footer">Document footer text</label>
                <input
                  id="brand-footer"
                  type="text"
                  disabled={!canManageRates}
                  value={branding.footerText}
                  onChange={(e) => setBranding((b) => ({ ...b, footerText: e.target.value }))}
                />
              </div>
            </div>
            {canManageRates && (
              <div className="upload-row">
                <div>
                  <label htmlFor="brand-logo">Company logo (PNG / JPEG, max 2 MB)</label>
                  <p className="field-hint">
                    {branding.hasLogo ? "Logo currently configured." : "No logo uploaded yet."}
                  </p>
                </div>
                <label className="file-button">
                  Upload logo
                  <input
                    id="brand-logo"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleLogoUpload}
                  />
                </label>
              </div>
            )}
            {canManageRates && (
              <div className="submit-row">
                <button type="submit" className="primary">
                  Save branding
                </button>
              </div>
            )}
          </form>
        </section>
      )}

      {isEnabled("FEATURE_PRICING") && (
        <section className="card">
          <div className="page-header-row">
            <div>
              <h2>Role rate cards</h2>
              <p className="small-note">
                Used to compute effort-based project cost estimates. Editable by Admins &amp; Managers only.
              </p>
            </div>
            <span className="role-badge">{user?.role}</span>
          </div>

          {canManageRates ? (
            <form onSubmit={handleCreateRate} className="auth-form">
              <div className="form-grid-3">
                <div className="form-field">
                  <label htmlFor="rc-role">Role name</label>
                  <input
                    id="rc-role"
                    type="text"
                    required
                    placeholder="e.g. Frontend Engineer, PM, QA"
                    value={form.role}
                    onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="rc-unit">Billing unit</label>
                  <select
                    id="rc-unit"
                    value={form.billingUnit}
                    onChange={(e) => setForm((f) => ({ ...f, billingUnit: e.target.value }))}
                  >
                    <option value="daily">Daily rate</option>
                    <option value="hourly">Hourly rate</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rc-rate">Rate ({form.currency})</label>
                  <input
                    id="rc-rate"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    placeholder="12000"
                    value={form.rate}
                    onChange={(e) => setForm((f) => ({ ...f, rate: e.target.value }))}
                  />
                </div>
              </div>
              <div className="form-grid-3">
                <div className="form-field">
                  <label htmlFor="rc-currency">Currency</label>
                  <select
                    id="rc-currency"
                    value={form.currency}
                    onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))}
                  >
                    <option value="INR">INR (₹)</option>
                    <option value="USD">USD ($)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="GBP">GBP (£)</option>
                  </select>
                </div>
                <div className="form-field">
                  <label htmlFor="rc-hours">Hours / day (hourly conversion)</label>
                  <input
                    id="rc-hours"
                    type="number"
                    min="1"
                    max="24"
                    value={form.hoursPerDay}
                    onChange={(e) => setForm((f) => ({ ...f, hoursPerDay: e.target.value }))}
                  />
                </div>
                <div className="form-field">
                  <label className="radio-label">
                    <input
                      type="checkbox"
                      checked={form.isDefault}
                      onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))}
                    />
                    Default fallback role rate
                  </label>
                </div>
              </div>
              <div className="submit-row">
                <button type="submit" className="primary" disabled={saving}>
                  {saving ? "Adding..." : "Add rate card"}
                </button>
              </div>
            </form>
          ) : (
            <p className="warning-banner">
              Read-only view: contact a workspace Admin or Manager to edit rate cards.
            </p>
          )}

          <div style={{ marginTop: 18 }}>
            {loading ? (
              <p className="muted">Loading rate cards...</p>
            ) : rateCards.length === 0 ? (
              <p className="muted">No custom rate cards added yet (calculations fall back to a default blended rate).</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Role</th>
                    <th>Unit</th>
                    <th>Rate</th>
                    <th>Currency</th>
                    <th>Default</th>
                    {canManageRates && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {rateCards.map((rc) => (
                    <tr key={rc.id}>
                      <td>{rc.role}</td>
                      <td>{rc.billingUnit}{rc.billingUnit === "hourly" ? ` (${rc.hoursPerDay}h/d)` : ""}</td>
                      <td>{rc.rateMajor}</td>
                      <td>{rc.currency}</td>
                      <td>{rc.isDefault ? "Default" : "—"}</td>
                      {canManageRates && (
                        <td>
                          <div className="actions">
                            {!rc.isDefault && (
                              <button
                                type="button"
                                className="button button-sm"
                                onClick={() => handleToggleDefault(rc)}
                              >
                                Set default
                              </button>
                            )}
                            <button
                              type="button"
                              className="button button-sm danger"
                              onClick={() => handleDeleteRate(rc.id)}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {isEnabled("FEATURE_NOTIFICATIONS") && (
        <DeveloperSettingsSection canManage={canManageRates} />
      )}

      {isEnabled("FEATURE_TEMPLATES") && (
        <TemplatesSettingsSection canManage={canManageRates} />
      )}
    </div>
  );
}
