import { useState } from "react";
import ClarificationsPanel from "../ClarificationsPanel.jsx";

export default function GovernanceSection({
  data,
  projectId = null,
  versionId = null,
  canEdit = false,
  onVersionUpdated = null,
  onReanalysed = null,
}) {
  const [copiedAssets, setCopiedAssets] = useState(false);

  const assetMessage =
    data.assetRequests.length > 0
      ? `Hi,\nTo help us move forward cleanly with your project, could you please share the following items?\n\n${data.assetRequests
          .map(
            (a, idx) =>
              `${idx + 1}. [${a.necessity === "required" ? "Required" : "Nice to have"}] ${a.type.replace("_", " ")} — ${a.reason}`
          )
          .join("\n")}\n\nThank you!`
      : "";

  async function copyAssetMessage() {
    if (!assetMessage) return;
    await navigator.clipboard?.writeText(assetMessage);
    setCopiedAssets(true);
    setTimeout(() => setCopiedAssets(false), 2000);
  }

  return (
    <>
      <section className="result-section assets-section">
        <div className="result-heading">
          <span className="result-index">08</span>
          <h2>Request from client (visual &amp; brand assets)</h2>
          {assetMessage && (
            <button
              type="button"
              className="button button-sm no-print"
              onClick={copyAssetMessage}
            >
              {copiedAssets ? "Copied message ✓" : "Copy client request"}
            </button>
          )}
        </div>
        {data.assetRequests.length === 0 ? (
          <p className="muted">No specific visual or media assets flagged as missing.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Asset type</th>
                <th>Necessity</th>
                <th>Why needed</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.assetRequests.map((asset, idx) => (
                <tr key={asset.id || idx}>
                  <td>{asset.type.replace("_", " ")}</td>
                  <td>
                    <span className={`risk-pill necessity-${asset.necessity}`}>
                      {asset.necessity.replace(/_/g, " ")}
                    </span>
                  </td>
                  <td>{asset.reason}</td>
                  <td>
                    <span className="status-pill">{asset.status || "requested"}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="result-section budget-section">
        <div className="result-heading">
          <span className="result-index">09</span>
          <h2>Budget feasibility analysis</h2>
          <span className={`risk-pill feasibility-${data.budgetAnalysis.feasibility}`}>
            {data.budgetAnalysis.feasibility}
          </span>
        </div>
        <dl className="overview-dl">
          <div>
            <dt>Client stated budget</dt>
            <dd>{data.budgetAnalysis.stated || "Not provided"}</dd>
          </div>
          <div>
            <dt>Estimated cost / effort range</dt>
            <dd>{data.budgetAnalysis.estimatedRange}</dd>
          </div>
        </dl>
        {data.budgetAnalysis.notes && (
          <p className="summary-copy">{data.budgetAnalysis.notes}</p>
        )}
      </section>

      <section className="result-section risks-section">
        <div className="result-heading">
          <span className="result-index">10</span>
          <h2>Risks &amp; assumptions</h2>
        </div>
        {data.risks.length === 0 ? (
          <p className="muted">No project risks recorded.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Risk</th>
                <th>Likelihood</th>
                <th>Impact</th>
                <th>Mitigation</th>
              </tr>
            </thead>
            <tbody>
              {data.risks.map((r, idx) => (
                <tr key={idx}>
                  <td>{r.risk}</td>
                  <td>
                    <span className={`risk-pill risk-${r.likelihood}`}>{r.likelihood}</span>
                  </td>
                  <td>
                    <span className={`risk-pill risk-${r.impact}`}>{r.impact}</span>
                  </td>
                  <td>{r.mitigation || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="assumptions-box">
          <strong>Assumptions ({data.assumptions.length})</strong>
          {data.assumptions.length === 0 ? (
            <p className="muted">No assumptions listed.</p>
          ) : (
            <ul>
              {data.assumptions.map((item, idx) => (
                <li key={idx}>{item}</li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="result-section clarifications-section">
        <div className="result-heading">
          <span className="result-index">11</span>
          <h2>Clarifications needed</h2>
        </div>
        <ClarificationsPanel
          clarifications={data.clarifications}
          projectId={projectId}
          versionId={versionId}
          canEdit={canEdit}
          onVersionUpdated={onVersionUpdated}
          onReanalysed={onReanalysed}
        />
      </section>
    </>
  );
}
