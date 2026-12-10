# Round 2 Pre-Work Audit (`docs/AUDIT.md`)

**Date:** 2026-12-11  
**Baseline Git Commit:** `e960b36` (`main`, before Round 2 changes; Round 2 work branched onto `round-2`)  
**Node / Stack:** Node 22 ESM, Express 4, Mongoose 8, Zod 3, `@google/genai`, React 18.3, Vite 5.4, React Router 6.28, `multer@2.5.0`, `pdfkit`, `docx`, `pdfjs-dist`, `mammoth`

---

## 1. Baseline Verification Results

| Check | Result | Notes |
| --- | --- | --- |
| `npm run lint` | PASS | ESLint clean (`0` errors, `0` warnings) |
| `npm run build` | PASS | `vite build` 57 modules (`client/dist/assets/index-BdxoP98h.css` 26.30 kB, `index-CDQghQwf.js` 272.04 kB) |
| `npm test` | PASS | **81 / 81 passing** across 18 test files (`server/tests/*.test.js`, loopback bound with local `http.createServer`) |

---

## 2. Backend Routes (Verified from Source)

### Public / Utility Routes (`server/src/app.js`)
- `GET /api/health` — Returns `{ ok, requestId, uptimeSeconds, timestamp, db: { status, readyState } }`
- `GET /api/assets/download?token=...` — Signed attachment download with `Content-Security-Policy: sandbox; default-src 'none'` and `X-Content-Type-Options: nosniff`
- `POST /api/pii/scan` *(requires auth)* — Returns PII detection & redaction payload via `scanAndRedactPII`
- `GET /api/integrations/status` *(requires auth)* — Returns `{ jira, trello, notion, linear }` booleans from env config
- `GET /api/audit-logs` *(requires auth + role `admin|manager` + workspace scope)* — Lists latest 200 workspace audit logs

### Auth Routes (`server/src/routes/auth.js`, mounted at `/api/auth`)
- `POST /api/auth/register` — Registers workspace + first `admin` (or invited user), sets `HttpOnly`/`SameSite=Lax` JWT cookies (`15m` access + `7d` refresh)
- `POST /api/auth/login` — Email/password login + login throttling + audit log
- `POST /api/auth/refresh` — Refresh token rotation + reuse detection/revocation
- `POST /api/auth/logout` — Revokes refresh token, clears cookies (`204`)
- `GET /api/auth/me` *(requires auth)* — Returns `{ user }`
- `GET /api/auth/usage` *(requires auth)* — Returns workspace & user daily quota status
- `GET /api/auth/users` *(admin/manager, workspace scoped)* — Lists workspace users
- `POST /api/auth/users` *(admin only, workspace scoped)* — Creates user in workspace
- `PATCH /api/auth/users/:userId` *(admin only, workspace scoped)* — Updates user role/status/project assignment

### Projects, Versions, Analysis & Exports (`server/src/routes/projects.js`, mounted at `/api/projects`, all workspace-scoped)
- `GET /api/projects` — Search (`q`) & status filter (`status`) list of workspace projects
- `POST /api/projects` *(admin/manager/analyst)* — Create blank project or new-project initial AI analysis (supports JSON, multipart upload, SSE streaming)
- `POST /api/projects/:id/analyses` *(admin/manager/analyst)* — Change-request mode analysis creating a new project version
- `GET /api/projects/:id` — Returns project summary, `versionCount`, `currentVersion`, and `assets`
- `PATCH /api/projects/:id` *(admin/manager/analyst)* — Update project metadata & `existingFeatures`
- `POST /api/projects/:id/archive` *(admin/manager)* — Archive project
- `DELETE /api/projects/:id` *(admin/manager)* — Delete project and its versions/assets/share links
- `GET /api/projects/:id/versions` — List version summaries descending
- `GET /api/projects/:id/versions/:vid` — Single version detail (`sourceText`, `sourceFiles`, `result`, `comments`)
- `PUT /api/projects/:id/versions/:vid` *(admin/manager/analyst)* — Edit brief content, recomputing totals, creating a new manual version
- `GET /api/projects/:id/versions/:vid/export.:ext` — Exports `md`, `pdf`, `docx`, or `csv` (`scope=features|milestones|all`)
- `POST /api/projects/:id/versions/:vid/integrations/:provider` *(admin/manager/analyst)* — Push approved features to `jira`, `trello`, `notion`, or `linear`
- `GET /api/projects/:id/versions/:vid/comments` — List internal section comments
- `POST /api/projects/:id/versions/:vid/comments` *(admin/manager/analyst)* — Add internal section comment
- `DELETE /api/projects/:id/versions/:vid/comments/:commentId` *(admin/manager/analyst)* — Delete section comment
- `PATCH /api/projects/:id/versions/:vid/suggestions/:sid` *(admin/manager/analyst)* — Update suggested feature decision (`pending|accepted|rejected|deferred`)
- `PATCH /api/projects/:id/versions/:vid/clarifications/:cid` *(admin/manager/analyst)* — Update clarification status/severity/answer
- `POST /api/projects/:id/reanalyse` *(admin/manager/analyst)* — Re-run v2 analysis incorporating answered clarifications into a new version
- `GET /api/projects/:id/diff?from=&to=` — Diff two versions (features, timelineDelta, budgetDelta, objectivesDelta, clarificationsDelta)
- `GET /api/projects/:id/activity` — Latest 100 project audit log entries

### Project Assets (`server/src/routes/assets.js`, mounted at `/api/projects`, workspace-scoped)
- `GET /api/projects/:id/assets` — List assets
- `POST /api/projects/:id/assets` *(admin/manager/analyst)* — Upload file (in-memory multer -> StorageProvider) or attach external link
- `PATCH /api/projects/:id/assets/requests/:rid` *(admin/manager/analyst)* — Update `assetRequests` checklist item status
- `GET /api/projects/:id/assets/:assetId/download` — Get signed URL or external link
- `DELETE /api/projects/:id/assets/:assetId` *(admin/manager/analyst)* — Delete asset

### Share Links (`server/src/routes/share.js`)
- `GET /api/projects/:id/share` *(auth + workspace scoped)* — List share links for project
- `POST /api/projects/:id/share` *(admin/manager/analyst)* — Create share link (token hashed with SHA-256, optional password/expiry/visibility toggles)
- `DELETE /api/projects/:id/share` & `DELETE /api/projects/:id/share/:shareId` *(admin/manager/analyst)* — Revoke share link(s)
- `GET /api/share/:token` *(public)* — Client share payload (strips internal notes/comments, masks risks/budget/internal fields unless opted in)
- `POST /api/share/:token/access` *(public)* — Verify optional share password via POST body
- `POST /api/share/:token/clarifications/:cid/answer` *(public when allowed)* — Client submits answer to clarification question

### Legacy Analyses (`server/src/routes/analyses.js`, mounted at `/api/analyses`, auth + workspace scoped)
- `GET /api/analyses` — List up to 50 workspace analyses
- `POST /api/analyses` *(admin/manager/analyst)* — Legacy v1 analysis
- `GET /api/analyses/:id` — Get single legacy analysis
- `GET /api/analyses/:id/export.md` — Legacy Markdown export
- `DELETE /api/analyses/:id` *(admin/manager)* — Delete legacy analysis

---

## 3. Mongoose Models (9 Existing Models)

1. `Analysis` (`server/src/models/Analysis.js`) — Legacy v1 analysis `{ workspaceId, title, sourceText, result }`
2. `Workspace` (`server/src/models/Workspace.js`) — Tenant workspace `{ name, slug, dailyQuota, createdBy }`
3. `User` (`server/src/models/User.js`) — Workspace user `{ workspaceId, name, email, passwordHash, role, isActive, assignedProjectIds, dailyQuota }` (`admin|manager|analyst|viewer`)
4. `RefreshToken` (`server/src/models/RefreshToken.js`) — Server-tracked token rotation/revocation `{ userId, workspaceId, tokenHash, familyId, expiresAt, revokedAt, replacedByTokenHash }`
5. `Project` (`server/src/models/Project.js`) — Project `{ workspaceId, name, clientName, clientEmail, status, budget, targetDeadline, currentVersionId, existingFeatures, tags, primaryObjective, createdBy, assignedUserIds, legacyAnalysisId, archivedAt }`
6. `ProjectVersion` (`server/src/models/ProjectVersion.js`) — Immutable/versioned analysis `{ projectId, workspaceId, versionNumber, schemaVersion (1|2), mode, sourceText, sourceFiles, result, changeSummary, parentVersionId, comments, tokenUsage, createdBy, editedBy, legacyAnalysisId }`
7. `Asset` (`server/src/models/Asset.js`) — Project uploaded files or links `{ projectId, workspaceId, requestKey, type, kind, originalName, sanitizedName, mimeType, sizeBytes, storageKey, storageProvider, url, status, uploadedBy }`
8. `ShareLink` (`server/src/models/ShareLink.js`) — Client share link `{ projectId, workspaceId, versionId, tokenHash, tokenPrefix, createdBy, expiresAt, revokedAt, passwordHash, includeInternal, includeRisks, includeBudget, allowClarificationAnswers, accessCount, lastAccessedAt }`
9. `AuditLog` (`server/src/models/AuditLog.js`) — Audit log `{ workspaceId, userId, projectId, action, resourceType, resourceId, metadata, ip, userAgent }`

---

## 4. Environment Variables (`.env.example`)

- Server/Auth/DB: `PORT`, `MONGODB_URI`, `JWT_SECRET`, `CORS_ORIGIN`, `COOKIE_SECURE`, `LOGIN_MAX_ATTEMPTS`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`, `SEED_WORKSPACE_NAME`
- AI: `GEMINI_API_KEY`, `GEMINI_MODEL`
- Storage/Assets: `ASSET_STORAGE_PROVIDER`, `ASSET_SIGNING_SECRET`, `ASSET_MAX_BYTES`, `AWS_S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_ENDPOINT`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- Integrations: `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY`, `TRELLO_API_KEY`, `TRELLO_TOKEN`, `TRELLO_LIST_ID`, `NOTION_TOKEN`, `NOTION_DATABASE_ID`, `LINEAR_API_KEY`, `LINEAR_TEAM_ID`
- Quotas: `DEFAULT_USER_DAILY_QUOTA`, `DEFAULT_WORKSPACE_DAILY_QUOTA`

---

## 5. Frontend Pages & Shared Components (`client/src`)

### Routes (`client/src/App.jsx`)
- `/login` -> `LoginPage`
- `/register` -> `RegisterPage`
- `/share/:token` -> `ShareViewPage`
- `/` *(protected)* -> `HomePage` (New intake wizard: existing vs new project)
- `/projects` *(protected)* -> `ProjectsPage` (Search, status filter, blank project create)
- `/projects/:id` *(protected)* -> `ProjectDetailPage` (Tabs: `overview`, `brief`, `versions`, `assets`, `clarifications`, `activity`)
- `/analyses/:id` *(protected)* -> `AnalysisPage` (Legacy analysis viewer)

### Shared Components & Utilities
- `AuthContext.jsx`, `ProtectedRoute.jsx`
- `ResultView.jsx` + `result/` (`SummaryObjectivesSection.jsx`, `FeaturesSection.jsx`, `TechStackSection.jsx`, `MilestonesSection.jsx`, `GovernanceSection.jsx`)
- `BriefEditor.jsx`, `ClarificationsPanel.jsx`, `AssetsPanel.jsx`, `SharePanel.jsx`, `CommentsPanel.jsx`
- `utils/normalizeResult.js`, `utils/piiScan.js`, `api.js`

---

## 6. Known Gaps Found (Round 2 Prompt Assumptions vs Reality)

1. **No charting library installed yet:** `client/package.json` currently has only `react`, `react-dom`, and `react-router-dom`. `recharts` is not installed yet and must be added before building Round 2 charts (R1+).
2. **No Mermaid package installed yet:** `mermaid` is not installed in `client/package.json`; it will be installed in Phase R4.
3. **No dark theme toggle yet:** `client/src/styles.css` defines only the light navy palette on `:root`. A clean dark theme override (`[data-theme="dark"]`) + toggle will be introduced without altering default light colors, supporting theme-aware Mermaid diagrams (R4) and accessibility contrast in both themes (R11).
4. **No Settings / Analytics page or `/api/analytics` route exists yet:** Contract tests snapshot all actual existing routes (`health`, `auth`, `projects`, `versions`, `diff`, `analyses`, `assets`, `share`, `audit-logs`, `integrations`, `pii/scan`, and `normalizeResultForDisplay`). Workspace Settings will be introduced cleanly in Phase R2 (rate cards) and expanded in R9/R10.
5. **No `"UI/UX direction designed with Claude (Anthropic)"` line in `README.md`:** Documented honestly here; existing `README.md` content will remain untouched while Round 2 additions are appended in Phase R12.
6. **Vercel entry (`api/[...path].js`)**: Express app in `server/src/app.js` wraps cleanly for serverless; no background workers after response are permitted.
