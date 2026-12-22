# Contributing

Thanks for helping with `dsh-codex-handover`.

## Development setup

- Supported platforms: Windows, macOS, Linux (POSIX path handling; CI matrix covers all three).
- Node.js ≥ 22.15 (for the built-in `node:sqlite` and zlib zstd used by the fixtures) and `git` on PATH.
- No npm dependencies.

```powershell
npm test            # node --test (23 tests, ~9 s, no DSH install required)
node --check index.js
node --check client.js
node --check lib/codex.mjs
```

The tests create a temporary git repository/worktree and a temporary
`state_5.sqlite` under the OS temp directory; they never read or write the
real `~/.codex` or `~/.dsh`.

## Fixtures

- Use **synthetic, de-identified** data only. `tests/helpers/fixture.mjs` builds a
  29-line rollout plus a temp worktree and sqlite state.
- Never add real rollout output, user prompts, session ids, absolute personal
  paths, host names, intranet addresses or screenshots to the repository.

## What to test

- New parser / converter behavior: add cases to `tests/converter.test.mjs`
  against the synthetic rollout (or a new synthetic fixture).
- Import flow / manifest / idempotency / failure cleanup: `tests/importer.test.mjs`
  uses fake DSH services; keep it that way (no DSH install in CI).
- Update `README.md` / `README.en.md` / `OPEN-SOURCE-STATUS.md` when behavior,
  limitations or readiness change.

## Pull requests

- Keep changes focused; describe user-visible behavior and the tests you ran.
- Do not commit generated logs, screenshots or local investigation notes.
- The package is at 0.1.0; breaking format changes should be noted in the PR
  (e.g. manifest schema version).
