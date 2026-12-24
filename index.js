/**
 * dsh-codex-handover — Host plugin (P1 MVP).
 *
 * Take a snapshot of a local Codex worktree thread (read-only on ~/.codex) and
 * turn it into a native DSH Session that lives in the same directory, plus a
 * read-only archive index and retrieval tools for the rest of the history.
 *
 * Services only: no imports from @deepseek-ai packages; DSH branded ids are
 * plain strings/numbers at runtime.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {
  inspectWorktree, readCodexState, resolveThread, analyzeRollout,
  scanWorkingDirSignals, estimateSeed, composeMemo, authoritativeFacts, buildSeed, buildIndexRecords,
  truncateHandoverTitle, stripLong, normKey, fmt, messageText, outputText, reasoningSummaryText,
  classifyUserText, codexCompat, rolloutTextStream, readRolloutBytes, isZstdRollout, TESTED_CODEX_LINES,
} from './lib/codex.mjs';

export const name = 'codex-handover';
export const inject = ['tools', 'commands', 'sessionData', 'agents', 'workspaceRegistry'];

const PLUGIN_VERSION = '0.1.0';

function codexHome() { return process.env.CODEX_HOME || path.join(os.homedir(), '.codex'); }
function dshHome() { return process.env.DSH_HOME || path.join(os.homedir(), '.dsh'); }
function archiveRoot() { return path.join(dshHome(), 'storages', 'codex-handover'); }
function archiveDir(sessionId) { return path.join(archiveRoot(), sessionId); }
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }
function clip(text, n) { const s = String(text ?? ''); return s.length <= n ? s : s.slice(0, n) + `\n…[truncated: ${s.length} chars total]`; }
function iso(ms) { try { return new Date(ms).toISOString(); } catch { return String(ms); } }

// ---------------------------------------------------------------- storage
const indexCache = new Map();
function loadIndex(sessionId) {
  if (indexCache.has(sessionId)) return indexCache.get(sessionId);
  const p = path.join(archiveDir(sessionId), 'index.jsonl');
  if (!fs.existsSync(p)) return null;
  const recs = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  if (indexCache.size > 8) indexCache.clear();
  indexCache.set(sessionId, recs);
  return recs;
}
function loadManifest(sessionId) { return readJson(path.join(archiveDir(sessionId), 'manifest.json')); }
function listImported() {
  try {
    return fs.readdirSync(archiveRoot()).map((id) => loadManifest(id)).filter(Boolean);
  } catch { return []; }
}

// ---------------------------------------------------------------- zstd read cache (bounded LRU)
// readRawOrdinal would otherwise re-decompress the whole .jsonl.zst on every read.
let zstdCacheMaxBytes = 64 * 1024 * 1024;
let zstdCacheTotal = 0;
let zstdCacheHits = 0;
let zstdCacheMisses = 0;
const zstdCache = new Map(); // key -> Buffer; Map insertion order is the LRU order
export function zstdCacheStats() {
  return { entries: zstdCache.size, bytes: zstdCacheTotal, maxBytes: zstdCacheMaxBytes, hits: zstdCacheHits, misses: zstdCacheMisses };
}
export function resetZstdCache() { zstdCache.clear(); zstdCacheTotal = 0; zstdCacheHits = 0; zstdCacheMisses = 0; }
function cachedRolloutBytes(file) {
  if (!isZstdRollout(file) || zstdCacheMaxBytes <= 0) return readRolloutBytes(file);
  let key;
  try { const st = fs.statSync(file); key = `${file}|${st.size}|${st.mtimeMs}`; } catch { return readRolloutBytes(file); }
  const hit = zstdCache.get(key);
  if (hit) { zstdCache.delete(key); zstdCache.set(key, hit); zstdCacheHits++; return hit; }
  zstdCacheMisses++;
  const buf = readRolloutBytes(file);
  if (buf.length > 0 && buf.length <= zstdCacheMaxBytes) {
    while (zstdCacheTotal + buf.length > zstdCacheMaxBytes && zstdCache.size > 0) {
      const firstKey = zstdCache.keys().next().value;
      const old = zstdCache.get(firstKey);
      zstdCache.delete(firstKey);
      zstdCacheTotal -= old.length;
    }
    zstdCache.set(key, buf);
    zstdCacheTotal += buf.length;
  }
  return buf;
}

// ---------------------------------------------------------------- activity / handover lock
function codexThreadWriterLockFile(threadId) { return path.join(codexHome(), 'thread-writer-locks', `${threadId}.lock`); }
function handoverLockFile(threadId) { return path.join(archiveRoot(), 'locks', `${threadId}.json`); }
function readHandoverLock(threadId) { return readJson(handoverLockFile(threadId)); }
/**
 * Acquire the per-thread DSH handover lock atomically (O_EXCL). A lock owned by another session is
 * refused unless `force` is set (the caller must have an explicit forceTakeover confirmation).
 */
function acquireHandoverLock(threadId, sessionId, ordinal, { force = false } = {}) {
  const file = handoverLockFile(threadId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const now = new Date().toISOString();
  const payload = { v: 2, threadId, sessionId, ownerPid: process.pid, createdAt: now, updatedAt: now, at: now, lastOrdinal: ordinal ?? null };
  const text = JSON.stringify(payload, null, 2) + '\n';
  try {
    fs.writeFileSync(file, text, { encoding: 'utf8', flag: 'wx' });
    return { acquired: true, replaced: null };
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    const prev = readHandoverLock(threadId);
    if (!prev) throw new Error(`handover lock ${file} exists but is unreadable; inspect it or call codex_handover_manage action="unlock" threadId="${threadId}"`);
    if (prev.sessionId && !force) {
      const err = new Error(`this Codex thread is already handed over to DSH session ${prev.sessionId} (locked ${prev.at || prev.updatedAt || '?'}); archive/unlock it or pass forceTakeover:true`);
      err.code = 'HANDOVER_LOCKED';
      throw err;
    }
    fs.writeFileSync(file, text, 'utf8');
    return { acquired: true, replaced: prev };
  }
}
function releaseHandoverLock(threadId, sessionId) {
  const lock = readHandoverLock(threadId);
  if (!lock) return false;
  if (sessionId && lock.sessionId !== sessionId) return false;
  try { fs.rmSync(handoverLockFile(threadId), { force: true }); return true; } catch { return false; }
}
function restoreHandoverLock(threadId, lock) {
  try { fs.writeFileSync(handoverLockFile(threadId), JSON.stringify(lock, null, 2) + '\n', 'utf8'); } catch {}
}
/** Is the Codex-side thread writer lock considered active? Explicit live pid or fresh mtime; fail conservative = false for old unknown locks. */
function readCodexWriterActivity(lf) {
  let st; try { st = fs.statSync(lf); } catch { return null; }
  const ageMs = Date.now() - st.mtimeMs;
  let pid = null;
  try {
    const j = JSON.parse(fs.readFileSync(lf, 'utf8'));
    for (const k of ['pid', 'processId', 'ownerPid', 'codexPid']) if (Number.isInteger(j?.[k]) && j[k] > 0) { pid = j[k]; break; }
  } catch {}
  let pidAlive = false;
  if (pid != null) { try { process.kill(pid, 0); pidAlive = true; } catch (e) { if (e?.code === 'EPERM') pidAlive = true; } }
  return { codexLockFile: lf, codexLockMtimeMs: st.mtimeMs, codexLockAgeMs: ageMs, codexLockPid: pid, codexLockActive: pidAlive || ageMs < 15 * 60 * 1000 };
}

// ---------------------------------------------------------------- analysis target
async function analyzeTarget({ worktree, thread, withOffsets = false, signalCalls = 400, onAnalyzeProgress, signal }) {
  const wt = worktree ? inspectWorktree(worktree) : null;
  if (wt && !wt.codexThread && !thread) {
    throw new Error('no <gitdir>/codex-thread.json in ' + wt.resolved + ' — pass threadId (<id>) explicitly');
  }
  const state = readCodexState(codexHome());
  const resolved = resolveThread({ thread: thread ?? null, codexHome: codexHome() }, state, wt);
  const a = await analyzeRollout(resolved.rolloutFile, { signalCalls, withOffsets, onProgress: onAnalyzeProgress, signal });
  const signals = scanWorkingDirSignals(a.recentCalls, wt?.resolved ?? resolved.row?.cwd ?? '');
  const tipCheckouts = new Set((wt?.git?.branchesContainingHead ?? []).flatMap((b) => b.checkedOutAt ?? []).map(normKey));
  signals.sort((x, y) => (Number(tipCheckouts.has(normKey(y.path))) - Number(tipCheckouts.has(normKey(x.path)))) || (y.refs - x.refs));

  const row = resolved.row;
  const threadTitle = (row?.name || row?.title || a.lastRealUser?.text?.slice(0, 60) || resolved.threadId).replace(/\s+/g, ' ').trim();
  const targetCwd = wt?.resolved ?? stripLong(row?.cwd ?? '');
  const warnings = [];
  const compat = codexCompat(a);
  for (const w of compat.warnings) warnings.push(w);
  if (compat.blocking) warnings.push(`Codex rollout version ${compat.cliVersion} is outside the tested Codex lines (${TESTED_CODEX_LINES.join(', ')}); import will be refused unless allowUntestedCodexVersion is set.`);
  if (a.forkedFromId) warnings.push(`此线程是 fork/attached 线程（forked_from_id ${a.forkedFromId}${a.forkedFromOrdinalExclusive != null ? '，forked_from_ordinal_exclusive ' + a.forkedFromOrdinalExclusive : ''}）—— rollout 从 ordinal ${a.firstOrdinal} 开始，只含本段 ${fmt(a.lineCount)} 行；不包含父线程更早的历史。需要全部历史请另行导入父线程 ${a.forkedFromId}。`);
  if (!a.stableDuringRead) warnings.push(`源 rollout 在读取期间仍在增长（读前 ${fmt(a.size)} → 读后 ${fmt(a.sizeAfterRead)} 字节）；快照截止 ordinal ${a.lastOrdinal} / ${a.lastTs}。`);
  if (wt?.git?.detached) warnings.push(`给定 worktree 是 detached HEAD（${String(wt.git.head ?? '').slice(0, 10)}），不是任何分支 tip。`);
  const branchAhead = wt?.git?.branchesContainingHead?.find((b) => b.ahead > 0);
  if (branchAhead) warnings.push(`分支 ${branchAhead.name} 的 tip 领先该 worktree HEAD ${branchAhead.ahead} 个提交，检出在 ${branchAhead.checkedOutAt.join(', ') || '另一工作树'}；在此 worktree 继续 = 基于旧代码。`);
  if (signals.length) warnings.push(`最近工具入参引用到其它 git 根（${signals.slice(0, 2).map((s) => s.path + ' ×' + s.refs).join('；')}）——线程最近实际工作目录可能不是该 worktree。`);
  if (a.pendingCalls.size > 0) warnings.push(`快照时有 ${a.pendingCalls.size} 个工具调用没有结果（最后事件 ${a.lastEvent?.type}/${a.lastEvent?.payloadType} @ ordinal ${a.lastEvent?.ordinal}）；线程可能仍在回合中。请确认 Codex 那头已停止后再让 DSH 接手。`);
  warnings.push(`加密内容不可读: reasoning ${a.reasoning.total - a.reasoning.withSummary}/${a.reasoning.total} 条只有密文；最后一次压缩的摘要为 ${fmt(a.lastCompaction?.compactionBlobChars ?? 0)} 字符密文。`);
  warnings.push('权限不继承: Codex 线程的 approval / sandbox 不继承；DSH 使用自己的权限预设。');
  const activity = {};
  try {
    const lf = codexThreadWriterLockFile(resolved.threadId);
    const x = readCodexWriterActivity(lf);
    if (x) {
      Object.assign(activity, x);
      if (x.codexLockActive) warnings.push(`Codex 线程写锁文件存在且判定为活跃（${lf}${x.codexLockPid ? '，pid ' + x.codexLockPid : ''}）→ 该线程可能正被 Codex 使用；请确认 Codex 那头已停止；默认 import 会被拒绝（forceTakeover 可覆盖）。`);
      else warnings.push(`Codex 线程写锁文件存在但看起来已陈旧（${lf}，${Math.round(x.codexLockAgeMs / 60000)} 分钟前）→ 仅提示；接手前仍请确认 Codex 已停止。`);
    }
  } catch {}
  if (typeof a.mtimeMs === 'number' && Date.now() - a.mtimeMs < 5 * 60 * 1000) {
    activity.recentSourceWrite = true;
    warnings.push('源 rollout 最近 5 分钟内有写入 → Codex 可能仍在运行该线程；请确认已停止。');
  }

  const ctx = { wt, threadId: resolved.threadId, threadTitle, targetCwd, signals, a, compat, activity };
  ctx.memo = composeMemo(a, ctx);
  return { ...ctx, state, resolved, warnings, compat, activity };
}

function previewSummary(t, cfg) {
  const a = t.a;
  const est = estimateSeed(a, { budget: cfg.budget, maxOutput: cfg.maxOutput }, t.memo.length);
  const out = {
    ok: true, threadId: t.threadId, title: t.threadTitle, targetWorkingDirectory: t.targetCwd,
    rolloutFile: a.file,
    snapshot: { firstOrdinal: a.firstOrdinal, lastOrdinal: a.lastOrdinal, lines: a.lineCount, bytes: a.size, sha256: a.sha256, compression: a.compression ?? null, uncompressedSize: a.uncompressedSize ?? null, firstTs: a.firstTs, lastTs: a.lastTs, stableDuringRead: a.stableDuringRead, lastEvent: a.lastEvent },
    git: t.wt?.git ? { head: t.wt.git.head, headDate: t.wt.git.headDate, detached: t.wt.git.detached, branch: t.wt.git.branch, dirty: t.wt.git.dirty, branchesContainingHead: t.wt.git.branchesContainingHead } : null,
    warnings: t.warnings, signals: t.signals, seedEstimate: est,
    snapshotStats: { taskStarted: a.taskStarted, taskComplete: a.taskComplete, turnAborted: a.turnAborted, compactedCount: a.compactedCount, lastCompaction: a.lastCompaction ? { ordinal: a.lastCompaction.ordinal, timestamp: a.lastCompaction.timestamp, windowNumber: a.lastCompaction.windowNumber, userMessages: a.lastCompaction.userMessages } : null, pendingToolCalls: [...a.pendingCalls.values()], reasoning: a.reasoning, callCount: a.callCount, outputCount: a.outputCount },
    sameCwdThreads: t.resolved.sameCwd.length, childThreads: t.resolved.children.length,
    handoverMemoLength: t.memo.length,
    codexCompat: t.compat ?? null,
  };
  // With only a threadId there is no worktree → omit `git` entirely (the tool output schema types it as an
  // object; the Client preview card also checks `preview.git` before rendering the git row).
  if (!t.wt?.git) delete out.git;
  return out;
}

// ---------------------------------------------------------------- session creation
async function ensureWorkspace(ctx, cwd) {
  let ws = null;
  try { ws = await ctx.workspaceRegistry.resolveByPath(cwd); } catch { ws = null; }
  if (!ws) {
    const title = (path.basename(cwd) || 'workspace') + ' (Codex)';
    ws = await ctx.workspaceRegistry.create(cwd, title);
  }
  return ws;
}

function importKeyOf(a) {
  return crypto.createHash('sha256').update([a.file, a.size, a.mtimeMs, a.lastOrdinal, a.sha256 ?? ''].join('|')).digest('hex');
}

/** Compare the source rollout's current stat with the manifest snapshot (drift after import). */
function sourceDrift(m) {
  try {
    const st = fs.statSync(m.source.rolloutFile);
    const changed = st.size !== m.source.size || Math.abs((st.mtimeMs ?? 0) - (m.source.mtimeMs ?? 0)) > 1;
    return {
      changed, importedSize: m.source.size, currentSize: st.size,
      importedMtime: new Date(m.source.mtimeMs).toISOString(), currentMtime: new Date(st.mtimeMs).toISOString(),
    };
  } catch (e) { return { changed: null, error: String(e?.message ?? e) }; }
}

function dedupeResult(m, est) {
  return {
    ok: true, deduplicated: true, sessionId: m.sessionId, title: m.sessionTitle, cwd: m.targetCwd,
    workspaceId: m.workspaceId ?? null, attached: true, attachError: null,
    seed: { events: m.seedEvents ?? null, stats: m.seedStats, estimate: m.seedEstimate ?? est },
    archiveDir: archiveDir(m.sessionId), warnings: m.warnings ?? [],
    note: 'the same snapshot was already imported; returning the existing session (pass forceNew to import anyway)',
    next: 'Open the existing session; its archive tools read the full original history.',
  };
}

async function importTarget(ctx, { worktree, thread, cwd, budget, maxOutput, signal, onProgress, forceNew = false, allowUntested = false, forceTakeover = false }) {
  const budgetChars = Number.isFinite(budget) ? budget : 450000;
  const maxOutputChars = Number.isFinite(maxOutput) ? maxOutput : 4000;
  const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
  const throwIfAborted = () => { if (signal?.aborted) throw abortErr(); };
  const report = (phase, percent) => { try { if (onProgress) onProgress({ phase, percent: Math.max(0, Math.min(100, Math.round(percent))) }); } catch {} };
  report('analyze', 1);
  const target = await analyzeTarget({
    worktree, thread, withOffsets: true, signal,
    onAnalyzeProgress: (read, total) => report('analyze', 1 + 57 * Math.min(1, read / Math.max(1, total))),
  });
  throwIfAborted();
  if (target.compat?.blocking && !allowUntested) {
    throw new Error(`Codex rollout version ${target.compat.cliVersion} is outside the tested Codex lines (${TESTED_CODEX_LINES.join(', ')}); refusing to import. Set allowUntestedCodexVersion: true (or --allow-untested / profile config) to try anyway.`);
  }
  if (target.activity?.codexLockActive && !forceTakeover) {
    throw new Error(`Codex thread writer lock is active for ${target.activity.codexLockFile}${target.activity.codexLockPid ? ' (pid ' + target.activity.codexLockPid + ')' : ''}; confirm Codex has stopped and pass forceTakeover:true (--force-takeover) to import anyway.`);
  }
  const cwdToUse = cwd ? stripLong(path.resolve(cwd)) : target.targetCwd;
  if (!cwdToUse || !fs.existsSync(cwdToUse) || !fs.statSync(cwdToUse).isDirectory()) {
    throw new Error('target working directory is not an existing directory: ' + cwdToUse);
  }
  const a = target.a;
  const est = estimateSeed(a, { budget: budgetChars, maxOutput: maxOutputChars }, target.memo.length);
  if (!est.fitsBudget) {
    throw new Error(`latest-window seed estimate ${fmt(est.estimatedSeedChars)} chars exceeds budget ${fmt(budgetChars)}; raise budget or lower maxOutput`);
  }

  const importKey = importKeyOf(a);
  const existingManifests = listImported();
  if (!forceNew) {
    const prior = existingManifests
      .filter((m) => m.importKey === importKey && m.importState !== 'failed')
      .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)))[0];
    if (prior) { report('done', 100); return dedupeResult(prior, est); }
  }
  const earlierSameSource = existingManifests.filter((m) => m.importKey && m.importKey !== importKey && m.importState === 'complete'
    && m.threadId === target.threadId && m.source && m.source.rolloutFile === a.file);
  const extraWarnings = earlierSameSource.length
    ? [`源 rollout 在更早的导入（${earlierSameSource.map((m) => m.sessionId.slice(8, 16)).join(', ')}）之后有更新；本次是一次新快照的导入（不是重复）。`]
    : [];
  const priorLock = readHandoverLock(target.threadId);
  if (priorLock && priorLock.sessionId) {
    if (!forceTakeover) throw new Error(`this Codex thread is already handed over to DSH session ${priorLock.sessionId} (locked ${priorLock.at || priorLock.updatedAt || '?'}); archive/unlock it or pass forceTakeover:true`);
    extraWarnings.push(`forceTakeover：覆盖了原 handover lock（原会话 ${priorLock.sessionId}）；同一个工作树不要在多个会话里同时操作。`);
  }
  if (target.activity?.codexLockActive && forceTakeover) extraWarnings.push('forceTakeover：无视了 Codex 线程写锁文件的活跃判定。');

  const sessionId = 'session-' + crypto.randomUUID();
  const baseTitle = target.threadTitle;
  const sessionTitle = truncateHandoverTitle('Codex · ' + baseTitle, 80);
  const seed = buildSeed(a, {
    threadId: target.threadId, threadTitle: baseTitle, targetCwd: cwdToUse, wt: target.wt, signals: target.signals, sessionTitle,
  }, { maxOutput: maxOutputChars });
  if (!seed.events.length) throw new Error('converter produced no DSH events');
  report('seed', 62);

  // Write the archive sidecar BEFORE creating the session: even a later failure leaves a manifest we can inspect.
  report('archive', 66);
  const dir = archiveDir(sessionId);
  const manifest = {
    version: 2, pluginVersion: PLUGIN_VERSION, createdAt: new Date().toISOString(), importState: 'preparing', importKey,
    sessionId, sessionTitle, threadId: target.threadId, threadTitle: baseTitle,
    targetCwd: cwdToUse, worktree: target.wt ? { given: target.wt.given, resolved: target.wt.resolved } : null,
    git: target.wt?.git ? {
      head: target.wt.git.head, headDate: target.wt.git.headDate, branch: target.wt.git.branch, detached: target.wt.git.detached,
      dirty: target.wt.git.dirty, branchesContainingHead: target.wt.git.branchesContainingHead,
    } : null,
    source: {
      rolloutFile: a.file, size: a.size, mtimeMs: a.mtimeMs, sha256: a.sha256,
      compression: a.compression ?? null, uncompressedSize: a.uncompressedSize ?? null,
      firstOrdinal: a.firstOrdinal, lastOrdinal: a.lastOrdinal, lastTs: a.lastTs, lineCount: a.lineCount,
      firstTs: a.firstTs, stableDuringRead: a.stableDuringRead,
    },
    options: { mode: 'latest-window', cutOrdinal: est.cutOrdinal, budget: budgetChars, maxOutput: maxOutputChars, forceNew: forceNew === true, forceTakeover: forceTakeover === true },
    seedEstimate: est, seedStats: seed.stats, seedEvents: seed.events.length, handoverTextLength: seed.handoverTextLength,
    authoritativeFacts: authoritativeFacts(a, { wt: target.wt, targetCwd: cwdToUse }).join('\n'),
    warnings: [...target.warnings, ...extraWarnings], signals: target.signals,
    lastRealUser: a.lastRealUser ? { ordinal: a.lastRealUser.ordinal, ts: a.lastRealUser.ts, text: a.lastRealUser.text.slice(0, 400) } : null,
    lastAssistant: a.lastAssistant ? { ordinal: a.lastAssistant.ordinal, ts: a.lastAssistant.ts, text: a.lastAssistant.text.slice(0, 400) } : null,
    archive: { indexFile: path.join(dir, 'index.jsonl'), hasOffsets: true },
  };
  const writeManifest = () => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.mkdirSync(dir, { recursive: true });
  writeManifest();
  try {
    const recs = buildIndexRecords(a);
    fs.writeFileSync(path.join(dir, 'index.jsonl'), recs.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  } catch (e) {
    manifest.archiveError = String(e?.message ?? e);
    writeManifest();
  }

  // Acquire the per-thread owner lock atomically before creating anything in DSH.
  let lockState = null;
  try {
    lockState = acquireHandoverLock(target.threadId, sessionId, a.lastOrdinal, { force: forceTakeover });
  } catch (e) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    throw e;
  }

  let sessionCreated = false;
  let handle = null;
  let ws = null; let attached = false; let attachError = null;
  let data;
  try {
    throwIfAborted();
    report('create', 68);
    try {
      data = await ctx.sessionData.create(sessionId, { cwd: cwdToUse, createdAt: seed.events[0].time, isSeeded: false }, { seed: seed.events, signal });
    } catch (e) {
      throw new Error('DSH rejected the seed: ' + (e?.message ?? e));
    }
    sessionCreated = true;
    report('create', 79);
    throwIfAborted();
    report('agent', 80);
    try {
      handle = await ctx.agents.createFromData(data, { mode: 'create', signal });
    } catch (e) {
      try { await data.close?.(); } catch {}
      throw new Error('failed to create the DSH agent from the seed: ' + (e?.message ?? e));
    }
    await handle.dispose(); handle = null;
    report('agent', 87);
    throwIfAborted();
    report('attach', 89);
    try {
      ws = await ensureWorkspace(ctx, cwdToUse);
      await ws.attachSession(sessionId);
      attached = true;
    } catch (e) { attachError = String(e?.message ?? e); }
    report('attach', 92);
  } catch (e) {
    // Failure after the session was created: DSH has no delete API. Try to hide the partial session
    // through the workspace registry, and record the outcome in the manifest for later inspection.
    manifest.importState = 'failed';
    manifest.error = String(e?.message ?? e);
    manifest.sessionCreated = sessionCreated;
    if (sessionCreated) {
      try { await ctx.workspaceRegistry?.archiveSession?.(sessionId); manifest.cleanup = 'archiveSession called on the partial session'; }
      catch (ce) { manifest.cleanupError = String(ce?.message ?? ce); }
    } else {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
    if (lockState) {
      try {
        if (lockState.replaced) restoreHandoverLock(target.threadId, lockState.replaced);
        else releaseHandoverLock(target.threadId, sessionId);
      } catch {}
    }
    if (fs.existsSync(dir)) { try { writeManifest(); } catch {} }
    throw e;
  }

  manifest.importState = 'complete';
  manifest.workspaceId = ws?.id ?? null;
  manifest.attached = attached;
  manifest.attachError = attachError;
  manifest.completedAt = new Date().toISOString();
  if (earlierSameSource.length) manifest.supersedes = earlierSameSource.map((m) => m.sessionId);
  writeManifest();
  report('done', 100);

  return {
    ok: true, deduplicated: false, sessionId, title: sessionTitle, cwd: cwdToUse, workspaceId: ws?.id ?? null, attached, attachError,
    seed: { events: seed.events.length, stats: seed.stats, estimate: est },
    archiveDir: dir, warnings: [...target.warnings, ...extraWarnings],
    sourceChangedSinceEarlierImport: earlierSameSource.length > 0,
    next: 'Open the new session in the sidebar (its title starts with "Codex · "). In that session use codex_archive_search / codex_archive_read / codex_archive_info to query the full archived history.',
  };
}
// ---------------------------------------------------------------- archive formatting & retrieval
function readRawOrdinal(manifest, ordinal) {
  const recs = loadIndex(manifest.sessionId);
  if (!recs) throw new Error('archive index missing for session ' + manifest.sessionId);
  // Records are in file order (normally ascending ordinal). Do NOT index the array by ordinal:
  // 0.179 forked/attached threads start at a non-zero ordinal (e.g. 61133), so recs[61133] is undefined.
  let rec = null;
  { let lo = 0, hi = recs.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1; const o = recs[mid]?.o; if (o === ordinal) { rec = recs[mid]; break; } if (typeof o !== 'number') break; if (o < ordinal) lo = mid + 1; else hi = mid - 1; } }
  if (!rec) rec = recs.find((r) => r.o === ordinal) || null;
  if (!rec) throw new Error('ordinal not found in archive index: ' + ordinal);
  if (isZstdRollout(manifest.source.rolloutFile)) {
    // offsets in index.jsonl are byte offsets of the DECOMPRESSED text for .jsonl.zst archives
    const all = cachedRolloutBytes(manifest.source.rolloutFile);
    return JSON.parse(all.subarray(rec.off, rec.off + rec.len).toString('utf8').replace(/\r?\n$/, ''));
  }
  const fd = fs.openSync(manifest.source.rolloutFile, 'r');
  try {
    const buf = Buffer.alloc(rec.len);
    const n = fs.readSync(fd, buf, 0, rec.len, rec.off);
    return JSON.parse(buf.subarray(0, n).toString('utf8').replace(/\r?\n$/, ''));
  } finally { fs.closeSync(fd); }
}

function describeItem(obj) {
  const p = obj.payload ?? {};
  const ord = obj.ordinal;
  if (obj.type === 'response_item') {
    if (p.type === 'message') return { kind: 'message', role: p.role, label: `message ${p.role}`, text: messageText(p.content) };
    if (p.type === 'reasoning') return { kind: 'reasoning', label: 'reasoning', text: reasoningSummaryText(p.summary) };
    if (p.type === 'custom_tool_call') return { kind: 'tool-call', name: p.name, label: `tool-call ${p.name}`, text: String(p.input ?? '') };
    if (p.type === 'function_call') return { kind: 'tool-call', name: p.name, label: `tool-call ${p.name}`, text: String(p.arguments ?? '') };
    if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') return { kind: 'tool-output', label: `tool-output ${p.call_id ?? ''}`, text: outputText(p.output) };
    return { kind: 'other', label: 'response_item/' + (p.type ?? ''), text: JSON.stringify(p) };
  }
  if (obj.type === 'compacted') {
    return { kind: 'compaction', label: `compaction window #${p.window_number}`, text: `(Codex compaction; encrypted summary ${String(p.compacted ?? p.encrypted_content ?? '').length} chars; replacement_history ${p.replacement_history?.length ?? 0} items)` };
  }
  if (obj.type === 'event_msg') return { kind: 'event', label: 'event_msg/' + (p.type ?? ''), text: JSON.stringify(p) };
  if (obj.type === 'turn_context') return { kind: 'turn_context', label: 'turn_context', text: `model=${p.model} cwd=${p.cwd} approval=${p.approval_policy} sandbox=${JSON.stringify(p.sandbox_policy)}` };
  return { kind: 'other', label: obj.type ?? 'unknown', text: JSON.stringify(p) };
}

function formatArchiveItem(obj, maxChars) {
  const d = describeItem(obj);
  const head = `[ordinal ${obj.ordinal} · ${obj.timestamp}] ${d.label}`;
  let body;
  if (d.kind === 'reasoning' && !d.text.trim()) body = '(encrypted reasoning only — not readable; no summary text in the snapshot)';
  else body = clip(d.text, maxChars);
  return head + '\n' + body;
}

function sqliteBuiltin() {
  let m;
  try { m = process.getBuiltinModule('node:sqlite'); } catch (e) { throw new Error('node:sqlite is not available: ' + (e?.message ?? e)); }
  if (!m || !m.DatabaseSync) throw new Error('node:sqlite is not available');
  return m;
}
function searchIndexPath(sessionId) { return path.join(archiveDir(sessionId), 'search.sqlite'); }
const SEARCH_INDEX_VERSION = 1;

/** Validate a session's FTS sidecar against the manifest snapshot; returns row count or null if (re)build is needed. */
function searchIndexValid(manifest) {
  const f = searchIndexPath(manifest.sessionId);
  if (!fs.existsSync(f)) return null;
  let db = null;
  try {
    db = new (sqliteBuiltin().DatabaseSync)(f, { readOnly: true });
    const v = db.prepare('PRAGMA user_version').get()?.user_version;
    const meta = db.prepare('select v from meta where k = ?').get('source_sha256');
    const cnt = db.prepare('select count(*) as c from lines').get()?.c ?? 0;
    if (v === SEARCH_INDEX_VERSION && meta && meta.v === manifest.source?.sha256 && cnt > 0) return cnt;
    return null;
  } catch { return null; } finally { try { db?.close(); } catch {} }
}

/** Build the sidecar FTS5 trigram index (lazy, atomic temp+rename). Node 24's sqlite has FTS5 trigram. */
async function buildSearchIndex(manifest) {
  const f = searchIndexPath(manifest.sessionId);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + '.tmp-' + process.pid + '-' + Date.now();
  const { DatabaseSync } = sqliteBuiltin();
  let db = null;
  try {
    db = new DatabaseSync(tmp);
    db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
    db.exec("CREATE VIRTUAL TABLE lines USING fts5(ordinal UNINDEXED, ts UNINDEXED, kind UNINDEXED, label UNINDEXED, text UNINDEXED, hay, tokenize='trigram')");
    db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT)');
    const ins = db.prepare('INSERT INTO lines (ordinal, ts, kind, label, text, hay) VALUES (?,?,?,?,?,?)');
    db.exec('BEGIN');
    const rl = readline.createInterface({ input: rolloutTextStream(manifest.source.rolloutFile), crlfDelay: Infinity });
    let count = 0;
    for await (const line of rl) {
      let obj; try { obj = JSON.parse(line); } catch { continue; }
      const d = describeItem(obj);
      const label = String(d.label ?? ''); const text = String(d.text ?? '');
      ins.run(Number.isFinite(obj.ordinal) ? obj.ordinal : null, obj.timestamp ?? null, d.kind ?? null, label, text, (label + '\n' + text).toLowerCase());
      count++;
    }
    db.exec('COMMIT');
    db.exec('PRAGMA user_version = ' + SEARCH_INDEX_VERSION);
    const setMeta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?)');
    setMeta.run('source_sha256', manifest.source?.sha256 ?? '');
    setMeta.run('built_at', new Date().toISOString());
    db.close(); db = null;
    try { fs.rmSync(f, { force: true }); } catch {}
    fs.renameSync(tmp, f);
    return { built: true, lines: count };
  } catch (e) {
    try { db?.close(); } catch {}
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

async function ensureSearchIndex(manifest) {
  const valid = searchIndexValid(manifest);
  if (valid != null) return { built: false, lines: valid };
  return buildSearchIndex(manifest);
}

/** FTS5 query over the trigram index: q must be >=3 unicode chars and already lower-cased. Returns hits in ordinal order. */
function archiveSearchIndexed(manifest, ql, n) {
  const { DatabaseSync } = sqliteBuiltin();
  const db = new DatabaseSync(searchIndexPath(manifest.sessionId), { readOnly: true });
  try {
    const match = '"' + ql.replace(/"/g, '""') + '"';
    const rows = db.prepare('SELECT ordinal, ts, kind, label, text FROM lines WHERE lines MATCH ? ORDER BY rowid LIMIT ?').all(match, n);
    const total = db.prepare('SELECT count(*) AS c FROM lines').get()?.c ?? 0;
    const hits = [];
    for (const r of rows) {
      const src = String(r.label ?? '') + '\n' + String(r.text ?? '');
      const i = src.toLowerCase().indexOf(ql);
      if (i < 0) continue;
      const start = Math.max(0, i - 140); const end = Math.min(src.length, i + ql.length + 220);
      hits.push({ ordinal: r.ordinal, ts: r.ts, kind: r.kind, label: r.label, snippet: (start > 0 ? '…' : '') + src.slice(start, end) + (end < src.length ? '…' : '') });
    }
    return { hits, scannedLines: total };
  } finally { try { db.close(); } catch {} }
}

/** Original linear scan; also the fallback for short queries / missing or unreadable index. */
async function archiveSearchLinear(manifest, query, limit) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query must not be empty');
  const n = Math.min(Math.max(Number(limit) || 10, 1), 30);
  const ql = q.toLowerCase();
  const rl = readline.createInterface({ input: rolloutTextStream(manifest.source.rolloutFile), crlfDelay: Infinity });
  const hits = [];
  let scanned = 0;
  for await (const line of rl) {
    scanned++;
    if (!line.toLowerCase().includes(ql)) continue;
    let obj; try { obj = JSON.parse(line); } catch { continue; }
    const d = describeItem(obj);
    const hay = (d.label + '\n' + d.text).toLowerCase();
    const i = hay.indexOf(ql);
    if (i < 0) continue;
    const src = d.label + '\n' + d.text;
    const start = Math.max(0, i - 140);
    const end = Math.min(src.length, i + ql.length + 220);
    hits.push({ ordinal: obj.ordinal, ts: obj.timestamp, kind: d.kind, label: d.label, snippet: (start > 0 ? '…' : '') + src.slice(start, end) + (end < src.length ? '…' : '') });
    if (hits.length >= n) break;
  }
  return { query: q, hits, scannedLines: scanned, note: hits.length >= n ? `stopped after ${n} hits` : undefined };
}

async function archiveSearch(manifest, query, limit) {
  const q = String(query ?? '').trim();
  if (!q) throw new Error('query must not be empty');
  const n = Math.min(Math.max(Number(limit) || 10, 1), 30);
  const ql = q.toLowerCase();
  if ([...ql].length >= 3) {
    let idxErr = null;
    try { await ensureSearchIndex(manifest); } catch (e) { idxErr = e; }
    if (!idxErr) {
      try {
        const r = archiveSearchIndexed(manifest, ql, n);
        return { query: q, hits: r.hits, scannedLines: r.scannedLines, engine: 'fts5-trigram', note: r.hits.length >= n ? `stopped after ${n} hits` : undefined };
      } catch (e) { idxErr = e; }
    }
    const r = await archiveSearchLinear(manifest, query, limit);
    return { ...r, engine: 'linear-fallback', indexError: String(idxErr?.message ?? idxErr) };
  }
  const r = await archiveSearchLinear(manifest, query, limit);
  return { ...r, engine: 'linear-short-query' };
}
// ---------------------------------------------------------------- plugin
export function apply(ctx, config = {}) {
  if (!['win32', 'darwin', 'linux'].includes(process.platform)) {
    throw new Error('dsh-codex-handover supports Windows, macOS and Linux (process.platform = ' + process.platform + ' is not supported).');
  }
  const cfg = { budget: 450000, maxOutput: 4000, signalCalls: 400, ...config };
  resetZstdCache();
  zstdCacheMaxBytes = Number.isFinite(cfg.zstdCacheBytes) ? Math.max(0, cfg.zstdCacheBytes) : (64 * 1024 * 1024);
  const log = (m) => { try { ctx.logger?.info?.('[codex-handover] ' + m); } catch {} };
  const diag = { previewRoute: false, importRoute: false };

  const jsonText = (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }];
  const outObj = (props) => ({ type: 'object', properties: props, additionalProperties: true });

  // ---- tools -------------------------------------------------------------
  ctx.tools.register({
    name: 'codex_handover_preview',
    description: 'Read-only preview of taking over a local Codex worktree thread: resolves the thread from the worktree (codex-thread.json / state_5.sqlite / rollout), reports snapshot size, git state, working-directory conflicts, warnings, and the latest-window seed estimate. Use it before codex_handover_import. Arguments: worktreePath (directory) and/or threadId.',
    parameters: { type: 'object', properties: { worktreePath: { type: 'string', description: 'Codex worktree directory, e.g. ~/.codex/worktrees/<id>/<repo> (Windows: C:\\Users\\you\\.codex\\worktrees\\<id>\\<repo>)' }, threadId: { type: 'string', description: 'Codex thread id (optional alternative)' } }, additionalProperties: false },
    output: { schema: outObj({ ok: { type: 'boolean' }, threadId: { type: 'string' }, title: { type: 'string' }, targetWorkingDirectory: { type: 'string' }, snapshot: { type: 'object' }, git: { type: 'object' }, warnings: { type: 'array' }, seedEstimate: { type: 'object' } }), render: jsonText },
    timeoutMs: 300000,
    async execute(args) {
      const t = await analyzeTarget({ worktree: args?.worktreePath, thread: args?.threadId, signalCalls: cfg.signalCalls });
      return previewSummary(t, cfg);
    },
  });

  ctx.tools.register({
    name: 'codex_handover_import',
    description: 'Import a read-only snapshot of a local Codex worktree thread as a NEW native DSH Session whose working directory is the worktree. ONLY call after the user explicitly asks to take over that Codex thread. This creates a real DSH session (visible in the sidebar), attaches it to a workspace for that directory, and installs a read-only archive (codex_archive_* tools usable inside the new session). It never writes ~/.codex, never changes git state, and does not inherit Codex permissions. Importing the SAME snapshot again returns the existing session (deduplicated: true); pass forceNew: true to create another one on purpose. If the per-thread handover lock is owned by another session, or the Codex thread-writer lock looks active, import is refused by default; pass forceTakeover: true only after confirming it is safe.',
    parameters: { type: 'object', properties: { worktreePath: { type: 'string', description: 'Codex worktree directory' }, threadId: { type: 'string', description: 'Codex thread id (optional)' }, cwd: { type: 'string', description: 'Working directory for the new DSH session; defaults to the worktree directory' }, maxOutputChars: { type: 'number', description: 'Per tool-output char cap inside the seed (default 4000)' }, forceNew: { type: 'boolean', description: 'Create a new session even when this exact snapshot was already imported (default false)' }, allowUntestedCodexVersion: { type: 'boolean', description: 'Proceed even when session_meta.cli_version is outside the tested Codex lines (0.171, 0.179) (default false)' }, forceTakeover: { type: 'boolean', description: 'Override the per-thread DSH handover lock / active Codex writer lock (default false; only after confirming Codex has stopped)' } }, additionalProperties: false },
    output: { schema: outObj({ ok: { type: 'boolean' }, sessionId: { type: 'string' }, title: { type: 'string' }, cwd: { type: 'string' }, attached: { type: 'boolean' }, warnings: { type: 'array' } }), render: jsonText },
    timeoutMs: 600000,
    async execute(args, exec) {
      return importTarget(ctx, { worktree: args?.worktreePath, thread: args?.threadId, cwd: args?.cwd, maxOutput: args?.maxOutputChars ?? cfg.maxOutput, budget: cfg.budget, signal: exec?.signal, forceNew: args?.forceNew === true, allowUntested: args?.allowUntestedCodexVersion === true || cfg.allowUntestedCodexVersion === true, forceTakeover: args?.forceTakeover === true });
    },
  });

  ctx.tools.register({
    name: 'codex_archive_info',
    description: 'Information about the Codex archive this session was imported from: source thread, rollout snapshot, import options, and the available codex_archive_read / codex_archive_search tools. Only works inside a session created by codex_handover_import.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: outObj({ text: { type: 'string' } }), render: jsonText },
    timeoutMs: 60000,
    async execute(_args, exec) {
      const id = exec?.agent?.id;
      const m = id ? loadManifest(id) : null;
      if (!m) throw new Error('this session is not a Codex handover session (no archive manifest)');
      const drift = sourceDrift(m);
      const driftLine = drift.changed === null
        ? `source drift: cannot stat the rollout (${drift.error})`
        : drift.changed
          ? `⚠ source drift: the rollout changed AFTER this import (size ${fmt(drift.importedSize)} → ${fmt(drift.currentSize)}; mtime ${drift.importedMtime} → ${drift.currentMtime}). The archive still describes the imported snapshot; import again (preview → import) for a newer snapshot.`
          : 'source drift: none (source rollout unchanged since import)';
      const hlock = readHandoverLock(m.threadId);
      const text = [
        `Codex archive for this session`, `thread: ${m.threadId}「${m.threadTitle}」`,
        `rollout: ${m.source.rolloutFile}`, `snapshot: ordinal ${m.source.firstOrdinal}..${m.source.lastOrdinal}, ${fmt(m.source.lineCount)} lines, ${fmt(m.source.size)} bytes, sha256 ${m.source.sha256}`,
        `imported: ${m.createdAt} ; options: ${JSON.stringify(m.options)}`,
        `seed: ${m.seedStats?.steps ?? '?'} steps, ${m.seedStats?.toolCalls ?? '?'} tool calls, ${m.seedStats?.toolResults ?? '?'} tool results, ${m.seedStats?.truncatedOutputs ?? '?'} outputs truncated, ${m.seedStats?.syntheticResults ?? '?'} synthetic results`,
        driftLine,
        `handover lock owner: ${hlock && hlock.sessionId ? hlock.sessionId + ' @ ' + (hlock.at || '?') : 'none'}`,
        `available tools: codex_archive_read({ordinal}) | codex_archive_read({from,to}) | codex_archive_search({query, limit}) | codex_archive_info()`,
        `readable: all original messages, tool inputs/outputs (full text), summaries of readable reasoning. NOT readable: encrypted reasoning and encrypted compaction summaries.`,
      ].join('\n');
      return { text };
    },
  });

  ctx.tools.register({
    name: 'codex_archive_read',
    description: 'Read the original archived Codex thread entry at an ordinal, or a small ordinal range (from..to), from the read-only archive. Returns plain text: messages, tool calls/inputs, tool outputs (full unless clipped by maxChars), readable reasoning summaries. Encrypted reasoning is marked unreadable. Only inside a Codex handover session.',
    parameters: { type: 'object', properties: { ordinal: { type: 'number', description: 'Single ordinal (0..lastOrdinal)' }, from: { type: 'number', description: 'Start ordinal (inclusive) for a range read' }, to: { type: 'number', description: 'End ordinal (inclusive), at most 12 entries per call' }, maxChars: { type: 'number', description: 'Per-entry char cap (default 6000)' } }, additionalProperties: false },
    output: { schema: outObj({ text: { type: 'string' }, ordinals: { type: 'array' } }), render: jsonText },
    timeoutMs: 120000,
    async execute(args, exec) {
      const id = exec?.agent?.id;
      const m = id ? loadManifest(id) : null;
      if (!m) throw new Error('this session is not a Codex handover session (no archive manifest)');
      const maxChars = Math.min(Math.max(Number(args?.maxChars) || 6000, 200), 40000);
      const outs = []; const ords = [];
      const one = (ord) => {
        if (!Number.isInteger(ord) || ord < (m.source.firstOrdinal ?? 0) || ord > m.source.lastOrdinal) throw new Error(`ordinal out of range: ${ord} (valid ${m.source.firstOrdinal}..${m.source.lastOrdinal})`);
        const obj = readRawOrdinal(m, ord);
        outs.push(formatArchiveItem(obj, maxChars)); ords.push(ord);
      };
      if (Number.isInteger(args?.ordinal)) one(args.ordinal);
      else if (Number.isInteger(args?.from)) {
        const from = args.from; const to = Number.isInteger(args.to) ? args.to : from;
        if (to < from) throw new Error('to must be >= from');
        if (to - from + 1 > 12) throw new Error('range too large: at most 12 entries per call; narrow to..from or use codex_archive_search');
        for (let o = from; o <= to; o++) one(o);
      } else throw new Error('pass ordinal, or from (and optional to)');
      let text = outs.join('\n\n');
      if (text.length > 90000) text = clip(text, 90000);
      return { text: text + `\n\n[read ${ords.length} archive entr${ords.length === 1 ? 'y' : 'ies'}: ${ords[0]}${ords.length > 1 ? '..' + ords[ords.length - 1] : ''}; full thread has ordinal ${m.source.firstOrdinal}..${m.source.lastOrdinal}]`, ordinals: ords };
    },
  });

  ctx.tools.register({
    name: 'codex_archive_search',
    description: 'Search the full original Codex thread archive (all turns, not just the seed window) for a text query; returns ordinal + timestamp + kind + a short snippet for up to `limit` hits. Use codex_archive_read to read a hit in full. Only inside a Codex handover session.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Case-insensitive text to find' }, limit: { type: 'number', description: 'Max hits (default 10, max 30)' } }, required: ['query'], additionalProperties: false },
    output: { schema: outObj({ text: { type: 'string' }, hits: { type: 'array' } }), render: jsonText },
    timeoutMs: 300000,
    async execute(args, exec) {
      const id = exec?.agent?.id;
      const m = id ? loadManifest(id) : null;
      if (!m) throw new Error('this session is not a Codex handover session (no archive manifest)');
      const r = await archiveSearch(m, args?.query, args?.limit);
      const text = r.hits.length === 0
        ? `No hits for "${r.query}" (scanned ${fmt(r.scannedLines)} lines).`
        : r.hits.map((h, i) => `#${i + 1} [ordinal ${h.ordinal} · ${h.ts}] ${h.label}\n${h.snippet.replace(/\s+/g, ' ').slice(0, 700)}`).join('\n\n');
      return { text: text + (r.note ? `\n(${r.note})` : ''), hits: r.hits, query: r.query, scannedLines: r.scannedLines };
    },
  });

  ctx.tools.register({
    name: 'codex_handover_manage',
    description: 'Manage Codex handover imports in this profile. action="list" lists imported sessions (manifest-backed: sessionId, title, source thread, import time, importState, source drift). action="archive" archives one imported session through the workspace registry (hides it from the sidebar, keeps all files) and releases the per-thread handover lock when it belongs to that session. action="unlock" (requires threadId) clears the per-thread handover lock. action="reindex" (requires sessionId) rebuilds the FTS search index. Only manifest-backed Codex handover sessions are accepted for archive.',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'archive', 'unlock', 'reindex'], description: 'list | archive | unlock' }, sessionId: { type: 'string', description: 'Required for archive' }, threadId: { type: 'string', description: 'Required for unlock' } }, required: ['action'], additionalProperties: false },
    output: { schema: outObj({ ok: { type: 'boolean' }, sessions: { type: 'array' } }), render: jsonText },
    timeoutMs: 60000,
    async execute(args) {
      if (args?.action === 'list') {
        let commandRegistered = false;
        try { commandRegistered = !!ctx.commands.find({ id: 'codex-handover-diagnostic' }, 'codex-takeover'); } catch {}
        return { ok: true, sessions: listImported().map((m) => ({ sessionId: m.sessionId, title: m.sessionTitle, threadId: m.threadId, createdAt: m.createdAt, importState: m.importState ?? 'legacy', lastOrdinal: m.source?.lastOrdinal, seedEvents: m.seedStats?.steps, seedStats: m.seedStats, drift: (() => { const d = sourceDrift(m); return { changed: d.changed, importedSize: d.importedSize, currentSize: d.currentSize }; })(), lock: (() => { const l = readHandoverLock(m.threadId); return l ? { sessionId: l.sessionId, at: l.at } : null; })() })), diagnostics: { ...diag, commandRegistered } };
      }
      if (args?.action === 'archive') {
        const sid = String(args?.sessionId ?? '');
        if (!sid) throw new Error('sessionId is required for archive');
        // Only sessions created by this plugin (manifest-backed; includes failed partial ones) may be archived.
        const m = loadManifest(sid);
        if (!m) throw new Error('not a Codex handover session (no archive manifest): ' + sid);
        await ctx.workspaceRegistry.archiveSession(sid);
        const lockReleased = releaseHandoverLock(m.threadId, sid);
        return { ok: true, sessionId: sid, archived: true, lockReleased };
      }
      if (args?.action === 'reindex') {
        const sid = String(args?.sessionId ?? '');
        if (!sid) throw new Error('sessionId is required for reindex');
        const m = loadManifest(sid);
        if (!m) throw new Error('not a Codex handover session (no archive manifest): ' + sid);
        const r = await buildSearchIndex(m);
        return { ok: true, sessionId: sid, reindexed: true, lines: r.lines };
      }
      if (args?.action === 'unlock') {
        const tid = String(args?.threadId ?? '');
        if (!tid) throw new Error('threadId is required for unlock');
        const lock = readHandoverLock(tid);
        if (!lock) return { ok: true, threadId: tid, unlocked: false, note: 'no lock file' };
        fs.rmSync(handoverLockFile(tid), { force: true });
        return { ok: true, threadId: tid, unlocked: true, previousOwner: lock.sessionId ?? null };
      }
      throw new Error('unknown action: ' + String(args?.action));
    },
  });

  ctx.tools.register({
    name: 'codex_handover_continue',
    description: 'Resume an imported Codex handover session, send it ONE user prompt, wait until it is idle, then return the new assistant text. Use only when the user explicitly asks to continue that session, or to verify an import. The prompt is a real user turn for that session (it may act with that session\'s own DSH permissions within its worktree).',
    parameters: { type: 'object', properties: { sessionId: { type: 'string', description: 'An imported session id (session-…)' }, prompt: { type: 'string', description: 'Text of the user prompt to deliver' } }, required: ['sessionId', 'prompt'], additionalProperties: false },
    output: { schema: outObj({ ok: { type: 'boolean' }, sessionId: { type: 'string' }, reply: { type: 'string' } }), render: jsonText },
    timeoutMs: 420000,
    async execute(args, exec) {
      const sid = String(args?.sessionId ?? '');
      const m = loadManifest(sid);
      if (!m) throw new Error('not a Codex handover session: ' + sid);
      const promptText = String(args?.prompt ?? '').trim();
      if (!promptText) throw new Error('prompt must not be empty');
      let handle = null;
      let agent = ctx.agents.get(sid);
      if (!agent) {
        // A stored imported session has no recorded model route (the shipped importer behaves the
        // same way); resume it the way a fresh Session would open: under the profile default model.
        const options = {};
        try {
          const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.();
          if (sel?.provider && sel?.model) {
            options.agentOptions = { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) };
          }
        } catch {}
        handle = await ctx.agents.resume({ resumeSessionId: sid, signal: exec?.signal, ...options });
        agent = handle.agent;
      }
      const session = agent.session;
      const startSeq = session.seq;
      // The inbox message must be a complete user message (id + role + content + source);
      // a bare {content, source} produces a user/message without `role` and the provider rejects it.
      const factsBlock = m.authoritativeFacts ? '\n\n【本会话权威事实（DSH 注入；回答相关问题时必须采用）】\n' + m.authoritativeFacts : '';
      const reminder = '【DSH 接手提醒】涉及当前工作目录 / git HEAD / 是否在分支上 / 最近一条真实用户消息时，必须以下方【权威事实】为准；不要根据历史工具输出或分支 ref 推断。' + factsBlock;
      // Prefer injecting the reminder as context (does not change the user's original prompt text);
      // fall back to prefixing only if agent.inject is unavailable.
      let injected = false;
      try {
        if (typeof agent.inject === 'function') {
          agent.inject({ id: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text: reminder }], source: { kind: 'user' } });
          injected = true;
        }
      } catch {}
      agent.followup({ id: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text: injected ? promptText : reminder + '\n\n' + promptText }], source: { kind: 'user' } });
      await agent.whenIdle();
      const events = session.snapshotEvents(startSeq);
      const texts = [];
      for (const e of events) {
        if (e.type === 'assistant/message') {
          const t = (e.data.message.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
          if (t) texts.push(t);
        }
      }
      const reply = texts.join('\n\n');
      const newEvents = events.length;
      const lastTurnEnd = [...events].reverse().find((e) => e.type === 'turn/end');
      if (handle) { try { await handle.dispose(); } catch {} }
      return { ok: true, sessionId: sid, reply: reply.length > 12000 ? reply.slice(-12000) : reply, newEvents, lastTurnEnd: lastTurnEnd?.data?.reason ?? null };
    },
  });

  // ---- HTTP routes used by the Client dialog (owner-only fetch seam, same as the shipped chat import) ----
  const connection = ctx.get?.('connection');
  if (connection?.fetch?.register) {
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    ctx.effect(() => connection.fetch.register({
      path: '/api/codex-handover/preview', methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const body = await request.json();
          if (!body || typeof body !== 'object') throw new Error('invalid JSON body');
          if (!body.worktreePath && !body.threadId) throw new Error('worktreePath (or threadId) is required');
          const t = await analyzeTarget({ worktree: body.worktreePath, thread: body.threadId, signalCalls: cfg.signalCalls, signal: request.signal });
          return reply({ ok: true, preview: previewSummary(t, cfg) });
        } catch (e) {
          if (e?.name === 'AbortError') return reply({ ok: false, error: 'aborted' });
          return reply({ ok: false, error: String(e?.message ?? e) });
        }
      },
    }), 'codex-handover: preview route');
    diag.previewRoute = true;
    ctx.effect(() => connection.fetch.register({
      path: '/api/codex-handover/import', methods: ['POST'], requestBody: 'buffered',
      fetch: async (request) => {
        const enc = new TextEncoder();
        let body = null;
        try { body = await request.json(); } catch {}
        // NDJSON: {type:'progress', phase, percent} lines, then one {type:'outcome', outcome:{ok,...}} line.
        const stream = new ReadableStream({
          async start(controller) {
            const send = (o) => { try { controller.enqueue(enc.encode(JSON.stringify(o) + '\n')); } catch {} };
            try {
              if (!body || typeof body !== 'object') throw new Error('invalid JSON body');
              if (!body.worktreePath && !body.threadId) throw new Error('worktreePath (or threadId) is required');
              const result = await importTarget(ctx, {
                worktree: body.worktreePath, thread: body.threadId, cwd: body.cwd, budget: cfg.budget, maxOutput: cfg.maxOutput,
                signal: request.signal, onProgress: (p) => send({ type: 'progress', ...p }),
                allowUntested: body.allowUntestedCodexVersion === true || cfg.allowUntestedCodexVersion === true,
                forceTakeover: body.forceTakeover === true || cfg.forceTakeover === true,
              });
              send({ type: 'outcome', outcome: { ok: true, result } });
            } catch (e) {
              send({ type: 'outcome', outcome: { ok: false, error: String(e?.message ?? e) } });
            } finally { try { controller.close(); } catch {} }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-content-type-options': 'nosniff' },
        });
      },
    }), 'codex-handover: import route');
    diag.importRoute = true;
  }

  // ---- slash command -----------------------------------------------------
  const tokenize = (s) => {
    const out = []; let cur = ''; let q = null;
    for (const ch of String(s ?? '')) {
      if (q) { if (ch === q) q = null; else cur += ch; }
      else if (ch === '"' || ch === "'") q = ch;
      else if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ''; } }
      else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };
  const flagOf = (toks, name) => { const i = toks.indexOf(name); return i >= 0 ? toks[i + 1] : undefined; };

  ctx.commands.register({
    name: 'codex-takeover',
    description: 'Preview or import a local Codex worktree thread as a native DSH session (read-only on Codex data).',
    input: { hint: 'preview <worktreePath> | import <worktreePath> [--cwd <dir>] [--thread <id>] [--new] [--allow-untested]' },
    handler: async ({ agent, rawInput }) => {
      try {
        const toks = tokenize(rawInput);
        const first = toks[0] ?? '';
        const action = ['preview', 'import', 'help'].includes(first) ? first : 'preview';
        const rest = first === action ? toks.slice(1) : toks;
        // first non-flag token that is not the value of a preceding flag
        let wtArg = undefined;
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === '--new') continue;
          if (rest[i] === '--allow-untested') continue;
          if (rest[i] === '--force-takeover') continue;
          if (rest[i].startsWith('--')) { i++; continue; }
          wtArg = rest[i]; break;
        }
        const thread = flagOf(rest, '--thread');
        const cwd = flagOf(rest, '--cwd');
        const forceNew = rest.includes('--new');
        const allowUntested = rest.includes('--allow-untested');
        const forceTakeover = rest.includes('--force-takeover');
        if (action === 'help' || (!wtArg && !thread)) {
          return { kind: 'success', text: '用法:\n/codex-takeover preview "<worktree 路径>" [--thread <id>]\n/codex-takeover import "<worktree 路径>" [--cwd <DSH 工作目录>] [--thread <id>] [--new] [--allow-untested] [--force-takeover]\n\npreview 只读不改任何东西；import 默认幂等（相同快照返回已有会话），加 --new 才会强制新建；Codex cli_version 不在已测试的 0.171 / 0.179 系列时默认拒绝导入，加 --allow-untested 才放行；线程已被其它 DSH 会话接手或 Codex 写锁活跃时默认拒绝，加 --force-takeover 才覆盖。不改 Codex 数据、不改 git。' };
        }
        if (action === 'preview') {
          const t = await analyzeTarget({ worktree: wtArg, thread, signalCalls: cfg.signalCalls });
          const a = t.a; const est = estimateSeed(a, { budget: cfg.budget, maxOutput: cfg.maxOutput }, t.memo.length);
          const lines = [];
          lines.push(`【Codex 接手预览】${t.threadTitle}`);
          lines.push(`线程 ${t.threadId} · rollout ${fmt(a.lineCount)} 行 / ${fmt(a.size)} 字节 · ordinal ${a.firstOrdinal}..${a.lastOrdinal} · 末次 ${a.lastTs}`);
          lines.push(`目标工作目录: ${t.targetCwd}`);
          if (t.wt?.git) lines.push(`git: HEAD ${String(t.wt.git.head).slice(0, 12)}${t.wt.git.detached ? ' (detached)' : ' [' + t.wt.git.branch + ']'} · dirty ${t.wt.git.dirty}`);
          lines.push(`seed 估算(latest-window): ${fmt(est.estimatedSeedChars)} 字符 ≈ ${fmt(est.estimatedTokensAt3_5CharsPerToken)} token · 预算 ${fmt(est.budgetChars)} → ${est.fitsBudget ? '放得下' : '超出'}`);
          lines.push(`警告 ${t.warnings.length} 条:`);
          for (const w of t.warnings) lines.push('  ⚠ ' + w);
          lines.push('');
          lines.push('确认接手请输入: /codex-takeover import "' + (wtArg ?? '') + '"' + (cwd ? ' --cwd "' + cwd + '"' : '') + (thread ? ' --thread ' + thread : ''));
          return { kind: 'success', text: lines.join('\n') };
        }
        // import
        const r = await importTarget(ctx, { worktree: wtArg, thread, cwd, budget: cfg.budget, maxOutput: cfg.maxOutput, forceNew, allowUntested: allowUntested || cfg.allowUntestedCodexVersion === true, forceTakeover: forceTakeover || cfg.forceTakeover === true });
        const lines = [];
        if (r.deduplicated) lines.push(`♻️ 相同快照已经导入过 → 返回已有会话（幂等命中；要强制新建用 --new）：${r.title}`);
        else lines.push(`✅ 已创建 DSH 会话：${r.title}`);
        lines.push(`session id: ${r.sessionId}`);
        lines.push(`工作目录: ${r.cwd}`);
        lines.push(`seed: ${fmt(r.seed.events ?? '?')} 个事件 · ${r.seed.stats.steps} 步 · ${r.seed.stats.toolCalls} 次工具调用 · ${r.seed.stats.toolResults} 条结果（合成 ${r.seed.stats.syntheticResults}）· 截断输出 ${r.seed.stats.truncatedOutputs} 条`);
        lines.push(`workspace: ${r.workspaceId} · attached=${r.attached}${r.attachError ? ' · ' + r.attachError : ''}`);
        lines.push(`档案: ${r.archiveDir}`);
        lines.push(r.next);
        if (r.warnings.length) { lines.push(''); lines.push('警告:'); for (const w of r.warnings) lines.push('  ⚠ ' + w); }
        return { kind: 'success', text: lines.join('\n') };
      } catch (e) {
        return { kind: 'error', text: 'codex-takeover 失败: ' + (e?.message ?? e) };
      }
    },
  });

  // ---- agent-scoped archive tools + drift notice ----
  // The archive tools are registered globally (above) but hidden from every agent whose session is
  // NOT a manifest-backed handover import. Imported agents keep them; non-imported agents get a
  // deny restriction on their own agent.ctx (applies to live sessions already, and to new ones).
  const ARCHIVE_TOOL_NAMES = ['codex_archive_info', 'codex_archive_read', 'codex_archive_search'];
  const syncAgentScope = (agent) => {
    try {
      const id = agent && (agent.id ?? agent.session?.id);
      if (!id) return;
      const m = loadManifest(id);
      if (m) {
        const d = sourceDrift(m);
        if (d.changed) {
          try {
            agent.inject({ id: crypto.randomUUID(), role: 'user', content: [{ type: 'text', text: `【DSH 漂移提醒】源 Codex rollout 在导入后发生了变化（size ${fmt(d.importedSize)} → ${fmt(d.currentSize)}；mtime ${d.importedMtime} → ${d.currentMtime}）。当前会话的档案/seed 仍是导入时的快照；需要更新请重新 preview→import。` }], source: { kind: 'user' } });
          } catch {}
        }
      } else {
        try { agent.ctx.tools.restrict({ deny: ARCHIVE_TOOL_NAMES }); } catch {}
      }
    } catch {}
  };
  ctx.on('agent/created', (payload) => { syncAgentScope(payload && payload.agent ? payload.agent : payload); });
  try { for (const ag of ctx.agents.list()) syncAgentScope(ag); } catch {}

  log(`loaded ${PLUGIN_VERSION} (budget=${cfg.budget}, maxOutput=${cfg.maxOutput})`);
  ctx.on?.('dispose', () => { indexCache.clear(); resetZstdCache(); });
}

// Exported for the test-suite (node --test); the DSH loader only needs apply/inject/name.
export { importTarget, analyzeTarget, previewSummary, readRawOrdinal, archiveSearch, archiveSearchLinear, acquireHandoverLock, releaseHandoverLock, readHandoverLock, readCodexWriterActivity };
