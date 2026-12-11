# Requirement Analyzer

An enterprise-grade, workspace-isolated AI client requirement analyzer built with Node 22 (ESM), Express 4, Mongoose 8, Zod, Google Gemini (`@google/genai`), React 18, Recharts, Mermaid, and Vite, ready for Vercel serverless or Docker Compose deployment.

It transforms unstructured client conversations (English, Hindi, or mixed Hinglish), multi-document uploads (`PDF`, `DOCX`, `TXT`), and multi-source inputs (meeting audio, whiteboard/wireframe images, `.eml` email threads, and SSRF-safe website URLs) into versioned project briefs, structured delivery backlogs, cost/pricing models, Proposals/SOWs/SRSs, Mermaid system & data designs, quality/traceability audits, and client-approved baselines.

---

## Features

### Core Intake, AI Engine & Versioned Briefs
- **Cookie & API Key Auth + Multi-Tenant Workspaces**: `bcryptjs` (cost 12) password hashing, 15-minute access JWTs and 7-day opaque refresh tokens in `httpOnly`, `SameSite=Lax`, `Secure` (HTTPS/production) cookies with family-based refresh token reuse detection, plus SHA-256 hashed scoped API keys (`read`/`write`).
- **Role-Based Access Control**: `admin`, `manager`, `analyst`, and `viewer` roles enforced via Express middleware and reflected across the React UI.
- **Project-Aware Intake Wizard**:
  - **New project**: Captures client budget (amount or min/max range, currency `INR`/`USD`/`EUR`/`GBP`, flexibility, payment model, target deadline) first. Marking budget unknown/declined (`not_provided`) automatically injects a **blocking clarification**.
  - **Existing project (Change Request)**: Displays prior metadata, existing features (`planned`/`in_progress`/`delivered`), milestones, open clarifications, assets, and version history; classifies new requests (`new`, `extension_of_existing`, `modification`, `duplicate_of_existing`), flags `impactOnExisting`, and generates incremental milestones without overwriting history.
- **Multi-Document & Multi-Source Ingestion (`FEATURE_MULTISOURCE`)**: Combine pasted notes with multiple `PDF`, `DOCX`, and `TXT` files (up to 4 MB per file, 60,000 combined chars) in memory, plus pre-analysis extraction from audio recordings (`.mp3`/`.wav`/`.m4a`/`.webm` via `StorageProvider`), wireframe/whiteboard images, `.eml`/thread emails, and SSRF-hardened website links merged into `[SOURCE: ...]` bundles preserving verbatim quote attribution.
- **3-Stage Parallel/Sequential AI Pipeline (`llmV2.js`)**: Runs Scope and Architecture stages in parallel (`Promise.all`) followed by Milestones, keeping each Gemini JSON call within Vercel's 60-second limit with 1 repair attempt per stage.
- **Verification & Deterministic Scheduling**: Enforces verbatim `sourceQuote` grounding for requested features, validates `relatedExistingFeatureId` references, detects milestone dependency cycles, warns on zero-duration phases, and computes `startDay`, `endDay`, `totalDurationDays`, `totalEffortPersonDays`, and `"Frontend work completed in N days"` in code.
- **PII & Secret Detection**: Client and server scanners warn and optionally redact API keys, JWTs, private keys, hardcoded passwords, SSNs, and Luhn-valid payment cards before sending text to Gemini.
- **Live SSE Streaming Progress & Quotas**: Emits real-time `reading`, `extracting`, `planning`, `validating`, and `complete` events over SSE; enforces per-user (`30/day`) and per-workspace (`100/day`) AI quotas; tracks `p50`/`p95`/`max` latencies in `/api/health`.

### Planning, Pricing, Design & Quality Suite (Feature-Flagged)
- **Backlog Generator (`FEATURE_BACKLOG`)**: Parallel per-epic generation of Epics → User Stories (Given/When/Then criteria, MoSCoW priority, story points) → Tasks mapped to milestone phases; interactive Epic list + Phase Kanban board, story editing/reordering, Recharts distribution charts with accessible table fallbacks, and Jira/Trello/Linear CSV + Markdown exports.
- **Cost & Pricing Engine (`FEATURE_PRICING`)**: Workspace role rate cards in `/settings`, integer minor-unit cost math in code, **Lean MVP / Standard / Premium** scenario comparisons, budget fit gap analysis, editable 100%-validated payment schedules, and Recharts cost charts (explicitly labelled as estimates).
- **Proposal, SOW & SRS Generator (`FEATURE_PROPOSAL`)**: Versioned section-by-section editor pulling deterministic cost and milestone numbers from pricing and schedule data, workspace branding (company name, logo, colors, footer), `"Requires legal review"` legal placeholders, and PDF/DOCX/Markdown exports.
- **Architecture & Data Design (`FEATURE_DIAGRAMS`)**: Generates structured specifications converted in code into Mermaid diagrams (`architecture`, `er`, `sequence`), API endpoint inventories, and DB entity tables rendered client-side with `mermaid` (light/dark theme support, zoom, copy source, SVG download, and parse-error raw/table fallback).
- **Requirement Quality Engine (`FEATURE_QUALITY`)**: Deterministic vague-term ambiguity detection (`VAGUE_TERMS`), conflict/duplicate scan, reproducible project-type completeness scoring, requirement → feature → milestone → backlog → test-case traceability matrix, persistent cross-version Resolve/Ignore decisions, and AI-suggested test cases.
- **"Ask the brief" Assistant (`FEATURE_ASSISTANT`)**: Grounded Q&A sidebar tied strictly to the selected brief version with clickable section citations, out-of-scope detection offering one-click clarification creation, quota enforcement, and per-user/project thread persistence.
- **Templates & Workspace Customization (`FEATURE_TEMPLATES`)**: 7 built-in templates (`web_app`, `mobile_app`, `ecommerce`, `saas`, `internal_tool`, `erp_crm`, `ai_ml`) plus custom template CRUD, validated JSON import/export, and workspace defaults (`defaultCurrency`, `defaultContingencyPercent`, `preferredStack`, `outputLanguage` English/Hindi, `phase` vs `sprint` terminology).

### Collaboration, Approvals, Notifications & Governance
- **Rich Printable Briefs, Light/Dark Themes & Brief Editor**: Sectioned `ResultView`, manual `BriefEditor` creating `editedBy` versions with recomputed totals, version diffing, server-side MD/PDF/DOCX/CSV exports, optional env-gated Jira/Trello/Notion/Linear push, dark/light theme switcher, and accessible Recharts data tables.
- **Clarifications & Asset Requests**: Editable clarifications with status (`open`/`answered`/`assumed`), blocking banner, copyable severity-grouped client message, and `"Re-analyse with answers"`; asset request checklist synced with zero-disk `StorageProvider` (`s3`, `cloudinary`, or `memory` signed URLs).
- **Client Share Links, Approval & Change Control (`FEATURE_APPROVALS`)**: Public `/share/:token` links with optional expiry, password, and revocation (`404`/`410`) hiding internal comments, `sourceText`, and internal fields by default while allowing clients to answer clarifications and record immutable `ApprovalRecord` approvals (`isImmutable: true`, clearly marked as an approval record rather than a legal e-signature), locking a baseline version (`409` on in-place mutation) and tracking Change Request deltas.
- **Notifications & Webhooks (`FEATURE_NOTIFICATIONS`)**: Header notification bell (`Escape` to close) with unread counts, env-gated SMTP/Resend email alerts with per-user preferences and unsubscribe tokens, SHA-256 hashed scoped API keys, HMAC-SHA256 signed webhooks (`t=<ts>,v1=<sig>`), SSRF-checked delivery, and serverless `POST /api/webhooks/process-retries` cron endpoint.
- **Optional Error Telemetry**: Zero-dependency Sentry-compatible error reporting (`server/src/services/errorReporting.js`, `client/src/utils/errorReporting.js`), active only when `SENTRY_DSN` / `VITE_SENTRY_DSN` is configured.

---

## Roles Matrix

| Capability | `admin` | `manager` | `analyst` | `viewer` | Public Share Link |
| --- | :---: | :---: | :---: | :---: | :---: |
| View workspace projects & briefs | All | All | Assigned / Created | All | Shared version only (sanitized) |
| Create projects & run analyses | Yes | Yes | Yes (auto-assigned) | No | No |
| Edit briefs, suggestions, backlog, designs, clarifications, assets | Yes | Yes | Assigned only | No | Clarifications & client approvals (if enabled) |
| Manage pricing & documents | Yes | Yes | Assigned only | No | No |
| Post internal comments & run assistant | Yes | Yes | Assigned only | No | Never visible |
| Export MD / PDF / DOCX / CSV | Yes | Yes | Assigned only | Yes | No |
| Archive / delete projects & manage rate cards, templates, API keys, webhooks | Yes | Yes | No | No | No |
| Manage workspace users & audit logs | Create & manage | List users & view logs | No | No | No |

---

## Architecture

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full system diagram and subsystem notes, [`docs/DECISIONS.md`](docs/DECISIONS.md) & [`docs/DECISIONS-R2.md`](docs/DECISIONS-R2.md) for recorded engineering decisions, and [`docs/SECURITY-R2.md`](docs/SECURITY-R2.md) for the OWASP verification checklist.

```text
requirement-analyzer/
├── api/[...path].js                  # Vercel serverless entry point
├── .github/workflows/ci.yml          # GitHub Actions (lint, unit, load-test, build, E2E, audit policy)
├── Dockerfile & docker-compose.yml   # Local Node 22 + MongoDB 7 container setup
├── playwright.config.js & e2e/       # Playwright Chromium E2E suite against mocked AI server
├── client/src/
│   ├── api.js                        # Cookie auth, 401 refresh retry, SSE client & REST helpers
│   ├── context/                      # AuthContext, FeatureFlagsContext, ThemeContext
│   ├── utils/                        # piiScan, normalizeResult, mermaidRenderer, errorReporting
│   ├── components/
│   │   ├── ResultView.jsx            # Modular v2 & normalized v1 brief viewer (+ result/* sections)
│   │   ├── ClarificationsPanel.jsx   # Interactive answers, client msg, re-analyse
│   │   ├── AssetsPanel.jsx           # Asset checklist, file upload, link manager
│   │   ├── BriefEditor.jsx           # Manual brief editor creating new versions
│   │   ├── SharePanel.jsx            # Share link generator & revocation
│   │   ├── CommentsPanel.jsx         # Internal-only section comments
│   │   ├── BacklogTab.jsx            # R1 Backlog epics/stories/tasks + Kanban + charts
│   │   ├── PricingTab.jsx            # R2 Minor-unit pricing scenarios + schedule + charts
│   │   ├── DocumentsTab.jsx          # R3 Proposal, SOW & SRS versioned editor + exports
│   │   ├── DesignTab.jsx & MermaidDiagram.jsx  # R4 Interactive Mermaid + API/DB design views
│   │   ├── QualityTab.jsx            # R5 Ambiguity, conflicts, completeness & traceability
│   │   ├── AssistantPanel.jsx        # R6 Grounded "Ask the brief" sidebar
│   │   ├── MultiSourcePanel.jsx      # R7 Audio, image, .eml & website multi-source intake
│   │   ├── ApprovalsTab.jsx          # R8 Approval ledger & change-request scope impact
│   │   ├── NotificationBell.jsx      # R9 Header notification center & email prefs
│   │   ├── DeveloperSettingsSection.jsx & TemplatesSettingsSection.jsx  # Settings UI panels
│   │   └── ChartAccessibilitySummary.jsx  # Accessible data tables for Recharts charts
│   └── pages/                        # HomePage, ProjectsPage, ProjectDetailPage, SettingsPage, ShareViewPage, AnalysisPage, Login/Register
├── server/
│   ├── scripts/                      # seed-admin.js, migrate-analyses.js, eval-fixtures.js, load-test.js
│   ├── tests/                        # Node test runner suites (113 unit/integration/contract/security tests)
│   └── src/
│       ├── app.js & server.js        # Express app factory, static SPA mode (Docker), security & mounts
│       ├── config/featureFlags.js    # Centralized R1-R10 feature flags & route guard
│       ├── middleware/               # Auth (JWT + API keys), RBAC, workspace scoping, rate limits, request logger
│       ├── models/                   # Core & Round 2 Mongoose models with workspace/compound indexes
│       ├── routes/                   # auth, projects, assets, share, analyses, backlog, pricing, documents, design, quality, assistant, multisource, approvals, notifications, templates
│       ├── schemas/                  # Zod v1/v2 & backlog schemas, schedule arithmetic, legacy normalizer
│       └── services/                 # AI pipelines, verify, ssrf, notifications, pricing, quality, metrics, errorReporting, exports, storage
└── docs/
    ├── BASELINE.md, AUDIT.md, ARCHITECTURE.md, SECURITY-R2.md
    ├── DECISIONS.md, DECISIONS-R2.md, ACCEPTANCE.md, ACCEPTANCE-R2.md
```

---

## Getting Started

### Prerequisites
- Node.js **22 or newer** (or Docker + Docker Compose for containerized local dev)
- MongoDB Atlas URI (or local `mongo:7` via `docker-compose.yml`)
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
| `MONGODB_URI` | Yes | MongoDB Atlas / local MongoDB connection string |
| `GEMINI_API_KEY` | Yes | Google Gemini API key |
| `GEMINI_MODEL` | No | Model name (default `gemini-3.5-flash-lite`) |
| `JWT_SECRET` | Yes | Signing secret (at least 16+ chars, 32+ recommended) |
| `CORS_ORIGIN` | Prod | Comma-separated allowed frontend origins |
| `COOKIE_SECURE` | No | Set `true` in production HTTPS; leave empty for auto-detection |
| `LOGIN_MAX_ATTEMPTS` | No | Failed login lockout threshold per email/IP (default `5`) |
| `DEFAULT_USER_DAILY_QUOTA`, `DEFAULT_WORKSPACE_DAILY_QUOTA` | No | Daily AI quota limits (`30` / `100` defaults) |
| `ASSET_STORAGE_PROVIDER`, `ASSET_SIGNING_SECRET`, `ASSET_MAX_BYTES` | No | `memory` (dev/tests), `s3`, or `cloudinary`; 4 MB default document limit |
| `AWS_S3_*` / `CLOUDINARY_*` | If S3/Cloudinary | Cloud object storage credentials (no local disk writes) |
| `JIRA_*`, `TRELLO_*`, `NOTION_*`, `LINEAR_*` | Optional | Enables corresponding PM export actions when fully configured |
| `FEATURE_BACKLOG` .. `FEATURE_TEMPLATES` | No | All 10 Round 2 feature flags (`true` by default; set `false` to disable route `404` & UI) |
| `EMAIL_PROVIDER`, `SMTP_*`, `RESEND_API_KEY` | Optional | Notification email provider (`smtp` or `resend`); `SMTP_FROM` required when enabled |
| `APP_BASE_URL` | No | Frontend base URL used in email/webhook links (default `http://localhost:5173`) |
| `CRON_SECRET` | Optional | Bearer secret protecting `POST /api/webhooks/process-retries` scheduled retries |
| `SENTRY_DSN`, `VITE_SENTRY_DSN` | Optional | Sentry-compatible server and client error reporting DSNs (disabled when unset) |
| `SERVE_CLIENT_DIST` | No | Set `true` in standalone Node/Docker runs to serve built `client/dist` SPA alongside `/api/*` |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`, `SEED_WORKSPACE_NAME` | For seed | Credentials for `npm run seed:admin` |

### 3. Seed Initial Admin & Migrate Legacy Data (if upgrading)
```bash
npm run seed:admin
npm run migrate
```
Both scripts are idempotent and safe to run multiple times.

### 4. Start Development Servers (or Docker Compose)
**Option A — Local Node + Vite:**
```bash
npm run dev:server
npm run dev:client
```
Open `http://localhost:5173` (Vite proxies `/api` requests to `http://localhost:3001`).

**Option B — Docker Compose (App + MongoDB 7):**
```bash
docker compose up --build
```
Starts `mongo:7` and builds [`Dockerfile`](Dockerfile) serving both `client/dist` and `/api/*` on `http://localhost:3001`.

---

## API Reference

All endpoints require authentication via session cookies (`ra_access_token`) or scoped `Bearer ra_live_*` / `X-Api-Key` headers unless marked **Public**. Disabled feature flags return HTTP `404`.

| Area | Method & Path | Description |
| --- | --- | --- |
| Health & Flags | `GET /api/health`, `GET /api/features` | **Public.** Health + DB status + rolling `latency` (`p50`/`p95`/`max`), and active feature flags |
| Auth | `POST /api/auth/register`, `login`, `refresh`, `logout` | **Public.** Registration, login throttling, token family rotation, revocation |
| Profile & Users | `GET /api/auth/me`, `GET /api/auth/usage`, `GET/POST/PATCH /api/auth/users*` | Current profile, daily quota usage, workspace user management (`admin`/`manager`) |
| Projects | `GET/POST /api/projects`, `GET/PATCH/DELETE /api/projects/:id`, `POST .../archive` | Search/filter, create project or new-project intake (JSON/SSE), update, archive, delete |
| Versions & Diff | `GET/PUT /api/projects/:id/versions*`, `GET /api/projects/:id/diff?from=&to=` | List, inspect, manually edit briefs (new version), diff versions |
| Analyses | `POST /api/projects/:id/analyses`, `POST /api/projects/:id/reanalyse` | Change-request analysis or clarification re-analysis (SSE supported) |
| Features & Clarifications | `PATCH .../suggestions/:sid`, `PATCH .../clarifications/:cid` | Suggestion accept/defer/reject; clarification status/answers |
| Comments & Assets | `GET/POST/DELETE .../comments*`, `GET/POST/DELETE .../assets*`, `PATCH .../assets/requests/:rid` | Internal comments, checklist sync, zero-disk uploads & signed downloads |
| Exports & PM Push | `GET .../export.(md\|pdf\|docx\|csv)`, `GET /api/integrations/status`, `POST .../integrations/:provider` | Server-side brief exports and Jira/Trello/Notion/Linear export |
| Sharing & Approvals | `GET/POST/DELETE .../share`, `GET/POST /api/share/:token*`, `GET/POST/PATCH .../approvals*`, `.../change-requests*` | Public share links (sanitized), client clarifications, immutable client approvals (`POST /api/share/:token/approve`), baseline locking, CR tracking (`FEATURE_APPROVALS`) |
| Backlog | `GET/POST .../backlog*`, `PATCH .../stories/:sid`, `GET .../backlog/export.(csv\|md)` | Generate, edit, reorder, and export epics/stories/tasks (`FEATURE_BACKLOG`) |
| Pricing | `GET/POST/PATCH/DELETE /api/rate-cards*`, `GET/POST/PATCH .../pricing` | Workspace rate cards and minor-unit scenario estimates (`FEATURE_PRICING`) |
| Documents | `GET/PATCH/POST /api/branding`, `GET/POST/PATCH .../documents*`, `GET .../export.(pdf\|docx\|md)` | Workspace branding and Proposal/SOW/SRS versions (`FEATURE_PROPOSAL`) |
| Design & Quality | `GET/POST/PATCH .../design*`, `GET/POST .../quality*`, `PATCH .../findings/:findingKey` | Mermaid diagrams/API/DB design (`FEATURE_DIAGRAMS`) & quality/traceability audit (`FEATURE_QUALITY`) |
| Assistant & Multi-Source | `GET/POST/DELETE .../assistant*`, `POST /api/intake/sources/(audio\|image\|email\|website\|bundle)` | Brief-grounded Q&A (`FEATURE_ASSISTANT`) & pre-analysis multi-source extraction (`FEATURE_MULTISOURCE`) |
| Notifications & Developer | `GET/PATCH /api/notifications*`, `/api/api-keys*`, `/api/webhooks*`, `POST /api/webhooks/process-retries` | Notifications, scoped API keys, HMAC webhooks & scheduled retry processor (`FEATURE_NOTIFICATIONS`) |
| Templates & Audit | `GET/POST/DELETE /api/templates*`, `POST /api/templates/import`, `PATCH .../customization`, `POST /api/pii/scan`, `GET .../activity`, `GET /api/audit-logs` | Templates/defaults (`FEATURE_TEMPLATES`), PII redaction scan, activity & audit trails |
| Legacy | `GET/POST /api/analyses`, `GET/DELETE /api/analyses/:id`, `GET .../export.md` | Legacy v1 endpoints behind workspace auth |

---

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev:server` | Starts Express API on port 3001 with file watching |
| `npm run dev:client` | Starts Vite dev server on port 5173 |
| `npm run build` | Builds production SPA in `client/dist` with vendor/route chunk splitting |
| `npm run lint` | Runs ESLint across `api/`, `server/`, `e2e/`, `playwright.config.js`, and `client/src/` |
| `npm test` | Runs Node test suite (`server/tests/*.test.js`) offline with mocked DB/AI |
| `npm run test:e2e` | Runs Playwright Chromium E2E tests (`e2e/round2.spec.js`) against `client/dist` + `e2e/mock-server.mjs` (build first) |
| `npm run load-test` | Benchmarks concurrent requests to analyze & assistant endpoints (`--mode mock` or `--url <target>`) |
| `npm run eval` | Runs fixture evaluation harness (`--live` for real Gemini) |
| `npm run seed:admin` | Idempotently seeds initial workspace & admin user from env |
| `npm run migrate` | Idempotently wraps legacy `Analysis` docs into `Project`/`ProjectVersion` |

---

## Deploying to Vercel

1. Set **Root Directory** to the repository root (`vercel.json` configures `api/[...path].js` with `maxDuration: 60`, builds `client/dist`, and rewrites `/api/*`).
2. Configure environment variables in Vercel Project Settings (`MONGODB_URI`, `GEMINI_API_KEY`, `JWT_SECRET`, `CORS_ORIGIN`, `APP_BASE_URL`, plus optional `CRON_SECRET`, `EMAIL_PROVIDER`, `SENTRY_DSN`, `VITE_SENTRY_DSN`, storage credentials, and `FEATURE_*` flags).
3. **Storage in production**: Configure `s3` or `cloudinary` env vars for `StorageProvider`. The default `memory` provider is ephemeral across serverless cold starts and is meant for local dev/tests only.
4. **Serverless constraints & webhooks**: No files are written to local disk, and no work runs after HTTP responses end. Multi-call AI stages stream SSE progress inside the 60-second window. Initial webhook delivery awaits response synchronously; failed deliveries record `nextRetryAt` and retry via Vercel Cron calling `POST /api/webhooks/process-retries` with `Authorization: Bearer $CRON_SECRET`.

---

## Security Notes

- Keep `JWT_SECRET`, `GEMINI_API_KEY`, `MONGODB_URI`, `CRON_SECRET`, SMTP/Resend secrets, and storage secrets in environment variables only.
- Client text, project context, and clarification answers are wrapped inside `<<< >>>` delimiters to defend against prompt injection.
- Uploaded assets exclude executable binaries and `image/svg+xml` and always serve with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox`.
- Website imports and webhook dispatchers share [`server/src/services/ssrf.js`](server/src/services/ssrf.js) to resolve DNS pre-flight, block private/loopback/link-local/metadata IP ranges, and reject internal redirect hops.
- Full OWASP review and dependency audit policy (`npm audit`) are documented in [`docs/SECURITY-R2.md`](docs/SECURITY-R2.md) and enforced in [`.github/workflows/ci.yml`](.github/workflows/ci.yml).
