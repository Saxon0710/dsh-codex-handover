# Open-source readiness — NOT READY YET

Status date: 2026-12-22 · version 0.1.0.

This is a working local prototype, verified on Windows with DSH `0.3.0-rc.4`
(desktop profile) and Codex rollout `0.171.0-alpha.13.2`
(`history_mode: paginated`). It is **not yet a public release**.

## What is done (P0 hardening in the author's workspace)

- **License / metadata / docs** — MIT `LICENSE`; `author`, `keywords`;
  `README.md` + `README.en.md`; example paths and thread ids in the package are
  generic placeholders.
- **Tests + CI** — 15 zero-dependency `node:test` tests with a synthetic,
  de-identified fixture (29-line rollout + temp git worktree +
  temp `state_5.sqlite`); `npm test`; `.github/workflows/ci.yml`
  (windows-latest, Node 24). The workflow has **not** run on GitHub yet.
- **Robustness** — idempotent import by snapshot key (sha256 of rollout +
  size/mtime/lastOrdinal); `forceNew` / `--new`; manifest written before the
  session (`importState: preparing` → `complete` / `failed`); a created session
  is archived best-effort on failure; import cancellation (`AbortController` +
  signal checks); source drift in `codex_archive_info` / `manage list`;
  advisory per-thread handover lock + activity warnings.
- **Platform / format guard** — Windows only is declared (`os: ["win32"]`,
  `apply()` throws elsewhere); `codexCompat()` blocks a different major.minor
  Codex line than the tested `0.171` (override: `allowUntestedCodexVersion`),
  same-line patches / non-`paginated` history modes only warn.
- **Permissions / context** — archive tools are hidden from agents without a
  handover manifest (`agent.ctx.tools.restrict`); `manage archive` only
  accepts manifest-backed sessions; `continue` injects the reminder + facts
  via `agent.inject()` and sends the original prompt unchanged.
- **a11y (code only)** — focus trap + focus restore, `aria-describedby`,
  heading semantics, `aria-busy`, progressbar `aria-valuetext`.

## Still required before a public release (blocking)

1. **Metadata placeholders.** `name` is still `@local/dsh-codex-handover`
   (not publishable) and `homepage` / `repository` / `bugs` use `your-org`.
   Pick a real name; if it changes, also update the module id in `client.js`
   and the row name in `cordis.patch.yml`, then re-test and reinstall.
   `author` is the generic "dsh-codex-handover contributors".
2. **Real-DSH end-to-end check on this revision.** The latest features are
   covered by unit tests and a couple of live probes (normal session →
   `unknown tool "codex_archive_info"`; `continue` → injected reminder in a
   separate user/message, original prompt unchanged, correct answer), but a
   fresh GUI import/preview/continue pass was not repeated after the last
   changes.
3. **Untested branches / no version matrix.** Archived Codex threads
   (`archived_sessions/*.zst`), `history_mode: legacy`, other Codex minor
   lines, and other DSH versions have no fixtures or matrix.
4. **Windows only.** POSIX (path.win32 assumptions, drive letters, `\\?\`,
   `tasklist` in maintainer scripts) is not supported.
5. **Visual / interaction checks.** English UI, light theme, keyboard
   flow and screen-reader output were not exercised (a Computer Use approval
   timed out; visual verification was skipped). No axe scan.
6. **No coverage thresholds**; CI runs on windows-latest only.

## Known fidelity limits (documented in README)

Encrypted reasoning (~98% of reasoning items) and encrypted compaction
summaries are unreadable; Codex developer instructions are dropped; `isError`
is always false; step splitting is heuristic; historical Codex tool names may
mislead the model; `codex_archive_search` scans the rollout linearly;
the lock is advisory (no hard mutex / process check); import is not a
transaction (DSH has no delete API — failures archive best-effort).

## What is not in this repository

The author's local investigation / verification notes (personal paths,
intranet addresses, session ids, screenshots) are **not** part of this
repository; only the plugin package, tests, CI and this documentation are.
