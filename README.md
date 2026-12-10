# Requirement Analyzer

An enterprise-grade, workspace-isolated AI client requirement analyzer built with Node 22 (ESM), Express 4, Mongoose 8, Zod, Google Gemini (`@google/genai`), React 18, and Vite, ready for Vercel serverless deployment.

It turns unstructured client conversations (English, Hindi, or mixed Hinglish) and multi-document requirement uploads (`PDF`, `DOCX`, `TXT`) into versioned project briefs with SMART objectives, quote-grounded features, AI-suggested improvements, budget feasibility checks, structured milestone Gantt timelines, asset checklists, multi-format exports, and client-safe read-only share links.

---

## Features

### Authentication, RBAC & Multi-Tenant Workspaces
- **Cookie-based JWT + Refresh Rotation**: `bcryptjs` (cost 12) password hashing, 15-minute access JWTs and 7-day opaque refresh tokens in `httpOnly`, `SameSite=Lax`, `Secure` (HTTPS/production) cookies, with family-based refresh token reuse detection.
- **Workspace Isolation**: Every project, brief version, asset, share link, and audit event belongs to one workspace and is strictly enforced server-side.
- **Role-Based Access Control**: `admin`, `manager`, `analyst`, and `viewer` roles enforced via Express middleware and reflected in the UI.
- **Security Hardening**: `helmet`, strict env-configured `cors`, `express-rate-limit` on general/auth/analysis endpoints, login brute-force throttling, Zod request validation, request-ID structured logging, and audit trails.

### Project-Aware Intake & AI Engine v2
- **New vs. Existing Project Intake Wizard**:
  - **New project**: Captures client budget (amount or min/max range, currency `INR`/`USD`/`EUR`/`GBP`, flexibility, payment model, target deadline) first. Marking budget as unknown/declined (`not_provided`) automatically injects a **blocking clarification**.
  - **Existing project (Change Request)**: Displays prior metadata, existing features (`planned` / `in_progress` / `delivered`), milestones, open clarifications, assets, and version history; classifies new requests (`new`, `extension_of_existing`, `modification`, `duplicate_of_existing`), flags `impactOnExisting`, and generates incremental milestones without overwriting history.
- **Multi-Document Ingestion**: Combine pasted text with multiple `PDF`, `DOCX`, and `TXT` uploads (up to 4 MB per file, 60,000 combined characters) completely in memory.
- **3-Stage Parallel/Sequential AI Pipeline (`llmV2.js`)**: Runs Scope & Architecture stages in parallel (`Promise.all`) followed by Milestones, keeping each Gemini JSON call small for Vercel's 60-second serverless limit with 1 repair attempt per stage.
- **Verification & Deterministic Scheduling**: Verifies verbatim `sourceQuote` grounding for requested features, validates `relatedExistingFeatureId` references, detects milestone dependency cycles, warns on zero-duration phases, and computes `startDay`, `endDay`, `totalDurationDays`, `totalEffortPersonDays`, and `"Frontend work completed in N days"` in code.
- **PII & Secret Detection**: Scans client inputs for API keys, JWTs, private keys, hardcoded passwords, SSNs, and Luhn-valid card numbers with client warning and one-click/server-side redaction.
- **Live SSE Streaming Progress & Quotas**: Emits real-time `reading`, `extracting`, `planning`, `validating`, and `complete` events over SSE; enforces per-user and per-workspace daily analysis quotas and logs Gemini token usage.

### Collaboration, Clarifications, Assets & Exports
- **Rich Results & Printable View**: SMART primary objective + KPIs, tabbed Requested / Existing / AI-Suggested features (with persistent Accept / Defer / Reject controls), grouped technical requirements labeled by source (`client_stated` / `inferred` / `ai_suggested`), stack table with alternatives, Gantt-style milestone timeline, budget analysis, risk register, and assumptions.
- **Clarifications Workflow**: Editable statuses (`open` / `answered` / `assumed`), severities, blocking banner, copyable severity-grouped client message, and **"Re-analyse with answers"** creating a new version incorporating answers and accepted suggestions.
- **Asset Requests & Zero-Disk Storage**: Checklist from AI `assetRequests`, Figma/website link entries, and file uploads stored via `StorageProvider` (`S3`/R2 SigV4, `Cloudinary`, or in-memory signed URLs) with malware-safe validation (no SVG/executables) and `attachment` downloads.
- **Brief Editing, Diffing & Exports**: Manual brief editor creating `editedBy` versions with recomputed totals; version diff tool (`features`, `timelineDelta`, `budgetDelta`); server-side `Markdown`, `PDF` (`pdfkit`), `DOCX` (`docx`), and `CSV` exports; optional env-gated Jira, Trello, Notion, and Linear feature push.
- **Client Share Links & Internal Comments**: Public `/share/:token` links with optional expiry, password, and revocation (`404`/`410`) that redact internal comments, source transcripts, and (unless opted in) risks/budget/suggestions while letting clients answer open clarifications without an account.

---

## Roles Matrix

| Capability | `admin` | `manager` | `analyst` | `viewer` | Public Share Link |
| --- | :---: | :---: | :---: | :---: | :---: |
| View workspace projects & briefs | All | All | Assigned / Created | All | Shared version only (sanitized) |
| Create projects & run analyses | Yes | Yes | Yes (auto-assigned) | No | No |
| Edit briefs, suggestions, clarifications, assets | Yes | Yes | Assigned only | No | Clarifications only (if enabled) |
| Post internal comments | Yes | Yes | Assigned only | No | Never visible |
| Export MD / PDF / DOCX / CSV | Yes | Yes | Assigned only | Yes | No |
| Archive / delete projects | Yes | Yes | No | No | No |
| Manage workspace users & view workspace audit logs | Create & manage | List users & view logs | No | No | No |

---

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full system diagram and subsystem notes, and [docs/DECISIONS.md](docs/DECISIONS.md) for recorded engineering decisions.

```text
requirement-analyzer/
├── api/[...path].js                 # Vercel serverless entry point
├── client/src/
│   ├── api.js                       # Cookie auth, 401 refresh retry & SSE client
│   ├── context/AuthContext.jsx      # Session & role context
│   ├── components/
│   │   ├── ResultView.jsx           # Modular v2 & legacy v1 brief viewer
│   │   ├── ClarificationsPanel.jsx  # Interactive answers, client msg, re-analyse
│   │   ├── AssetsPanel.jsx          # Asset checklist, file upload, link manager
│   │   ├── BriefEditor.jsx          # Manual brief editor creating new versions
│   │   ├── SharePanel.jsx           # Share link generator & revocation
│   │   └── CommentsPanel.jsx        # Internal-only section comments
│   └── pages/                       # HomePage (Wizard), ProjectsPage, ProjectDetailPage, ShareViewPage, Login/Register
├── server/
│   ├── scripts/
│   │   ├── seed-admin.js            # Idempotent initial admin seeder
│   │   ├── migrate-analyses.js      # Idempotent legacy Analysis -> Project/Version migrator
│   │   └── eval-fixtures.js         # Fixture evaluation harness
│   └── src/
│       ├── app.js                   # Express factory (createApp) with security & routes
│       ├── middleware/              # Auth, RBAC, workspace scoping, rate limits, request logger
│       ├── models/                  # Mongoose models (User, Workspace, Project, ProjectVersion, Asset, ShareLink, AuditLog, RefreshToken, Analysis)
│       ├── routes/                  # auth, projects, assets, share, analyses
│       ├── schemas/                 # v1 & v2 Zod schemas, schedule arithmetic, v1 normalizer
│       └── services/                # llm, llmV2, verify, ingest, intake, diff, export, storage, assets, share, integrations, quota, pii, sse, audit
└── docs/
    ├── BASELINE.md
    ├── ARCHITECTURE.md
    ├── DECISIONS.md
    └── ACCEPTANCE.md
```

---

## Getting Started

### Prerequisites
- Node.js **22 or newer**
- MongoDB Atlas URI
- Google Gemini API key

### 1. Install dependencies
```bash
npm install
npm install --prefix client
```

### 2. Configure environment variables
Copy `.env.example` to `.env`:
```powershell
Copy-Item .env.example .env
```

| Variable | Required | Description |
| --- | :---: | --- |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `GEMINI_API_KEY` | Yes | Google Gemini API key |
| `GEMINI_MODEL` | No | Model name (default `gemini-3.5-flash-lite`) |
| `JWT_SECRET` | Yes | Signing secret (at least 16+ characters, 32+ recommended) |
| `CORS_ORIGIN` | Prod | Comma-separated allowed frontend origins |
| `COOKIE_SECURE` | No | Set `true` in production HTTPS; leave empty for auto-detection |
| `LOGIN_MAX_ATTEMPTS` | No | Per-email/IP failed login lockout threshold (default `5`) |
| `DEFAULT_USER_DAILY_QUOTA` | No | Daily analyses per user (default `30`) |
| `DEFAULT_WORKSPACE_DAILY_QUOTA` | No | Daily analyses per workspace (default `100`) |
| `ASSET_STORAGE_PROVIDER` | No | `memory` (dev/tests), `s3`, or `cloudinary` |
| `ASSET_SIGNING_SECRET` | No | HMAC secret for in-memory signed download URLs |
| `ASSET_MAX_BYTES` | No | Max asset size in bytes (default `4194304` / 4 MB) |
| `AWS_S3_BUCKET`, `AWS_S3_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_ENDPOINT` | If S3 | S3-compatible object storage credentials |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | If Cloudinary | Cloudinary authenticated upload credentials |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`, `SEED_WORKSPACE_NAME` | For seed | Credentials for `npm run seed:admin` |
| `JIRA_*`, `TRELLO_*`, `NOTION_*`, `LINEAR_*` | Optional | Enables corresponding PM export buttons when all vars for a provider are set |

### 3. Seed Initial Admin & Migrate Legacy Data (if upgrading)
```bash
npm run seed:admin
npm run migrate
```
Both scripts are idempotent and safe to run multiple times.

### 4. Start Development Servers
```bash
npm run dev:server
npm run dev:client
```
Open `http://localhost:5173`. Vite proxies `/api` requests to `http://localhost:3001`.

---

## API Reference

All endpoints require authentication via session cookies (`ra_access_token`) unless marked **Public**.

| Area | Method & Path | Description |
| --- | --- | --- |
| Health | `GET /api/health` | **Public.** Returns `{ ok, requestId, uptimeSeconds, timestamp, db }` |
| Auth | `POST /api/auth/register` | **Public.** Creates workspace + `admin` user and sets auth cookies |
| Auth | `POST /api/auth/login` | **Public.** Authenticates credentials with throttling and sets cookies |
| Auth | `POST /api/auth/refresh` | **Public (refresh cookie).** Rotates refresh token; detects reuse |
| Auth | `POST /api/auth/logout` | **Public.** Revokes refresh token and clears cookies |
| Auth | `GET /api/auth/me`, `GET /api/auth/usage` | Current user profile and daily quota usage |
| Users | `GET/POST /api/auth/users`, `PATCH /api/auth/users/:id` | Workspace user listing (`admin`/`manager`) and management (`admin`) |
| Projects | `GET/POST /api/projects` | Search/filter projects; create blank project or run new-project intake (JSON or SSE) |
| Projects | `GET/PATCH/DELETE /api/projects/:id`, `POST /api/projects/:id/archive` | Read, update, archive, or cascade-delete project (`admin`/`manager`) |
| Versions | `GET /api/projects/:id/versions`, `GET/PUT /api/projects/:id/versions/:vid` | List, inspect, or manually edit brief (creates new version with `editedBy`) |
| Diff | `GET /api/projects/:id/diff?from=&to=` | Compare features, timeline days, budget, objectives, and clarifications |
| Analysis | `POST /api/projects/:id/analyses`, `POST /api/projects/:id/reanalyse` | Change-request analysis or clarification re-analysis (supports SSE streaming) |
| Features | `PATCH /api/projects/:id/versions/:vid/suggestions/:sid` | Persist AI suggestion decision (`pending`/`accepted`/`deferred`/`rejected`) |
| Clarifications | `PATCH /api/projects/:id/versions/:vid/clarifications/:cid` | Edit clarification answer, status, or severity |
| Comments | `GET/POST /api/projects/:id/versions/:vid/comments`, `DELETE .../:commentId` | Internal-only section comments |
| Assets | `GET/POST /api/projects/:id/assets`, `GET .../:assetId/download`, `DELETE .../:assetId` | Checklist sync, file uploads, links, signed download URLs |
| Assets | `PATCH /api/projects/:id/assets/requests/:rid` | Update requested asset status (`requested`/`received`/`not_applicable`) |
| Exports | `GET /api/projects/:id/versions/:vid/export.(md\|pdf\|docx\|csv)` | Download v2 (or normalized v1) brief in Markdown, PDF, Word, or CSV |
| Integrations | `GET /api/integrations/status`, `POST /api/projects/:id/versions/:vid/integrations/:provider` | Check configured PM tools and push approved features |
| Sharing | `GET/POST/DELETE /api/projects/:id/share` | Manage client read-only share links |
| Sharing | `GET /api/share/:token`, `POST /api/share/:token/access`, `POST /api/share/:token/clarifications/:cid` | **Public.** Sanitized client brief view and clarification answering |
| PII & Audit | `POST /api/pii/scan`, `GET /api/projects/:id/activity`, `GET /api/audit-logs` | Scan text for secrets/PII; read project or workspace audit trail |
| Legacy | `GET/POST /api/analyses`, `GET/DELETE /api/analyses/:id`, `GET .../:id/export.md` | Legacy v1 endpoints (behind workspace auth) |

---

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev:server` | Starts Express API on port 3001 with file watching |
| `npm run dev:client` | Starts Vite dev server on port 5173 |
| `npm run build` | Builds production SPA in `client/dist` |
| `npm run lint` | Runs ESLint across `api/`, `server/`, and `client/src/` |
| `npm test` | Runs Node test suite (`server/tests/*.test.js`) with mocked DB/AI |
| `npm run eval` | Runs fixture evaluation harness (`--live` for real Gemini) |
| `npm run seed:admin` | Idempotently seeds initial workspace & admin user from env |
| `npm run migrate` | Idempotently wraps legacy `Analysis` docs into `Project`/`ProjectVersion` |

---

## Deploying to Vercel

1. Set **Root Directory** to the repository root (`vercel.json` configures `api/[...path].js` with `maxDuration: 60`, builds `client/dist`, and rewrites `/api/*`).
2. Configure all required environment variables in Vercel Project Settings (`MONGODB_URI`, `GEMINI_API_KEY`, `JWT_SECRET`, `CORS_ORIGIN`).
3. **Storage in production**: Configure either `s3` or `cloudinary` env vars for `StorageProvider`. The default `memory` provider is ephemeral across serverless cold starts and is intended for local development and automated tests only.
4. **Serverless constraints**: No uploaded files or assets are written to local disk. The 3-stage Gemini pipeline runs Stages A & B in parallel before Stage C and streams SSE progress within the single 60-second request window without background post-response tasks.

---

## Security Notes

- Keep `JWT_SECRET`, `GEMINI_API_KEY`, `MONGODB_URI`, and storage secrets in environment variables only.
- Client text, existing project context, and clarification answers are delimited inside `<<< >>>` prompt blocks to mitigate prompt injection.
- Uploaded assets exclude executable binaries and `image/svg+xml` and are always downloaded with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox`.


---

## Round 2 Enhancements

Round 2 (`round-2` branch) adds ten feature-flagged enterprise modules (`R1`–`R10`) plus CI, Playwright E2E, containerization, performance telemetry, security hardening, and optional Sentry error reporting (`R11`), while keeping every Round 1 endpoint and UI workflow contract intact.

### Round 2 Capabilities

| Flag | Feature Area | Summary |
| --- | --- | --- |
| `FEATURE_BACKLOG` | **Backlog Generator (`R1`)** | Multi-call parallel Gemini generation of Epics → User Stories → Tasks mapped to milestone phases, interactive Epic list + Phase Kanban board, story editor, Recharts distribution charts, and Jira/Trello/Linear CSV & Markdown exports. |
| `FEATURE_PRICING` | **Cost & Pricing Engine (`R2`)** | Workspace role rate cards (Settings), integer minor-unit cost math in code, Lean MVP / Standard / Premium scenario comparisons, budget fit gap analysis, editable 100%-validated payment schedules, and Recharts cost charts (explicitly labelled estimates). |
| `FEATURE_PROPOSAL` | **Proposal, SOW & SRS (`R3`)** | Versioned section-by-section editor for Proposal, SOW, and SRS documents combining AI prose with deterministic numbers pulled from R2 pricing & milestone schedules, workspace branding (logo/color/footer), legal review placeholders, and PDF/DOCX/MD exports. |
| `FEATURE_DIAGRAMS` | **Architecture & Data Design (`R4`)** | Structured AI JSON converted in code to Mermaid diagrams (`architecture`, `er`, `sequence`), API endpoint inventory, and DB entity tables; client-side theme-aware Mermaid rendering with zoom, copy, SVG download, and raw table fallback on parse errors. |
| `FEATURE_QUALITY` | **Requirement Quality Engine (`R5`)** | Deterministic vague-term ambiguity detection (`VAGUE_TERMS`), conflict/duplicate scan, reproducible project-type completeness scoring, requirement → feature → phase → backlog → test-case traceability matrix, persistent Resolve/Ignore decisions, and AI test-case suggestions. |
| `FEATURE_ASSISTANT` | **"Ask the brief" Assistant (`R6`)** | Strictly brief-grounded Q&A sidebar with clickable section citations, out-of-scope detection with one-click clarification creation, quota tracking, and persistent per-user/project thread history. |
| `FEATURE_MULTISOURCE` | **Multi-Source Intake (`R7`)** | Pre-analysis extraction from audio recordings (`.mp3`/`.wav`/`.m4a`/`.webm` via `StorageProvider`), whiteboard/wireframe images, `.eml`/thread email parsing, and SSRF-hardened website summarization merged into labelled `[SOURCE: ...]` bundles preserving verbatim quote attribution. |
| `FEATURE_APPROVALS` | **Client Approval & Change Control (`R8`)** | Draft → client review submission, append-only immutable `ApprovalRecord` ledger (`isImmutable: true`) via share links (labelled as an approval record, not a legal e-signature), baseline version locking (`409` on in-place edits), and Change Request scope/time/cost impact tracking. |
| `FEATURE_NOTIFICATIONS` | **Notifications, API Keys & Webhooks (`R9`)** | In-app notification bell with keyboard (`Escape`) dismissal and unread badge, env-gated SMTP/Resend email alerts with user preferences, SHA-256 hashed scoped (`read`/`write`) API keys, HMAC-SHA256 signed webhooks, SSRF-checked delivery, and serverless cron retry endpoint. |
| `FEATURE_TEMPLATES` | **Templates & Workspace Customization (`R10`)** | 7 built-in project templates plus custom template CRUD and validated JSON import/export; workspace defaults for currency, contingency %, preferred tech stack, English/Hindi output language, and `phase` vs `sprint` terminology. |

### Round 2 Environment Variables

All flags default to `true` when unset; set any `FEATURE_*` variable to `false` to disable both its UI entry points and backend API routes (`404`).

| Variable | Default / Notes |
| --- | --- |
| `FEATURE_BACKLOG` .. `FEATURE_TEMPLATES` | `true` — Toggle individual Round 2 capabilities cleanly (`FEATURE_BACKLOG`, `FEATURE_PRICING`, `FEATURE_PROPOSAL`, `FEATURE_DIAGRAMS`, `FEATURE_QUALITY`, `FEATURE_ASSISTANT`, `FEATURE_MULTISOURCE`, `FEATURE_APPROVALS`, `FEATURE_NOTIFICATIONS`, `FEATURE_TEMPLATES`). |
| `EMAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `RESEND_API_KEY` | Optional notification email transport (`smtp` or `resend`). Hidden in UI when unconfigured. |
| `APP_BASE_URL` | `http://localhost:5173` — Base URL used in outgoing notification links. |
| `CRON_SECRET` | Optional bearer secret authorizing `POST /api/webhooks/process-retries` scheduled webhook retries. |
| `SENTRY_DSN`, `VITE_SENTRY_DSN` | Optional Sentry-compatible server and client error reporting DSNs (no-op unless configured). |
| `SERVE_CLIENT_DIST` | `false` (`true` inside Docker) — Serves `client/dist` SPA assets alongside `/api/*` in standalone Node/Docker runs. |

### Round 2 API Additions

| Area | Method & Path | Description |
| --- | --- | --- |
| Features | `GET /api/features` | **Public.** Active feature-flag map for the client shell |
| Backlog | `GET/POST /api/projects/:id/versions/:vid/backlog*`, `PATCH .../stories/:sid`, `GET .../export.(csv\|md)` | Generate, edit, reorder, and export epics/stories/tasks (`FEATURE_BACKLOG`) |
| Pricing | `GET/POST/PATCH/DELETE /api/rate-cards*`, `GET/POST/PATCH /api/projects/:id/versions/:vid/pricing` | Manage workspace rate cards and minor-unit scenario estimates (`FEATURE_PRICING`) |
| Documents | `GET/PATCH/POST /api/branding`, `GET/POST/PATCH .../documents*`, `GET .../export.(pdf\|docx\|md)` | Manage workspace branding and Proposal/SOW/SRS versions (`FEATURE_PROPOSAL`) |
| Design | `GET/POST/PATCH /api/projects/:id/versions/:vid/design*` | Generate and edit Mermaid diagrams, API lists, and DB schemas (`FEATURE_DIAGRAMS`) |
| Quality | `GET/POST .../quality*`, `PATCH .../quality/findings/:findingKey` | Run quality checks and persist finding Resolve/Ignore decisions (`FEATURE_QUALITY`) |
| Assistant | `GET/POST/DELETE /api/projects/:id/assistant*`, `POST .../clarification` | Grounded Q&A thread management and clarification promotion (`FEATURE_ASSISTANT`) |
| Multi-Source | `POST /api/intake/sources/(audio\|image\|email\|website\|bundle)`, `DELETE .../audio` | Transcribe/extract/bundle multi-source intake inputs (`FEATURE_MULTISOURCE`) |
| Approvals | `GET/POST .../approvals*`, `.../change-requests*`, `POST /api/share/:token/approve` | Client approval ledger, baseline locking, and CR impact tracking (`FEATURE_APPROVALS`) |
| Notifications | `GET/PATCH /api/notifications*`, `/api/api-keys*`, `/api/webhooks*`, `POST /api/webhooks/process-retries` | Notification bell, preferences, scoped API keys, HMAC webhooks (`FEATURE_NOTIFICATIONS`) |
| Templates | `GET/POST/DELETE /api/templates*`, `POST /api/templates/import`, `PATCH /api/templates/customization` | Workspace defaults and analysis template catalog (`FEATURE_TEMPLATES`) |

### Operations, E2E, Load Testing & Docker

- **Playwright E2E (`npm run test:e2e`)**: Runs headless Chromium end-to-end tests (`e2e/round2.spec.js`) against `client/dist` served by `e2e/mock-server.mjs` with in-memory DB models and mocked AI responses. Run `npm run build` first.
- **Load Benchmark (`npm run load-test`)**: Executes concurrent requests against `POST /api/projects/:id/analyses` and `POST /api/projects/:id/assistant/ask` (`--mode mock` self-contained or `--url <target>` against a running server), reporting p50/p95/p99 latency alongside Vercel 60s `maxDuration`, rate-limit, and daily quota boundaries. `/api/health` includes live in-memory rolling `latency` stats (`analysis` and `assistant`).
- **Docker Compose**: Run `docker compose up --build` (uses [`Dockerfile`](Dockerfile) and [`docker-compose.yml`](docker-compose.yml) with `mongo:7` + Node 22 app serving both React SPA and Express API on `http://localhost:3001`).
- **Serverless Webhook Retries**: Vercel functions terminate after sending HTTP responses. Initial webhook dispatch awaits delivery synchronously (bounded timeout); failed deliveries schedule `nextRetryAt` and are retried opportunistically or via Vercel Cron triggering `POST /api/webhooks/process-retries` with `Authorization: Bearer $CRON_SECRET`.
- **Security Audit**: See [`docs/SECURITY-R2.md`](docs/SECURITY-R2.md) for the OWASP verification checklist and dependency audit policy enforced by [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
