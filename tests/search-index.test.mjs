// T10: lazy FTS5 trigram sidecar search index + linear fallback parity.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { writeRolloutFixture, writeStateDb, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { importTarget, archiveSearch, archiveSearchLinear } from '../index.js';

let base, codexHome, dshHome, cwd, manifest, archiveDir;
const oldEnv = { CODEX_HOME: process.env.CODEX_HOME, DSH_HOME: process.env.DSH_HOME };

before(async () => {
  base = tempBase('dsh-codex-handover-search-');
  codexHome = path.join(base, '.codex');
  dshHome = path.join(base, '.dsh');
  cwd = path.join(base, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const fx = writeRolloutFixture(path.join(codexHome, 'sessions', '2026', '01', '01'), cwd);
  writeStateDb(codexHome, { rolloutFile: fx.file, cwd });
  process.env.CODEX_HOME = codexHome;
  process.env.DSH_HOME = dshHome;
  const ws = { id: 'ws-search', path: '', title: '', attachSession: async () => {} };
  const ctx = {
    sessionData: { async create() { return { close() {} }; } },
    agents: { async createFromData() { return { dispose: async () => {} }; } },
    workspaceRegistry: { async resolveByPath() { return ws; }, async create(p, title) { ws.path = p; ws.title = title; return ws; } },
  };
  const r = await importTarget(ctx, { thread: THREAD_ID, budget: 450000, maxOutput: 4000 });
  assert.equal(r.ok, true);
  archiveDir = r.archiveDir;
  manifest = JSON.parse(fs.readFileSync(path.join(archiveDir, 'manifest.json'), 'utf8'));
});
after(() => {
  if (oldEnv.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldEnv.CODEX_HOME;
  if (oldEnv.DSH_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldEnv.DSH_HOME;
  rmTemp(base);
});

test('first >=3-char search lazily builds search.sqlite and uses fts5-trigram', async () => {
  const idx = path.join(archiveDir, 'search.sqlite');
  assert.equal(fs.existsSync(idx), false);
  const r = await archiveSearch(manifest, 'orphan output', 10);
  assert.equal(fs.existsSync(idx), true);
  assert.equal(r.engine, 'fts5-trigram');
  assert.equal(r.hits.length, 1);
  assert.equal(r.hits[0].ordinal, 27);
  assert.equal(r.scannedLines, 29);
  // second search reuses the index (no rebuild) and stays fts
  const r2 = await archiveSearch(manifest, 'second real question', 10);
  assert.equal(r2.engine, 'fts5-trigram');
  assert.ok(r2.hits.length >= 1);
});

test('FTS hits have the same ordinals as the linear implementation for several queries', async () => {
  for (const q of ['orphan output', 'second real question', 'call-4', 'after compaction', 'no-such-term-xyz']) {
    const f = await archiveSearch(manifest, q, 10);
    const l = await archiveSearchLinear(manifest, q, 10);
    assert.equal(f.engine, 'fts5-trigram', q);
    assert.deepEqual(f.hits.map((h) => h.ordinal), l.hits.map((h) => h.ordinal), q);
    assert.deepEqual(f.hits.map((h) => h.label), l.hits.map((h) => h.label), q);
  }
});

test('short queries (<3 chars) use the linear fallback and match linear results', async () => {
  const f = await archiveSearch(manifest, 'or', 10);
  const l = await archiveSearchLinear(manifest, 'or', 10);
  assert.equal(f.engine, 'linear-short-query');
  assert.deepEqual(f.hits.map((h) => h.ordinal), l.hits.map((h) => h.ordinal));
});

test('corrupt/missing search.sqlite is rebuilt transparently (still returns hits)', async () => {
  const idx = path.join(archiveDir, 'search.sqlite');
  fs.writeFileSync(idx, 'not a sqlite database', 'utf8');
  const r = await archiveSearch(manifest, 'orphan output', 10);
  assert.equal(r.engine, 'fts5-trigram');
  assert.equal(r.hits[0].ordinal, 27);
  fs.rmSync(idx, { force: true });
  const r2 = await archiveSearch(manifest, 'orphan output', 10);
  assert.equal(fs.existsSync(idx), true);
  assert.equal(r2.engine, 'fts5-trigram');
  assert.equal(r2.hits[0].ordinal, 27);
});

test('a query containing a double quote does not crash the FTS query (falls back or matches)', async () => {
  const r = await archiveSearch(manifest, 'say "hi', 5);
  assert.ok(Array.isArray(r.hits));
  assert.ok(['fts5-trigram', 'linear-fallback', 'linear-short-query'].includes(r.engine));
});
