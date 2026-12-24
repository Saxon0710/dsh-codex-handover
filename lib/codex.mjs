// Codex worktree -> DSH handover engine (read-only on the Codex side).
// Shared by the Host plugin (index.js) and usable by the P0 preview CLI.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

export const HANDOVER_PROVIDER = 'codex-export';
export const ARCHIVE_TOOL_PREFIX = 'codex_archive_';

const IS_WIN = process.platform === 'win32';
export const stripLong = (p) => String(p ?? '').replace(/^(\\\\\?\\|\\\?\?\\)/, '');
/** Canonical path key: resolves symlinks when possible; Windows is case-insensitive, POSIX is not. */
export const normKey = (p) => {
  let s = stripLong(String(p ?? ''));
  try { s = fs.realpathSync.native(s); } catch {}
  if (IS_WIN) return path.win32.normalize(s).replace(/[\\/]+$/, '').toLowerCase();
  return path.posix.normalize(s).replace(/\/+$/, '') || '/';
};
export const fmt = (n) => Number(n).toLocaleString('en-US');

function git(dir, args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
  } catch { return null; }
}
export function exists(p) { try { fs.accessSync(p); return true; } catch { return false; } }
export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

// Codex archives can be stored compressed as `<name>.jsonl.zst` under archived_sessions/.
export const isZstdRollout = (file) => /\.zst$/i.test(String(file ?? ''));
/** Text line stream over a plain rollout JSONL or a zstd-compressed one. */
export function rolloutTextStream(file) {
  if (isZstdRollout(file)) {
    if (typeof zlib.createZstdDecompress !== 'function') {
      throw new Error('this Codex rollout is zstd-compressed but this Node.js has no zlib zstd support (needs Node.js >= 22.15)');
    }
    return fs.createReadStream(file).pipe(zlib.createZstdDecompress()).setEncoding('utf8');
  }
  return fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 });
}
/** Whole rollout bytes: the plain file, or the decompressed bytes for a .zst rollout. */
export function readRolloutBytes(file) {
  if (isZstdRollout(file)) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('this Codex rollout is zstd-compressed but this Node.js has no zlib zstd support (needs Node.js >= 22.15)');
    }
    return zlib.zstdDecompressSync(fs.readFileSync(file));
  }
  return fs.readFileSync(file);
}
function readJsonSafe(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } }

// ---------------------------------------------------------------- worktree / thread resolution
export function inspectWorktree(dirInput) {
  const abs = path.resolve(dirInput);
  if (!exists(abs) || !fs.statSync(abs).isDirectory()) throw new Error('worktree is not a directory: ' + abs);
  const real = stripLong(fs.realpathSync.native(abs));
  const info = { given: dirInput, resolved: real, git: {} };
  const top = git(real, ['rev-parse', '--show-toplevel']);
  info.git.toplevel = top ? stripLong(path.resolve(top)) : null;
  const gitDirRaw = git(real, ['rev-parse', '--absolute-git-dir']);
  info.git.gitDir = gitDirRaw ? stripLong(gitDirRaw) : null;
  info.git.commonDirRaw = git(real, ['rev-parse', '--git-common-dir']);
  info.git.commonDir = info.git.commonDirRaw ? stripLong(path.resolve(real, info.git.commonDirRaw)) : null;

  const pointer = path.join(real, '.git');
  if (exists(pointer) && fs.statSync(pointer).isFile()) info.git.pointerFile = fs.readFileSync(pointer, 'utf8').trim().slice(0, 400);

  info.codexThread = null;
  if (info.git.gitDir) {
    const p = path.join(info.git.gitDir, 'codex-thread.json');
    info.codexThreadPath = p;
    if (exists(p)) info.codexThread = readJsonSafe(p);
  }

  info.git.head = git(real, ['rev-parse', 'HEAD']);
  info.git.headDate = git(real, ['show', '-s', '--format=%cI', 'HEAD']);
  info.git.headSubject = git(real, ['show', '-s', '--format=%s', 'HEAD']);
  const sym = git(real, ['symbolic-ref', '-q', 'HEAD']);
  info.git.branch = sym ? sym.replace(/^refs\/heads\//, '') : null;
  info.git.detached = !sym;
  const st = git(real, ['status', '--porcelain=v1']);
  info.git.statusLines = st ? st.split(/\r?\n/).filter(Boolean) : [];
  info.git.dirty = info.git.statusLines.length;

  const wtOut = git(real, ['worktree', 'list', '--porcelain']) ?? '';
  info.git.worktrees = [];
  for (const block of wtOut.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    const w = { path: null, head: null, branch: null, detached: false, bare: false };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) w.path = stripLong(line.slice(9));
      else if (line.startsWith('HEAD ')) w.head = line.slice(5);
      else if (line.startsWith('branch ')) w.branch = line.slice(7).replace(/^refs\/heads\//, '');
      else if (line === 'detached') w.detached = true;
      else if (line === 'bare') w.bare = true;
    }
    info.git.worktrees.push(w);
  }

  info.git.branchesContainingHead = [];
  const bch = git(real, ['branch', '--format=%(refname:short)', '--contains', 'HEAD']) ?? '';
  for (const name of bch.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
    if (name.startsWith('(')) continue;
    const tip = git(real, ['rev-parse', name]);
    if (!tip) continue;
    const tipDate = git(real, ['show', '-s', '--format=%cI', name]);
    const ahead = Number(git(real, ['rev-list', '--count', `HEAD..${name}`]) ?? 0);
    const behind = Number(git(real, ['rev-list', '--count', `${name}..HEAD`]) ?? 0);
    const checkedOutAt = info.git.worktrees.filter((w) => w.branch === name).map((w) => w.path);
    info.git.branchesContainingHead.push({ name, tip, tipDate, ahead, behind, checkedOutAt });
  }
  return info;
}

function requireNodeSqlite() { return process.getBuiltinModule('node:sqlite'); }

export function readCodexState(codexHome) {
  const dbPath = path.join(codexHome, 'state_5.sqlite');
  const res = { dbPath, available: false, error: null, threads: [], edges: [] };
  if (!exists(dbPath)) { res.error = 'not found'; return res; }
  try {
    const { DatabaseSync } = requireNodeSqlite();
    const db = new DatabaseSync(dbPath, { readOnly: true });
    res.available = true;
    res.threads = db.prepare(`select id, rollout_path, created_at, updated_at, title, name, cwd, git_sha, git_branch,
      git_origin_url, source, model, reasoning_effort, approval_mode, sandbox_policy, archived, tokens_used, cli_version,
      first_user_message, history_mode, agent_path, thread_source, originator, updated_at_ms from threads`).all();
    try { res.edges = db.prepare('select parent_thread_id, child_thread_id, status from thread_spawn_edges').all(); } catch { res.edges = []; }
    db.close();
  } catch (e) { res.error = String(e && e.message || e); }
  return res;
}

export function findRolloutById(codexHome, threadId) {
  const roots = [path.join(codexHome, 'sessions'), path.join(codexHome, 'archived_sessions')];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 5) return;
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.includes(threadId) && /\.jsonl(?:\.zst)?$/i.test(e.name)) found.push(p);
    }
  };
  for (const r of roots) walk(r, 0);
  return found[0] ?? null;
}

export function resolveThread(args, state, wt) {
  const notes = [];
  let threadId = args.thread ?? null;
  if (!threadId && wt?.codexThread?.ownerThreadId) {
    threadId = wt.codexThread.ownerThreadId;
    notes.push('ownerThreadId from <gitdir>/codex-thread.json');
  }
  let row = threadId ? state.threads.find((t) => t.id === threadId) : null;
  if (!row && wt && state.available) {
    const cands = state.threads.filter((t) => normKey(t.cwd) === normKey(wt.resolved));
    if (cands.length === 1) { row = cands[0]; threadId = row.id; notes.push('thread id from state_5.threads by cwd (unique)'); }
    else if (cands.length > 1) throw new Error(`ambiguous: ${cands.length} Codex threads share this cwd; pass --thread <id> or use /codex-takeover preview with threadId. Candidates: ` + cands.sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)).slice(0, 8).map((t) => `${t.id}「${t.name || t.title || ''}」`).join('; '));
  }
  if (!threadId) throw new Error('cannot resolve a Codex thread id: no --thread, no codex-thread.json, no cwd match in state_5.sqlite');
  let rolloutFile = row?.rollout_path ? stripLong(row.rollout_path) : null;
  if (rolloutFile && !exists(rolloutFile) && exists(rolloutFile + '.zst')) {
    rolloutFile = rolloutFile + '.zst';
    notes.push('rollout located as .jsonl.zst');
  }
  if (!rolloutFile || !exists(rolloutFile)) {
    const found = findRolloutById(args.codexHome, threadId);
    if (found) { rolloutFile = found; notes.push('rollout located by filename search'); }
  }
  if (!rolloutFile || !exists(rolloutFile)) throw new Error('cannot find rollout file for thread ' + threadId);
  const sameCwd = state.available ? state.threads.filter((t) => normKey(t.cwd) === normKey(wt?.resolved ?? row?.cwd ?? '')) : [];
  const children = state.edges.filter((e) => e.parent_thread_id === threadId);
  const childRows = children.map((e) => {
    const t = state.threads.find((x) => x.id === e.child_thread_id);
    return { id: e.child_thread_id, status: e.status, title: t?.name || t?.title || '', agent_path: t?.agent_path ?? null, updated_at: t?.updated_at ?? null };
  });
  return { threadId, row, rolloutFile, sameCwd, children, childRows, notes };
}

// ---------------------------------------------------------------- rollout analysis
export function classifyUserText(t) {
  const s = String(t ?? '').replace(/^\s+/, '');
  if (s.startsWith('# AGENTS.md instructions')) return 'agents-md';
  if (s.startsWith('<environment_context>')) return 'environment-context';
  return 'real-user';
}
export function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const c of content) {
    if (typeof c === 'string') out += c;
    else if (c && typeof c.text === 'string') out += c.text;
  }
  return out;
}
export function outputText(output) {
  if (typeof output === 'string') return output;
  try { return JSON.stringify(output ?? ''); } catch { return ''; }
}
/**
 * Conservative tool-error inference for Codex tool outputs. Only explicit non-zero exit-code
 * markers turn isError on; anything uncertain stays false (the snapshot has no reliable flag).
 */
export function inferToolError(output) {
  const s = String(output ?? '');
  if (!s) return false;
  return /(?:^|\n)\s*(?:Process exited with code|Command failed with exit code|Script failed with exit code|Exit code)\s*[:=]?\s*[1-9]\d*\b/i.test(s)
    || /["']exit_code["']\s*:\s*[1-9]\d*/.test(s);
}
export function reasoningSummaryText(summary) {
  if (typeof summary === 'string') return summary;
  if (!Array.isArray(summary)) { try { return JSON.stringify(summary ?? ''); } catch { return ''; } }
  return summary.map((s) => (typeof s === 'string' ? s : (s && typeof s.text === 'string' ? s.text : ''))).join('\n');
}

export async function analyzeRollout(file, opts = {}) {
  const maxSignalCalls = opts.signalCalls ?? 400;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const signal = opts.signal;
  const abortErr = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };
  if (signal?.aborted) throw abortErr();
  const st0 = fs.statSync(file);
  const zstd = isZstdRollout(file);
  const hashPromise = opts.hash === false ? null : sha256File(file);
  const rl = readline.createInterface({ input: rolloutTextStream(file), crlfDelay: Infinity });
  if (onProgress) { try { onProgress(0, st0.size); } catch {} }

  const r = {
    file, size: st0.size, mtimeMs: st0.mtimeMs, compression: zstd ? 'zstd' : null, uncompressedSize: null,
    lineCount: 0, parseErrors: 0, firstTs: null, lastTs: null, firstOrdinal: null, lastOrdinal: null,
    ordinalGaps: 0, ordinalOutOfOrder: 0,
    topLevel: new Map(), payloads: new Map(), toolNames: new Map(),
    taskStarted: 0, taskComplete: 0, turnAborted: 0, compactedCount: 0,
    roleCounts: new Map(), userClasses: new Map(), userClassChars: new Map(),
    reasoning: { total: 0, withSummary: 0, summaryChars: 0, encryptedChars: 0 },
    items: [], lastCompaction: null,
    lastRealUser: null, lastAssistant: null, lastEvent: null,
    recentCalls: [], attachments: new Map(), callCount: 0, outputCount: 0,
    pendingCalls: new Map(), unmatchedOutputs: 0,
    lastTurnContextModel: null, windowRaw: [], windowTurnEvents: [],
    lineOffsets: null, // filled only when opts.withOffsets
    metaSeen: false, cliVersion: null, originator: null, historyMode: null,
    forkedFromId: null, forkedFromOrdinalExclusive: null, attachedThread: false,
  };
  if (opts.withOffsets) r.lineOffsets = new Map();
  let byteOffset = 0;

  for await (const line of rl) {
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1; // + LF
    const thisOffset = byteOffset; byteOffset += lineBytes;
    r.lineCount++;
    if (signal?.aborted) throw abortErr();
    if (onProgress && r.lineCount % 250 === 0) { try { onProgress(byteOffset, zstd ? Math.max(st0.size, byteOffset) : st0.size); } catch {} }
    // tolerate a UTF-8 BOM on the first line (byte offsets still count the BOM bytes)
    let o; try { o = JSON.parse(r.lineCount === 1 ? line.replace(/^\uFEFF/, '') : line); } catch { r.parseErrors++; continue; }
    if (opts.withOffsets && typeof o.ordinal === 'number') r.lineOffsets.set(o.ordinal, { offset: thisOffset, length: lineBytes });
    const ts = o.timestamp ?? null;
    if (r.firstTs === null) r.firstTs = ts;
    r.lastTs = ts ?? r.lastTs;
    if (typeof o.ordinal === 'number') {
      if (r.firstOrdinal === null) r.firstOrdinal = o.ordinal;
      if (r.lastOrdinal !== null && o.ordinal !== r.lastOrdinal + 1) {
        if (o.ordinal > r.lastOrdinal) r.ordinalGaps += o.ordinal - r.lastOrdinal - 1; else r.ordinalOutOfOrder++;
      }
      r.lastOrdinal = o.ordinal;
    }
    r.lastEvent = { ordinal: o.ordinal, timestamp: ts, type: o.type, payloadType: o.payload?.type ?? null };
    const t = o.type ?? '(none)';
    r.topLevel.set(t, (r.topLevel.get(t) ?? 0) + 1);
    const p = o.payload && typeof o.payload === 'object' ? o.payload : {};

    if (t === 'session_meta') {
      r.metaSeen = true;
      r.cliVersion = typeof p.cli_version === 'string' ? p.cli_version : null;
      r.originator = typeof p.originator === 'string' ? p.originator : null;
      r.historyMode = typeof p.history_mode === 'string' ? p.history_mode : null;
      r.forkedFromId = typeof p.forked_from_id === 'string' ? p.forked_from_id : null;
      r.forkedFromOrdinalExclusive = Number.isInteger(p.forked_from_ordinal_exclusive) ? p.forked_from_ordinal_exclusive : null;
      r.attachedThread = p.attached_thread === true;
      continue;
    }

    if (t === 'compacted') {
      r.compactedCount++;
      const rh = Array.isArray(p.replacement_history) ? p.replacement_history : [];
      let userMessages = 0, userChars = 0, developer = 0, additionalTools = 0, compactionBlob = 0, other = 0;
      const retainedUserTexts = [];
      for (const it of rh) {
        if (it?.type === 'message' && it.role === 'user') { const tx = messageText(it.content); userMessages++; userChars += tx.length; retainedUserTexts.push(tx); }
        else if (it?.type === 'message' && it.role === 'developer') developer++;
        else if (it?.type === 'additional_tools') additionalTools++;
        else if (it?.type === 'compaction') compactionBlob += String(it.encrypted_content ?? '').length;
        else other++;
      }
      let guardianChars = 0; try { guardianChars = JSON.stringify(p.guardian_history ?? '').length; } catch {}
      r.lastCompaction = { ordinal: o.ordinal, timestamp: ts, windowNumber: p.window_number ?? null, replacementItems: rh.length, userMessages, userChars, developer, additionalTools, compactionBlobChars: compactionBlob, other, guardianChars, windowId: p.window_id ?? null, retainedUserTexts };
      r.windowRaw = [];
      r.windowTurnEvents = [];
      continue;
    }

    if (t === 'turn_context') {
      r.payloads.set('turn_context', (r.payloads.get('turn_context') ?? 0) + 1);
      if (p.model) r.lastTurnContextModel = p.model;
      continue;
    }

    if (t === 'response_item') {
      const pt = p.type ?? '(none)';
      r.payloads.set('response_item/' + pt, (r.payloads.get('response_item/' + pt) ?? 0) + 1);
      r.windowRaw.push({ ordinal: o.ordinal, ts, payload: p });
      const ord = o.ordinal;
      if (pt === 'message') {
        const role = p.role ?? '(none)';
        r.roleCounts.set(role, (r.roleCounts.get(role) ?? 0) + 1);
        const txt = messageText(p.content);
        let cat = role;
        if (role === 'user') {
          cat = classifyUserText(txt);
          r.userClasses.set(cat, (r.userClasses.get(cat) ?? 0) + 1);
          r.userClassChars.set(cat, (r.userClassChars.get(cat) ?? 0) + txt.length);
          if (cat === 'real-user') r.lastRealUser = { ordinal: ord, ts, chars: txt.length, text: txt };
          for (const m of extractAttachmentPaths(txt)) r.attachments.set(m, exists(stripLong(m)));
        } else if (role === 'assistant') {
          r.lastAssistant = { ordinal: ord, ts, chars: txt.length, text: txt };
        }
        r.items.push({ ord, kind: 'message', cat, chars: txt.length, role });
      } else if (pt === 'reasoning') {
        r.reasoning.total++;
        const sum = reasoningSummaryText(p.summary);
        r.reasoning.summaryChars += sum.length;
        if (sum.trim().length > 0) r.reasoning.withSummary++;
        const enc = String(p.encrypted_content ?? '').length;
        r.reasoning.encryptedChars += enc;
        r.items.push({ ord, kind: 'reasoning', cat: 'reasoning', chars: sum.length, hasSummary: sum.trim().length > 0, encChars: enc });
      } else if (pt === 'custom_tool_call' || pt === 'function_call') {
        const name = p.name ?? '(unnamed)';
        r.toolNames.set(name, (r.toolNames.get(name) ?? 0) + 1);
        const raw = pt === 'custom_tool_call' ? String(p.input ?? '') : String(p.arguments ?? '');
        r.callCount++;
        const cid = p.call_id ?? p.id;
        if (cid) r.pendingCalls.set(cid, { ord, name });
        r.items.push({ ord, kind: 'tool-call', cat: 'tool-call', chars: raw.length, name, custom: pt === 'custom_tool_call', callId: cid ?? null });
        if (r.recentCalls.length >= maxSignalCalls) r.recentCalls.shift();
        r.recentCalls.push({ ord, name, input: raw.slice(0, 6000) });
      } else if (pt === 'custom_tool_call_output' || pt === 'function_call_output') {
        const out = outputText(p.output);
        r.outputCount++;
        if (p.call_id && r.pendingCalls.has(p.call_id)) r.pendingCalls.delete(p.call_id); else r.unmatchedOutputs++;
        r.items.push({ ord, kind: 'tool-output', cat: 'tool-output', chars: out.length, callId: p.call_id ?? null });
      } else {
        r.items.push({ ord, kind: 'other', cat: 'other', chars: line.length, type: pt });
      }
      continue;
    }

    if (t === 'event_msg') {
      const pt = p.type ?? '';
      r.payloads.set('event_msg/' + pt, (r.payloads.get('event_msg/' + pt) ?? 0) + 1);
      if (pt === 'task_started') r.taskStarted++;
      else if (pt === 'task_complete') r.taskComplete++;
      else if (pt === 'turn_aborted') r.turnAborted++;
      if (pt === 'task_started' || pt === 'task_complete' || pt === 'turn_aborted') r.windowTurnEvents.push({ ordinal: o.ordinal, ts, type: pt, turnId: p.turn_id ?? null });
      continue;
    }
  }

  // Node's zstd stream resolves silently with zero output for a truncated frame; do not report
  // a valid-looking empty snapshot for a non-empty .zst file.
  if (r.compression === 'zstd' && r.lineCount === 0 && st0.size > 0) {
    throw new Error('the zstd rollout could not be decompressed (empty result; the .zst file may be truncated or corrupt)');
  }
  const st1 = fs.statSync(file);
  r.stableDuringRead = st0.size === st1.size && st0.mtimeMs === st1.mtimeMs;
  r.sizeAfterRead = st1.size;
  r.sha256 = hashPromise ? await hashPromise : null;
  r.bytesRead = byteOffset;
  r.uncompressedSize = byteOffset;
  return r;
}

// ---------------------------------------------------------------- Codex format / version guard
/** Codex cli_version values this parser was actually tested against. */
export const TESTED_CODEX_CLI_VERSIONS = ['0.171.0-alpha.13.2', '0.179.0-alpha.5.1'];
/** Tested Codex major.minor lines (patch / prerelease differences are tolerated with a warning). */
export const TESTED_CODEX_LINES = ['0.171', '0.179'];
export const TESTED_CODEX_HISTORY_MODES = ['paginated'];

export function codexCompat(a) {
  const cli = a.cliVersion ?? null;
  const m = cli ? /^(\d+)\.(\d+)/.exec(cli) : null;
  const line = m ? `${m[1]}.${m[2]}` : null;
  const tested = !!cli && TESTED_CODEX_CLI_VERSIONS.includes(cli);
  const lineageTested = line !== null && TESTED_CODEX_LINES.includes(line);
  const historyTested = !a.historyMode || TESTED_CODEX_HISTORY_MODES.includes(a.historyMode);
  const warnings = [];
  if (!a.metaSeen) warnings.push('Codex rollout has no session_meta line — cannot confirm the Codex format version.');
  if (!cli) warnings.push('Codex rollout has no session_meta.cli_version — cannot confirm the format version.');
  else if (!tested) warnings.push(`Codex cli_version ${cli} is not in the tested list (${TESTED_CODEX_CLI_VERSIONS.join(', ')}); the parser is shape-tolerant, but rollouts may differ.`);
  if (a.historyMode && !historyTested) warnings.push(`Codex history_mode "${a.historyMode}" is untested (tested: ${TESTED_CODEX_HISTORY_MODES.join(', ')}).`);
  // Block only a DIFFERENT major.minor line; same-line patch differences and missing versions are warnings.
  const blocking = a.metaSeen && cli !== null && line !== null && !lineageTested;
  return { cliVersion: cli, line, tested, lineageTested, historyMode: a.historyMode ?? null, historyTested, blocking, warnings };
}

// ---------------------------------------------------------------- estimate + signals + memo
export function estimateSeed(a, opts, memoChars) {
  const cut = a.lastCompaction?.ordinal ?? -1;
  const win = a.items.filter((i) => i.ord > cut);
  const included = { user: 0, assistant: 0, toolCall: 0, toolOutputRaw: 0, toolOutputAfterTrunc: 0, reasoning: 0, reasoningWithText: 0 };
  let outputsTruncated = 0, excludedDeveloper = 0, excludedOther = 0;
  for (const i of win) {
    if (i.kind === 'message') {
      if (i.cat === 'real-user') included.user += i.chars;
      else if (i.cat === 'assistant') included.assistant += i.chars;
      else if (i.cat === 'developer') excludedDeveloper += i.chars;
      else excludedOther += i.chars;
    } else if (i.kind === 'tool-call') included.toolCall += i.chars;
    else if (i.kind === 'tool-output') {
      included.toolOutputRaw += i.chars;
      included.toolOutputAfterTrunc += Math.min(i.chars, opts.maxOutput);
      if (i.chars > opts.maxOutput) outputsTruncated++;
    } else if (i.kind === 'reasoning') {
      if (i.hasSummary) { included.reasoning += i.chars; included.reasoningWithText++; }
    } else excludedOther += i.chars;
  }
  const retained = a.lastCompaction ? { messages: a.lastCompaction.userMessages, chars: a.lastCompaction.userChars } : { messages: 0, chars: 0 };
  const framingChars = 160;
  const total = included.user + included.assistant + included.toolCall + included.toolOutputAfterTrunc + included.reasoning + retained.chars + framingChars + memoChars;
  return {
    mode: 'latest-window', cutOrdinal: cut, windowItems: win.length,
    included, outputsTruncated, excludedDeveloper, excludedOther,
    retainedUserRequirements: retained, memoChars, framingChars,
    estimatedSeedChars: total, budgetChars: opts.budget,
    fitsBudget: total <= opts.budget,
    estimatedTokensAt3_5CharsPerToken: Math.round(total / 3.5),
  };
}

/** Absolute path literals inside tool input / user text: Windows drive paths or POSIX absolute paths. */
export function extractPathLiterals(text) {
  const s = String(text ?? '');
  const out = [];
  if (IS_WIN) {
    for (const m of s.matchAll(/[A-Za-z]:[\\/][^\s"'`<>|?*\r\n]+/g)) out.push(m[0]);
    return out;
  }
  for (const m of s.matchAll(/(?<![\w./:-])(\/[^\s"'`<>|?*\r\n]+)/g)) out.push(m[1]);
  return out;
}
/** Absolute `attachments/...` file path literals inside user text (Windows / POSIX). */
export function extractAttachmentPaths(text) {
  const s = String(text ?? '');
  const out = [];
  if (IS_WIN) {
    for (const m of s.matchAll(/[A-Za-z]:[\\/][^\s"'`<>|]*?[\\/]attachments[\\/][^\s"'`<>|]+/g)) out.push(m[0]);
    return out;
  }
  for (const m of s.matchAll(/(?<![\w./:-])(\/[^\s"'`<>|]*?\/attachments\/[^\s"'`<>|]+)/g)) out.push(m[1]);
  return out;
}

function gitToplevelOf(p) {
  try {
    const st = fs.statSync(p);
    const dir = st.isDirectory() ? p : path.dirname(p);
    const top = git(dir, ['rev-parse', '--show-toplevel']);
    return top ? stripLong(path.resolve(top)) : null;
  } catch { return null; }
}
export function scanWorkingDirSignals(calls, worktreeResolved) {
  const counts = new Map();
  for (const c of calls) {
    for (let m of extractPathLiterals(c.input)) {
      m = m.replace(/[),.;:，。；：]+$/g, '');
      if (IS_WIN) { m = m.replaceAll('/', '\\'); if (!m.includes('\\', 3)) continue; }
      else if (m.length < 2 || m[0] !== '/') continue;
      counts.set(m, (counts.get(m) ?? 0) + 1);
    }
  }
  const targetKey = normKey(worktreeResolved ?? '');
  const byTop = new Map();
  const topCache = new Map();
  for (const [lit, n] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80)) {
    let top = topCache.get(lit);
    if (top === undefined) { top = exists(lit) ? gitToplevelOf(lit) : null; topCache.set(lit, top); }
    if (!top) continue;
    const k = normKey(top);
    if (k === targetKey) continue;
    if (!byTop.has(k)) byTop.set(k, { path: top, refs: 0, literals: 0, branch: git(top, ['rev-parse', '--abbrev-ref', 'HEAD']), head: git(top, ['rev-parse', 'HEAD']) });
    const e = byTop.get(k); e.refs += n; e.literals++;
  }
  return [...byTop.values()].sort((a, b) => b.refs - a.refs).slice(0, 8);
}

export function truncateHandoverTitle(title, maxBytes = 80) {
  const norm = String(title ?? '').replace(/\s+/g, ' ').trim();
  if (!norm) return '';
  if (Buffer.byteLength(norm, 'utf8') <= maxBytes) return norm;
  let out = '';
  const ellipsisBytes = Buffer.byteLength('…', 'utf8');
  for (const ch of norm) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes - ellipsisBytes) break;
    out += ch;
  }
  return out + '…';
}

export function authoritativeFacts(a, ctx) {
  const g = ctx.wt?.git;
  const out = [];
  out.push(`Q: 当前工作目录（cwd）是什么？ A: ${ctx.targetCwd}`);
  if (g) {
    out.push(`Q: 当前工作树 HEAD 是哪个提交？是否在某个分支上？ A: ${g.head}；${g.detached ? 'detached HEAD——不在任何分支上（git symbolic-ref 失败）' : '在分支 ' + g.branch + ' 上'}`);
    out.push(`Q: 当前工作区是否干净？ A: ${g.dirty === 0 ? '干净（git status --porcelain 无输出）' : '有 ' + g.dirty + ' 项未提交改动'}`);
    for (const b of (g.branchesContainingHead ?? []).slice(0, 3)) {
      out.push(`Q: 分支 ${b.name} 的 tip 是哪个提交？在哪里检出？ A: ${b.tip}（领先当前 HEAD ${b.ahead} 个提交）；检出在 ${b.checkedOutAt.join(', ') || '（无工作树）'}${g.detached ? '——不是当前工作树的 HEAD，当前工作树不在该分支上' : ''}`);
    }
  }
  out.push(`Q: “最后一条真实用户消息”是什么？ A: ordinal ${a.lastRealUser?.ordinal ?? '?'} / ${a.lastRealUser?.ts ?? '?'}，原文：“${String(a.lastRealUser?.text ?? '').trim().slice(0, 600)}”。之后出现的工具输出、AskHuman 选项、turn_aborted 都不是用户消息。`);
  return out;
}

export function composeMemo(a, ctx) {
  const lines = [];
  lines.push('【Codex 接手备忘 · 由 DSH 生成，不是原始对话】');
  lines.push('⚠ 回答“当前 HEAD / 是否在分支上 / 当前工作目录 / 最后一条真实用户消息”等问题时，必须直接采用下方【权威事实】块；不要根据历史消息、工具输出或分支 refs 推断。此块优先于本消息后面的一切历史内容。');
  lines.push(`源线程: ${ctx.threadId}「${ctx.threadTitle}」`);
  lines.push(`快照: ordinal ${a.firstOrdinal}..${a.lastOrdinal}，最后事件 ${a.lastTs}；rollout ${fmt(a.size)} 字节（sha256 前 16 位 ${String(a.sha256 ?? '').slice(0, 16)}）`);
  lines.push(`快照末尾事件: ${a.lastEvent?.type ?? '?'}/${a.lastEvent?.payloadType ?? '?'} @ ${a.lastEvent?.timestamp ?? '?'}（ordinal ${a.lastEvent?.ordinal ?? '?'}）`);
  lines.push(`接手后工作目录（用户指定）: ${ctx.targetCwd}`);
  const g = ctx.wt?.git;
  if (g) {
    lines.push(`git: HEAD ${g.head}（${g.detached ? 'detached，无分支' : '分支 ' + g.branch}，${g.headDate ?? '?'}）；dirty 条目 ${g.dirty}`);
    for (const b of (g.branchesContainingHead ?? []).slice(0, 3)) {
      lines.push(`分支 ${b.name}: tip ${b.tip}（${b.tipDate}），比当前 HEAD 领先 ${b.ahead} 个提交、落后 ${b.behind} 个；该分支检出在 ${b.checkedOutAt.join(', ') || '（无工作树）'}`);
    }
  }
  if (ctx.signals?.length) lines.push(`最近工具入参里出现的其它 git 根: ${ctx.signals.slice(0, 3).map((s) => `${s.path}（${s.refs} 次引用）`).join('；')}`);
  lines.push('');
  lines.push('【权威事实 · 硬约束；以下 Q/A 是快照时实测结果，回答相关问题必须逐字采用】');
  for (const l of authoritativeFacts(a, ctx)) lines.push(l);
  lines.push('');
  lines.push('');
  lines.push(`最后一条真实用户指令（${a.lastRealUser?.ts ?? '?'}）:`);
  lines.push(String(a.lastRealUser?.text ?? '').slice(0, 1500));
  lines.push('');
  lines.push(`最后一条助手文本（${a.lastAssistant?.ts ?? '?'}）:`);
  lines.push(String(a.lastAssistant?.text ?? '').slice(0, 1200));
  lines.push('');
  const pending = [...(a.pendingCalls?.values?.() ?? [])];
  lines.push(`快照时未闭合的工具调用: ${pending.length}` + (pending.length ? '（' + pending.slice(0, 5).map((c) => `${c.name}@${c.ord}`).join(', ') + '）' : ''));
  lines.push(`已纳入 seed（latest-window）: 最后一次压缩（ordinal ${a.lastCompaction?.ordinal ?? '无'}）之后的活动窗口；以及压缩时保留的 ${a.lastCompaction?.userMessages ?? 0} 条用户消息（${fmt(a.lastCompaction?.userChars ?? 0)} 字符）。`);
  lines.push('未纳入上下文、但可按需从只读档案读取: 更早的原始轮次与完整工具输出；加密推理（encrypted_content）与加密压缩摘要是不可读的，未包含。');
  lines.push('');
  lines.push('可用工具: codex_archive_info（本档案信息）、codex_archive_search（全文搜索）、codex_archive_read（按 ordinal 或范围读原文）。');
  return lines.join('\n');
}

// ---------------------------------------------------------------- seed builder (Codex items -> DSH SessionEvent[])
// DSH event shape follows the shipped DeepSeek chat import pattern:
//   turn/start -> step/start -> [system/message] -> [user/message] -> assistant/message
//   -> tool/call -> tool/result -> step/end ... -> turn/end
export function buildSeed(a, ctx, opts = {}) {
  const maxOutput = opts.maxOutput ?? 4000;
  const model = a.lastTurnContextModel || 'codex-import';
  const events = [];
  let seq = 0;
  let time = 0;
  const push = (type, data, extra = {}) => { const e = { type, seq: seq++, time, data, ...extra }; events.push(e); return seq - 1; };
  const at = (ts) => { const t = typeof ts === 'number' ? ts : (ts ? Date.parse(ts) : NaN); if (Number.isFinite(t)) time = Math.max(time, t); };

  const cut = a.lastCompaction?.ordinal ?? -1;
  const win = a.windowRaw;
  const memo = composeMemo(a, ctx);
  const retainedTexts = a.lastCompaction?.retainedUserTexts ?? [];
  const retainedBlock = retainedTexts.length
    ? ['', '—— 以下为 Codex 最后一次压缩时保留的历史用户消息（原文，按时间顺序，仅用户消息）——', ...retainedTexts.map((t, i) => `[${i + 1}] ${t}`)].join('\n')
    : '';
  const closingFacts = '\n\n【再次强调 · 权威事实（与本消息开头的【权威事实】一致；回答相关问题时仍必须以此为准，上面的历史消息/工具输出都不算数）】\n'
    + authoritativeFacts(a, ctx).join('\n');
  const handoverText = memo + retainedBlock + closingFacts;

  const nowIdBase = a.firstOrdinal ?? 0;
  const mkId = (kind, ord, suffix = '') => `codex-${kind}-${ord}${suffix}`;
  const truncateText = (text) => {
    if (text.length <= maxOutput) return { text, truncated: false };
    const head = Math.floor(maxOutput * 0.55);
    const tail = maxOutput - head - 120;
    const marker = `\n…[Codex 原始工具输出共 ${text.length} 字符，此处按 seed 预算截断；完整原文用 codex_archive_read(ordinal) 查阅]…\n`;
    return { text: text.slice(0, head) + marker + text.slice(-Math.max(0, tail)), truncated: true };
  };

  // ---- group the raw window into turns (user message boundaries) and steps (one model response each)
  let turns = [];
  let curTurn = null;
  let curStep = null;
  let stepCounter = 0;
  let stats = { turns: 0, steps: 0, assistantMessages: 0, toolCalls: 0, toolResults: 0, syntheticResults: 0, truncatedOutputs: 0, inferredErrors: 0, skippedDeveloper: 0, skippedOther: 0, skippedReasoning: 0, keptReasoning: 0 };

  const newStep = () => {
    curStep = { blocks: [], calls: [], resultsByCall: new Map(), hasResults: false, ts: null };
    curTurn.steps.push(curStep);
  };
  const closeStep = () => { curStep = null; };
  const startTurn = (userMessages) => {
    curTurn = { userMessages, steps: [], aborted: false, ts: userMessages[0]?.ts ?? null };
    turns.push(curTurn);
    newStep();
  };
  const finalizeTurn = (reason) => {
    if (!curTurn) return;
    // any call without a result gets a synthetic error result (same semantics as DSH interrupted-turn repair)
    for (const st of curTurn.steps) {
      for (const c of st.calls) {
        if (!st.resultsByCall.has(c.callId)) {
          st.resultsByCall.set(c.callId, [{ text: `[DSH handover] TOOL_OUTCOME_UNKNOWN: the Codex snapshot has no result for this ${c.name} call. Treat the call as not completed; retry only read-only or idempotent work and verify possible side effects.`, isError: true, ordinal: null }]);
          stats.syntheticResults++;
        }
      }
    }
    curTurn.endReason = reason;
    curTurn = null; curStep = null;
  };

  // Turn 1: the synthetic handover message (memo + retained user requirements)
  const firstTime = win.length ? (win[0].ts ?? a.lastTs) : a.lastTs;
  at(firstTime);
  startTurn([{ id: mkId('user', a.firstOrdinal ?? nowIdBase), text: handoverText, ts: firstTime }]);

  for (const item of win) {
    const p = item.payload ?? {};
    const pt = p.type;
    const ts = item.ts;
    if (pt === 'message') {
      const txt = messageText(p.content);
      if (p.role === 'user') {
        const cls = classifyUserText(txt);
        if (cls !== 'real-user') continue; // AGENTS.md / environment_context are not user words
        // close the current turn and open a new one for this real user prompt
        finalizeTurn({ kind: 'completed' });
        at(ts);
        startTurn([{ id: p.id || mkId('user', item.ordinal), text: txt, ts }]);
      } else if (p.role === 'assistant') {
        if (curStep.hasResults) newStep();
        if (curStep.ts == null) curStep.ts = ts;
        if (txt.length > 0) curStep.blocks.push({ type: 'text', text: txt });
      } else { stats.skippedDeveloper++; }
    } else if (pt === 'reasoning') {
      const sum = reasoningSummaryText(p.summary);
      if (sum.trim().length === 0) { stats.skippedReasoning++; continue; }
      if (curStep.hasResults) newStep();
      if (curStep.ts == null) curStep.ts = ts;
      curStep.blocks.push({ type: 'reasoning', text: sum });
      stats.keptReasoning++;
    } else if (pt === 'custom_tool_call' || pt === 'function_call') {
      if (curStep.hasResults) newStep();
      if (curStep.ts == null) curStep.ts = ts;
      const callId = String(p.call_id ?? p.id ?? `call-${item.ordinal}`);
      const name = String(p.name ?? 'unknown');
      let args;
      if (pt === 'custom_tool_call') args = JSON.stringify({ input: String(p.input ?? '') });
      else {
        const raw = String(p.arguments ?? '{}');
        try { JSON.parse(raw); args = raw; } catch { args = JSON.stringify({ raw_arguments: raw }); }
      }
      curStep.blocks.push({ type: 'tool-call', id: callId, name, arguments: args });
      curStep.calls.push({ callId, name, arguments: args, ordinal: item.ordinal, ts });
    } else if (pt === 'custom_tool_call_output' || pt === 'function_call_output') {
      const callId = String(p.call_id ?? '');
      const rawText = outputText(p.output);
      const tr = truncateText(rawText);
      if (tr.truncated) stats.truncatedOutputs++;
      const inferredError = inferToolError(rawText);
      if (inferredError) stats.inferredErrors++;
      const res = { text: tr.text, isError: inferredError, ordinal: item.ordinal, ts };
      // find the owning step among this turn's steps
      let owner = null;
      for (const st of curTurn.steps) if (st.calls.some((c) => c.callId === callId)) { owner = st; break; }
      if (!owner) {
        // orphan output: synthesize a call for it in the current step
        if (curStep.hasResults) newStep();
        if (curStep.ts == null) curStep.ts = ts;
        curStep.blocks.push({ type: 'tool-call', id: callId || `orphan-${item.ordinal}`, name: 'codex_orphan_output', arguments: '{}' });
        curStep.calls.push({ callId: callId || `orphan-${item.ordinal}`, name: 'codex_orphan_output', arguments: '{}', ordinal: item.ordinal, ts });
        owner = curStep;
      }
      if (!owner.resultsByCall.has(callId)) owner.resultsByCall.set(callId, []);
      owner.resultsByCall.get(callId).push(res);
      if (owner === curStep) curStep.hasResults = true;
    } else {
      stats.skippedOther++;
    }
  }

  // last turn end reason: interrupted when Codex recorded a turn abort in the window, or when we had to synthesize results
  const aborted = (a.windowTurnEvents ?? []).some((e) => e.type === 'turn_aborted');
  const lastReason = (aborted || stats.syntheticResults > 0)
    ? { kind: 'interrupted' }
    : { kind: 'completed' };
  // finalize: all turns before the last are completed, the last gets lastReason
  if (turns.length) {
    const last = turns[turns.length - 1];
    finalizeTurn(lastReason);
    for (let i = 0; i < turns.length - 1; i++) turns[i].endReason = { kind: 'completed' };
  }

  // ---- emit DSH events
  const title = ctx.sessionTitle;
  for (let ti = 0; ti < turns.length; ti++) {
    const trn = turns[ti];
    const turn = ti + 1;
    stats.turns = turn;
    at(trn.ts ?? trn.userMessages[0]?.ts);
    push('turn/start', { turn });
    const steps = trn.steps.filter((s) => s.blocks.length > 0 || s.calls.length > 0);
    for (let si = 0; si < steps.length; si++) {
      const st = steps[si];
      const step = si + 1;
      stats.steps++;
      at(st.ts ?? trn.ts);
      push('step/start', { turn, step });
      if (turn === 1 && step === 1) {
        push('system/message', { turn, step, message: { id: `codex-system-${a.firstOrdinal ?? 0}`, role: 'system', content: [], source: { kind: 'system-prompt' } } }, { surfaceOp: 'append' });
      }
      if (step === 1) {
        for (const um of trn.userMessages) {
          at(um.ts ?? trn.ts);
          push('user/message', { id: um.id, role: 'user', content: [{ type: 'text', text: um.text }], source: { kind: 'user' } }, { surfaceOp: 'append' });
        }
      }
      // assistant message (blocks already include tool-call blocks in order)
      at(st.ts ?? trn.ts);
      const assistantId = `codex-assistant-${turn}-${step}`;
      push('assistant/message', {
        turn, step,
        message: { id: assistantId, role: 'assistant', content: st.blocks, source: { kind: 'model', provider: HANDOVER_PROVIDER, model } },
        stream: [],
      }, { surfaceOp: 'append' });
      stats.assistantMessages++;
      // tool calls (all first), then their results (same order as the shipped importer)
      const callSeqs = new Map();
      for (const c of st.calls) {
        at(c.ts ?? st.ts);
        push('tool/call', { turn, step, callId: c.callId, name: c.name, arguments: c.arguments });
        stats.toolCalls++;
        callSeqs.set(c.callId, seq - 1);
      }
      for (const c of st.calls) {
        const results = st.resultsByCall.get(c.callId) ?? [];
        for (const r of results) {
          at(r.ts ?? c.ts ?? st.ts);
          const rid = r.ordinal != null ? `codex-result-${r.ordinal}` : `codex-result-synthetic-${turn}-${step}-${c.callId}`;
          const msg = { id: rid, role: 'tool', content: [{ type: 'text', text: r.text }], isError: r.isError === true, source: { kind: 'tool', callId: c.callId }, toolCallId: c.callId };
          const ev = { type: 'tool/result', data: { turn, step, message: msg }, surfaceOp: 'append', sourceEventSeqs: [callSeqs.get(c.callId) ?? seq - 1] };
          events.push({ ...ev, seq: seq++, time });
          stats.toolResults++;
        }
      }
      push('step/end', { turn, step });
    }
    const trnEnd = trn.endReason ?? { kind: 'completed' };
    push('turn/end', { turn, reason: trnEnd });
    if (ti === 0 && title) {
      push('session/title', { title, messageSeqs: [], source: { kind: 'user' } });
    }
  }
  return { events, stats, memo, handoverTextLength: handoverText.length, retainedMessages: retainedTexts.length };
}

// ---------------------------------------------------------------- archive index helpers
export function buildIndexRecords(a) {
  const rec = [];
  const idx = a.lineOffsets;
  if (!idx) throw new Error('lineOffsets missing (analyzeRollout must be called with withOffsets:true)');
  // Build lightweight records for every line using the per-item context available.
  const byOrd = new Map();
  for (const i of a.items) byOrd.set(i.ord, i);
  const tops = new Map(); // ordinal -> top-level info collected separately? re-derive from a: not stored. Keep minimal.
  // We only know offsets; fill with what the analyzer retained.
  for (const [ord, loc] of idx) {
    const i = byOrd.get(ord);
    rec.push({ o: ord, off: loc.offset, len: loc.length, k: i ? i.kind : 'event', r: i?.role ?? null, n: i?.name ?? null, c: i?.chars ?? null, d: i?.callId ?? null });
  }
  rec.sort((x, y) => x.o - y.o);
  return rec;
}
