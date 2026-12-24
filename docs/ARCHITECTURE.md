# Architecture

`dsh-codex-handover` takes a read-only snapshot of a local Codex worktree
thread and continues it as a native DSH Session whose working directory is the
same worktree. The full original thread stays available through a read-only
archive sidecar.

## Data flow

1. **Worktree** → `<gitdir>/codex-thread.json` carries `ownerThreadId`.
2. **Codex state** → `~/.codex/state_5.sqlite` `threads` row → `rollout_path`
   (a JSONL rollout). An explicit `threadId` can bypass step 1.
3. **Analysis** (`lib/codex.mjs` → `analyzeRollout`) streams the rollout once:
   ordinal continuity, user-message classification (real user vs AGENTS.md vs
   environment context), reasoning visibility, tool-call pairing, compaction
   windows, last real user/assistant message, format version.
4. **Preview** — estimate the latest-window seed (`estimateSeed`) and return
   warnings (detached HEAD, branch ahead, pending tool calls, source drift,
   Codex activity, untested version, …).
5. **Seed** (`buildSeed`) — the `response_item` window after the last
   `compacted` (tool outputs capped per item), the user messages retained by
   Codex compaction, and a generated handover memo with a Q/A “authoritative
   facts” block. The seed is a normal DSH event log: `turn/start`, `step/start`,
   `system/message`, `user/message`, `assistant/message` (text / reasoning /
   tool-call blocks), `tool/call`, `tool/result`, `step/end`, `turn/end`,
   `session/title`.
6. **Import** (`index.js` → `importTarget`) writes the archive sidecar
   (`importState: preparing`), then
   `sessionData.create(sessionId, meta, {seed})` →
   `agents.createFromData(data, {mode:'create'})` → `dispose()` →
   `workspaceRegistry.resolveByPath/create` → `attachSession(sessionId)`, and
   finally marks the manifest `complete`.
7. The Client dialog (`client.js`) calls the owner-only Host routes
   `POST /api/codex-handover/preview` (JSON) and
   `POST /api/codex-handover/import` (NDJSON progress lines + one outcome line).

## Files

| File | Role |
|---|---|
| `index.js` (Host) | tools, slash command, HTTP routes, import orchestration, manifest/lock I/O |
| `lib/codex.mjs` | path/git/state parsing, rollout analysis, seed builder, estimates, version guard |
| `client.js` | sidebar footer button + dialog (React via DSH slots, i18n, progress, cancel) |
| `locale/zh.json`, `locale/en.json` | UI strings |
| `cordis.patch.yml` | profile patch: row config (`budget`, `maxOutput`, `signalCalls`, `allowUntestedCodexVersion`) |
| `tests/` | `node:test` suite + synthetic fixture helper |

## Sidecar archive

Under `$DSH_HOME/storages/codex-handover/<sessionId>/`:

- `manifest.json` — snapshot fingerprint (rollout path, size, mtime, sha256,
  first/last ordinal), import options, seed stats, authoritative facts, git
  snapshot, warnings, `importState` (`preparing` / `complete` / `failed`),
  `importKey`, `supersedes`, `workspaceId`, `cleanup`/`cleanupError`.
- `index.jsonl` — one record per rollout line: ordinal → byte offset + length.
- `search.sqlite` — lazy FTS5 trigram search index over the described lines (created on
  first query ≥3 chars; rebuilt on `manage reindex` or when the source sha changes;
  short queries / missing index fall back to a linear scan).

No copy of the rollout is made. Under `.../locks/<threadId>.json` the plugin
records the per-thread handover owner (`sessionId`, v2, pid, time, last ordinal);
imports are refused while another owner holds it unless `forceTakeover` is set,
and `manage archive` / `manage unlock` release it. A Codex-side
`~/.codex/thread-writer-locks/<threadId>.lock` is treated as active when a live
pid is parsed from it or its mtime is < 15 minutes old.

## Guards and robustness

- **Platform**: Windows / macOS / Linux (`os: ["win32","darwin","linux"]`). `normKey` is case-sensitive
  POSIX path normalization with realpath canonicalization on POSIX and lower-cased win32
  normalization on Windows; path-literal and attachment scanning have POSIX branches.
  Linux was verified under WSL Ubuntu 24.04 + Node 24; macOS passed an earlier CI run (run 50953116272, with fewer tests); the current 42-test macOS result is pending the runner.
- **Version guard** (`codexCompat`): tested CLI `0.171.0-alpha.13.2` / `0.179.0-alpha.5.1` / lines
  `0.171`, `0.179` / `history_mode: paginated`. A different major.minor line blocks
  import unless `allowUntestedCodexVersion` (config, tool arg, `--allow-untested`,
  route body); same-line patches and other history modes only warn.
- **Idempotency**: `importKey` = sha256(rollout path | size | mtimeMs |
  lastOrdinal | sha256(file)). Re-importing the same snapshot returns the
  newest non-failed manifest's session (`deduplicated: true`); `forceNew` /
  `--new` bypasses.
- **Failure handling**: manifest is written before the session; if the session
  exists and a later step fails, the plugin best-effort calls
  `workspaceRegistry.archiveSession(sessionId)` and records the outcome. DSH
  has no delete API.
- **Cancellation**: the dialog aborts the fetch; `analyzeRollout` and the import
  stages check the signal and throw `AbortError`.
- **Drift**: `sourceDrift(manifest)` compares size/mtime. Reported by
  `codex_archive_info` and `codex_handover_manage list`; when an imported agent
  is resumed with drift, `agent/created` injects a drift notice.
- **Agent scope**: archive tools are registered globally but every agent
  without a handover manifest gets `agent.ctx.tools.restrict({deny:[...]})` on
  `agent/created` (and for live agents when the plugin loads).
- **Continue**: `agent.inject()` adds the handover reminder + authoritative
  facts as context; the original prompt is sent unchanged via `agent.followup()`
  (prefix fallback only if `inject` is unavailable).

## Tests

`npm test` runs `node --test` (zero dependencies, Node ≥ 22.15 for `node:sqlite` + zstd):
`tests/helpers/fixture.mjs` builds a 29-line synthetic rollout, a temp git
repository + detached worktree, and a temp `state_5.sqlite`; converter tests
cover analysis, seed structure, estimates, index offsets, title truncation and
the version guard; importer tests use fake DSH services to cover import,
manifest/index/lock writes, idempotency/forceNew and failure cleanup. `npm run test:coverage`
enforces Node built-in coverage thresholds (lines ≥70%, branches ≥50%, functions ≥80%).
CI: `.github/workflows/ci.yml` (windows-latest / ubuntu-latest / macos-latest, Node 24; passed: run 50953116272).

## Known limits

See `README.md` / `README.en.md` (“limitations”) and `OPEN-SOURCE-STATUS.md`:
encrypted reasoning and compaction summaries are unreadable, developer
instructions are not seeded, `isError` is a conservative heuristic from explicit
non-zero exit-code markers, step splitting is heuristic, archive search is a
scan (FTS5 trigram for ≥3 chars), history tool names may mislead the model, and the
per-thread lock is owner-based with forceTakeover. macOS was verified via CI tests
(run 50953116272) and Linux under WSL; there is
no real-DSH end-to-end test in CI, and coverage thresholds are enforced by
`npm run test:coverage`.
