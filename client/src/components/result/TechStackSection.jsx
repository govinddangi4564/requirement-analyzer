const CATEGORY_LABELS = {
  functional: "Functional",
  non_functional: "Non-Functional (Performance, Scale, Availability)",
  security_compliance: "Security & Compliance",
  integrations_apis: "Integrations & APIs",
  data_storage: "Data & Storage",
  infrastructure_devops: "Infrastructure & DevOps",
  accessibility: "Accessibility",
  browser_device_support: "Browser & Device Support",
};

function sourceLabel(source) {
  if (source === "client_stated") return "Client stated";
  if (source === "ai_suggested") return "AI suggested";
  return "Inferred";
}

export default function TechStackSection({ data }) {
  const grouped = new Map();
  for (const item of data.technicalRequirements || []) {
    const cat = item.category || "functional";
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(item);
  }

  return (
    <>
      <section className="result-section technical-section">
        <div className="result-heading">
          <span className="result-index">05</span>
          <h2>Technical requirements</h2>
        </div>

        {grouped.size === 0 ? (
          <p className="muted">No technical requirements identified.</p>
        ) : (
          <div className="tech-groups">
            {Array.from(grouped.entries()).map(([category, items]) => (
              <div key={category} className="tech-group">
                <h3>{CATEGORY_LABELS[category] || category}</h3>
                <ul>
                  {items.map((item, idx) => (
                    <li key={idx}>
                      <div className="tech-item-head">
                        <strong>{item.requirement}</strong>
                        <span className="badge-group">
                          <span className="tag-chip">{item.priority}</span>
                          <span className={`source-pill source-${item.source}`}>
                            {sourceLabel(item.source)}
                          </span>
                        </span>
                      </div>
                      {item.rationale && <p className="small-note">{item.rationale}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="result-section stack-section">
        <div className="result-heading">
          <span className="result-index">06</span>
          <h2>Recommended technology stack</h2>
        </div>

        {data.stack.length === 0 ? (
          <p className="muted">No stack recommendations provided.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Layer</th>
                <th>Choice</th>
                <th>Rationale</th>
                <th>Alternatives</th>
              </tr>
            </thead>
            <tbody>
              {data.stack.map((row, idx) => (
                <tr key={idx}>
                  <td>{row.layer.replace("_", "/")}</td>
                  <td>{row.choice}</td>
                  <td>{row.reason || "—"}</td>
                  <td>{row.alternatives?.length ? row.alternatives.join(", ") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
