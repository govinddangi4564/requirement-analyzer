import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { createProject, listProjects } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";

function formatBudget(budget) {
  if (!budget || budget.status === "not_provided") return "Budget not provided";
  const cur = budget.currency || "INR";
  if (budget.amount != null) return `${cur} ${Number(budget.amount).toLocaleString()}`;
  if (budget.min != null && budget.max != null) {
    return `${cur} ${Number(budget.min).toLocaleString()}–${Number(budget.max).toLocaleString()}`;
  }
  if (budget.min != null) return `From ${cur} ${Number(budget.min).toLocaleString()}`;
  if (budget.max != null) return `Up to ${cur} ${Number(budget.max).toLocaleString()}`;
  return `${cur} (${budget.flexibility || "unknown"})`;
}

export default function ProjectsPage() {
  const { canEdit } = useAuth();
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");

  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newClient, setNewClient] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [creating, setCreating] = useState(false);

  const refreshProjects = useCallback(async (searchTerm, statusFilter) => {
    setError("");
    const data = await listProjects({ q: searchTerm, status: statusFilter });
    setProjects(data);
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    listProjects({ q, status })
      .then((data) => {
        if (!cancelled) {
          setProjects(data);
          setError("");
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
  }, [q, status]);

  async function handleCreate(event) {
    event.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError("");
    try {
      await createProject({
        name: newName.trim(),
        clientName: newClient.trim(),
        clientEmail: newEmail.trim(),
      });
      setNewName("");
      setNewClient("");
      setNewEmail("");
      setShowCreate(false);
      setLoading(true);
      await refreshProjects(q, status);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="projects-page">
      <div className="page-header-row">
        <div>
          <p className="eyebrow">Workspace portfolio</p>
          <h1>Projects</h1>
        </div>
        <div className="actions">
          {canEdit && (
            <>
              <button
                type="button"
                className="button"
                onClick={() => setShowCreate((prev) => !prev)}
              >
                {showCreate ? "Cancel" : "+ New project"}
              </button>
              <Link className="button primary-link" to="/">
                + Run intake analysis
              </Link>
            </>
          )}
        </div>
      </div>

      {showCreate && canEdit && (
        <form onSubmit={handleCreate} className="card create-project-card">
          <h2>Create empty project</h2>
          <div className="form-grid-3">
            <div className="form-field">
              <label htmlFor="proj-name">Project name</label>
              <input
                id="proj-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Patient Booking Portal"
              />
            </div>
            <div className="form-field">
              <label htmlFor="proj-client">Client name</label>
              <input
                id="proj-client"
                type="text"
                value={newClient}
                onChange={(e) => setNewClient(e.target.value)}
                placeholder="Apex Health"
              />
            </div>
            <div className="form-field">
              <label htmlFor="proj-email">Client email</label>
              <input
                id="proj-email"
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="client@apexhealth.example"
              />
            </div>
          </div>
          <div className="submit-row">
            <button type="submit" className="primary" disabled={creating}>
              {creating ? "Creating..." : "Create project"}
            </button>
          </div>
        </form>
      )}

      <div className="card filter-bar">
        <div className="filter-field">
          <label htmlFor="proj-search">Search projects</label>
          <input
            id="proj-search"
            type="text"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by project name, client, or tag..."
          />
        </div>
        <div className="filter-select">
          <label htmlFor="proj-status">Status</label>
          <select id="proj-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="in_review">In review</option>
            <option value="approved">Approved</option>
            <option value="archived">Archived</option>
          </select>
        </div>
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <div className="loading-state">
          <span className="loading-dot" aria-hidden="true" /> Loading projects
        </div>
      ) : projects.length === 0 ? (
        <div className="card">
          <p className="muted">
            No projects matched your filters. Start a new requirement analysis or create a project.
          </p>
        </div>
      ) : (
        <div className="project-grid">
          {projects.map((project) => (
            <article key={project.id} className="card project-card">
              <div className="project-card-top">
                <span className={`status-pill status-${project.status}`}>{project.status.replace("_", " ")}</span>
                <span className="muted small-text">
                  Updated {new Date(project.updatedAt).toLocaleDateString()}
                </span>
              </div>
              <h2>
                <Link to={`/projects/${project.id}`}>{project.name}</Link>
              </h2>
              <p className="muted">{project.clientName || "Unspecified client"}</p>
              <p className="project-meta-line">{formatBudget(project.budget)}</p>
              {project.tags?.length > 0 && (
                <div className="tag-row">
                  {project.tags.map((t) => (
                    <span key={t} className="tag-chip">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              <div className="project-card-footer">
                <span className="muted small-text">
                  {project.existingFeatures?.length || 0} tracked features
                </span>
                <Link className="text-link" to={`/projects/${project.id}`}>
                  Open workspace →
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
