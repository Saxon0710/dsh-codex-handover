# Changelog

## 0.1.0 — unreleased prototype

Initial local plugin for taking over a Codex worktree thread as a native DSH
session.

- Preview → import with a dialog, slash command and tools; read-only on Codex
  data and git.
- Seed = latest compacted window + retained user messages + handover memo with
  authoritative facts; read-only full-thread archive (`codex_archive_info`,
  `codex_archive_search`, `codex_archive_read`, `codex_handover_continue`).
- `codex_handover_manage` list/archive; archive sidecar manifest + index.
- Hardening: idempotent import / `forceNew`, manifest state machine and
  failure cleanup, source drift reporting and automatic drift notice, import
  cancellation, advisory thread lock and activity warnings, Windows-only
  guard (replaced by cross-platform path handling), Codex version guard, archive tools scoped to imported agents,
  context injection for `continue`, a11y code improvements.
- Tests: 23 `node:test` tests over synthetic fixtures (incl. zstd, legacy and minor-version
  variants); GitHub Actions CI matrix windows / ubuntu / macos-latest, Node 24.
- Cross-platform: Windows / macOS / Linux path handling (POSIX case-sensitive keys,
  realpath canonicalization, POSIX path-literal / attachment scanning); Linux verified
  under WSL Ubuntu 24.04 + Node 24. macOS passed the 23-test suite in GitHub Actions run 50953116272.

Not yet released — see `OPEN-SOURCE-STATUS.md` for the remaining gaps (real legacy samples,
real-DSH GUI/visual checks on macOS/Linux, coverage thresholds).
