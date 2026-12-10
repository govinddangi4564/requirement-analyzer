import { useEffect, useState } from "react";
import mermaid from "mermaid";
import { useTheme } from "../context/ThemeContext.jsx";
import { renderMermaidWithFallback } from "../utils/mermaidRenderer.js";

export default function MermaidDiagram({ title, definition, fallbackContent = null }) {
  const { theme } = useTheme();
  const [renderResult, setRenderResult] = useState({ ok: false, svg: "", rawDefinition: "", error: "" });
  const [rendering, setRendering] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    renderMermaidWithFallback(definition, { theme, mermaidLib: mermaid })
      .then((res) => {
        if (!cancelled) setRenderResult(res);
      })
      .finally(() => {
        if (!cancelled) setRendering(false);
      });
    return () => {
      cancelled = true;
    };
  }, [definition, theme]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(definition || "");
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  function handleDownloadSvg() {
    if (!renderResult.svg) return;
    const blob = new Blob([renderResult.svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(title || "diagram").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mermaid-wrapper">
      <div className="backlog-toolbar" style={{ paddingTop: 0, borderTop: 0, marginBottom: 12 }}>
        <strong>{title}</strong>
        <div className="actions">
          <button type="button" className="button button-sm" onClick={() => setZoom((z) => Math.max(0.5, z - 0.2))}>
            Zoom -
          </button>
          <button type="button" className="button button-sm" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="button button-sm" onClick={() => setZoom((z) => Math.min(2, z + 0.2))}>
            Zoom +
          </button>
          <button type="button" className="button button-sm" onClick={handleCopy}>
            {copied ? "Copied" : "Copy source"}
          </button>
          {renderResult.ok && (
            <button type="button" className="button button-sm" onClick={handleDownloadSvg}>
              Download SVG
            </button>
          )}
        </div>
      </div>

      {rendering ? (
        <p className="muted">Rendering diagram...</p>
      ) : renderResult.ok ? (
        <div className="mermaid-canvas">
          <div
            style={{ transform: `scale(${zoom})`, transformOrigin: "top left" }}
            dangerouslySetInnerHTML={{ __html: renderResult.svg }}
          />
        </div>
      ) : (
        <div className="story-stack" role="alert">
          <p className="warning-banner">
            Mermaid syntax could not render ({renderResult.error}). Showing raw definition and structured table fallback.
          </p>
          <pre className="message-preview-box">{renderResult.rawDefinition}</pre>
          {fallbackContent}
        </div>
      )}
    </div>
  );
}
