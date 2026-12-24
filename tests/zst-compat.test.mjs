// Fixtures for compressed (archived) Codex rollouts + untested history_mode / cli_version lines.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { writeRolloutFixture, writeStateDb, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { analyzeRollout, buildIndexRecords, estimateSeed, codexCompat, readCodexState, resolveThread } from '../lib/codex.mjs';
import { importTarget, readRawOrdinal, archiveSearch, analyzeTarget, previewSummary, zstdCacheStats, resetZstdCache } from '../index.js';

const bases = [];
function mk(prefix) { const d = tempBase(prefix); bases.push(d); return d; }
after(() => { for (const b of bases) rmTemp(b); });

function fakeCtx() {
  const calls = { created: null, attached: null, ws: null };
  return {
    calls,
    ctx: {
      sessionData: { async create(sessionId, meta, options) { calls.created = { sessionId, meta, options }; return { close() {} }; } },
      agents: { async createFromData() { return { dispose: async () => {} }; } },
      workspaceRegistry: {
        async resolveByPath() { return calls.ws; },
        async create(p, title) { calls.ws = { id: 'ws-fixture-zst', path: p, title, attachSession: async (id) => { calls.attached = id; } }; return calls.ws; },
      },
    },
  };
}

async function withEnv(env, fn) {
  const saved = {};
  for (const k of Object.keys(env)) saved[k] = process.env[k];
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  try { return await fn(); } finally {
    for (const k of Object.keys(env)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('zstd: analyzeRollout streams a .jsonl.zst archive and byte offsets point into the DECOMPRESSED text', async () => {
  const dir = mk('dsh-codex-handover-zst-');
  const fx = writeRolloutFixture(path.join(dir, 'archived_sessions'), 'C:\\synthetic\\wt', { zstd: true });
  assert.ok(fx.file.endsWith('.jsonl.zst'));

  const buf = zlib.zstdDecompressSync(fs.readFileSync(fx.file));
  const a = await analyzeRollout(fx.file, { withOffsets: true });
  assert.equal(a.compression, 'zstd');
  assert.equal(a.size, fs.statSync(fx.file).size, 'size is the stored (compressed) file size');
  assert.equal(a.uncompressedSize, buf.length);
  assert.equal(a.lineCount, 29);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.ordinalGaps, 0);
  assert.equal(a.lastOrdinal, 28);
  assert.equal(a.cliVersion, '0.171.0-alpha.13.2');
  assert.equal(a.historyMode, 'paginated');
  assert.equal(a.lastRealUser.text, 'Second real question');
  assert.match(a.sha256, /^[0-9a-f]{64}$/);

  const recs = buildIndexRecords(a);
  assert.equal(recs.length, 29);
  for (const ord of [0, 12, 19, 28]) {
    const rec = recs[ord];
    const parsed = JSON.parse(buf.subarray(rec.off, rec.off + rec.len).toString('utf8').replace(/\r?\n$/, ''));
    assert.equal(parsed.ordinal, ord);
  }
  const est = estimateSeed(a, { budget: 450000, maxOutput: 4000 }, 100);
  assert.equal(est.windowItems, 8);
  assert.equal(est.fitsBudget, true);
});

test('zstd: resolveThread finds the .jsonl.zst sibling of the state_5 rollout_path, and filename search accepts .zst', async () => {
  const dir = mk('dsh-codex-handover-zst-state-');
  const codexHome = path.join(dir, '.codex');
  const cwd = path.join(dir, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const fx = writeRolloutFixture(path.join(codexHome, 'archived_sessions'), cwd, { zstd: true });
  // state_5.sqlite stores the rollout_path WITHOUT the .zst suffix (as observed in the real Codex state db)
  writeStateDb(codexHome, { rolloutFile: fx.file.replace(/\.zst$/, ''), cwd });

  const state = readCodexState(codexHome);
  assert.equal(state.available, true);
  const res = resolveThread({ thread: THREAD_ID, codexHome }, state, null);
  assert.equal(res.rolloutFile, fx.file);
  assert.ok(res.notes.includes('rollout located as .jsonl.zst'));

  // if state is unavailable, the filename walk must also accept .jsonl.zst
  const res2 = resolveThread({ thread: THREAD_ID, codexHome }, { available: false, threads: [], edges: [] }, null);
  assert.equal(res2.rolloutFile, fx.file);
});

test('zstd: importTarget imports from a .zst snapshot; manifest/read/search work with decompressed offsets', async () => {
  const dir = mk('dsh-codex-handover-zst-import-');
  const codexHome = path.join(dir, '.codex');
  const dshHome = path.join(dir, '.dsh');
  const cwd = path.join(dir, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const fx = writeRolloutFixture(path.join(codexHome, 'archived_sessions'), cwd, { zstd: true });
  writeStateDb(codexHome, { rolloutFile: fx.file.replace(/\.zst$/, ''), cwd });

  await withEnv({ CODEX_HOME: codexHome, DSH_HOME: dshHome }, async () => {
    // thread-only preview (no worktree): git is omitted entirely (tool output schema allows the rest)
    const t = await analyzeTarget({ thread: THREAD_ID });
    const preview = previewSummary(t, { budget: 450000, maxOutput: 4000 });
    assert.equal(preview.ok, true);
    assert.equal('git' in preview, false);
    assert.equal(preview.snapshot.compression, 'zstd');
    assert.equal(preview.snapshot.uncompressedSize > preview.snapshot.bytes, true);

    const { ctx, calls } = fakeCtx();
    const res = await importTarget(ctx, { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true });
    assert.equal(res.ok, true);
    assert.equal(res.deduplicated, false);
    assert.equal(res.seed.events, 17);
    assert.equal(calls.attached, res.sessionId);

    const manifest = JSON.parse(fs.readFileSync(path.join(res.archiveDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.importState, 'complete');
    assert.ok(manifest.source.rolloutFile.endsWith('.zst'));
    assert.equal(manifest.source.compression, 'zstd');
    assert.ok(manifest.source.uncompressedSize > manifest.source.size);

    // readRawOrdinal uses the byte offsets into the decompressed text; repeated reads hit the LRU cache
    resetZstdCache();
    const ord12 = readRawOrdinal(manifest, 12);
    assert.equal(ord12.ordinal, 12);
    assert.equal(JSON.parse(JSON.stringify(ord12)).type, 'response_item');
    const s1 = zstdCacheStats();
    assert.equal(s1.hits, 0);
    assert.equal(s1.misses, 1);
    assert.equal(s1.entries, 1);
    assert.equal(s1.bytes, manifest.source.uncompressedSize);
    readRawOrdinal(manifest, 12); // cache hit: no second full decompression
    const s2 = zstdCacheStats();
    assert.equal(s2.hits, 1);
    assert.equal(s2.misses, 1);
    const last = readRawOrdinal(manifest, 28);
    assert.equal(last.type, 'event_msg');
    assert.equal(last.payload.type, 'turn_aborted');
    assert.equal(zstdCacheStats().hits, 2);

    // archiveSearch streams the zstd rollout (does not read compressed bytes as JSON)
    const found = await archiveSearch(manifest, 'orphan output', 10);
    assert.ok(found.hits.length >= 1);
    assert.equal(found.hits[0].ordinal, 27);
    assert.ok(found.scannedLines >= 27);
  });
});

test('legacy history_mode fixture: analyze + codexCompat warns but does not block', async () => {
  const dir = mk('dsh-codex-handover-legacy-');
  const fx = writeRolloutFixture(dir, 'C:\\synthetic\\wt', { historyMode: 'legacy' });
  const a = await analyzeRollout(fx.file, { hash: false });
  assert.equal(a.historyMode, 'legacy');
  assert.equal(a.lineCount, 29);
  const c = codexCompat(a);
  assert.equal(c.historyTested, false);
  assert.equal(c.blocking, false);
  assert.ok(c.warnings.some((w) => /history_mode "legacy"/.test(w)));
});

test('other Codex minor fixture (0.172.0): codexCompat blocks and importTarget refuses unless allowUntested', async () => {
  const dir = mk('dsh-codex-handover-minor-');
  const codexHome = path.join(dir, '.codex');
  const dshHome = path.join(dir, '.dsh');
  const cwd = path.join(dir, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const fx = writeRolloutFixture(path.join(codexHome, 'sessions', '2026', '01', '01'), cwd, { cliVersion: '0.172.0' });
  writeStateDb(codexHome, { rolloutFile: fx.file, cwd });

  await withEnv({ CODEX_HOME: codexHome, DSH_HOME: dshHome }, async () => {
    const a = await analyzeRollout(fx.file, { hash: false });
    assert.equal(a.cliVersion, '0.172.0');
    const c = codexCompat(a);
    assert.equal(c.blocking, true);
    assert.equal(c.lineageTested, false);

    const { ctx, calls } = fakeCtx();
    await assert.rejects(importTarget(ctx, { thread: THREAD_ID, budget: 450000, maxOutput: 4000 }), /outside the tested Codex lines \(0\.171, 0\.179\); refusing to import/);
    assert.equal(calls.created, null, 'blocked import must not create a session');

    const allowed = await importTarget(ctx, { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true, allowUntested: true });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.deduplicated, false);
    assert.equal(calls.created.sessionId, allowed.sessionId);
  });
});
