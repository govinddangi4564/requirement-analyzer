export default function MilestonesSection({ data, terminologyLabel = "phase" }) {
  const { phases, assumedTeam, totalDurationDays, totalEffortPersonDays, frontendSummary } =
    data.milestones;
  const maxSpan = Math.max(1, totalDurationDays || 1);
  const unitLower = terminologyLabel === "sprint" ? "sprint" : "phase";
  const unitCap = terminologyLabel === "sprint" ? "Sprint" : "Phase";
  const prefix = terminologyLabel === "sprint" ? "S" : "P";

  return (
    <section className="result-section milestones-section">
      <div className="result-heading">
        <span className="result-index">07</span>
        <h2>Delivery milestones &amp; schedule</h2>
      </div>

      <div className="milestone-kpis">
        <div className="kpi-tile">
          <span>Total calendar duration</span>
          <strong>{totalDurationDays} days</strong>
        </div>
        <div className="kpi-tile">
          <span>Total estimated effort</span>
          <strong>{totalEffortPersonDays} person-days</strong>
        </div>
        {frontendSummary && (
          <div className="kpi-tile kpi-highlight">
            <span>Frontend delivery</span>
            <strong>{frontendSummary}</strong>
          </div>
        )}
      </div>

      {assumedTeam?.length > 0 && (
        <div className="team-row">
          <strong>Assumed team:</strong>
          {assumedTeam.map((member, idx) => (
            <span key={idx} className="tag-chip">
              {member.count}× {member.role}
            </span>
          ))}
        </div>
      )}

      {phases.length === 0 ? (
        <p className="muted">No delivery {unitLower}s generated.</p>
      ) : (
        <>
          <div className="gantt-board" aria-label={`Milestone ${unitLower} timeline`}>
            {phases.map((phase) => {
              const start = Number(phase.startDay || 0);
              const dur = Number(phase.durationDays || 0);
              const leftPct = Math.min(100, (start / maxSpan) * 100);
              const widthPct = Math.max(4, Math.min(100 - leftPct, (dur / maxSpan) * 100));
              const hasBlockers = phase.clientDependencies?.length > 0;
              return (
                <div key={phase.order} className="gantt-row">
                  <div className="gantt-label">
                    <span className="code-id">
                      {prefix}
                      {phase.order}
                    </span>{" "}
                    {phase.name}
                    {hasBlockers && (
                      <span className="blocker-tag" title="Depends on client input">
                        Client input needed
                      </span>
                    )}
                  </div>
                  <div className="gantt-track">
                    <div
                      className={`gantt-bar ${hasBlockers ? "has-dependency" : ""}`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    >
                      <span>
                        Day {start}–{phase.endDay} ({dur}d)
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="phase-accordion">
            {phases.map((phase) => (
              <details key={phase.order} className="phase-detail" open={phases.length <= 4}>
                <summary>
                  <span>
                    <strong>
                      {unitCap} {phase.order}: {phase.name}
                    </strong>{" "}
                    — {phase.durationDays} days (Day {phase.startDay} → {phase.endDay})
                  </span>
                  <span className="badge-group">
                    <span className="tag-chip">{phase.ownerRole}</span>
                    {phase.clientDependencies?.length > 0 && (
                      <span className="blocker-tag">
                        {phase.clientDependencies.length} client dependency
                      </span>
                    )}
                  </span>
                </summary>
                <div className="phase-body">
                  {phase.description && <p>{phase.description}</p>}
                  {phase.tasks?.length > 0 && (
                    <div>
                      <strong>Tasks</strong>
                      <ul className="mini-list">
                        {phase.tasks.map((t, i) => (
                          <li key={i}>
                            {t.title} ({t.effortPersonDays} person-days)
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {phase.deliverables?.length > 0 && (
                    <div>
                      <strong>Deliverables:</strong> {phase.deliverables.join(", ")}
                    </div>
                  )}
                  {phase.acceptanceCriteria?.length > 0 && (
                    <div>
                      <strong>Acceptance criteria:</strong> {phase.acceptanceCriteria.join("; ")}
                    </div>
                  )}
                  {phase.clientDependencies?.length > 0 && (
                    <div className="warning-banner">
                      <strong>Depends on client:</strong> {phase.clientDependencies.join("; ")}
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
