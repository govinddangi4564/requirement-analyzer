import path from "node:path";
import { httpError } from "../utils/httpError.js";

export const MAX_ASSET_FILE_BYTES = Number(process.env.ASSET_MAX_BYTES) || 4 * 1024 * 1024;

// SVG is intentionally excluded because it can embed executable script payloads.
export const ALLOWED_ASSET_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

export const ALLOWED_ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".mp4",
  ".webm",
  ".pdf",
  ".docx",
  ".txt",
  ".fig",
]);

const EXTENSION_MIME_COMPAT = {
  ".png": ["image/png"],
  ".jpg": ["image/jpeg"],
  ".jpeg": ["image/jpeg"],
  ".webp": ["image/webp"],
  ".gif": ["image/gif"],
  ".mp4": ["video/mp4"],
  ".webm": ["video/webm"],
  ".pdf": ["application/pdf"],
  ".docx": [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/zip",
  ],
  ".txt": ["text/plain"],
  ".fig": ["application/octet-stream", "application/zip", "application/x-figma"],
};

export function sanitizeFilename(filename) {
  const base = path.basename(String(filename || "upload")).replace(/\0/g, "");
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._]+/, "")
    .slice(0, 120);
  return cleaned || "asset";
}

function hasExecutableSignature(buffer) {
  if (!buffer || buffer.length < 4) return false;
  // MZ (Windows PE/EXE), ELF, Mach-O, or shebang scripts
  if (buffer[0] === 0x4d && buffer[1] === 0x5a) return true;
  if (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) {
    return true;
  }
  const head = buffer.subarray(0, 64).toString("utf8").trimStart().toLowerCase();
  if (head.startsWith("<script") || head.startsWith("<svg") || head.startsWith("<!doctype html")) {
    return true;
  }
  return false;
}

export function validateAssetFile(file) {
  if (!file || !file.buffer) {
    throw httpError(400, "No asset file uploaded.");
  }
  if (file.buffer.length === 0) {
    throw httpError(400, "Uploaded file is empty.");
  }
  if (file.buffer.length > MAX_ASSET_FILE_BYTES) {
    throw httpError(
      413,
      `Asset exceeds the ${Math.round(MAX_ASSET_FILE_BYTES / (1024 * 1024))} MB limit.`
    );
  }

  const sanitized = sanitizeFilename(file.originalname);
  const ext = path.extname(sanitized).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();

  if (!ALLOWED_ASSET_EXTENSIONS.has(ext)) {
    throw httpError(
      400,
      `Unsupported file extension "${ext || "none"}". Allowed: PNG, JPEG, WebP, GIF, MP4, WebM, PDF, DOCX, TXT, FIG.`
    );
  }

  const expectedMimes = EXTENSION_MIME_COMPAT[ext] || [];
  const mimeAllowed =
    ext === ".fig"
      ? expectedMimes.includes(mime) || mime === ""
      : ALLOWED_ASSET_MIME_TYPES.has(mime) && expectedMimes.includes(mime);

  if (!mimeAllowed) {
    throw httpError(400, `MIME type "${mime || "unknown"}" does not match extension "${ext}".`);
  }

  if (hasExecutableSignature(file.buffer)) {
    throw httpError(400, "Rejected file content due to unsafe executable or HTML/SVG signature.");
  }

  return {
    sanitizedName: sanitized,
    extension: ext,
    mimeType: mime || "application/octet-stream",
    sizeBytes: file.buffer.length,
  };
}
