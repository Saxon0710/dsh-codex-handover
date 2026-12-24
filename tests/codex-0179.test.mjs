// Codex 0.179: forked/attached threads start at a non-zero ordinal (e.g. 61133).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRolloutLines, writeStateDb, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { importTarget, readRawOrdinal, archiveSearch } from '../index.js';

const BASE = 61133;
let base, codexHome, dshHome, cwd, res, manifest;
const oldEnv = { CODEX_HOME: process.env.CODEX_HOME, DSH_HOME: process.env.DSH_HOME };

before(async () => {
  base = tempBase('dsh-codex-handover-0179-');
  codexHome = path.join(base, '.codex');
  dshHome = path.join(base, '.dsh');
  cwd = path.join(base, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const { lines } = makeRolloutLines(cwd);
  for (const l of lines) {
    l.ordinal += BASE;
    if (l.type === 'session_meta') {
      l.payload.cli_version = '0.179.0-alpha.5.1';
      l.payload.forked_from_id = '01a00000-0000-0000-0000-000000000000';
      l.payload.forked_from_ordinal_exclusive = BASE;
      l.payload.attached_thread = true;
    }
  }
  const dir = path.join(codexHome, 'sessions', '2026', '12', '21');
  fs.mkdirSync(dir, { recursive: true });
  const rollout = path.join(dir, 'rollout-2026-12-21T15-58-30-' + THREAD_ID + '.jsonl');
  fs.writeFileSync(rollout, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
  writeStateDb(codexHome, { rolloutFile: rollout, cwd });
  process.env.CODEX_HOME = codexHome;
  process.env.DSH_HOME = dshHome;
  const ws = { id: 'ws-0179', path: '', title: '', attachSession: async () => {} };
  const ctx = {
    sessionData: { async create() { return { close() {} }; } },
    agents: { async createFromData() { return { dispose: async () => {} }; } },
    workspaceRegistry: { async resolveByPath() { return ws; }, async create(p, title) { ws.path = p; ws.title = title; return ws; } },
  };
  res = await importTarget(ctx, { thread: THREAD_ID, budget: 450000, maxOutput: 4000 });
  manifest = JSON.parse(fs.readFileSync(path.join(res.archiveDir, 'manifest.json'), 'utf8'));
});
after(() => {
  if (oldEnv.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldEnv.CODEX_HOME;
  if (oldEnv.DSH_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldEnv.DSH_HOME;
  rmTemp(base);
});

test('0.179 forked/attached thread is accepted, warns about the fork range, and indexes non-zero ordinals', async () => {
  assert.equal(res.ok, true);
  assert.equal(res.deduplicated, false);
  assert.equal(manifest.source.firstOrdinal, BASE);
  assert.equal(manifest.source.lastOrdinal, BASE + 28);
  assert.ok(manifest.warnings.some((w) => w.includes('fork/attached')));
  assert.ok(!manifest.warnings.some((w) => /not in the tested list/.test(w)));

  // The archive index is an array of records, NOT indexed by ordinal: recs[61133] used to be undefined.
  const first = readRawOrdinal(manifest, BASE);
  assert.equal(first.ordinal, BASE);
  assert.equal(first.type, 'session_meta');
  const last = readRawOrdinal(manifest, BASE + 28);
  assert.equal(last.type, 'event_msg');
  assert.equal(last.payload.type, 'turn_aborted');
  assert.throws(() => readRawOrdinal(manifest, BASE - 1), /ordinal not found/);

  const hit = await archiveSearch(manifest, 'orphan output', 10);
  assert.equal(hit.engine, 'fts5-trigram');
  assert.equal(hit.hits[0].ordinal, BASE + 27);
  const again = await archiveSearch(manifest, 'second real question', 10);
  assert.ok(again.hits.some((h) => h.ordinal === BASE + 12));
});
