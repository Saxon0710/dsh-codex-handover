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
  guard, Codex version guard, archive tools scoped to imported agents,
  context injection for `continue`, a11y code improvements.
- Tests: 15 `node:test` tests over a synthetic fixture; GitHub Actions CI
  (windows-latest, Node 24).

Not yet released: metadata placeholders, no real-DSH e2e, no POSIX support.
See `OPEN-SOURCE-STATUS.md`.
