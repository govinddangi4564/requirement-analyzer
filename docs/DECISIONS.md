# Architectural & Engineering Decisions

This log records decisions made when requirements have implementation choices or ambiguities.

## Phase 1: Baseline, Cleanup, and Safety Net

1. **Priority CSS Class Alignment (`ResultView.jsx` & `styles.css`)**
   - *Decision*: Standardized priority badge classes to `.priority-must`, `.priority-should`, `.priority-could`, `.priority-won-t` (matching `ResultView.jsx` slug generation), while retaining `.priority-*-have` as CSS aliases in `styles.css` so any legacy or external markup stays colored. Slightly darkened green/grey badge text (`#4f5e1e` and `#4f5560`) to preserve strong contrast.
   - *Reason*: The baseline schema enforces `"Must" | "Should" | "Could" | "Won't"`, which previously generated unmatched class names.

2. **Multer Upgrade (`1.4.5-lts.1` -> `^2.5.0`)**
   - *Decision*: Upgraded `multer` to `2.5.0` while preserving `multer.memoryStorage()`, the 4 MB `fileSize` limit, and `LIMIT_FILE_SIZE` 413 handling.
   - *Reason*: `multer@1.x` is deprecated; `multer@2.5.0` retains the same Express 4 middleware API (`memoryStorage`, `limits`, `.single()`, `.array()`) with maintained dependencies and Node >=10 support.

3. **ESLint 9 Flat Config + Prettier**
   - *Decision*: Used ESLint 9 (`eslint@^9.39.5`) with flat config (`eslint.config.js`), `@eslint/js`, `eslint-plugin-react`, `eslint-plugin-react-hooks`, `globals`, `prettier`, and `eslint-config-prettier` installed at the repository root, covering `api/`, `server/`, and `client/src/`.
   - *Reason*: `eslint-plugin-react` peer-depends on ESLint up to `^9.7`. Installing at the root allows a single `npm run lint` command across backend, serverless handler, and React frontend without duplicating devDependencies in `client/`.

4. **Client Self-Referencing Dependency Removal**
   - *Decision*: Removed `"requirement-analyzer": "file:.."` from `client/package.json` and synced `client/package-lock.json`.
   - *Reason*: The client does not import the root package; the circular reference was accidental and caused unnecessary install linking.

## Phase 2: Data Model and Migration

1. **Idempotent Legacy Migration via `legacyAnalysisId`**
   - *Decision*: Added optional `workspaceId` and `projectId` to the legacy `Analysis` model, and added a sparse unique `legacyAnalysisId` index on both `Project` and `ProjectVersion`.
   - *Reason*: Ensures `server/scripts/migrate-analyses.js` can be run repeatedly without creating duplicate projects or versions, while preserving backward compatibility for legacy `Analysis` documents.

2. **Token Storage Security (`RefreshToken` and `ShareLink`)**
   - *Decision*: Store SHA-256 hashes (`tokenHash`) rather than raw secret tokens in MongoDB, along with `familyId` on `RefreshToken` for reuse detection during token rotation.
   - *Reason*: Prevents database read compromises from exposing live refresh tokens or share links.

3. **Injectable Migration Logic**
   - *Decision*: `migrateAnalyses()` accepts injectable Mongoose models so idempotency tests run without requiring live MongoDB credentials.

## Phase 3: Authentication and Authorisation

1. **Pure-JS `bcryptjs` at Cost 12**
   - *Decision*: Used `bcryptjs` (cost factor 12) instead of native `bcrypt` to ensure zero native C++ build friction across Windows development and Vercel Linux serverless environments while emitting standard `$2b$12$`/`$2a$12$` hashes.

2. **Cookie Security Flags (`httpOnly`, `SameSite=Lax`, `Secure`)**
   - *Decision*: Access (`ra_access_token`, 15m) and refresh (`ra_refresh_token`, 7d) cookies always set `httpOnly: true` and `sameSite: "lax"`. `secure` is enabled automatically in `NODE_ENV === "production"`, on HTTPS/proxy-terminated requests (`x-forwarded-proto: https`), or when `COOKIE_SECURE=true`, allowing local plain-HTTP dev/testing when not forced.

3. **Workspace Provisioning & Role Boundaries**
   - *Decision*: Public `POST /api/auth/register` creates a fresh `Workspace` with the registrant as `admin`, preventing cross-tenant registration guessing. Workspace `admin` users can create and manage `manager`, `analyst`, and `viewer` accounts via `/api/auth/users`.

4. **Application Factory (`createApp`) for Testability**
   - *Decision*: Wrapped Express setup in `createApp(deps)` in `server/src/app.js` while preserving `export default createApp()`. This enables full HTTP IDOR, RBAC, cookie, and rate-limit tests with injectable in-memory models.

## Phase 4: Project CRUD and History

1. **Analyst Project Scoping**
   - *Decision*: `admin`, `manager`, and `viewer` users can inspect all projects in their workspace; `analyst` users see and edit projects they created or are explicitly assigned to via `assignedUserIds`/`User.assignedProjectIds`. Creating a project as an `analyst` automatically adds it to their assigned projects.

2. **Schema-Agnostic Version Diffs**
   - *Decision*: `diffProjectVersions` supports both legacy v1 results and v2 structured results so migrated projects can be diffed seamlessly against new v2 versions.

## Phase 5: Intake Flow (Existing vs New Project)

1. **Multi-Document Combination Format**
   - *Decision*: Uploaded documents (`files` up to 10, 4 MB each) are extracted in memory and combined with any pasted text using `--- Document: <filename> ---` separators, enforced against the 60,000-character limit. Source file metadata (`filename`, `mimeType`, `sizeBytes`) is stored on `ProjectVersion`.

2. **Mandatory Budget Gate on New-Project Intake**
   - *Decision*: Blank `POST /api/projects` remains allowed for workspace organization, whereas `POST /api/projects` with `initialAnalysis` (new-project intake) requires either a positive budget amount/range (`status: "provided"`) or explicit `status: "not_provided"`, which deterministically injects a `blocking` budget clarification into the saved brief.

## Phase 6: AI Engine v2

1. **Three-Stage Parallel/Sequential Pipeline (`llmV2.js`)**
   - *Decision*: Kept legacy `analyze()` in `llm.js` for backward compatibility with `/api/analyses` and v1 tests, and built `analyzeV2()` in `server/src/services/llmV2.js` splitting generation into parallel Stage A (scope, objectives, features, assets, clarifications) and Stage B (technical requirements, stack, budget, risks, confidence), followed by Stage C (milestones using Stage A's validated scope).
   - *Reason*: Splitting the large v2 payload across smaller JSON calls prevents Vercel 60-second timeouts and keeps each stage schema-validated with up to 1 repair attempt.

2. **Deterministic Milestone Schedule Arithmetic**
   - *Decision*: `computeMilestoneSchedule()` uses 0-based `startDay` and `endDay` offsets (`endDay = startDay + durationDays`) following the critical path of `dependsOn`, so parallel phases accurately reflect wall-clock `totalDurationDays = max(endDay)` while `totalEffortPersonDays` sums task efforts. Frontend phase duration is surfaced explicitly as `"Frontend work completed in N days"`.

3. **Hinglish/Hindi Input Tolerance**
   - *Decision*: Prompts instruct Gemini to interpret English, Hindi, and mixed Romanized Hinglish inputs into structured English fields while copying `sourceQuote` verbatim so NFKC-normalized substring grounding passes cleanly.

## Phase 7: Rich Results UI

1. **Client-Side Legacy Normalizer (`normalizeResultForDisplay`)**
   - *Decision*: Mirror v1-to-v2 display mapping on the client so both saved legacy v1 records and new v2 project briefs render through one modular component tree without mutating stored v1 records.

2. **Print-Friendly Tab Disclosure**
   - *Decision*: Feature tabs (`Requested`, `Existing`, `AI Suggested`) are interactive on screen while `@media print` renders all three feature panes stacked with subheadings so printed/PDF briefs never omit hidden tabs.

## Phase 8: Clarifications Workflow

1. **Re-Analysis Preserves Source & Feeds Authoritative Answers**
   - *Decision*: `POST /api/projects/:id/reanalyse` passes answered/assumed clarifications (`answers`) and accepted AI-suggested features (`acceptedSuggestions`) in delimited context blocks to `analyzeV2` while preserving original `sourceText` so requested-feature quote grounding remains valid. If a budget clarification was answered, `ensureBudgetClarification` does not re-inject a redundant blocking budget question.

## Phase 9: Asset Requests and Uploads

1. **Zero-Disk Storage Adapter Interface (`StorageProvider`)**
   - *Decision*: Implemented `createMemoryStorageProvider`, `createS3StorageProvider` (AWS SigV4), and `createCloudinaryStorageProvider` using pure Node 22 `crypto` + `fetch`, selected via `ASSET_STORAGE_PROVIDER` / env credentials, writing nothing to local disk for Vercel compatibility.

2. **Malware-Safe Upload & Download Policy**
   - *Decision*: Excluded `image/svg+xml` and HTML/script signatures to avoid stored XSS; enforced extension + MIME compatibility, executable header checks (`MZ`/`ELF`), filename sanitization, 4 MB default upload cap (`ASSET_MAX_BYTES`), and `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` + `Content-Security-Policy: sandbox` on signed downloads.

## Phase 10: Editing, Exports, and Integrations

1. **Serverless PDF (`pdfkit`) & DOCX (`docx`) Exports**
   - *Decision*: Chose pure-JS `pdfkit` and `docx` libraries rather than headless Chromium/Puppeteer so PDF and Word exports generate cleanly inside Vercel's 60-second serverless Node functions with zero native binary dependencies.

2. **Immutable Brief Revisions on Manual Edit**
   - *Decision*: `PUT /api/projects/:id/versions/:vid` creates a new `ProjectVersion` (`mode: "manual_edit"`, `editedBy`) rather than mutating the original version, preserving full diff history and recomputing milestone schedule totals deterministically.

3. **Env-Gated PM Integrations**
   - *Decision*: Jira, Trello, Notion, and Linear buttons stay completely hidden in the UI unless `GET /api/integrations/status` reports the required credentials configured in environment variables.

## Phase 11: Sharing, Collaboration, and Audit

1. **Client Share Link Redaction by Default**
   - *Decision*: `buildClientSharePayload` strips internal comments, `sourceText`, `sourceFiles`, internal notes, `risks`, `budgetAnalysis`, `assumptions`, `confidence`, and `features.suggested` unless the link creator explicitly enables `includeRisks`, `includeBudget`, or `includeInternal`. Share tokens are stored as SHA-256 hashes and verified via `POST /api/share/:token/access` or `x-share-password` (never query-string passwords).

## Phase 12: Quality, Performance, and Observability

1. **In-Request SSE Streaming for Vercel Serverless**
   - *Decision*: Used single-request Server-Sent Events (`Accept: text/event-stream`) rather than background job workers after response end, keeping streaming progress 100% compatible with Vercel serverless functions and `maxDuration: 60`. Standard JSON clients continue receiving `201` JSON responses.

2. **Audit-Backed Daily Quotas**
   - *Decision*: Computed daily per-user and per-workspace analysis counts from `AuditLog` entries since `00:00:00 UTC` rather than adding separate mutable counter tables, keeping quota enforcement atomic and stateless across serverless invocations.

3. **PII/Secret Detection Before AI Submission**
   - *Decision*: Client-side `scanAndRedactPII` warns immediately before submission and offers one-click redaction; server-side `redactPii: true` additionally strips secrets/Luhn-valid card numbers after extracting uploaded PDF/DOCX/TXT documents.
