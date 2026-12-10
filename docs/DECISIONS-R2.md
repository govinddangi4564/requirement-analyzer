# Round 2 Architectural Decisions (`docs/DECISIONS-R2.md`)

## R0 Decisions

1. **Git branching:** Round 2 work proceeds on the dedicated `round-2` branch branched from `main` (`e960b36`), preserving the Round 1 baseline.
2. **Reality-first baseline:** The pre-work audit (`docs/AUDIT.md`) revealed that `recharts`, `mermaid`, a dark theme toggle, and a Settings/Analytics page were not yet present in `main`. We will add `recharts` and `mermaid` additively inside `client/`, add an optional `[data-theme="dark"]` palette without altering any default `:root` light-mode tokens, and create a lazy-loaded `/settings` route in the existing header nav only when Round 2 features requiring settings are active.
3. **Feature flags architecture:**
   - All 10 Round 2 flags (`FEATURE_BACKLOG`, `FEATURE_PRICING`, `FEATURE_PROPOSAL`, `FEATURE_DIAGRAMS`, `FEATURE_QUALITY`, `FEATURE_ASSISTANT`, `FEATURE_MULTISOURCE`, `FEATURE_APPROVALS`, `FEATURE_NOTIFICATIONS`, `FEATURE_TEMPLATES`) will be parsed centrally by a helper module (`server/src/config/featureFlags.js`), defaulting to `true` in `.env.example` (and enabled by default unless explicitly set to `"false"` / `"0"` / `"off"` so tests and local runs mirror production defaults cleanly, while supporting explicit `"false"` overrides via env or `createApp({ featureFlags })`).
   - Backend route guards (`requireFeature(flagName)`) return HTTP `404` `{ error: "Feature not enabled." }` when a flag is disabled.
   - Public-to-authenticated `GET /api/features` returns the active flag map so the React shell (`App.jsx` / context) hides disabled tabs and entry points without hardcoding env vars at build time.
4. **Contract invariance:** All existing response fields in `/api/health`, `/api/auth/*`, `/api/projects*`, `/api/projects/:id/versions*`, `/api/projects/:id/diff`, `/api/analyses*`, `/api/projects/:id/assets*`, `/api/projects/:id/share`, `/api/share/:token`, `/api/audit-logs`, `/api/integrations/status`, and `normalizeResultForDisplay` are locked by `server/tests/contract.r2.test.js` and must never break across Phases R1–R12.
5. **In-memory test storage:** Round 2 models introduced in R1–R10 will be added to `createMemoryModels()` in `server/tests/helpers.js` so full HTTP integration and IDOR tests run fast with zero MongoDB or Gemini network dependencies.
6. **ESM / PowerShell / Windows verification:** All tests remain standard Node `node --test` ESM suites with injectable AI generators (`generate` / `analyzeFn`), passing offline.

## R1 Decisions (Backlog Generator & Exports)
1. **Backlog CSV Column Contracts (`GET /api/projects/:id/versions/:vid/backlog/export.csv?format=`):**
   - `format=jira` (default): `Issue Type,Summary,Description,Story Points,Priority,Epic Name,Epic Link,Labels,Status,Linked Feature,Linked Phase,Acceptance Criteria`
   - `format=linear`: `Title,Description,Priority,Estimate,Labels,Status,Parent Issue`
   - `format=trello`: `List,Card Name,Description,Labels,Checklist Items`
2. **Parallel per-epic generation:** `generateBacklogFromVersion` makes one planning call (`backlog_epics`) followed by parallel per-epic calls (`Promise.all`) to generate user stories and tasks within Vercel's 60-second limit.
3. **Charts library:** Installed `recharts@^2.15.0` inside `client/` cleanly as the project is on React 18.3.1.


## R2–R11 Engineering Decisions

- **R2–R3 Pricing & Documents**: Cost math converts decimal display amounts to integer minor units (`toMinorUnits`, `percentOfMinor`) to eliminate floating-point drift across INR/USD/EUR/GBP currencies; document generators inject pricing/schedule values in code while legal sections render explicit `"Requires legal review"` markers.
- **R4 Diagrams**: Installed `mermaid` client-side with React ErrorBoundary + parse-error fallback to raw Mermaid source and structured API/DB entity tables; dynamic chunk loading keeps initial SPA payload compact (`139.03 kB` / `32.64 kB` gzip entry chunk after R11 chunk splitting).
- **R5–R7 Quality, Assistant & Multi-Source**: Requirement ambiguity/completeness uses deterministic keyword/checklist rules before optional AI rewrite hints; SSRF checks (`ssrf.js`) inspect resolved DNS IPs before connecting and disable automatic redirects (`redirect: "manual"`), rejecting internal network hops.
- **R8–R9 Approvals & Notifications**: `ApprovalRecord` enforces append-only immutability via Mongoose `pre("updateOne" | "updateMany" | "findOneAndUpdate")` hooks. Webhook retries avoid unbound post-response timers to respect Vercel serverless lifecycle, exposing `POST /api/webhooks/process-retries` protected by `CRON_SECRET`.
- **R10 Templates**: Workspace terminology (`phase` vs `sprint`), currency, contingency, preferred stack, and output language extend `Workspace.settings` cleanly without breaking workspaces lacking explicit settings.
- **R11 Operations & Security**:
  - Added optional zero-dependency Sentry envelope/store reporters (`server/src/services/errorReporting.js`, `client/src/utils/errorReporting.js`) dormant unless `SENTRY_DSN` / `VITE_SENTRY_DSN` is set.
  - Added `<ChartAccessibilitySummary>` collapsible semantic data tables beneath all Recharts visualizations and fixed dark-mode notification badge contrast (`#b91c1c` with `#ffffff`).
  - Documented `npm audit` CI policy allowing pinned major dependencies (`mongoose@8` transitive `mongodb` and `zod@3`) with code-level mitigations (`MONGODB_URI` secret-only config, `200kb` payload limit, Zod `.max()` bounds) until a dedicated major-version upgrade window.
