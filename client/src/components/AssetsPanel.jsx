import { useState } from "react";
import {
  addProjectAssetLink,
  deleteProjectAsset,
  getAssetDownloadUrl,
  updateAssetRequestStatus,
  uploadProjectAssetFile,
} from "../api.js";

const ASSET_TYPE_OPTIONS = [
  "design",
  "logo",
  "brand_guide",
  "wireframe",
  "figma_link",
  "photo",
  "video",
  "document",
  "existing_site",
  "other",
];

export default function AssetsPanel({
  projectId,
  assetRequests = [],
  assets = [],
  canEdit = false,
  onRefresh,
}) {
  const [uploadType, setUploadType] = useState("design");
  const [linkName, setLinkName] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkType, setLinkType] = useState("figma_link");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleFileUpload(file, type = uploadType, requestKey = "") {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      await uploadProjectAssetFile(projectId, { file, type, requestKey });
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAddLink(event, requestKey = "", presetType = linkType) {
    event.preventDefault();
    if (!linkName.trim() || !linkUrl.trim()) return;
    setError("");
    setBusy(true);
    try {
      await addProjectAssetLink(projectId, {
        name: linkName.trim(),
        url: linkUrl.trim(),
        type: presetType,
        requestKey,
      });
      setLinkName("");
      setLinkUrl("");
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusToggle(reqId, status) {
    setError("");
    setBusy(true);
    try {
      await updateAssetRequestStatus(projectId, reqId, status);
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDownload(asset) {
    setError("");
    try {
      const res = await getAssetDownloadUrl(projectId, asset.id);
      if (asset.kind === "link") {
        window.open(res.url, "_blank", "noopener,noreferrer");
      } else {
        const a = document.createElement("a");
        a.href = res.url;
        a.download = res.filename || asset.originalName;
        a.rel = "noopener noreferrer";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDelete(assetId) {
    if (!window.confirm("Remove this asset?")) return;
    setError("");
    setBusy(true);
    try {
      await deleteProjectAsset(projectId, assetId);
      await onRefresh?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="assets-panel">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <div className="card">
        <h2>Requested client assets checklist ({assetRequests.length})</h2>
        {assetRequests.length === 0 ? (
          <p className="muted">No specific asset requests flagged in the current brief.</p>
        ) : (
          <div className="suggestion-list">
            {assetRequests.map((reqItem, idx) => {
              const reqKey = reqItem.id || String(idx);
              return (
                <div key={reqKey} className="suggestion-card">
                  <div className="suggestion-top">
                    <div>
                      <strong>{reqItem.type.replace(/_/g, " ")}</strong>
                      <p className="small-note">{reqItem.reason}</p>
                    </div>
                    <div className="badge-group">
                      <span className={`risk-pill necessity-${reqItem.necessity}`}>
                        {(reqItem.necessity || "required").replace(/_/g, " ")}
                      </span>
                      <span className={`status-pill status-${reqItem.status || "requested"}`}>
                        {(reqItem.status || "requested").replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                  {canEdit && (
                    <div className="actions">
                      <label className="file-button button-sm" htmlFor={`req-file-${reqKey}`}>
                        + Upload file
                        <input
                          id={`req-file-${reqKey}`}
                          type="file"
                          accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.pdf,.docx,.txt,.fig"
                          disabled={busy}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleFileUpload(f, reqItem.type, reqKey);
                            e.target.value = "";
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="button button-sm"
                        disabled={busy}
                        onClick={() => handleStatusToggle(reqKey, "received")}
                      >
                        Mark received
                      </button>
                      <button
                        type="button"
                        className="button button-sm"
                        disabled={busy}
                        onClick={() => handleStatusToggle(reqKey, "not_applicable")}
                      >
                        Mark N/A
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {canEdit && (
        <div className="card">
          <h2>Upload file or add Figma / reference link</h2>
          <div className="asset-upload-grid">
            <div className="form-field">
              <label htmlFor="asset-file-type">Asset category</label>
              <select
                id="asset-file-type"
                value={uploadType}
                onChange={(e) => setUploadType(e.target.value)}
                disabled={busy}
              >
                {ASSET_TYPE_OPTIONS.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="general-asset-file">Upload file (PNG/JPG/WebP/MP4/WebM/PDF/DOCX/TXT/FIG · max 4 MB)</label>
              <input
                id="general-asset-file"
                type="file"
                accept=".png,.jpg,.jpeg,.webp,.gif,.mp4,.webm,.pdf,.docx,.txt,.fig"
                disabled={busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f, uploadType);
                  e.target.value = "";
                }}
              />
            </div>
          </div>

          <form onSubmit={(e) => handleAddLink(e)} className="auth-form">
            <div className="form-grid-3">
              <div className="form-field">
                <label htmlFor="link-type">Link type</label>
                <select
                  id="link-type"
                  value={linkType}
                  onChange={(e) => setLinkType(e.target.value)}
                  disabled={busy}
                >
                  <option value="figma_link">Figma link</option>
                  <option value="existing_site">Existing site</option>
                  <option value="brand_guide">Brand guide URL</option>
                  <option value="other">Other reference link</option>
                </select>
              </div>
              <div className="form-field">
                <label htmlFor="link-name">Label</label>
                <input
                  id="link-name"
                  type="text"
                  required
                  value={linkName}
                  onChange={(e) => setLinkName(e.target.value)}
                  disabled={busy}
                  placeholder="Checkout Wireframes v2"
                />
              </div>
              <div className="form-field">
                <label htmlFor="link-url">URL (https://...)</label>
                <input
                  id="link-url"
                  type="url"
                  required
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  disabled={busy}
                  placeholder="https://www.figma.com/file/..."
                />
              </div>
            </div>
            <div className="actions">
              <button type="submit" className="primary button-sm" disabled={busy}>
                Add URL link
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="card">
        <h2>Uploaded files &amp; links ({assets.length})</h2>
        {assets.length === 0 ? (
          <p className="muted">No assets uploaded or linked yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Format</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset) => (
                <tr key={asset.id}>
                  <td>{asset.originalName}</td>
                  <td>{asset.type.replace(/_/g, " ")}</td>
                  <td>{asset.kind === "link" ? "URL" : asset.mimeType || "File"}</td>
                  <td>
                    <span className={`status-pill status-${asset.status}`}>{asset.status}</span>
                  </td>
                  <td>
                    <div className="actions">
                      <button
                        type="button"
                        className="button button-sm"
                        onClick={() => handleDownload(asset)}
                      >
                        {asset.kind === "link" ? "Open" : "Download"}
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          className="danger button-sm"
                          disabled={busy}
                          onClick={() => handleDelete(asset.id)}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
