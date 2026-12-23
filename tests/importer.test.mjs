import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createWorktreeFixture, writeRolloutFixture, writeStateDb, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { inspectWorktree, readCodexState, resolveThread, normKey } from '../lib/codex.mjs';
import { importTarget } from '../index.js';

let base, wtFix, codexHome, dshHome, rolloutFile;
let importedFirst;
const oldEnv = { CODEX_HOME: process.env.CODEX_HOME, DSH_HOME: process.env.DSH_HOME };

before(() => {
  base = tempBase('dsh-codex-handover-imp-');
  wtFix = createWorktreeFixture(base);
  codexHome = path.join(base, '.codex');
  dshHome = path.join(base, '.dsh');
  const fx = writeRolloutFixture(path.join(codexHome, 'sessions', '2026', '01', '01'), wtFix.wt);
  rolloutFile = fx.file;
  writeStateDb(codexHome, { rolloutFile, cwd: wtFix.wt });
  process.env.CODEX_HOME = codexHome;
  process.env.DSH_HOME = dshHome;
});
after(() => {
  if (oldEnv.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldEnv.CODEX_HOME;
  if (oldEnv.DSH_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldEnv.DSH_HOME;
  rmTemp(base);
});

test('inspectWorktree + state_5.sqlite resolve the thread (detached worktree, branch ahead)', () => {
  const info = inspectWorktree(wtFix.wt);
  assert.equal(normKey(info.resolved), normKey(wtFix.wt));
  assert.equal(info.codexThread.ownerThreadId, THREAD_ID);
  assert.equal(info.git.detached, true);
  assert.equal(info.git.branch, null);
  assert.equal(info.git.dirty, 0);
  const br = info.git.branchesContainingHead.find((b) => b.name === 'codex/test');
  assert.ok(br, 'branch containing HEAD must be found');
  assert.equal(br.ahead, 1);
  assert.equal(br.tip, wtFix.branchTip);
  assert.ok(br.checkedOutAt.some((p) => normKey(p) === normKey(wtFix.repo)), 'branch checkout dir should be reported');

  const state = readCodexState(codexHome);
  assert.equal(state.available, true);
  assert.equal(state.threads.length, 1);
  assert.equal(state.edges.length, 1);

  const res = resolveThread({ thread: null, codexHome }, state, info);
  assert.equal(res.threadId, THREAD_ID);
  assert.equal(normKey(res.rolloutFile), normKey(rolloutFile));
  assert.equal(res.sameCwd.length, 1);
  assert.equal(res.children.length, 1);
  assert.equal(res.childRows[0].id, 'child-fixture');
});

test('resolveThread refuses an ambiguous cwd when there is no codex-thread.json', () => {
  const info = inspectWorktree(wtFix.wt);
  const fakeState = {
    available: true, edges: [],
    threads: [
      { id: 'thread-a', cwd: wtFix.wt, updated_at: 1 },
      { id: 'thread-b', cwd: wtFix.wt, updated_at: 2 },
    ],
  };
  assert.throws(() => resolveThread({ thread: null, codexHome }, fakeState, { ...info, codexThread: null }), /ambiguous/);
});

test('importTarget: fake DSH services receive a seed, a workspace attach, a manifest and an index', async () => {
  const info = inspectWorktree(wtFix.wt);
  const calls = { create: null, createFromData: null, attached: null, resolveByPath: 0, createWs: 0 };
  let ws = null;
  const fakeCtx = {
    sessionData: {
      async create(sessionId, meta, options) {
        calls.create = { sessionId, meta, options };
        return { close() {}, header: {} };
      },
    },
    agents: {
      async createFromData(data, options) {
        calls.createFromData = { data, options };
        return { dispose: async () => {}, agent: { id: calls.create.sessionId } };
      },
    },
    workspaceRegistry: {
      async resolveByPath(p) { calls.resolveByPath++; return ws; },
      async create(p, title) {
        calls.createWs++;
        ws = { id: 'ws-fixture', path: p, title, attachSession: async (id) => { calls.attached = id; } };
        return ws;
      },
    },
  };

  const res = await importTarget(fakeCtx, { worktree: wtFix.wt, budget: 450000, maxOutput: 4000 });
  importedFirst = res;
  assert.equal(res.ok, true);
  assert.equal(res.deduplicated, false);
  assert.match(res.sessionId, /^session-[0-9a-f-]{36}$/);
  assert.equal(res.attached, true);
  assert.equal(res.attachError, null);
  assert.equal(res.workspaceId, 'ws-fixture');
  assert.equal(res.title, 'Codex · Fixture thread name');
  assert.equal(normKey(res.cwd), normKey(info.resolved));
  assert.equal(res.seed.events, 17);
  assert.equal(res.seed.stats.steps, 2);
  assert.equal(res.seed.stats.toolCalls, 3);
  assert.equal(res.seed.stats.syntheticResults, 1);

  // the fake DSH services were called in the documented order / shapes
  assert.equal(calls.resolveByPath, 1);
  assert.equal(calls.createWs, 1);
  assert.equal(calls.attached, res.sessionId);
  assert.equal(calls.create.sessionId, res.sessionId);
  assert.equal(calls.create.options.seed.length, 17);
  assert.equal(calls.create.meta.cwd, res.cwd);
  assert.equal(calls.create.meta.isSeeded, false);
  assert.equal(calls.create.meta.createdAt, calls.create.options.seed[0].time);
  assert.equal(calls.createFromData.options.mode, 'create');
  assert.ok(calls.createFromData.data && typeof calls.createFromData.data === 'object');

  // archive sidecar: manifest.json + index.jsonl under $DSH_HOME/storages/codex-handover/<session>/
  const dir = path.join(dshHome, 'storages', 'codex-handover', res.sessionId);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.sessionId, res.sessionId);
  assert.equal(manifest.threadId, THREAD_ID);
  assert.equal(manifest.source.lastOrdinal, 28);
  assert.equal(manifest.source.lineCount, 29);
  assert.equal(manifest.options.cutOrdinal, 19);
  assert.equal(manifest.seedStats.steps, 2);
  assert.match(manifest.authoritativeFacts, /detached HEAD/);
  assert.match(manifest.authoritativeFacts, /不是当前工作树的 HEAD/);
  assert.match(manifest.authoritativeFacts, /Second real question/);
  assert.ok(manifest.warnings.some((w) => /detached HEAD/.test(w)));
  assert.equal(manifest.targetCwd, res.cwd);
  const lock = JSON.parse(fs.readFileSync(path.join(dshHome, 'storages', 'codex-handover', 'locks', THREAD_ID + '.json'), 'utf8'));
  assert.equal(lock.sessionId, res.sessionId);
  assert.equal(lock.lastOrdinal, 28);

  const indexLines = fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8').split('\n').filter(Boolean);
  assert.equal(indexLines.length, 29);
  const recs = indexLines.map((l) => JSON.parse(l));
  assert.equal(recs[0].o, 0);
  assert.equal(recs[28].o, 28);
  // spot-check that an offset points at the right JSON line
  const rec = recs[12];
  const fd = fs.openSync(rolloutFile, 'r');
  try {
    const buf = Buffer.alloc(rec.len);
    fs.readSync(fd, buf, 0, rec.len, rec.off);
    assert.equal(JSON.parse(buf.toString('utf8')).ordinal, 12);
  } finally { fs.closeSync(fd); }
});

test('same snapshot is idempotent; forceNew creates another session', async () => {
  let wsCalls = 0;
  let ws = null;
  const ids = [];
  const fakeCtx = {
    sessionData: { async create(sessionId) { ids.push(sessionId); return { close() {} }; } },
    agents: { async createFromData() { return { dispose: async () => {} }; } },
    workspaceRegistry: {
      async resolveByPath() { return ws; },
      async create(p, title) { wsCalls++; ws = { id: 'ws-fixture', path: p, title, attachSession: async () => {} }; return ws; },
    },
  };
  // a non-force call returns the session imported by the previous test (same snapshot) without creating anything
  const dedup = await importTarget(fakeCtx, { worktree: wtFix.wt, budget: 450000, maxOutput: 4000 });
  assert.equal(dedup.deduplicated, true);
  assert.equal(dedup.sessionId, importedFirst.sessionId);
  assert.equal(ids.length, 0, 'dedupe must not call sessionData.create');

  const forced = await importTarget(fakeCtx, { worktree: wtFix.wt, budget: 450000, maxOutput: 4000, forceNew: true, forceTakeover: true });
  assert.equal(forced.deduplicated, false);
  assert.notEqual(forced.sessionId, importedFirst.sessionId);
  assert.equal(ids.length, 1);

  const dedupNewest = await importTarget(fakeCtx, { worktree: wtFix.wt, budget: 450000, maxOutput: 4000 });
  assert.equal(dedupNewest.deduplicated, true);
  assert.equal(dedupNewest.sessionId, forced.sessionId, 'dedupe picks the newest manifest for the same snapshot');

  assert.equal(wsCalls, 1, 'workspace should be reused');
  assert.equal(normKey(inspectWorktree(wtFix.wt).resolved), normKey(forced.cwd));
});

test('a failure after session creation tries to archive the partial session and marks the manifest failed', async () => {
  let archivedId = null;
  const fakeCtx = {
    sessionData: { async create() { return { close() {} }; } },
    agents: { async createFromData() { throw new Error('boom-from-test'); } },
    workspaceRegistry: { async archiveSession(id) { archivedId = id; } },
  };
  await assert.rejects(
    importTarget(fakeCtx, { worktree: wtFix.wt, budget: 450000, maxOutput: 4000, forceNew: true, forceTakeover: true }),
    /failed to create the DSH agent from the seed: boom-from-test/,
  );
  assert.ok(archivedId && archivedId.startsWith('session-'));
  const dir = path.join(dshHome, 'storages', 'codex-handover', archivedId);
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.importState, 'failed');
  assert.equal(m.sessionCreated, true);
  assert.equal(m.cleanup, 'archiveSession called on the partial session');
  assert.match(m.error, /boom-from-test/);
});
