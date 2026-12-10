# Baseline Snapshot

Recorded before starting Phase 1 upgrades.

## Environment

- **Node.js**: v22.20.0
- **npm**: 10.9.3
- **OS**: Windows

## Test Suite (`npm test`)

Command: `node --test "server/tests/*.test.js"`

- **Total tests**: 24
- **Passed**: 24
- **Failed**: 0
- **Duration**: ~1.09s
- **Files covered**:
  - `server/tests/app.test.js` (5 tests: JSON 404, no-store/no-etag headers, invalid ID 404, empty text 400, malformed JSON 400) — uses real `http.createServer(app)` + loopback `fetch` to `127.0.0.1`
  - `server/tests/export.test.js` (2 tests: Markdown output and empty section markers)
  - `server/tests/ingest.test.js` (4 tests: TXT decoding, unsupported type 400, empty file 400, malformed PDF 400)
  - `server/tests/llm.test.js` (5 tests: grounded response, invalid JSON retry, ungrounded quote retry, max attempts `AnalysisError`, empty input rejection)
  - `server/tests/schema.test.js` (4 tests: priority normalization, invalid priority rejection, prototype property safety, full schema validation)
  - `server/tests/verify.test.js` (4 tests: grounded quote, whitespace/case tolerance, invented quote detection, empty quote detection)

Note: In sandboxed environments that block TCP loopback `connect` (`EACCES 127.0.0.1`), `app.test.js` requires loopback networking permissions. Pure unit tests (`export`, `ingest`, `llm`, `schema`, `verify`) require no network or DB access.

## Client Build (`npm run build`)

Command: `npm run build --prefix client` (`vite build`)

- **Vite version**: 5.4.21
- **Modules transformed**: 38
- **Outputs**:
  - `client/dist/index.html`: 0.42 kB (gzip: 0.28 kB)
  - `client/dist/assets/index-B4ii3vN-.css`: 11.62 kB (gzip: 3.37 kB)
  - `client/dist/assets/index-CP6kb7uJ.js`: 172.88 kB (gzip: 55.82 kB)
- **Result**: Success (~680–756ms)

## Baseline Gaps & Known Defects

1. **Priority CSS mismatch**: `client/src/components/ResultView.jsx` generates `.priority-must`, `.priority-should`, `.priority-could`, `.priority-won-t`, while `client/src/styles.css` defines `.priority-must-have`, `.priority-should-have`, `.priority-could-have`, `.priority-won-t-have`. Priority badges currently fall back to default `.priority` styling without MoSCoW color distinction.
2. **Self-referencing client dependency**: `client/package.json` includes `"requirement-analyzer": "file:.."`.
3. **Deprecated multer**: `package.json` uses `multer@^1.4.5-lts.1` (1.x is deprecated).
4. **No lint/format tooling**: No ESLint or Prettier configuration or `npm run lint` script.
5. **No authentication, workspace isolation, rate limiting, project/versioning models, structured v2 schema, or multi-format exports**.
