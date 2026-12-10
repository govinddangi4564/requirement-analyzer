import { useEffect, useState } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  createProjectChangeRequest,
  decideChangeRequest,
  getProjectApprovals,
  submitVersionForReview,
} from "../api.js";
import ChartAccessibilitySummary from "./ChartAccessibilitySummary.jsx";

function formatMinor(minor = 0, currency = "INR") {
  const val = Math.round(Number(minor || 0)) / 100;
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(val);
  } catch {
    return `${currency} ${val.toFixed(2)}`;
  }
}

export default function ApprovalsTab({
  projectId,
  activeVersion,
  versions = [],
  canEdit,
  canDecideCr,
  onRefresh,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviewNotes, setReviewNotes] = useState("");
  const [crForm, setCrForm] = useState({
    targetVersionId: versions[0]?.id || "",
    title: "",
    description: "",
  });

  useEffect(() => {
    if (!projectId) return undefined;
    let cancelled = false;
    getProjectApprovals(projectId)
      .then((res) => {
        if (!cancelled) setData(res);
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
  }, [projectId]);

  async function reloadApprovals() {
    const res = await getProjectApprovals(projectId);
    setData(res);
  }

  async function handleSubmitReview() {
    if (!activeVersion?.id) return;
    setBusy(true);
    setError("");
    try {
      await submitVersionForReview(projectId, activeVersion.id, reviewNotes);
      setReviewNotes("");
      await reloadApprovals();
      onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateCr(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await createProjectChangeRequest(projectId, {
        targetVersionId: crForm.targetVersionId || versions[0]?.id || "",
        title: crForm.title,
        description: crForm.description,
      });
      setCrForm({ targetVersionId: versions[0]?.id || "", title: "", description: "" });
      await reloadApprovals();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDecideCr(crId, status) {
    setBusy(true);
    setError("");
    try {
      await decideChangeRequest(projectId, crId, status);
      await reloadApprovals();
      onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading approvals &amp; change control...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="tab-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Client Approval &amp; Baseline Control</h2>
            <p className="small-note">
              Approval state: <strong>{data?.approvalStatus || "draft"}</strong> · Baseline version:{" "}
              <strong>{data?.baselineVersionNumber ? `v${data.baselineVersionNumber}` : "Not locked yet"}</strong>
            </p>
          </div>
          {canEdit && activeVersion?.id && (
            <div className="actions">
              <input
                type="text"
                aria-label="Review submission notes"
                placeholder="Submission note for client..."
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                style={{ maxWidth: 240 }}
              />
              <button type="button" className="primary" disabled={busy} onClick={handleSubmitReview}>
                Submit v{activeVersion.versionNumber} for client review
              </button>
            </div>
          )}
        </div>

        <p className="warning-banner">
          <strong>Important:</strong> {data?.notice || "Approval record only — not a legal e-signature."} Clients approve or request changes directly via their Share Link.
        </p>

        {error && (
          <p className="error" role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        )}

        <h3 style={{ marginTop: 18 }}>Immutable Approval Ledger ({data?.approvals?.length || 0})</h3>
        {!(data?.approvals?.length > 0) ? (
          <p className="muted">No client approvals or submissions recorded yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Version</th>
                <th>Status</th>
                <th>Reviewer</th>
                <th>IP Hash</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {data.approvals.map((rec) => (
                <tr key={rec.id}>
                  <td>{new Date(rec.createdAt).toLocaleString()}</td>
                  <td><span className="code-id">v{rec.versionNumber}</span></td>
                  <td>
                    <span className={`status-pill status-${rec.status === "approved" ? "active" : rec.status === "changes_requested" ? "archived" : "in_review"}`}>
                      {rec.status.replace("_", " ")}
                    </span>
                  </td>
                  <td>
                    {rec.reviewerName}
                    {rec.reviewerEmail ? ` (${rec.reviewerEmail})` : ""}
                  </td>
                  <td><code>{rec.ipHash || "—"}</code></td>
                  <td>{rec.notes || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data?.scopeGrowthSeries?.length > 0 && (
        <div className="card">
          <h3>Scope Growth vs Baseline</h3>
          <div className="chart-box" role="img" aria-label="Line chart of requested features vs baseline scope over versions">
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={data.scopeGrowthSeries}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="versionLabel" fontSize={12} />
                <YAxis allowDecimals={false} fontSize={12} />
                <Tooltip />
                <Legend />
                <Line type="monotone" dataKey="featureCount" name="Requested Features" stroke="#173b67" strokeWidth={2} />
                <Line type="monotone" dataKey="baselineFeatures" name="Baseline Scope" stroke="#b17a2b" strokeDasharray="4 4" />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <ChartAccessibilitySummary
            title="Scope growth vs baseline"
            columns={[
              { key: "versionLabel", label: "Version" },
              { key: "featureCount", label: "Requested Features" },
              { key: "baselineFeatures", label: "Baseline Features" },
            ]}
            rows={data.scopeGrowthSeries}
          />
        </div>
      )}

      <div className="card">
        <h3>Change Requests vs Baseline ({data?.changeRequests?.length || 0})</h3>
        {canEdit && versions.length > 0 && (
          <form onSubmit={handleCreateCr} className="auth-form" style={{ marginBottom: 18 }}>
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="cr-target-ver">New target version</label>
                <select
                  id="cr-target-ver"
                  value={crForm.targetVersionId || versions[0]?.id || ""}
                  onChange={(e) => setCrForm((f) => ({ ...f, targetVersionId: e.target.value }))}
                >
                  {versions.map((v) => (
                    <option key={v.id} value={v.id}>
                      v{v.versionNumber} ({v.mode.replace("_", " ")})
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="cr-title">Change request title</label>
                <input
                  id="cr-title"
                  type="text"
                  required
                  placeholder="e.g., CR-1 Add multi-currency invoicing"
                  value={crForm.title}
                  onChange={(e) => setCrForm((f) => ({ ...f, title: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="cr-desc">Summary / justification</label>
                <input
                  id="cr-desc"
                  type="text"
                  value={crForm.description}
                  onChange={(e) => setCrForm((f) => ({ ...f, description: e.target.value }))}
                />
              </div>
            </div>
            <div className="submit-row">
              <button type="submit" className="primary" disabled={busy}>
                Log change request &amp; calculate impact
              </button>
            </div>
          </form>
        )}

        {!(data?.changeRequests?.length > 0) ? (
          <p className="muted">No change requests logged against baseline yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Comparison</th>
                <th>Scope Delta</th>
                <th>Time Impact</th>
                <th>Cost Impact (Est.)</th>
                <th>Status</th>
                {canDecideCr && <th>Actions</th>}
              </tr>
            </thead>
            <tbody>
              {data.changeRequests.map((cr) => (
                <tr key={cr.id}>
                  <td>
                    <strong>{cr.title}</strong>
                    {cr.description && <div className="small-note">{cr.description}</div>}
                  </td>
                  <td>v{cr.baselineVersionNumber} → v{cr.targetVersionNumber}</td>
                  <td>
                    +{cr.scopeDeltaSummary?.addedFeaturesCount || 0} / -
                    {cr.scopeDeltaSummary?.removedFeaturesCount || 0} / ~
                    {cr.scopeDeltaSummary?.modifiedFeaturesCount || 0}
                  </td>
                  <td>{cr.timeImpactDays >= 0 ? `+${cr.timeImpactDays}` : cr.timeImpactDays} days</td>
                  <td>
                    {cr.costImpactMinor >= 0 ? "+" : ""}
                    {formatMinor(cr.costImpactMinor, cr.currency)}
                  </td>
                  <td>
                    <span className={`status-pill status-${cr.status === "approved" ? "active" : cr.status === "rejected" ? "archived" : "in_review"}`}>
                      {cr.status}
                    </span>
                  </td>
                  {canDecideCr && (
                    <td>
                      {cr.status === "proposed" ? (
                        <div className="actions">
                          <button
                            type="button"
                            className="button button-sm"
                            onClick={() => handleDecideCr(cr.id, "approved")}
                          >
                            Approve CR
                          </button>
                          <button
                            type="button"
                            className="button button-sm danger"
                            onClick={() => handleDecideCr(cr.id, "rejected")}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
