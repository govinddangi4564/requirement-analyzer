import { useState } from "react";
import {
  bundleMultiSourcesApi,
  deleteAudioSource,
  extractImageSource,
  fetchWebsiteSource,
  parseEmailSource,
  transcribeAudioSource,
} from "../api.js";

export default function MultiSourcePanel({ onAppendBundledText, disabled }) {
  const [open, setOpen] = useState(false);
  const [sourceType, setSourceType] = useState("audio"); // audio | image | email | url
  const [sources, setSources] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [urlInput, setUrlInput] = useState("");

  async function handleAudioUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const res = await transcribeAudioSource(file);
      setSources((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          sourceType: "audio",
          label: res.label,
          content: res.transcript,
          storageKey: res.storageKey || "",
        },
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleImageUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const res = await extractImageSource(file);
      setSources((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          sourceType: "image",
          label: res.label,
          content: `${res.summary}\n${res.extractedText}`.trim(),
        },
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleEmailFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const res = await parseEmailSource({ file });
      setSources((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          sourceType: "email",
          label: res.label,
          content: res.cleanedText,
        },
      ]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleParseEmailPaste() {
    if (!emailInput.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await parseEmailSource({ rawEmail: emailInput });
      setSources((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          sourceType: "email",
          label: res.label,
          content: res.cleanedText,
        },
      ]);
      setEmailInput("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleFetchUrl() {
    if (!urlInput.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetchWebsiteSource(urlInput);
      setSources((prev) => [
        ...prev,
        {
          id: `${Date.now()}-${Math.random()}`,
          sourceType: "website",
          label: res.label,
          content: res.extractedText,
        },
      ]);
      setUrlInput("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveSource(src) {
    setError("");
    if (src.storageKey) {
      try {
        await deleteAudioSource(src.storageKey);
      } catch (err) {
        setError(err.message);
        return;
      }
    }
    setSources((prev) => prev.filter((item) => item.id !== src.id));
  }

  async function handleBundleToRequirements() {
    if (sources.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const data = await bundleMultiSourcesApi(
        sources.map((s) => ({ sourceType: s.sourceType, label: s.label, content: s.content }))
      );
      onAppendBundledText?.(data.bundledText);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="context-panel">
      <div className="project-card-top">
        <div>
          <strong>Sources: Audio, Whiteboard Images, Emails &amp; Websites</strong>
          <p className="small-note">
            Extract and review additional client inputs before bundling into requirements.
          </p>
        </div>
        <button
          type="button"
          className="button button-sm"
          onClick={() => setOpen((v) => !v)}
          disabled={disabled}
        >
          {open ? "Hide multi-source" : "+ Add other sources"}
        </button>
      </div>

      {open && (
        <div className="wizard-section">
          <div className="subtab-bar" role="tablist" aria-label="Multi-source types">
            {[
              { id: "audio", label: "Audio Recording" },
              { id: "image", label: "Image / Wireframe" },
              { id: "email", label: "Email / .eml" },
              { id: "url", label: "Website URL" },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={sourceType === t.id}
                className={`tab-button ${sourceType === t.id ? "active" : ""}`}
                onClick={() => setSourceType(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          {sourceType === "audio" && (
            <div className="upload-row">
              <div>
                <label htmlFor="ms-audio-file">Meeting recording (MP3, WAV, M4A, WebM, OGG)</label>
                <p className="field-hint">Max 10 MB (~15 min). Stored safely; delete anytime below.</p>
              </div>
              <label className="file-button" htmlFor="ms-audio-file">
                Transcribe audio
                <input
                  id="ms-audio-file"
                  type="file"
                  accept="audio/*"
                  disabled={busy || disabled}
                  onChange={handleAudioUpload}
                />
              </label>
            </div>
          )}

          {sourceType === "image" && (
            <div className="upload-row">
              <div>
                <label htmlFor="ms-image-file">Whiteboard photo, wireframe, or screenshot</label>
                <p className="field-hint">PNG, JPEG, or WebP · max 5 MB</p>
              </div>
              <label className="file-button" htmlFor="ms-image-file">
                Extract from image
                <input
                  id="ms-image-file"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy || disabled}
                  onChange={handleImageUpload}
                />
              </label>
            </div>
          )}

          {sourceType === "email" && (
            <div className="story-stack">
              <div className="upload-row">
                <div>
                  <label htmlFor="ms-email-file">Upload .eml file or paste thread below</label>
                  <p className="field-hint">Automatically strips quoted replies (&gt;) and signatures.</p>
                </div>
                <label className="file-button" htmlFor="ms-email-file">
                  Upload .eml
                  <input
                    id="ms-email-file"
                    type="file"
                    accept=".eml,.txt"
                    disabled={busy || disabled}
                    onChange={handleEmailFile}
                  />
                </label>
              </div>
              <textarea
                rows={4}
                aria-label="Paste raw email thread"
                placeholder="Paste raw email thread or headers..."
                value={emailInput}
                disabled={busy || disabled}
                onChange={(e) => setEmailInput(e.target.value)}
              />
              <div>
                <button
                  type="button"
                  className="button button-sm"
                  disabled={busy || disabled || !emailInput.trim()}
                  onClick={handleParseEmailPaste}
                >
                  {busy ? "Parsing..." : "Parse & clean email thread"}
                </button>
              </div>
            </div>
          )}

          {sourceType === "url" && (
            <div className="assistant-form">
              <input
                type="url"
                aria-label="Existing website URL"
                placeholder="https://example.com/features"
                value={urlInput}
                disabled={busy || disabled}
                onChange={(e) => setUrlInput(e.target.value)}
              />
              <button
                type="button"
                className="button button-sm"
                disabled={busy || disabled || !urlInput.trim()}
                onClick={handleFetchUrl}
              >
                {busy ? "Fetching..." : "Fetch page summary"}
              </button>
            </div>
          )}

          {sources.length > 0 && (
            <div className="story-stack">
              <strong>Reviewed source extracts ({sources.length})</strong>
              {sources.map((src, idx) => (
                <div key={src.id} className="story-card">
                  <div className="project-card-top">
                    <span className="tag-chip">{src.label}</span>
                    <button
                      type="button"
                      className="button button-sm danger"
                      onClick={() => handleRemoveSource(src)}
                    >
                      {src.storageKey ? "Delete audio & remove" : "Remove"}
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    aria-label={`Review extracted text for ${src.label}`}
                    value={src.content}
                    onChange={(e) => {
                      const next = [...sources];
                      next[idx] = { ...next[idx], content: e.target.value };
                      setSources(next);
                    }}
                  />
                </div>
              ))}
              <div>
                <button
                  type="button"
                  className="primary button-sm"
                  disabled={busy || disabled}
                  onClick={handleBundleToRequirements}
                >
                  Bundle reviewed sources into requirements
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
