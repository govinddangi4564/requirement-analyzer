# Architecture

## System Overview

Requirement Analyzer is an enterprise-grade, multi-tenant (workspace-isolated) AI client requirement analysis platform built with React 18, Vite, Express 4, Mongoose 8, Zod, and Google Gemini (`@google/genai`), structured for Vercel serverless deployment (`api/[...path].js`, `maxDuration: 60`).

```mermaid
flowchart TB
  Client["React 18 SPA (Vite + React Router)"] -->|Cookies + SSE/JSON| Edge["Vercel Serverless / Express API"]
  Edge --> Security["Helmet, Strict CORS, Request-ID Logger, Rate Limiters"]
  Security --> Auth["Auth Middleware (JWT 15m + Refresh Rotation + Workspace Scope + RBAC)"]
  Auth --> Routes["REST & SSE Routes (/auth, /projects, /assets, /share, /analyses, /integrations)"]
  Routes --> Ingest["Multi-Doc Ingestion (PDF/DOCX/TXT in memory) + PII Redaction"]
  Routes --> Quota["Daily User & Workspace Quota Gate (AuditLog UTC counts)"]
  Quota --> Engine["AI Engine v2 (3-Stage Gemini Pipeline)"]
  Engine --> StageAB["Parallel Stage A (Scope/Features/Assets) + Stage B (Tech/Stack/Budget/Risks)"]
  StageAB --> StageC["Stage C (Milestones & Schedule using Stage A scope)"]
  StageC --> Verify["Grounding + Existing-Ref Verification + Cycle Detection + Deterministic Totals"]
  Routes --> DB[("MongoDB Atlas via Mongoose 8")]
  Routes --> Storage["StorageProvider (S3 SigV4 / Cloudinary / Memory)"]
  Routes --> Exports["Serverless Exports (MD, PDFKit, DOCX, CSV)"]
  Routes --> PM["Env-Gated PM Integrations (Jira / Trello / Notion / Linear)"]
```

## Key Subsystems

### 1. Authentication, RBAC & Workspace Isolation
- **Cookies & Tokens**: `POST /api/auth/register`, `login`, `refresh`, `logout`, `GET /api/auth/me`, `usage`. Passwords hashed with `bcryptjs` (cost 12). Access JWT (`15m`) and opaque refresh token (`7d`) stored in `httpOnly`, `SameSite=Lax`, `Secure` (production/HTTPS) cookies. Refresh tokens are SHA-256 hashed in `RefreshToken` with `familyId` tracking to revoke the entire token family on reuse.
- **Roles**: `admin`, `manager`, `analyst`, `viewer`. Enforced server-side via `requireAuth`, `requireRole(...)`, `scopeToWorkspace`, and `hasProjectAccess` (analysts only access projects they created or are assigned to).
- **Brute-Force & Abuse Controls**: `helmet`, env-configured `cors`, `express-rate-limit` (general, auth, analyze), per-account/IP login failure throttling, Zod body validation, and audit logging.

### 2. Project & Versioning Model
- `Workspace` -> `User`, `Project`, `ProjectVersion`, `Asset`, `ShareLink`, `AuditLog`, `RefreshToken`.
- Legacy `Analysis` records remain readable behind workspace auth and migrate idempotently into `Project` + v1 `ProjectVersion` (`schemaVersion: 1`) via `server/scripts/migrate-analyses.js`.
- Brief analyses, re-analyses, change requests, and manual edits never overwrite existing versions; every change creates a new `ProjectVersion` linked via `parentVersionId` and diffable via `GET /api/projects/:id/diff?from=&to=`.

### 3. Three-Stage AI Engine v2 (`server/src/services/llmV2.js`)
- Splits generation into three smaller JSON-mode Gemini calls to stay within Vercel's 60-second `maxDuration` limit:
  1. **Stage A & Stage B (parallel `Promise.all`)**: Stage A produces summary, SMART primary objective + KPIs, requested/existing/suggested features, impact on existing features, asset requests, and clarifications; Stage B produces grouped technical requirements, recommended stack with alternatives, budget feasibility analysis, risks, assumptions, and confidence.
  2. **Stage C (sequential)**: Builds structured delivery phases and assumed team using Stage A's validated features, clarifications, and asset requests.
- **Verification & Deterministic Arithmetic**:
  - `features.requested` requires verbatim `sourceQuote` grounding against NFKC-normalized input text (supporting English, Hindi, and mixed Hinglish).
  - Change-request mode checks `relatedExistingFeatureId` and `impactOnExisting` against real project features.
  - `validateMilestones` checks order uniqueness, valid `dependsOn` orders, DFS cycle detection, and warns on zero-duration phases.
  - `computeMilestoneSchedule` computes `startDay`, `endDay`, `totalDurationDays`, `totalEffortPersonDays`, and `"Frontend work completed in N days"` deterministically in code.

### 4. Streaming, Quotas & PII Safety
- **SSE Streaming**: Intake and re-analysis endpoints emit real-time `progress` events (`reading`, `extracting`, `planning`, `validating`, `complete`) over `text/event-stream` within the single serverless HTTP request without post-response background jobs.
- **Quotas**: Daily per-user (`DEFAULT_USER_DAILY_QUOTA=30`) and per-workspace (`DEFAULT_WORKSPACE_DAILY_QUOTA=100`) limits enforced from UTC midnight `AuditLog` counts.
- **PII Safety**: Client and server regex + Luhn credit-card scanner detects private keys, API keys, JWTs, hardcoded passwords, SSNs, and payment cards with one-click/server-side redaction before AI submission.

### 5. Asset Storage, Exports & Client Sharing
- **Zero-Disk Assets**: `StorageProvider` supports AWS S3/R2 (pure Node SigV4), Cloudinary, and in-memory signed URLs. Disallows SVGs/executables, enforces MIME + extension + magic-byte checks, sanitizes filenames, and forces `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox` on downloads.
- **Exports**: Serverless `toMarkdown`, `toPdfBuffer` (`pdfkit`), `toDocxBuffer` (`docx`), and `toCsv`.
- **Client Share Links**: Public `/api/share/:token` uses SHA-256 hashed tokens, optional expiry/password/revocation (`404`/`410`), strips internal comments, `sourceText`, and (unless enabled) risks/budget/AI suggestions, while letting clients submit answers to open clarifications.


---

## Round 2 Additive Subsystems (`R1`–`R11`)

```mermaid
flowchart LR
  Shell["React Shell (Light/Dark + FeatureFlagsContext)"] --> Tabs["Lazy Project Tabs: Backlog, Pricing, Documents, Design (Mermaid), Quality, Approvals, Assistant"]
  Shell --> Settings["/settings: Rate Cards, Branding, API Keys & Webhooks, Templates & Defaults"]
  Shell --> Bell["NotificationBell (In-App + Escape Shortcut)"]
  API["Express + Feature Flags + API-Key/JWT Auth"] --> R1to5["Planning Suite: backlog.js, pricing.js, documents.js, design.js, quality.js"]
  API --> R6to10["Intelligence & Ops: assistant.js, multisource.js + ssrf.js, approvals.js, notifications.js, templates.js"]
  API --> Telemetry["Observability: metrics.js (p50/p95), requestLogger.js, errorReporting.js (Sentry DSN)"]
```

- **Feature Gate Layer (`config/featureFlags.js`)**: `GET /api/features` synchronizes UI entry points while `requireFeature(flag)` returns HTTP `404` on disabled backend routes.
- **Deterministic Financials & Documents (`services/pricing.js`, `services/documents.js`)**: All scenario totals (`lean_mvp`, `standard`, `premium`) compute in integer minor units (`rateMinor * effort`) from workspace `RateCard` rates; SOW/Proposal/SRS exports pull pricing and milestone schedules programmatically rather than trusting LLM arithmetic.
- **Safety Boundaries (`services/ssrf.js`, `models/ApprovalRecord.js`, `services/notifications.js`)**: Outbound fetches (Multi-Source website import and Webhooks) resolve DNS and enforce CIDR blocklists + manual redirect verification. Approved baseline briefs throw `409` on in-place edits; `ApprovalRecord` blocks updates via Mongoose hooks; `ApiKey` secrets and `RefreshToken` values are stored solely as SHA-256 hashes.
- **Telemetry & Container Runtime**: `server/src/services/metrics.js` logs structured `perf_metric` records and surfaces rolling p95 latencies on `/api/health`; `server/src/server.js` supports `SERVE_CLIENT_DIST=true` for single-container Docker Compose deployment alongside `mongo:7`.
