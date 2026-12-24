# Open-source readiness — NOT READY YET

Status date: 2026-12-22 · version 0.1.0.

- package: **`dsh-codex-handover`**
- author: **saxon**
- repository: <https://github.com/Saxon0710/dsh-codex-handover>
- license: MIT

This is a working local prototype. Linux was verified with Node 24 under WSL Ubuntu 24.04 (42/42 tests); Windows 42/42; macOS passed an earlier CI run with fewer tests (current 42-test macOS CI is queued/unconfirmed). Verified with DSH `0.3.0-rc.4`
(desktop profile) and Codex rollouts `0.171.0-alpha.13.2` / `0.179.0-alpha.5.1`
(`history_mode: paginated`). It is **not yet a public release**.

## Metadata (filled)

- `name` is `dsh-codex-handover`; the client module id and the
  `cordis.patch.yml` row name were updated to match.
- `author`, `homepage`, `repository`, `bugs` point to saxon /
  `Saxon0710/dsh-codex-handover`.
- The npm registry returned 404 for `dsh-codex-handover` on 2026-12-22, but
  this does not reserve the name.
- Pushed to GitHub (`Saxon0710/dsh-codex-handover`, branch `main`). GitHub Actions
  workflows have passed on windows-latest / ubuntu-latest / macos-latest (Node 24);
  see the repository Actions for the latest runs.

## What is done (P0 hardening)

- **License / metadata / docs** — MIT `LICENSE`; `README.md` + `README.en.md`;
  example paths and thread ids in the package are generic placeholders.
- **Tests + CI** — 42 zero-dependency `node:test` tests with synthetic,
  de-identified fixtures (29-line rollout + temp git worktree + temp
  `state_5.sqlite`; plus zstd-compressed, legacy-history and 0.172.0-minor
  variants); `npm test`; `npm run test:coverage` (Node built-in coverage, thresholds lines ≥70% / branches ≥50% / functions ≥80%; currently ~77% / 63% / 89%); `.github/workflows/ci.yml` (windows-latest / ubuntu-latest / macos-latest, Node 24).
  An earlier workflow run passed on GitHub for all three OS (run 50953116272, Node 24, fewer tests); recent runs had windows/ubuntu success while macOS was queued/cancelled by the runner.
- **Robustness** — idempotent import by snapshot key (sha256 of rollout +
  size/mtime/lastOrdinal); `forceNew` / `--new`; manifest written before the
  session (`importState: preparing` → `complete` / `failed`); a created session
  is archived best-effort on failure; import cancellation (`AbortController` +
  signal checks); source drift in `codex_archive_info` / `manage list`;
  hard per-thread handover owner lock (atomic O_EXCL; forceTakeover override; unlock and release on archive)
  + Codex thread-writer activity detection (live pid or mtime < 15 min).
- **Search / reading** — archive search uses a lazy FTS5 trigram sidecar (`search.sqlite`)
  for queries ≥3 chars with linear fallback for short queries / missing index; `reindex` in
  manage; zstd reads use a bounded LRU cache; preview + import are cancellable;
  conservative `isError` inference from explicit non-zero exit codes; 42 tests with
  robustness fixtures.
- **Platform / format guard** — Windows / macOS / Linux are supported (`os: ["win32","darwin","linux"]`; POSIX `normKey` is case-sensitive + realpath-canonicalized; POSIX path-literal / attachment scanning). Linux was verified under WSL Ubuntu 24.04 + Node 24; macOS passed the tests on GitHub Actions macos-latest (run 50953116272). `codexCompat()` blocks a different major.minor
  Codex line than the tested `0.171` / `0.179` lines (override: `allowUntestedCodexVersion`),
  same-line patches / non-`paginated` history modes only warn.
- **Permissions / context** — archive tools are hidden from agents without a
  handover manifest (`agent.ctx.tools.restrict`); `manage archive` only
  accepts manifest-backed sessions; `continue` injects the reminder + facts
  via `agent.inject()` and sends the original prompt unchanged.
- **a11y (code only)** — focus trap + focus restore, `aria-describedby`,
  heading semantics, `aria-busy`, progressbar `aria-valuetext`.
- **zstd archives + compat fixtures** — `archived_sessions/*.jsonl.zst` are read
  through Node zlib zstd (needs Node ≥ 22.15; engines updated): index offsets are
  byte offsets in the decompressed text, `codex_archive_read` / `archive_search`
  work on them, manifest records `compression: "zstd"` / `uncompressedSize`.
  A real 0.169 archived thread previewed and was blocked by the version guard as
  expected; a 0.172.0 fixture is blocked unless `allowUntested` is set; a
  `history_mode: legacy` same-shape fixture only warns.
- **Codex 0.179 support** — 13 local 0.179 threads parsed cleanly; forked/attached threads start at a non-zero ordinal (e.g. 61133). Archive index lookup is by record `o` (binary search), not by array index; a fork-range warning is emitted.
- **Rename e2e (Host side)** — after renaming to `dsh-codex-handover`: preview ok,
  import created a new session (manifest `complete`), repeat import returned it
  (`deduplicated: true`), `continue` ran a turn and the model called
  `codex_archive_info` successfully; reminder was injected as a separate
  message and the prompt stayed unchanged.

## Still required before a public release (blocking)

1. **GUI pass after the rename / last changes.** Host-side e2e was re-run on
   the renamed package: `codex_handover_preview` → `codex_handover_import`
   (new session, manifest complete) → repeat import (deduplicated) →
   `codex_handover_continue` (the model called `codex_archive_info`) — all ok.
   The Client dialog (preview card / progress / success / open session) was
   not re-screenshotted after the rename; the visual / keyboard checks below
   are still open.
2. **Compatibility data.** See the compatibility / version matrix in README.
   zstd archives and a 0.172 / legacy fixture exist; `history_mode: legacy` has no
   real sample, other Codex minor lines are refused by default (the 0.172 fixture is
   refused; 0.179.0-alpha.5.1 is now tested), and only DSH 0.3.0-rc.4 has been tested.
3. **macOS / Linux runtime coverage.** macOS passed the 42-test suite on GitHub Actions
   macos-latest (run 50953116272); Linux was verified under WSL locally. Neither has
   a real DSH Host / GUI e2e on macOS or Linux yet.
4. **Visual / interaction checks.** English UI, light theme, keyboard
   flow and screen-reader output were not exercised (a Computer Use approval
   timed out; visual verification was skipped). No axe scan.

## Known fidelity limits (documented in README)

Encrypted reasoning (~98% of reasoning items) and encrypted compaction
summaries are unreadable; Codex developer instructions are dropped; `isError`
is a conservative heuristic from explicit non-zero exit-code markers; step splitting is heuristic; historical Codex tool names may
mislead the model; `codex_archive_search` uses an FTS5 trigram index for queries ≥3 chars
(short queries fall back to a linear scan); the lock is a per-thread owner lock with
`forceTakeover` override (Codex activity detection is best-effort); import is not a
transaction (DSH has no delete API — failures archive best-effort).

## What is not in this repository

The author's local investigation / verification notes (personal paths,
intranet addresses, session ids, screenshots) are **not** part of this
repository; only the plugin package, tests, CI and this documentation are.
