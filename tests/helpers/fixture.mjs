// Synthetic, de-identified Codex rollout fixture + temp git worktree + state_5.sqlite.
// No real user/session data.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

export const THREAD_ID = 'thread-fixture-0001';
export const CLAIM_SECRET_PLACEHOLDER = 'FIXTURE-NOT-REAL-SECRET';

/**
 * Build the synthetic rollout lines (ordinals assigned in order).
 * The sequence covers: developer/AGENTS/env user items, real user messages, reasoning with/without
 * summary, custom_tool_call with >maxOutput output, function_call JSON + invalid JSON arguments,
 * an aborted turn, one compaction window, an orphan output, and a dangling call at the end.
 */
export function makeRolloutLines(cwd, opts = {}) {
  const lines = [];
  let ordinal = 0;
  const base = Date.UTC(2026, 0, 1, 0, 0, 0);
  const push = (type, payload) => {
    lines.push({ timestamp: new Date(base + ordinal * 1000).toISOString(), ordinal: ordinal++, type, payload });
    return ordinal - 1;
  };
  push('session_meta', {
    id: THREAD_ID, session_id: THREAD_ID, cwd, model_provider: 'openai', cli_version: opts.cliVersion ?? '0.171.0-alpha.13.2',
    originator: 'fixture', history_mode: opts.historyMode ?? 'paginated', source: 'vscode', thread_source: 'user',
  });
  push('event_msg', { type: 'task_started', turn_id: 'turn-1' });
  push('turn_context', { turn_id: 'turn-1', model: 'gpt-fixture', cwd, approval_policy: 'never', sandbox_policy: { type: 'danger-full-access' } });
  push('response_item', { type: 'message', role: 'developer', id: 'dev-1', content: [{ type: 'input_text', text: 'Codex developer instruction fixture (must not be seeded)' }] });
  push('response_item', { type: 'message', role: 'user', id: 'agents-1', content: [{ type: 'input_text', text: '# AGENTS.md instructions for fixture\ninjected guidance' }] });
  push('response_item', { type: 'message', role: 'user', id: 'env-1', content: [{ type: 'input_text', text: '<environment_context><current_date>2026-01-01</current_date></environment_context>' }] });
  push('response_item', { type: 'message', role: 'user', id: 'u-1', content: [{ type: 'input_text', text: 'First real question' }] });
  push('response_item', { type: 'reasoning', id: 'r-1', summary: [{ type: 'summary_text', text: 'think briefly' }], encrypted_content: 'E'.repeat(80) });
  push('response_item', { type: 'message', role: 'assistant', id: 'a-1', content: [{ type: 'output_text', text: 'First answer.' }] });
  push('response_item', { type: 'custom_tool_call', id: 'ct-1', call_id: 'call-1', name: 'exec', status: 'completed', input: 'await tools.exec_command({cmd:"echo hi"})' });
  push('response_item', { type: 'custom_tool_call_output', id: 'co-1', call_id: 'call-1', output: [{ type: 'input_text', text: 'Script completed\n' }, { type: 'input_text', text: 'X'.repeat(9000) }] });
  push('event_msg', { type: 'task_complete', turn_id: 'turn-1' });
  push('response_item', { type: 'message', role: 'user', id: 'u-2', content: [{ type: 'input_text', text: 'Second real question' }] });
  push('response_item', { type: 'function_call', id: 'fc-1', call_id: 'call-2', name: 'wait', arguments: '{"cell_id":"1"}' });
  push('response_item', { type: 'function_call_output', id: 'fco-1', call_id: 'call-2', output: { page_id: null } });
  push('response_item', { type: 'reasoning', id: 'r-2', summary: [], encrypted_content: 'F'.repeat(40) });
  push('response_item', { type: 'function_call', id: 'fc-2', call_id: 'call-3', name: 'odd', arguments: 'not json at all' });
  push('response_item', { type: 'function_call_output', id: 'fco-2', call_id: 'call-3', output: 'odd ok' });
  push('event_msg', { type: 'turn_aborted', turn_id: 'turn-2', reason: 'interrupted' });
  const compactionOrdinal = push('compacted', {
    window_number: 1, window_id: 'w-1',
    replacement_history: [
      { type: 'message', role: 'user', id: 'ru-1', content: [{ type: 'input_text', text: 'First real question' }] },
      { type: 'message', role: 'user', id: 'ru-2', content: [{ type: 'input_text', text: 'Second real question' }] },
      { type: 'compaction', id: 'cmp-1', encrypted_content: 'C'.repeat(100) },
      { type: 'message', role: 'developer', id: 'rd-1', content: [{ type: 'input_text', text: 'retained dev' }] },
    ],
    guardian_history: [],
  });
  push('response_item', { type: 'message', role: 'assistant', id: 'a-2', content: [{ type: 'output_text', text: 'After compaction answer.' }] });
  push('response_item', { type: 'reasoning', id: 'r-4', summary: [], encrypted_content: 'Z'.repeat(10) });
  push('response_item', { type: 'custom_tool_call', id: 'ct-2', call_id: 'call-4', name: 'exec', input: 'post compaction tool input' });
  push('response_item', { type: 'custom_tool_call_output', id: 'co-2', call_id: 'call-4', output: [{ type: 'input_text', text: 'post output\n' + 'Y'.repeat(9000) }] });
  push('response_item', { type: 'reasoning', id: 'r-3', summary: [{ type: 'summary_text', text: 'mid reasoning' }], encrypted_content: 'G'.repeat(20) });
  push('response_item', { type: 'message', role: 'assistant', id: 'a-3', content: [{ type: 'output_text', text: 'Final answer after tool.' }] });
  push('response_item', { type: 'function_call', id: 'fc-3', call_id: 'call-dangling', name: 'wait', arguments: '{"cell_id":"2"}' });
  push('response_item', { type: 'custom_tool_call_output', id: 'co-3', call_id: 'call-orphan', output: [{ type: 'input_text', text: 'orphan output' }] });
  push('event_msg', { type: 'turn_aborted', turn_id: 'turn-3', reason: 'interrupted' });
  return { lines, compactionOrdinal, lastOrdinal: ordinal - 1 };
}

export function writeRolloutFixture(dir, cwd, opts = {}) {
  const { lines, compactionOrdinal, lastOrdinal } = makeRolloutLines(cwd, opts);
  fs.mkdirSync(dir, { recursive: true });
  const name = opts.name ?? 'rollout-2026-01-01T00-00-00-thread-fixture-0001.jsonl';
  const file = path.join(dir, opts.zstd ? name + '.zst' : name);
  const text = lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  fs.writeFileSync(file, opts.zstd ? zlib.zstdCompressSync(Buffer.from(text, 'utf8')) : text, opts.zstd ? undefined : 'utf8');
  return { file, compactionOrdinal, lastOrdinal, lineCount: lines.length, compression: opts.zstd ? 'zstd' : null };
}

export function runGit(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}

/** Create: base/repo (main), a branch `codex/test` ahead by one commit, and a detached worktree at the older commit. */
export function createWorktreeFixture(base) {
  fs.mkdirSync(base, { recursive: true });
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  runGit(repo, ['init', '-q', '-b', 'main']);
  runGit(repo, ['config', 'user.email', 'fixture@example.invalid']);
  runGit(repo, ['config', 'user.name', 'Fixture']);
  runGit(repo, ['config', 'commit.gpgsign', 'false']);
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n', 'utf8');
  runGit(repo, ['add', 'README.md']);
  runGit(repo, ['commit', '-q', '-m', 'fixture base']);
  const baseSha = runGit(repo, ['rev-parse', 'HEAD']);

  const wtParent = path.join(base, 'worktrees', 'w1');
  fs.mkdirSync(wtParent, { recursive: true });
  const wt = path.join(wtParent, 'fixture-repo');
  runGit(repo, ['worktree', 'add', '-q', '-b', 'codex/test', wt, 'main']);
  const wtSha = runGit(wt, ['rev-parse', 'HEAD']);
  runGit(wt, ['checkout', '-q', '--detach', wtSha]);

  // move `codex/test` ahead by one commit, checked out in the main repo
  runGit(repo, ['checkout', '-q', 'codex/test']);
  fs.writeFileSync(path.join(repo, 'feature.txt'), 'fixture feature\n', 'utf8');
  runGit(repo, ['add', 'feature.txt']);
  runGit(repo, ['commit', '-q', '-m', 'fixture branch commit']);
  const branchTip = runGit(repo, ['rev-parse', 'HEAD']);

  const gitDir = path.resolve(runGit(wt, ['rev-parse', '--absolute-git-dir']));
  fs.writeFileSync(path.join(gitDir, 'codex-thread.json'), JSON.stringify({ version: 1, ownerThreadId: THREAD_ID }, null, 2) + '\n', 'utf8');
  return { base, repo, wt, gitDir, branch: 'codex/test', baseSha, wtSha, branchTip };
}

/** Create a minimal state_5.sqlite with the columns readCodexState selects. */
export function writeStateDb(codexHome, { rolloutFile, cwd, ownerThreadId = THREAD_ID }) {
  fs.mkdirSync(codexHome, { recursive: true });
  const dbPath = path.join(codexHome, 'state_5.sqlite');
  try { fs.rmSync(dbPath, { force: true }); } catch {}
  const db = new DatabaseSync(dbPath);
  db.exec(`create table threads (
    id text primary key, rollout_path text, created_at integer, updated_at integer, title text, name text, cwd text,
    git_sha text, git_branch text, git_origin_url text, source text, model text, reasoning_effort text, approval_mode text,
    sandbox_policy text, archived integer, tokens_used integer, cli_version text, first_user_message text, history_mode text,
    agent_path text, thread_source text, originator text, updated_at_ms integer
  )`);
  db.exec('create table thread_spawn_edges (parent_thread_id text, child_thread_id text, status text)');
  const ins = db.prepare(`insert into threads (id, rollout_path, created_at, updated_at, title, name, cwd, git_sha, git_branch, git_origin_url, source, model, reasoning_effort, approval_mode, sandbox_policy, archived, tokens_used, cli_version, first_user_message, history_mode, agent_path, thread_source, originator, updated_at_ms) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  // Windows long-path prefix only on win32 (on POSIX paths stay plain absolute paths).
  const lp = process.platform === 'win32' ? '\\\\?\\' : '';
  ins.run(ownerThreadId, lp + rolloutFile, 1767225600, 1767225660, 'Fixture thread title', 'Fixture thread name', lp + cwd, '0'.repeat(40), 'codex/test', 'https://example.invalid/repo.git', 'vscode', 'gpt-fixture', 'medium', 'never', JSON.stringify({ type: 'disabled' }), 0, 1, '0.0.0-fixture', 'Fixture first message', 'paginated', null, 'user', 'fixture', 1767225660000);
  db.prepare('insert into thread_spawn_edges (parent_thread_id, child_thread_id, status) values (?,?,?)').run(ownerThreadId, 'child-fixture', 'open');
  db.close();
  return dbPath;
}

export function tempBase(prefix = 'dsh-codex-handover-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return dir;
}

export function rmTemp(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
