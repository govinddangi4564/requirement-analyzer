import { useEffect, useMemo, useState } from "react";
import {
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  backlogExportUrl,
  generateVersionBacklog,
  getVersionBacklog,
  reorderBacklogStories,
  updateBacklogStory,
} from "../api.js";
import ChartAccessibilitySummary from "./ChartAccessibilitySummary.jsx";

const PIE_COLORS = ["#a5342a", "#4f5e1e", "#126b62", "#64748b"];

function normalizePriorityClass(priority) {
  return String(priority || "Must")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
}

export default function BacklogTab({
  projectId,
  version,
  normalizedBrief,
  canEdit,
  terminologyLabel = "phase",
}) {
  const unitCap = terminologyLabel === "sprint" ? "Sprint" : "Phase";
  const unitLower = terminologyLabel === "sprint" ? "sprint" : "phase";
  const versionId = version?.id || null;
  const phases = useMemo(
    () => (Array.isArray(normalizedBrief?.milestones?.phases) ? normalizedBrief.milestones.phases : []),
    [normalizedBrief]
  );

  const [backlog, setBacklog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [viewMode, setViewMode] = useState("list"); // "list" | "board"

  // Filters
  const [filterEpic, setFilterEpic] = useState("all");
  const [filterPriority, setFilterPriority] = useState("all");
  const [filterPhase, setFilterPhase] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Editing story
  const [editingStory, setEditingStory] = useState(null);
  const [draggedStoryId, setDraggedStoryId] = useState("");

  useEffect(() => {
    if (!projectId || !versionId) return undefined;
    let cancelled = false;
    getVersionBacklog(projectId, versionId)
      .then((data) => {
        if (!cancelled) setBacklog(data.backlog || null);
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

  async function handleGenerate() {
    if (!versionId) return;
    setGenerating(true);
    setError("");
    try {
      const data = await generateVersionBacklog(projectId, versionId, {});
      setBacklog(data.backlog);
    } catch (err) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  }

  async function handleSaveStory(e) {
    e.preventDefault();
    if (!editingStory || !versionId) return;
    setSaving(true);
    setError("");
    try {
      const data = await updateBacklogStory(projectId, versionId, editingStory.id, {
        title: editingStory.title,
        asA: editingStory.asA,
        iWant: editingStory.iWant,
        soThat: editingStory.soThat,
        storyPoints: Number(editingStory.storyPoints || 0),
        priority: editingStory.priority,
        status: editingStory.status,
        linkedPhaseOrder: Number(editingStory.linkedPhaseOrder || 1),
        acceptanceCriteria: editingStory.acceptanceCriteria,
      });
      setBacklog(data.backlog);
      setEditingStory(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleMoveStoryPhase(storyId, targetPhaseOrder) {
    if (!versionId || !storyId) return;
    setError("");
    const targetPhase = phases.find((p) => Number(p.order) === Number(targetPhaseOrder));
    try {
      const data = await reorderBacklogStories(projectId, versionId, {
        storyId,
        targetPhaseOrder: Number(targetPhaseOrder),
        targetPhaseName: targetPhase?.name || `Phase ${targetPhaseOrder}`,
      });
      setBacklog(data.backlog);
    } catch (err) {
      setError(err.message);
    }
  }

  const allStories = useMemo(() => {
    if (!backlog?.epics) return [];
    const list = [];
    for (const epic of backlog.epics) {
      for (const story of epic.stories || []) {
        list.push({ ...story, epicId: epic.id, epicTitle: epic.title });
      }
    }
    return list;
  }, [backlog]);

  const filteredStories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allStories.filter((story) => {
      if (filterEpic !== "all" && story.epicId !== filterEpic) return false;
      if (filterPriority !== "all" && story.priority !== filterPriority) return false;
      if (filterPhase !== "all" && String(story.linkedPhaseOrder) !== String(filterPhase)) {
        return false;
      }
      if (q) {
        const hay = `${story.id} ${story.title} ${story.iWant} ${story.epicTitle}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allStories, filterEpic, filterPriority, filterPhase, searchQuery]);

  const boardColumns = useMemo(() => {
    const colMap = new Map();
    for (const p of phases) {
      colMap.set(Number(p.order), {
        phaseOrder: Number(p.order),
        phaseName: p.name,
        stories: [],
      });
    }
    for (const story of filteredStories) {
      const order = Number(story.linkedPhaseOrder ?? 1);
      if (!colMap.has(order)) {
        colMap.set(order, {
          phaseOrder: order,
          phaseName: story.linkedPhaseName || `Phase ${order}`,
          stories: [],
        });
      }
      colMap.get(order).stories.push(story);
    }
    return Array.from(colMap.values()).sort((a, b) => a.phaseOrder - b.phaseOrder);
  }, [phases, filteredStories]);

  if (!versionId) {
    return (
      <div className="card">
        <h2>Delivery backlog</h2>
        <p className="muted">Run an initial project analysis first before generating a backlog.</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="card">
        <div className="loading-state">
          <div className="loading-dot" />
          <span>Loading backlog...</span>
        </div>
      </div>
    );
  }

  const totals = backlog?.totals || {};
  const priorityData = (totals.prioritySplit || []).filter((p) => p.storyCount > 0);

  return (
    <div className="tab-panel backlog-panel">
      <div className="card">
        <div className="page-header-row">
          <div>
            <h2>Delivery backlog</h2>
            <p className="small-note">
              Epics → User Stories → Tasks derived from Brief v{version.versionNumber}.
              {backlog && (
                <>
                  {" "}
                  <span className="source-pill source-ai_suggested">ai_suggested</span>
                </>
              )}
            </p>
          </div>
          <div className="actions">
            {canEdit && (
              <button
                type="button"
                className="primary"
                onClick={handleGenerate}
                disabled={generating}
              >
                {generating
                  ? "Generating backlog..."
                  : backlog
                  ? "Regenerate backlog"
                  : "Generate backlog"}
              </button>
            )}
            {backlog && (
              <>
                <a className="button button-sm" href={backlogExportUrl(projectId, versionId, "csv", "jira")}>
                  Jira CSV
                </a>
                <a className="button button-sm" href={backlogExportUrl(projectId, versionId, "csv", "linear")}>
                  Linear CSV
                </a>
                <a className="button button-sm" href={backlogExportUrl(projectId, versionId, "csv", "trello")}>
                  Trello CSV
                </a>
                <a className="button button-sm" href={backlogExportUrl(projectId, versionId, "md")}>
                  Markdown
                </a>
              </>
            )}
          </div>
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}

        {!backlog ? (
          <p className="muted">
            No delivery backlog has been generated for version v{version.versionNumber} yet.
          </p>
        ) : (
          <>
            <div className="milestone-kpis">
              <div className="kpi-tile">
                <span>Epics</span>
                <strong>{totals.totalEpics ?? 0}</strong>
              </div>
              <div className="kpi-tile">
                <span>User stories</span>
                <strong>{totals.totalStories ?? 0}</strong>
              </div>
              <div className="kpi-tile">
                <span>Tasks</span>
                <strong>{totals.totalTasks ?? 0}</strong>
              </div>
              <div className="kpi-tile kpi-highlight">
                <span>Total story points</span>
                <strong>{totals.totalStoryPoints ?? 0} pts</strong>
              </div>
              <div className="kpi-tile">
                <span>Estimated effort</span>
                <strong>{totals.totalEstimateHours ?? 0} hrs</strong>
              </div>
            </div>

            <div className="chart-grid" aria-label="Backlog distribution charts">
              <div className="chart-card">
                <h3>Points per Epic</h3>
                <div className="chart-box" role="img" aria-label="Bar chart of story points per epic">
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={totals.pointsByEpic || []}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="epicId" fontSize={12} />
                      <YAxis allowDecimals={false} fontSize={12} />
                      <Tooltip />
                      <Bar dataKey="storyPoints" name="Story Points" fill="#173b67" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <ChartAccessibilitySummary
                  title="Points per Epic"
                  columns={[
                    { key: "epicId", label: "Epic" },
                    { key: "storyPoints", label: "Points" },
                  ]}
                  rows={totals.pointsByEpic || []}
                />
              </div>

              <div className="chart-card">
                <h3>Points per {unitCap}</h3>
                <div className="chart-box" role="img" aria-label={`Bar chart of story points per ${unitLower}`}>
                  <ResponsiveContainer width="100%" height={220}>
                    <BarChart data={totals.pointsByPhase || []}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="phaseName" fontSize={11} />
                      <YAxis allowDecimals={false} fontSize={12} />
                      <Tooltip />
                      <Bar dataKey="storyPoints" name="Story Points" fill="#25856b" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <ChartAccessibilitySummary
                  title={`Points per ${unitCap}`}
                  columns={[
                    { key: "phaseName", label: unitCap },
                    { key: "storyPoints", label: "Points" },
                  ]}
                  rows={totals.pointsByPhase || []}
                />
              </div>

              <div className="chart-card">
                <h3>Priority Split</h3>
                <div className="chart-box" role="img" aria-label="Pie chart of story points by MoSCoW priority">
                  <ResponsiveContainer width="100%" height={220}>
                    <PieChart>
                      <Pie
                        data={priorityData}
                        dataKey="storyPoints"
                        nameKey="priority"
                        cx="50%"
                        cy="50%"
                        outerRadius={70}
                        label
                      >
                        {priorityData.map((entry, idx) => (
                          <Cell key={entry.priority} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip />
                      <Legend />
                    </PieChart>
                  </ResponsiveContainer>
                </div>
                <ChartAccessibilitySummary
                  title="Priority Split"
                  columns={[
                    { key: "priority", label: "Priority" },
                    { key: "storyPoints", label: "Points" },
                  ]}
                  rows={priorityData}
                />
              </div>
            </div>

            <div className="backlog-toolbar">
              <div className="backlog-filters">
                <input
                  type="text"
                  placeholder="Filter stories by title, ID, epic..."
                  aria-label="Filter stories"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                <select
                  aria-label="Filter by epic"
                  value={filterEpic}
                  onChange={(e) => setFilterEpic(e.target.value)}
                >
                  <option value="all">All epics</option>
                  {backlog.epics.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      {ep.id}: {ep.title}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by priority"
                  value={filterPriority}
                  onChange={(e) => setFilterPriority(e.target.value)}
                >
                  <option value="all">All priorities</option>
                  <option value="Must">Must</option>
                  <option value="Should">Should</option>
                  <option value="Could">Could</option>
                  <option value="Won't">Won&apos;t</option>
                </select>
                <select
                  aria-label={`Filter by ${unitLower}`}
                  value={filterPhase}
                  onChange={(e) => setFilterPhase(e.target.value)}
                >
                  <option value="all">All {unitLower}s</option>
                  {(totals.pointsByPhase || []).map((ph) => (
                    <option key={ph.phaseOrder} value={String(ph.phaseOrder)}>
                      {unitCap} {ph.phaseOrder}: {ph.phaseName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="actions">
                <button
                  type="button"
                  className={`button button-sm ${viewMode === "list" ? "primary-link" : ""}`}
                  onClick={() => setViewMode("list")}
                >
                  Epic list
                </button>
                <button
                  type="button"
                  className={`button button-sm ${viewMode === "board" ? "primary-link" : ""}`}
                  onClick={() => setViewMode("board")}
                >
                  {unitCap} board
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {editingStory && (
        <div className="card" role="dialog" aria-label={`Edit story ${editingStory.id}`}>
          <div className="page-header-row">
            <h3>
              Edit {editingStory.id}: {editingStory.title}
            </h3>
            <button type="button" className="button button-sm" onClick={() => setEditingStory(null)}>
              Cancel
            </button>
          </div>
          <form onSubmit={handleSaveStory} className="auth-form">
            <div className="form-field">
              <label htmlFor="edit-story-title">Title</label>
              <input
                id="edit-story-title"
                type="text"
                required
                value={editingStory.title}
                onChange={(e) => setEditingStory((s) => ({ ...s, title: e.target.value }))}
              />
            </div>
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="edit-story-asa">As a</label>
                <input
                  id="edit-story-asa"
                  type="text"
                  required
                  value={editingStory.asA}
                  onChange={(e) => setEditingStory((s) => ({ ...s, asA: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="edit-story-iwant">I want</label>
                <input
                  id="edit-story-iwant"
                  type="text"
                  required
                  value={editingStory.iWant}
                  onChange={(e) => setEditingStory((s) => ({ ...s, iWant: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="edit-story-sothat">So that</label>
                <input
                  id="edit-story-sothat"
                  type="text"
                  required
                  value={editingStory.soThat}
                  onChange={(e) => setEditingStory((s) => ({ ...s, soThat: e.target.value }))}
                />
              </div>
            </div>
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="edit-story-points">Story points</label>
                <input
                  id="edit-story-points"
                  type="number"
                  min="0"
                  max="100"
                  value={editingStory.storyPoints}
                  onChange={(e) => setEditingStory((s) => ({ ...s, storyPoints: e.target.value }))}
                />
              </div>
              <div className="form-field">
                <label htmlFor="edit-story-prio">Priority</label>
                <select
                  id="edit-story-prio"
                  value={editingStory.priority}
                  onChange={(e) => setEditingStory((s) => ({ ...s, priority: e.target.value }))}
                >
                  <option value="Must">Must</option>
                  <option value="Should">Should</option>
                  <option value="Could">Could</option>
                  <option value="Won't">Won&apos;t</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="edit-story-phase">Milestone phase</label>
                <select
                  id="edit-story-phase"
                  value={String(editingStory.linkedPhaseOrder)}
                  onChange={(e) =>
                    setEditingStory((s) => ({ ...s, linkedPhaseOrder: Number(e.target.value) }))
                  }
                >
                  {phases.map((p) => (
                    <option key={p.order} value={String(p.order)}>
                      {p.order}. {p.name}
                    </option>
                  ))}
                  {!phases.some((p) => Number(p.order) === Number(editingStory.linkedPhaseOrder)) && (
                    <option value={String(editingStory.linkedPhaseOrder)}>
                      Phase {editingStory.linkedPhaseOrder}
                    </option>
                  )}
                </select>
              </div>
            </div>
            <div className="submit-row">
              <button type="submit" className="primary" disabled={saving}>
                {saving ? "Saving..." : "Save story"}
              </button>
            </div>
          </form>
        </div>
      )}

      {backlog && viewMode === "list" && (
        <div className="backlog-epic-list">
          {backlog.epics
            .filter((ep) => filterEpic === "all" || ep.id === filterEpic)
            .map((epic) => {
              const stories = filteredStories.filter((s) => s.epicId === epic.id);
              if (stories.length === 0) return null;
              return (
                <section key={epic.id} className="card">
                  <div className="page-header-row">
                    <div>
                      <h3>
                        <span className="code-id">{epic.id}</span> {epic.title}
                      </h3>
                      {epic.description && <p className="small-note">{epic.description}</p>}
                    </div>
                    <span className={`priority priority-${normalizePriorityClass(epic.priority)}`}>
                      {epic.priority}
                    </span>
                  </div>

                  <div className="story-stack">
                    {stories.map((story) => (
                      <article key={story.id} className="story-card">
                        <div className="suggestion-top">
                          <div>
                            <strong>
                              <span className="code-id">{story.id}</span> {story.title}
                            </strong>
                            <p className="small-note">
                              <strong>As a</strong> {story.asA}, <strong>I want</strong> {story.iWant},{" "}
                              <strong>so that</strong> {story.soThat}.
                            </p>
                          </div>
                          <div className="badge-group">
                            <span className={`priority priority-${normalizePriorityClass(story.priority)}`}>
                              {story.priority}
                            </span>
                            <span className="tag-chip">{story.storyPoints} pts</span>
                            <span className="tag-chip">
                              P{story.linkedPhaseOrder}: {story.linkedPhaseName}
                            </span>
                            {story.linkedFeatureId && (
                              <span className="code-id">{story.linkedFeatureId}</span>
                            )}
                            {canEdit && (
                              <button
                                type="button"
                                className="button button-sm"
                                onClick={() => setEditingStory(structuredClone(story))}
                              >
                                Edit
                              </button>
                            )}
                          </div>
                        </div>

                        {story.acceptanceCriteria?.length > 0 && (
                          <ul className="mini-list">
                            {story.acceptanceCriteria.map((ac, idx) => (
                              <li key={idx}>
                                <strong>Given</strong> {ac.given}, <strong>When</strong> {ac.when},{" "}
                                <strong>Then</strong> {ac.then}
                              </li>
                            ))}
                          </ul>
                        )}

                        {story.tasks?.length > 0 && (
                          <div className="task-chip-row">
                            {story.tasks.map((t) => (
                              <span key={t.id} className="tag-chip">
                                {t.id}: {t.title} ({t.estimateHours}h · {t.ownerRole})
                              </span>
                            ))}
                          </div>
                        )}
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
        </div>
      )}

      {backlog && viewMode === "board" && (
        <div className="kanban-board" aria-label="Kanban backlog board grouped by phase">
          {boardColumns.map((col) => (
            <div
              key={col.phaseOrder}
              className="kanban-column"
              onDragOver={(e) => {
                if (canEdit) e.preventDefault();
              }}
              onDrop={(e) => {
                if (!canEdit) return;
                e.preventDefault();
                const sid = e.dataTransfer.getData("text/plain") || draggedStoryId;
                if (sid) handleMoveStoryPhase(sid, col.phaseOrder);
                setDraggedStoryId("");
              }}
            >
              <div className="kanban-col-head">
                <strong>
                  Phase {col.phaseOrder}: {col.phaseName}
                </strong>
                <span className="tag-chip">
                  {col.stories.reduce((sum, s) => sum + Number(s.storyPoints || 0), 0)} pts
                </span>
              </div>
              <div className="kanban-cards">
                {col.stories.map((story) => (
                  <div
                    key={story.id}
                    className="kanban-card"
                    draggable={canEdit}
                    onDragStart={(e) => {
                      setDraggedStoryId(story.id);
                      e.dataTransfer.setData("text/plain", story.id);
                    }}
                  >
                    <div className="project-card-top">
                      <span className="code-id">{story.id}</span>
                      <span className={`priority priority-${normalizePriorityClass(story.priority)}`}>
                        {story.priority}
                      </span>
                    </div>
                    <strong>{story.title}</strong>
                    <span className="small-text muted">
                      {story.epicId} · {story.storyPoints} pts · {story.tasks?.length || 0} tasks
                    </span>
                    {canEdit && (
                      <select
                        aria-label={`Move ${story.id} to phase`}
                        value={String(story.linkedPhaseOrder)}
                        onChange={(e) => handleMoveStoryPhase(story.id, Number(e.target.value))}
                      >
                        {boardColumns.map((targetCol) => (
                          <option key={targetCol.phaseOrder} value={String(targetCol.phaseOrder)}>
                            Move: P{targetCol.phaseOrder} ({targetCol.phaseName})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
