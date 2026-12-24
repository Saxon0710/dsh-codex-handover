# Changelog

## Unreleased (after v0.1.0)

- T8: preview can be cancelled (AbortController in the dialog + request.signal in the preview route; Escape cancels preview).
- T9: bounded LRU cache for decompressed zstd rollouts (`zstdCacheBytes`, default 64 MiB; invalidated by size+mtime).
- T13a: conservative `isError` inference from explicit non-zero exit-code markers (`stats.inferredErrors`).
- T16: robustness fixtures (missing session_meta/cli_version, ordinal gap, malformed line, BOM, CRLF, unknown item types, empty file, truncated zstd) -> 42 tests.
- T10: lazy FTS5 trigram sidecar search index (`search.sqlite`) for queries >=3 chars, linear fallback, `reindex`.
- T11: per-thread handover owner lock (atomic O_EXCL, forceTakeover, unlock / release on archive) + Codex writer-lock activity detection.
- Codex 0.179.0-alpha.5.1 support: new tested line; forked/attached threads have a non-zero first ordinal (e.g. 61133) and emit a fork-range warning; archive index lookup no longer assumes recs[ordinal].

## 0.1.0 — early prototype (prerelease)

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
- Tests: 34 `node:test` tests over synthetic fixtures (incl. zstd, legacy and minor-version
  variants); GitHub Actions CI matrix windows / ubuntu / macos-latest, Node 24.
- Cross-platform: Windows / macOS / Linux path handling (POSIX case-sensitive keys,
  realpath canonicalization, POSIX path-literal / attachment scanning); Linux verified
  under WSL Ubuntu 24.04 + Node 24. macOS passed an earlier CI run (run 50953116272, fewer tests); recent macOS runners were queued/cancelled.

See `OPEN-SOURCE-STATUS.md` for the remaining gaps.
