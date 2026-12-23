// T11: per-thread handover owner lock (atomic O_EXCL), forceTakeover override, Codex writer-lock activity.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { writeRolloutFixture, writeStateDb, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { importTarget, acquireHandoverLock, releaseHandoverLock, readHandoverLock, readCodexWriterActivity } from '../index.js';

let base, codexHome, dshHome, cwd;
const oldEnv = { CODEX_HOME: process.env.CODEX_HOME, DSH_HOME: process.env.DSH_HOME };
before(() => {
  base = tempBase('dsh-codex-handover-lock-');
  codexHome = path.join(base, '.codex');
  dshHome = path.join(base, '.dsh');
  cwd = path.join(base, 'wt');
  fs.mkdirSync(cwd, { recursive: true });
  const fx = writeRolloutFixture(path.join(codexHome, 'sessions', '2026', '01', '01'), cwd);
  writeStateDb(codexHome, { rolloutFile: fx.file, cwd });
  process.env.CODEX_HOME = codexHome;
  process.env.DSH_HOME = dshHome;
});
after(() => {
  if (oldEnv.CODEX_HOME === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldEnv.CODEX_HOME;
  if (oldEnv.DSH_HOME === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldEnv.DSH_HOME;
  rmTemp(base);
});

function makeCtx() {
  const ws = { id: 'ws-lock-fixture', path: '', title: '', attachSession: async () => {} };
  return {
    sessionData: { async create() { return { close() {} }; } },
    agents: { async createFromData() { return { dispose: async () => {} }; } },
    workspaceRegistry: { async resolveByPath() { return ws; }, async create(p, title) { ws.path = p; ws.title = title; return ws; } },
  };
}
const fileOf = (sid) => path.join(dshHome, 'storages', 'codex-handover', sid, 'manifest.json');
const readManifest = (sid) => JSON.parse(fs.readFileSync(fileOf(sid), 'utf8'));

test('handover lock: atomic acquire, conflict needs forceTakeover, release/unlock paths', async () => {
  const a = await importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000 });
  assert.equal(a.ok, true);
  assert.equal(a.deduplicated, false);
  const lock = readHandoverLock(THREAD_ID);
  assert.equal(lock.v, 2);
  assert.equal(lock.sessionId, a.sessionId);
  assert.ok(lock.ownerPid > 0);

  // another session (or a parallel import) cannot take the lock
  assert.throws(() => acquireHandoverLock(THREAD_ID, 'session-other', 28), /already handed over to DSH session/);
  await assert.rejects(
    importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true }),
    /already handed over to DSH session/,
  );
  // a non-owner cannot release it
  assert.equal(releaseHandoverLock(THREAD_ID, 'session-other'), false);
  assert.ok(readHandoverLock(THREAD_ID));

  // the owner can release; a fresh import can then acquire again
  assert.equal(releaseHandoverLock(THREAD_ID, a.sessionId), true);
  assert.equal(readHandoverLock(THREAD_ID), null);
  const b = await importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true });
  assert.equal(b.ok, true);
  assert.equal(readHandoverLock(THREAD_ID).sessionId, b.sessionId);

  // forceTakeover overrides the owner lock and is recorded in the manifest
  const c = await importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true, forceTakeover: true });
  assert.equal(c.ok, true);
  assert.equal(readHandoverLock(THREAD_ID).sessionId, c.sessionId);
  assert.equal(readManifest(c.sessionId).options.forceTakeover, true);
});

test('Codex writer lock: fresh/live lock blocks unless forceTakeover; stale lock only warns', async () => {
  releaseHandoverLock(THREAD_ID); // clear the DSH-side lock left by the previous test
  const dir = path.join(codexHome, 'thread-writer-locks');
  fs.mkdirSync(dir, { recursive: true });
  const lf = path.join(dir, THREAD_ID + '.lock');
  fs.writeFileSync(lf, '{}', 'utf8');
  const fresh = readCodexWriterActivity(lf);
  assert.equal(fresh.codexLockActive, true);
  assert.equal(fresh.codexLockPid, null);

  await assert.rejects(
    importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true }),
    /Codex thread writer lock is active/,
  );
  const ok = await importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true, forceTakeover: true });
  assert.equal(ok.ok, true);
  assert.ok(readManifest(ok.sessionId).warnings.some((w) => w.includes('forceTakeover')));

  // an old, pid-less Codex lock is stale -> only a warning, not a block
  const old = new Date(Date.now() - 60 * 60 * 1000);
  fs.utimesSync(lf, old, old);
  assert.equal(readCodexWriterActivity(lf).codexLockActive, false);
  releaseHandoverLock(THREAD_ID, ok.sessionId);
  const staleImport = await importTarget(makeCtx(), { thread: THREAD_ID, budget: 450000, maxOutput: 4000, forceNew: true });
  assert.equal(staleImport.ok, true);
  assert.ok(readManifest(staleImport.sessionId).warnings.some((w) => w.includes('陈旧')));
});
