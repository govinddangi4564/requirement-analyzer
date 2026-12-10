function sourceLabel(source) {
  if (source === "client_stated") return "Client stated";
  if (source === "ai_suggested") return "AI suggested";
  return "Inferred";
}

export default function SummaryObjectivesSection({ data }) {
  return (
    <>
      {data.validationWarnings?.length > 0 && (
        <div className="warning-banner" role="status">
          <strong>Schedule notices:</strong> {data.validationWarnings.join(" ")}
        </div>
      )}

      <section className="result-section summary-section">
        <div className="result-heading">
          <span className="result-index">01</span>
          <h2>Executive summary &amp; confidence</h2>
          <div className="badge-group">
            <span className="role-badge">
              {data.mode === "change_request" ? "Change request" : "New project"}
            </span>
            {data.legacyNormalized && <span className="tag-chip">Legacy v1</span>}
            {data.confidence?.score > 0 && (
              <span className="confidence-pill">Confidence: {data.confidence.score}%</span>
            )}
          </div>
        </div>
        <p className="summary-copy">{data.summary || "No summary available."}</p>
        {data.confidence?.reasons?.length > 0 && (
          <ul className="compact-list">
            {data.confidence.reasons.map((reason, idx) => (
              <li key={idx}>{reason}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="result-section objectives-section">
        <div className="result-heading">
          <span className="result-index">02</span>
          <h2>Project objectives &amp; KPIs</h2>
        </div>

        <div className="primary-objective-card">
          <div className="objective-top">
            <span className="eyebrow">Primary SMART objective</span>
            <span className={`source-pill source-${data.objectives.primary.source}`}>
              {sourceLabel(data.objectives.primary.source)}
            </span>
          </div>
          <p className="primary-objective-text">
            {data.objectives.primary.statement || "No primary objective defined."}
          </p>
          {data.objectives.primary.successMetrics?.length > 0 ? (
            <div className="kpi-block">
              <strong>Measurable KPIs</strong>
              <ul>
                {data.objectives.primary.successMetrics.map((kpi, idx) => (
                  <li key={idx}>{kpi}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="muted small-text">No explicit KPIs specified.</p>
          )}
        </div>

        {data.objectives.secondary?.length > 0 && (
          <div className="secondary-objectives">
            <strong>Secondary objectives</strong>
            <ul>
              {data.objectives.secondary.map((obj, idx) => (
                <li key={idx}>
                  {obj.statement}{" "}
                  <span className={`source-pill source-${obj.source}`}>
                    {sourceLabel(obj.source)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    </>
  );
}
