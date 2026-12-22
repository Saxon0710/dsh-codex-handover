# Security notes

## Reporting

This is an early prototype without a published repository yet. Once a public
repository exists, report security issues privately through its security
advisory feature rather than a public issue.

## Data handling

- The plugin reads Codex data (`~/.codex/state_5.sqlite`, rollout JSONL,
  `thread-writer-locks/*.lock`) **read-only**; it never modifies Codex data or git.
- Import creates a DSH session in the local DSH profile and writes a sidecar
  archive manifest/index under `$DSH_HOME/storages/codex-handover/`.
- The plugin performs no network requests of its own. The Host routes
  (`/api/codex-handover/preview`, `/api/codex-handover/import`) are owner-only
  and local to the DSH server.
- The archive contains the full original thread text (messages, tool inputs
  and outputs). Treat it as sensitive as the original Codex thread.

## Known permission limits

- Handover sessions use the user's normal DSH permissions; Codex
  approvals/sandbox settings are not inherited.
- `codex_archive_*` tools are registered globally but hidden from agents
  without a handover manifest via a per-agent tool restriction.
- `codex_handover_manage archive` accepts only manifest-backed sessions.
- `codex_handover_continue` injects a reminder into the session
  context and sends the original prompt unchanged.
- The handover lock is advisory only; there is no hard mutex or Codex process
  detection. The user must confirm Codex has stopped before continuing in DSH.
