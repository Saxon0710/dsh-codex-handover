# dsh-codex-handover

[中文 README](README.md) | English

> **Status: early 0.1.0 prototype — Windows / macOS / Linux support (Linux verified 23/23 under WSL Ubuntu 24.04 + Node 24; macOS 23/23 on GitHub Actions macos-latest (CI run 50953116272)); tested with DSH 0.3.0-rc.4 and Codex 0.171 alpha. Not yet ready for an open-source release.** See `OPEN-SOURCE-STATUS.md` and `docs/ARCHITECTURE.md`.

Take a **read-only snapshot** of a local Codex worktree thread and continue it as a native DSH Session (the working directory stays the same worktree), with a read-only archive of the full original thread for on-demand lookup.

- Entry points: `/codex-takeover` e.g. `/codex-takeover preview <path>`; `codex_handover_preview` / `codex_handover_import` tools; a **“Take over Codex”** button at the sidebar foot that opens a dialog.
- Dialog: worktree path (typed, or via “Choose folder…”) + optional thread id → read-only preview card → confirm → staged progress bar + percentage → success card → “Open new session”.
- Inside an imported session: `codex_archive_info`, `codex_archive_search`, `codex_archive_read`.
- Management/automation: `codex_handover_manage` (list imports / archive a session), `codex_handover_continue` (resume an imported session and send one prompt).
- Codex data (`~/.codex`) is only read; no changes to Codex data; git is untouched; Codex permissions/models/tools are not inherited.
- UI strings: Chinese / English through DSH `ctx.locale` (namespace `codex-handover`).

## Usage

From any DSH session:

```text
/codex-takeover preview "<path to your Codex worktree>"
/codex-takeover import  "<path to your Codex worktree>"
```

A Codex worktree usually looks like `C:\Users\<you>\.codex\worktrees\<id>\<project>` on Windows or `~/.codex/worktrees/<id>/<project>` on macOS / Linux / WSL — copy it from Codex Desktop.

Or let the agent call `codex_handover_preview` → user confirms → `codex_handover_import`.

- **preview** is read-only: worktree → `<gitdir>/codex-thread.json` (`ownerThreadId`) → `~/.codex/state_5.sqlite` `threads` row → rollout JSONL. Returns the thread, snapshot (ordinals / lines / bytes / sha256), git state, warnings and the `latest-window` seed estimate. Writes nothing.
- **import** reads the same snapshot, creates a native DSH Session and writes the archive sidecar.
  - Target working directory = the given worktree (can be overridden with `--cwd <dir>` or in the dialog).
  - Seed = the `response_item` window after the last `compacted` (tool outputs capped at `maxOutput` chars each) + the user messages retained by Codex compaction (verbatim) + a DSH-generated handover memo (clearly marked as not original text, with a Q/A “authoritative facts” block).
  - New session id is `session-<uuid>`, title `Codex · <original thread title>`; attached to a Workspace (creating a `… (Codex)` Workspace when the directory has no record yet).
  - Reuses DSH's own path: `sessionData.create(id, {cwd, createdAt, isSeeded:false}, {seed})` → `agents.createFromData(data, {mode:'create'})` → `dispose()` → `workspace.attachSession(id)`. The seed is validated by DSH's own `sessionData.create`.
- Archive sidecar: `$DSH_HOME/storages/codex-handover/<dshSessionId>/manifest.json` and `index.jsonl` (a lightweight ordinal → rollout byte-offset index; the original rollout is not copied).
- Host routes (owner-only, callable from the page): `POST /api/codex-handover/preview` (JSON) and `POST /api/codex-handover/import` (NDJSON stream: `{type:'progress', phase, percent}` lines followed by one `{type:'outcome', outcome}` line).

## Archive tools inside the imported session

| Tool | What it does |
|---|---|
| `codex_archive_info()` | source thread, rollout snapshot fingerprint, import options, seed stats |
| `codex_archive_search({query, limit})` | case-insensitive substring search across the **whole** original thread; returns ordinal, timestamp, kind and a snippet |
| `codex_archive_read({ordinal})` / `({from, to})` | read the original entry: message text, tool inputs and outputs (full; display clipped by `maxChars`), readable reasoning summaries; encrypted reasoning is marked unreadable |

These tools are registered globally but hidden from any agent WITHOUT a handover manifest: on `agent/created` (and for existing live agents when the plugin loads) the plugin calls `agent.ctx.tools.restrict({deny:[...]})`. A normal session calling them gets `unknown tool "codex_archive_info"` (observed); manifest-backed imported sessions keep them.

`codex_handover_preview` / `codex_handover_import` are global tools. `codex_handover_import` **really creates a session** — call it only when the user explicitly asks to take over.

`codex_handover_continue({sessionId, prompt})` resumes the session under the profile default model (`agentDefaultModel.currentSelection()`), injects a handover reminder + the session's authoritative facts via `agent.inject()` (does NOT change the user's original text), then sends the original prompt with `agent.followup()`. Falls back to prefixing only if `agent.inject` is unavailable.

`codex_handover_manage({action:'list'})` lists manifest-backed imports (with diagnostics); `{action:'archive', sessionId}` archives a session through the workspace registry (reversible). It currently does **not** verify that the session id belongs to this plugin.

## Defaults / limitations (honest boundaries of the current version)

- `latest-window`: the window after the last compaction. A thread without compaction uses its whole history (may exceed the budget; import then refuses and asks to lower `maxOutput` or raise `budget`).
- Not imported: Codex `developer` messages, `additional_tools`, telemetry (token_count / token_usage_record / world_state / item_completed), `<environment_context>`, injected `AGENTS.md` (DSH loads its own instructions from the working directory), Codex models / approvals / sandbox / tools.
- Unreadable: `reasoning.encrypted_content` (most items are ciphertext only) and the encrypted `compaction` summary.
- `isError` is always false (errors are not inferred from output text); assistant commentary / phase is lost; step splitting is heuristic.
- Historical tool names (exec / wait / ask …) are not available in DSH — the model may try to call them (observed: unknown tool).
- No write-back, no two-way sync, no automatic git checkout/switch/merge. A detached HEAD triggers a warning and is left as-is by design.
- Concurrency / ownership is **advisory, not a hard lock**: `codexActivity` warns when `~/.codex/thread-writer-locks/<threadId>.lock` exists or the rollout was written within the last 5 minutes; the DSH-side `storages/codex-handover/locks/<threadId>.json` records the handover session and warns on a later import/handover of the same thread (does not block). The user still has to make sure Codex has stopped.
- **Automatic drift notice**: when an imported session is resumed and the source rollout size/mtime changed, `agent/created` injects a [DSH drift notice] via `agent.inject` into the next step; `codex_archive_info` / `codex_handover_manage list` also report `drift.changed`. It does not block using the old snapshot.
- Idempotency: importing the same snapshot (rollout path + size + mtime + lastOrdinal + sha256) returns the existing session (`deduplicated: true`); `forceNew` / `--new` forces a new one. A changed source is a new snapshot → a new session, with a `supersedes` note. Import is not a transaction: the manifest is written first (`importState: preparing`), failures mark it `failed`, and a created session is archived on a best-effort basis (DSH has no delete API; a manual archive may still be needed).
- Cancellation: during import the dialog shows a “Cancel import” button (AbortController) → the request aborts → `analyzeRollout` / stages check the signal and throw AbortError (a session already created goes through the failed-path archive attempt). Preview still cannot be cancelled.
- **Platform support: Windows / macOS / Linux** (package.json `os: ["win32","darwin","linux"]`; `apply()` only rejects unknown platforms). On POSIX `normKey` uses `path.posix` and is **case-sensitive** (no lower-casing) and resolves realpaths before comparing; path-literal scanning and attachment paths are platform-specific (Windows drive-letter regex or POSIX absolute paths). `archived_sessions/*.jsonl.zst` is supported: Node ≥22.15 zlib zstd; index offsets are byte offsets into the decompressed text; manifest records compression:"zstd" and uncompressedSize. **Windows and Linux (WSL Ubuntu 24.04 + Node 24) were verified locally 23/23; macOS also passed 23/23 on GitHub Actions macos-latest (CI run 50953116272).** WSL: DSH + Codex both inside WSL = Linux; Codex on Windows with DSH inside WSL needs a cross-OS path mapping (C:\ → /mnt/c) that is not supported. DSH was only tested with `0.3.0-rc.4` (desktop profile).
- **Codex version guard**: when `session_meta.cli_version` is outside the tested `0.171` line (actually tested: `0.171.0-alpha.13.2`), preview warns and import **refuses by default**; override with `allowUntestedCodexVersion` (profile config) / `--allow-untested` / the tool argument. Other patches/prereleases in the same line only warn; a `history_mode` other than `paginated` warns (the legacy fixture is same-shape synthetic only — no real sample); a missing `session_meta` / `cli_version` warns.
- Models / preset: imported sessions carry no `agentOptions` (same as the official DeepSeek chat import); they rely on the DSH default or user selection. Direct resume without a default model fails with `has no provider/model`.
- Dialog: zh/en i18n; “Choose folder…” button; a real staged progress bar (analyze 1→58% by bytes read, seed 62%, create 64→79%, agent 80→87%, attach 89→92%, archive 93→100%); preview is still a spinner. Light theme, English UI and full keyboard/a11y flows have not been systematically verified.
- `codex_archive_search` scans the whole rollout linearly (235 MB here); no FTS index.
- Verified manually only on the author's machine (user screenshots + AskHuman confirmations). **No automated tests / CI.**

## Configuration

`cordis.patch.yml` row `codex-handover`:

| Field | Default | Meaning |
|---|---:|---|
| `budget` | 450000 | latest-window seed character budget; import refuses above it |
| `maxOutput` | 4000 | per-tool-output char cap inside the seed (full text stays in the archive) |
| `signalCalls` | 400 | how many recent tool-call inputs preview scans for working-directory signals |
| `allowUntestedCodexVersion` | false | allow importing a Codex rollout outside the tested 0.171 line (default: refuse) |

## Dependencies

No npm dependencies (Node's built-in `node:sqlite` is only used for `state_5.sqlite`, and missing support degrades to rollout-only parsing). No DSH package imports; everything goes through Cordis services (Host: `tools`, `commands`, `sessionData`, `agents`, `workspaceRegistry`, optional `connection`; Client: `slots`, `uiWorkspace`, `sessions`, `locale`).

## License

MIT, see [LICENSE](LICENSE). Not affiliated with OpenAI / Codex; Codex is an OpenAI product name.

## Notes for publishers

- Metadata is filled: `name` = `dsh-codex-handover`, `author` = saxon, repository = https://github.com/Saxon0710/dsh-codex-handover ; see `OPEN-SOURCE-STATUS.md` for what is still missing before release.
- The public repository contains only the plugin package, tests and CI. The author's local investigation/verification notes (personal paths, intranet addresses, session ids, screenshots) are **not** part of it.

## Development / tests

```powershell
npm test          # or: node --test
```

- Zero dependencies: Node's built-in `node:test` + `node:assert`; requires Node ≥ 22.15 (`node:sqlite`, zlib zstd) and `git`.
- Tests use a **synthetic fixture** (`tests/helpers/fixture.mjs`: a 29-line synthetic rollout, a temp git repo + detached worktree, and a temp `state_5.sqlite`); they never touch the real `~/.codex`.
- 20 tests cover: rollout analysis (user-message classification / reasoning visibility / compaction / unpaired calls), `composeMemo` authoritative facts, `buildSeed` event structure (seq / time / surfaceOp / tool-call↔result pairing / truncation / synthetic results / readable reasoning only), `estimateSeed`, index ordinal→byte-offset alignment, title byte cap, the `codexCompat` version guard, worktree + state_5.sqlite resolution (detached, branch ahead, ambiguity refusal), `importTarget` against fake DSH services, manifest/index/lock writes, idempotency / forceNew, failure cleanup and signal abort, zstd compressed rollouts (analysis / index offsets / import / read / search), a `legacy` history_mode fixture, another minor line (`0.172.0`: blocking + allowUntested) and a thread-only preview without a worktree.
- CI: `.github/workflows/ci.yml` (windows-latest, ubuntu-latest, macos-latest, Node 24; syntax check + `npm test`). CI does not run a real-DSH e2e. A real `archived_sessions/*.jsonl.zst` preview was checked (an older 0.169 thread is refused by the version guard as expected); legacy only has a same-shape synthetic fixture.