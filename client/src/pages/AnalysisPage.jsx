import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { deleteAnalysis, getAnalysis, markdownUrl } from "../api.js";
import { useAuth } from "../context/AuthContext.jsx";
import ResultView from "../components/ResultView.jsx";

export default function AnalysisPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { canDelete } = useAuth();
  const [state, setState] = useState({ id: null, analysis: null, error: "" });

  useEffect(() => {
    let cancelled = false;
    getAnalysis(id)
      .then((data) => {
        if (!cancelled) setState({ id, analysis: data, error: "" });
      })
      .catch((err) => {
        if (!cancelled) setState({ id, analysis: null, error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const loading = state.id !== id;
  const analysis = loading ? null : state.analysis;
  const error = loading ? "" : state.error;

  async function handleDelete() {
    if (!window.confirm("Delete this analysis?")) return;
    try {
      await deleteAnalysis(id);
      navigate("/");
    } catch (err) {
      setState({ id, analysis, error: err.message });
    }
  }

  if (error) {
    return (
      <div className="empty-state card">
        <p className="error">{error}</p>
        <Link className="text-link" to="/">Back to workspace</Link>
      </div>
    );
  }

  if (!analysis) {
    return <div className="loading-state"><span className="loading-dot" /> Loading project brief</div>;
  }

  return (
    <div className="analysis-page">
      <div className="toolbar no-print">
        <Link className="back-link" to="/">← All briefs</Link>
        <div className="actions">
          <a className="button" href={markdownUrl(id)} download>Download Markdown</a>
          <button type="button" className="button" onClick={() => window.print()}>
            Print / Save as PDF
          </button>
          {canDelete && (
            <button type="button" className="danger" onClick={handleDelete}>
              Delete
            </button>
          )}
        </div>
      </div>

      <div className="analysis-heading"><p className="eyebrow">Project brief</p><h1>{analysis.title}</h1></div>
      <ResultView result={analysis.result} />
    </div>
  );
}
