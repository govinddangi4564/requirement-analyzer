const BASE = "/api";

let refreshInFlight = null;
let onUnauthorized = null;

export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

async function performRefresh() {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${BASE}/auth/refresh`, {
      method: "POST",
      credentials: "include",
    })
      .then((res) => {
        if (!res.ok) throw new Error("Session expired");
        return res.json();
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

export async function apiRequest(path, options = {}, { skipRefresh = false } = {}) {
  const fetchOptions = {
    ...options,
    credentials: "include",
  };

  let response = await fetch(`${BASE}${path}`, fetchOptions);

  const isAuthEndpoint =
    path === "/auth/login" || path === "/auth/register" || path === "/auth/refresh";

  if (response.status === 401 && !skipRefresh && !isAuthEndpoint) {
    try {
      await performRefresh();
      response = await fetch(`${BASE}${path}`, fetchOptions);
    } catch {
      onUnauthorized?.();
      throw new Error("Your session has expired. Please sign in again.");
    }
  }

  if (response.status === 204) return null;

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

async function streamApiRequest(path, options = {}, onProgress = null) {
  const headers = {
    ...(options.headers || {}),
    Accept: "text/event-stream, application/json",
  };
  let response = await fetch(`${BASE}${path}`, {
    ...options,
    headers,
    credentials: "include",
  });

  if (response.status === 401) {
    try {
      await performRefresh();
      response = await fetch(`${BASE}${path}`, {
        ...options,
        headers,
        credentials: "include",
      });
    } catch {
      onUnauthorized?.();
      throw new Error("Your session has expired. Please sign in again.");
    }
  }

  const contentType = response.headers.get("content-type") || "";
  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error || `Request failed (${response.status})`);
  }

  if (!contentType.includes("text/event-stream") || !response.body) {
    return response.json();
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalResult = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");

      let eventName = "message";
      let dataLine = "";
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
      }
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine);
      if (eventName === "progress") {
        onProgress?.(parsed);
      } else if (eventName === "error") {
        throw new Error(parsed.error || "Analysis failed.");
      } else if (eventName === "complete") {
        finalResult = parsed;
      }
    }
  }

  if (!finalResult) {
    throw new Error("Analysis stream ended before completing.");
  }
  return finalResult;
}

export function registerAccount(payload) {
  return apiRequest("/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function loginAccount(payload) {
  return apiRequest("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function logoutAccount() {
  return apiRequest("/auth/logout", { method: "POST" }, { skipRefresh: true });
}

export function getMe() {
  return apiRequest("/auth/me", {}, { skipRefresh: false });
}

export function getUsageQuota() {
  return apiRequest("/auth/usage");
}

export function scanPii(text) {
  return apiRequest("/pii/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
}

export function createAnalysis({ text, file }) {
  if (file) {
    const body = new FormData();
    body.append("file", file);
    return apiRequest("/analyses", { method: "POST", body });
  }
  return apiRequest("/analyses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
}

export function listAnalyses() {
  return apiRequest("/analyses");
}

export function getAnalysis(id) {
  return apiRequest(`/analyses/${encodeURIComponent(id)}`);
}

export function deleteAnalysis(id) {
  return apiRequest(`/analyses/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function markdownUrl(id) {
  return `${BASE}/analyses/${encodeURIComponent(id)}/export.md`;
}

export function listProjects({ q = "", status = "all" } = {}) {
  const params = new URLSearchParams();
  if (q.trim()) params.set("q", q.trim());
  if (status && status !== "all") params.set("status", status);
  const qs = params.toString();
  return apiRequest(`/projects${qs ? `?${qs}` : ""}`);
}

export function createProject(payload) {
  return apiRequest("/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function getProject(id) {
  return apiRequest(`/projects/${encodeURIComponent(id)}`);
}

export function updateProject(id, payload) {
  return apiRequest(`/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function archiveProject(id) {
  return apiRequest(`/projects/${encodeURIComponent(id)}/archive`, {
    method: "POST",
  });
}

export function deleteProject(id) {
  return apiRequest(`/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function listProjectVersions(id) {
  return apiRequest(`/projects/${encodeURIComponent(id)}/versions`);
}

export function getProjectVersion(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`
  );
}

export function diffProjectVersions(projectId, fromId, toId) {
  const params = new URLSearchParams({ from: fromId, to: toId });
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/diff?${params.toString()}`);
}

export function getProjectActivity(id) {
  return apiRequest(`/projects/${encodeURIComponent(id)}/activity`);
}

export function createProjectWithAnalysis({
  name,
  clientName,
  clientEmail,
  budget,
  targetDeadline,
  text,
  files = [],
  redactPii = false,
  templateId = "",
  language = "",
  onProgress = null,
}) {
  if (files && files.length > 0) {
    const body = new FormData();
    body.append(
      "payload",
      JSON.stringify({
        name,
        clientName,
        clientEmail,
        budget,
        targetDeadline: targetDeadline || null,
        redactPii,
        ...(templateId ? { templateId } : {}),
        ...(language ? { language } : {}),
        initialAnalysis: { text },
      })
    );
    for (const f of files) {
      body.append("files", f);
    }
    return streamApiRequest("/projects", { method: "POST", body }, onProgress);
  }

  return streamApiRequest(
    "/projects",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        clientName,
        clientEmail,
        budget,
        targetDeadline: targetDeadline || null,
        redactPii,
        ...(templateId ? { templateId } : {}),
        ...(language ? { language } : {}),
        initialAnalysis: { text },
      }),
    },
    onProgress
  );
}

export function runChangeRequestAnalysis(
  projectId,
  {
    text,
    changeSummary,
    files = [],
    redactPii = false,
    templateId = "",
    language = "",
    onProgress = null,
  }
) {
  if (files && files.length > 0) {
    const body = new FormData();
    if (text) body.append("text", text);
    if (changeSummary) body.append("changeSummary", changeSummary);
    if (redactPii) body.append("redactPii", "true");
    if (templateId) body.append("templateId", templateId);
    if (language) body.append("language", language);
    for (const f of files) {
      body.append("files", f);
    }
    return streamApiRequest(
      `/projects/${encodeURIComponent(projectId)}/analyses`,
      { method: "POST", body },
      onProgress
    );
  }

  return streamApiRequest(
    `/projects/${encodeURIComponent(projectId)}/analyses`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        changeSummary,
        redactPii,
        ...(templateId ? { templateId } : {}),
        ...(language ? { language } : {}),
      }),
    },
    onProgress
  );
}

export function updateSuggestionDecision(projectId, versionId, suggestionId, decision) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/suggestions/${encodeURIComponent(suggestionId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision }),
    }
  );
}

export function updateClarification(projectId, versionId, clarificationId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/clarifications/${encodeURIComponent(clarificationId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function reanalyseProject(projectId, payload = {}, onProgress = null) {
  return streamApiRequest(
    `/projects/${encodeURIComponent(projectId)}/reanalyse`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    onProgress
  );
}

export function listProjectAssets(projectId) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assets`);
}

export function uploadProjectAssetFile(projectId, { file, type = "other", requestKey = "" }) {
  const body = new FormData();
  body.append("file", file);
  body.append("type", type);
  if (requestKey) body.append("requestKey", requestKey);
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assets`, {
    method: "POST",
    body,
  });
}

export function addProjectAssetLink(projectId, { name, url, type = "figma_link", requestKey = "" }) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assets`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "link", name, url, type, requestKey }),
  });
}

export function updateAssetRequestStatus(projectId, requestId, status) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/assets/requests/${encodeURIComponent(requestId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    }
  );
}

export function getAssetDownloadUrl(projectId, assetId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/download`
  );
}

export function deleteProjectAsset(projectId, assetId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`,
    { method: "DELETE" }
  );
}

export function editProjectVersion(projectId, versionId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function versionExportUrl(projectId, versionId, ext, scope = "") {
  const qs = scope ? `?scope=${encodeURIComponent(scope)}` : "";
  return `${BASE}/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/export.${ext}${qs}`;
}

export function getIntegrationsStatus() {
  return apiRequest("/integrations/status");
}

export function pushVersionToIntegration(projectId, versionId, provider) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/integrations/${encodeURIComponent(provider)}`,
    { method: "POST" }
  );
}

export function listShareLinks(projectId) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/share`);
}

export function createShareLink(projectId, payload) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/share`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function revokeShareLink(projectId, shareId) {
  const suffix = shareId ? `/${encodeURIComponent(shareId)}` : "";
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/share${suffix}`, {
    method: "DELETE",
  });
}

export async function fetchSharedBrief(token, password = "") {
  const path = password
    ? `${BASE}/share/${encodeURIComponent(token)}/access`
    : `${BASE}/share/${encodeURIComponent(token)}`;
  const res = await fetch(path, {
    method: password ? "POST" : "GET",
    headers: password ? { "Content-Type": "application/json" } : undefined,
    body: password ? JSON.stringify({ password }) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.passwordRequired = Boolean(data.passwordRequired);
    throw err;
  }
  return data;
}

export async function answerSharedClarification(
  token,
  clarificationId,
  { answer, responderName, password = "" }
) {
  const headers = { "Content-Type": "application/json" };
  if (password) headers["x-share-password"] = password;
  const res = await fetch(
    `${BASE}/share/${encodeURIComponent(token)}/clarifications/${encodeURIComponent(clarificationId)}`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ answer, responderName }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export function addVersionComment(projectId, versionId, { section, body }) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/comments`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ section, body }),
    }
  );
}

export function deleteVersionComment(projectId, versionId, commentId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/comments/${encodeURIComponent(commentId)}`,
    { method: "DELETE" }
  );
}

// --- Round 2 Helpers ---

export function getFeatureFlags() {
  return apiRequest("/features", {}, { skipRefresh: true });
}

export function getVersionBacklog(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/backlog`
  );
}

export function generateVersionBacklog(projectId, versionId, payload = {}) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/backlog/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function updateBacklogStory(projectId, versionId, storyId, updates) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/backlog/stories/${encodeURIComponent(storyId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(updates),
    }
  );
}

export function reorderBacklogStories(projectId, versionId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/backlog/reorder`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function backlogExportUrl(projectId, versionId, ext = "csv", format = "jira") {
  const qs = ext === "csv" ? `?format=${encodeURIComponent(format)}` : "";
  return `${BASE}/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/backlog/export.${ext}${qs}`;
}

// --- Round 2 Phase R2: Rate Cards & Pricing ---

export function listRateCards() {
  return apiRequest("/rate-cards");
}

export function createRateCard(payload) {
  return apiRequest("/rate-cards", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function updateRateCard(rateId, payload) {
  return apiRequest(`/rate-cards/${encodeURIComponent(rateId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function deleteRateCard(rateId) {
  return apiRequest(`/rate-cards/${encodeURIComponent(rateId)}`, {
    method: "DELETE",
  });
}

export function getVersionPricing(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/pricing`
  );
}

export function calculateVersionPricing(projectId, versionId, payload = {}) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/pricing/calculate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function updateVersionPricing(projectId, versionId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/pricing`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

// --- Round 2 Phase R3: Documents & Workspace Branding ---

export function getWorkspaceBranding() {
  return apiRequest("/workspace/branding");
}

export function updateWorkspaceBranding(payload) {
  return apiRequest("/workspace/branding", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function uploadWorkspaceLogo(file) {
  const formData = new FormData();
  formData.append("logo", file);
  return apiRequest("/workspace/branding/logo", {
    method: "POST",
    body: formData,
  });
}

export function listProjectDocuments(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/documents`
  );
}

export function generateProjectDocumentApi(projectId, versionId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/documents/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function saveDocumentRevision(projectId, versionId, docId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(docId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function documentExportUrl(projectId, versionId, docId, ext = "pdf") {
  return `${BASE}/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(docId)}/export.${ext}`;
}

// --- Round 2 Phase R4: Design & Mermaid Diagrams ---

export function getVersionDesign(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/design`
  );
}

export function generateVersionDesign(projectId, versionId, payload = {}) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/design/generate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function updateVersionDesign(projectId, versionId, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/design`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

// --- Round 2 Phase R5: Requirement Quality Engine ---

export function getVersionQuality(projectId, versionId) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/quality`
  );
}

export function analyzeVersionQuality(projectId, versionId, payload = {}) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/quality/analyze`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

export function updateQualityFindingDecision(projectId, versionId, findingKey, payload) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/quality/findings/${encodeURIComponent(findingKey)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
}

// --- Round 2 Phase R6: Ask the Brief Assistant ---

export function getAssistantThread(projectId) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assistant`);
}

export function askBriefQuestion(projectId, { versionId, question, language = "English" }) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assistant/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ versionId, question, language }),
  });
}

export function addAssistantClarification(projectId, payload) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assistant/add-clarification`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function clearAssistantThread(projectId) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/assistant`, {
    method: "DELETE",
  });
}

// --- Round 2 Phase R7: Multi-Source Intake ---

export function transcribeAudioSource(file) {
  const formData = new FormData();
  formData.append("audio", file);
  return apiRequest("/intake/sources/audio", {
    method: "POST",
    body: formData,
  });
}

export function deleteAudioSource(storageKey) {
  return apiRequest("/intake/sources/audio", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ storageKey }),
  });
}

export function extractImageSource(file) {
  const formData = new FormData();
  formData.append("image", file);
  return apiRequest("/intake/sources/image", {
    method: "POST",
    body: formData,
  });
}

export function parseEmailSource({ file, rawEmail }) {
  if (file) {
    const formData = new FormData();
    formData.append("file", file);
    return apiRequest("/intake/sources/email", {
      method: "POST",
      body: formData,
    });
  }
  return apiRequest("/intake/sources/email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rawEmail }),
  });
}

export function fetchWebsiteSource(url) {
  return apiRequest("/intake/sources/url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
}

export function bundleMultiSourcesApi(sources) {
  return apiRequest("/intake/sources/bundle", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sources }),
  });
}

// --- Round 2 Phase R8: Client Approvals & Change Control ---

export function getProjectApprovals(projectId) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/approvals`);
}

export function submitVersionForReview(projectId, versionId, notes = "") {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/submit-review`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notes }),
    }
  );
}

export function createProjectChangeRequest(projectId, payload) {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/change-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function decideChangeRequest(projectId, crId, status) {
  return apiRequest(
    `/projects/${encodeURIComponent(projectId)}/change-requests/${encodeURIComponent(crId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    }
  );
}

export async function submitSharedApproval(
  token,
  { reviewerName, reviewerEmail, decision, notes = "", password = "" }
) {
  const headers = { "Content-Type": "application/json" };
  if (password) headers["x-share-password"] = password;
  const res = await fetch(`${BASE}/share/${encodeURIComponent(token)}/approve`, {
    method: "POST",
    headers,
    body: JSON.stringify({ reviewerName, reviewerEmail, decision, notes }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

// --- Round 2 Phase R9: Notifications, API Keys & Webhooks ---

export function getNotifications() {
  return apiRequest("/notifications");
}

export function markNotificationRead(notifId) {
  return apiRequest(`/notifications/${encodeURIComponent(notifId)}/read`, {
    method: "PATCH",
  });
}

export function markAllNotificationsRead() {
  return apiRequest("/notifications/read-all", { method: "POST" });
}

export function updateNotificationPreferences(prefs) {
  return apiRequest("/notifications/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(prefs),
  });
}

export function listApiKeys() {
  return apiRequest("/api-keys");
}

export function createApiKey(payload) {
  return apiRequest("/api-keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function revokeApiKey(keyId) {
  return apiRequest(`/api-keys/${encodeURIComponent(keyId)}`, {
    method: "DELETE",
  });
}

export function listWebhooks() {
  return apiRequest("/webhooks");
}

export function createWebhook(payload) {
  return apiRequest("/webhooks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function testWebhook(webhookId) {
  return apiRequest(`/webhooks/${encodeURIComponent(webhookId)}/test`, {
    method: "POST",
  });
}

export function deleteWebhook(webhookId) {
  return apiRequest(`/webhooks/${encodeURIComponent(webhookId)}`, {
    method: "DELETE",
  });
}

// --- Round 2 Phase R10: Analysis Templates & Workspace Customization ---

export function listTemplates() {
  return apiRequest("/templates");
}

export function createTemplate(payload) {
  return apiRequest("/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function importTemplateJson(payload) {
  return apiRequest("/templates/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export function templateExportUrl(templateId) {
  return `/api/templates/${encodeURIComponent(templateId)}/export`;
}

export function deleteTemplate(templateId) {
  return apiRequest(`/templates/${encodeURIComponent(templateId)}`, {
    method: "DELETE",
  });
}

export function updateWorkspaceCustomization(payload) {
  return apiRequest("/templates/customization", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}








