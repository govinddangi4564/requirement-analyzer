import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { AnalysisError, MAX_ATTEMPTS } from "./llm.js";
import { httpError } from "../utils/httpError.js";

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB (~10-15 min compressed audio)
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/webm",
  "audio/ogg",
]);

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
]);

const TranscriptSchema = z.object({
  segments: z
    .array(
      z.object({
        timestamp: z.string().trim().default("00:00"),
        speaker: z.string().trim().default("Speaker"),
        text: z.string().trim().min(1),
      })
    )
    .min(1),
});

const VisionExtractSchema = z.object({
  imageType: z.string().trim().default("wireframe"),
  summary: z.string().trim().min(1),
  extractedText: z.string().trim().min(1),
});

export async function geminiMultimodalGenerate({ systemPrompt, userPrompt, buffer, mimeType, onUsage }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new AnalysisError("GEMINI_API_KEY is not set. Add it to your environment and try again.", 500);
  }
  const ai = new GoogleGenAI({ apiKey });
  const response = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    contents: [
      { text: userPrompt },
      { inlineData: { data: buffer.toString("base64"), mimeType } },
    ],
    config: {
      systemInstruction: systemPrompt,
      temperature: 0,
      responseMimeType: "application/json",
    },
  });

  if (response.usageMetadata && typeof onUsage === "function") {
    onUsage({
      promptTokens: Number(response.usageMetadata.promptTokenCount || 0),
      outputTokens: Number(response.usageMetadata.candidatesTokenCount || 0),
      totalTokens: Number(response.usageMetadata.totalTokenCount || 0),
    });
  }
  return response.text ?? "";
}

export async function transcribeAudioBuffer({
  filename,
  mimeType,
  buffer,
  generateMedia = geminiMultimodalGenerate,
} = {}) {
  if (!ALLOWED_AUDIO_MIME_TYPES.has(String(mimeType || "").toLowerCase())) {
    throw httpError(
      400,
      "Unsupported audio type. Allowed: MP3, WAV, M4A, WebM, OGG (max 10 MB)."
    );
  }
  if (!buffer || buffer.length === 0) {
    throw httpError(400, "Audio file is empty.");
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw httpError(413, "Audio recording exceeds the 10 MB limit.");
  }

  const systemPrompt = `Transcribe the attached meeting audio accurately with timestamps.
Return ONLY valid JSON:
{ "segments": [{ "timestamp": "MM:SS", "speaker": "Client|PM|Speaker", "text": "verbatim spoken content" }] }
Preserve English, Hindi, or Hinglish meaning cleanly. Do not invent dialogue not in the audio.`;

  let lastErr = "unknown";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const raw = await generateMedia({
      systemPrompt,
      userPrompt: `Audio filename: <<<${filename || "meeting-audio"}>>>. Transcribe completely.`,
      buffer,
      mimeType,
    });
    try {
      const parsed = JSON.parse(raw);
      const check = TranscriptSchema.safeParse(parsed);
      if (check.success) {
        const transcript = check.data.segments
          .map((s) => `[${s.timestamp}] ${s.speaker}: ${s.text}`)
          .join("\n");
        return { segments: check.data.segments, transcript };
      }
      lastErr = check.error.issues[0]?.message || "Schema mismatch";
    } catch {
      lastErr = "Invalid JSON response";
    }
  }
  throw new AnalysisError(`Audio transcription failed: ${lastErr}`, 502);
}

export async function extractImageRequirements({
  filename,
  mimeType,
  buffer,
  generateMedia = geminiMultimodalGenerate,
} = {}) {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(String(mimeType || "").toLowerCase())) {
    throw httpError(400, "Unsupported image type. Allowed: PNG, JPEG, WebP (max 5 MB).");
  }
  if (!buffer || buffer.length === 0) {
    throw httpError(400, "Image file is empty.");
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw httpError(413, "Image file exceeds the 5 MB limit.");
  }

  const systemPrompt = `Extract all visible text, UI elements, user flows, and whiteboard notes from the image.
Return ONLY valid JSON:
{
  "imageType": "wireframe|whiteboard|screenshot|diagram",
  "summary": "short overview of visible UI/notes",
  "extractedText": "verbatim transcribed labels, headings, workflows, and buttons"
}
Do not hallucinate items not visible in the image.`;

  let lastErr = "unknown";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const raw = await generateMedia({
      systemPrompt,
      userPrompt: `Image filename: <<<${filename || "upload.png"}>>>. Extract visible structure cleanly.`,
      buffer,
      mimeType,
    });
    try {
      const parsed = JSON.parse(raw);
      const check = VisionExtractSchema.safeParse(parsed);
      if (check.success) {
        return check.data;
      }
      lastErr = check.error.issues[0]?.message || "Schema mismatch";
    } catch {
      lastErr = "Invalid JSON response";
    }
  }
  throw new AnalysisError(`Image extraction failed: ${lastErr}`, 502);
}

/**
 * Parses a pasted email thread or RFC-2822 `.eml` file, stripping quoted replies and signatures.
 */
export function parseEmailThread(rawInput = "") {
  const raw = String(rawInput || "").replace(/\r\n/g, "\n");
  if (!raw.trim()) {
    throw httpError(400, "Email content cannot be empty.");
  }

  let subject = "";
  let from = "";
  let body = raw;

  // Detect RFC headers if pasted as .eml
  const headerSplit = raw.indexOf("\n\n");
  if (headerSplit > 0 && /^(from:|to:|subject:|date:|mime-version:)/im.test(raw.slice(0, headerSplit))) {
    const headerBlock = raw.slice(0, headerSplit);
    const subjMatch = headerBlock.match(/^Subject:\s*(.+)$/im);
    const fromMatch = headerBlock.match(/^From:\s*(.+)$/im);
    subject = subjMatch ? subjMatch[1].trim() : "";
    from = fromMatch ? fromMatch[1].trim() : "";
    body = raw.slice(headerSplit + 2);
  }

  // Handle simple multipart MIME boundaries by extracting text/plain part
  if (/Content-Type:\s*text\/plain/i.test(body)) {
    const plainMatch = body.match(
      /Content-Type:\s*text\/plain[^\n]*\n(?:[^\n]+\n)*?\n([\s\S]*?)(?:\n--[A-Za-z0-9._-]+|$)/i
    );
    if (plainMatch?.[1]) {
      body = plainMatch[1];
    }
  }

  const lines = body.split("\n");
  const kept = [];
  let strippedLinesCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    // Stop at standard signature delimiters or quoted-reply headers
    if (
      /^--\s*$/.test(line) ||
      /^Sent from my (iPhone|iPad|Android)/i.test(trimmed) ||
      /^On .+ wrote:\s*$/i.test(trimmed) ||
      /^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed) ||
      /^From:\s.+@/i.test(trimmed)
    ) {
      strippedLinesCount += 1;
      break;
    }
    if (trimmed.startsWith(">")) {
      strippedLinesCount += 1;
      continue;
    }
    kept.push(line);
  }

  // Strip trailing sign-off lines if right at end
  let cleanedText = kept.join("\n").trim();
  cleanedText = cleanedText.replace(
    /\n+(?:Best regards|Warm regards|Thanks & regards|Sincerely|Cheers),?[\s\S]{0,120}$/i,
    ""
  ).trim();

  if (!cleanedText) {
    throw httpError(400, "No non-quoted requirement body remained after stripping email quotes.");
  }

  return {
    subject: subject || "Email Thread",
    from,
    cleanedText,
    strippedLinesCount,
  };
}

/**
 * Bundles multiple reviewed sources into a labelled source string so quote grounding
 * works automatically and preserves which source each quote originated from.
 */
export function bundleMultiSources(sources = []) {
  const valid = (Array.isArray(sources) ? sources : []).filter(
    (s) => s && typeof s.content === "string" && s.content.trim().length > 0
  );
  return valid
    .map((s) => {
      const label = String(s.label || s.sourceType || "Input").trim();
      return `[SOURCE: ${label}]\n${s.content.trim()}\n[/SOURCE]`;
    })
    .join("\n\n");
}
