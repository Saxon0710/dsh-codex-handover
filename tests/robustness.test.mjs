// T16 robustness fixtures + T13a conservative isError inference.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeRolloutLines, tempBase, rmTemp, THREAD_ID } from './helpers/fixture.mjs';
import { analyzeRollout, buildSeed, codexCompat, inferToolError } from '../lib/codex.mjs';

const dirs = [];
function tmp(prefix = 'dsh-codex-handover-rob-') { const d = tempBase(prefix); dirs.push(d); return d; }
after(() => { for (const d of dirs) rmTemp(d); });

const CWD = 'C:\\synthetic\\wt';
const ctx = { threadId: THREAD_ID, threadTitle: 'Robustness fixture', sessionTitle: 'Codex · Robustness fixture', targetCwd: CWD, signals: [], wt: null };
const textOf = (lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
function writeText(name, text) { const d = tmp(); const f = path.join(d, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, 'utf8'); return f; }
async function analyzeLines(name, lines) { return analyzeRollout(writeText(name, textOf(lines)), { hash: false }); }

test('inferToolError: only explicit non-zero exit codes turn isError on', () => {
  for (const s of ['Exit code: 1', 'Process exited with code 2', 'Command failed with exit code 127', 'Script failed with exit code 3', '{"exit_code":1}']) {
    assert.equal(inferToolError(s), true, s);
  }
  for (const s of ['Exit code: 0', 'Process exited with code 0', 'all good', 'exit code is unknown', '', null, undefined]) {
    assert.equal(inferToolError(s), false, String(s));
  }
});

test('isError integration: an output with Process exited with code 2 is flagged; normal fixture results stay false', async () => {
  const lines = makeRolloutLines(CWD).lines;
  const n = lines.length;
  lines.push({ timestamp: '2026-01-01T00:01:00.000Z', ordinal: n, type: 'response_item', payload: { type: 'function_call', id: 'fc-err', call_id: 'call-err', name: 'exec', arguments: '{}' } });
  lines.push({ timestamp: '2026-01-01T00:01:01.000Z', ordinal: n + 1, type: 'response_item', payload: { type: 'function_call_output', id: 'fco-err', call_id: 'call-err', output: 'Process exited with code 2\nboom' } });
  const a = await analyzeLines('iserror.jsonl', lines);
  assert.equal(a.lastOrdinal, n + 1);
  const seed = buildSeed(a, ctx, { maxOutput: 4000 });
  const err = seed.events.find((e) => e.type === 'tool/result' && e.data.message.toolCallId === 'call-err');
  assert.ok(err);
  assert.equal(err.data.message.isError, true);
  assert.equal(err.data.message.content[0].text.includes('Process exited with code 2'), true);
  const normal = seed.events.find((e) => e.type === 'tool/result' && e.data.message.toolCallId === 'call-4');
  assert.equal(normal.data.message.isError, false);
  assert.ok(seed.stats.inferredErrors >= 1);
});

test('missing session_meta: analyze succeeds, compat warns but does not block', async () => {
  const lines = makeRolloutLines(CWD).lines.filter((l) => l.type !== 'session_meta');
  const a = await analyzeLines('no-meta.jsonl', lines);
  assert.equal(a.lineCount, 28);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.metaSeen, false);
  assert.equal(a.cliVersion, null);
  assert.equal(a.firstOrdinal, 1);
  assert.equal(a.ordinalGaps, 0);
  const c = codexCompat(a);
  assert.equal(c.blocking, false);
  assert.ok(c.warnings.some((w) => /no session_meta line/.test(w)));
  assert.ok(c.warnings.some((w) => /no session_meta\.cli_version/.test(w)));
});

test('missing cli_version: meta seen, only the cli_version warning, not blocking', async () => {
  const lines = makeRolloutLines(CWD).lines;
  delete lines[0].payload.cli_version;
  const a = await analyzeLines('no-cli-version.jsonl', lines);
  assert.equal(a.metaSeen, true);
  assert.equal(a.cliVersion, null);
  const c = codexCompat(a);
  assert.equal(c.blocking, false);
  assert.ok(c.warnings.some((w) => /no session_meta\.cli_version/.test(w)));
  assert.ok(!c.warnings.some((w) => /no session_meta line/.test(w)));
});

test('ordinal gap: reported, does not crash, later ordinals still parsed', async () => {
  const lines = makeRolloutLines(CWD).lines.filter((l) => l.ordinal !== 5);
  const a = await analyzeLines('gap.jsonl', lines);
  assert.equal(a.lineCount, 28);
  assert.equal(a.ordinalGaps, 1);
  assert.equal(a.lastOrdinal, 28);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.lastRealUser.text, 'Second real question');
});

test('one malformed JSON line: parseErrors=1, the rest still parses', async () => {
  const text = textOf(makeRolloutLines(CWD).lines) + 'not json at all\n';
  const a = await analyzeRollout(writeText('malformed.jsonl', text), { hash: false });
  assert.equal(a.lineCount, 30);
  assert.equal(a.parseErrors, 1);
  assert.equal(a.lastOrdinal, 28);
  assert.equal(a.lastRealUser.text, 'Second real question');
});

test('UTF-8 BOM on line 1 is tolerated (parseErrors stays 0)', async () => {
  const text = '\uFEFF' + textOf(makeRolloutLines(CWD).lines);
  const a = await analyzeRollout(writeText('bom.jsonl', text), { hash: false });
  assert.equal(a.parseErrors, 0);
  assert.equal(a.lineCount, 29);
  assert.equal(a.firstOrdinal, 0);
  assert.equal(a.metaSeen, true);
  assert.equal(a.lastOrdinal, 28);
});

test('CRLF line endings: analysed the same as LF (no empty lines / no parse errors)', async () => {
  const lines = makeRolloutLines(CWD).lines;
  const text = lines.map((l) => JSON.stringify(l)).join('\r\n') + '\r\n';
  const a = await analyzeRollout(writeText('crlf.jsonl', text), { hash: false });
  assert.equal(a.lineCount, 29);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.lastOrdinal, 28);
  assert.equal(a.ordinalGaps, 0);
  assert.equal(a.windowRaw.length, 8);
  const seed = buildSeed(a, ctx, { maxOutput: 4000 });
  assert.equal(seed.events.length, 17);
});

test('unknown top-level / response item types are tolerated and counted as skippedOther', async () => {
  const lines = makeRolloutLines(CWD).lines;
  const n = lines.length;
  lines.push({ timestamp: '2026-01-01T00:00:29.000Z', ordinal: n, type: 'mystery_type', payload: { foo: 1 } });
  lines.push({ timestamp: '2026-01-01T00:00:30.000Z', ordinal: n + 1, type: 'response_item', payload: { type: 'mystery_response_item', foo: 1 } });
  const a = await analyzeLines('unknown-types.jsonl', lines);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.topLevel.get('mystery_type'), 1);
  assert.equal(a.windowRaw.length, 9);
  const seed = buildSeed(a, ctx, { maxOutput: 4000 });
  assert.ok(seed.stats.skippedOther >= 1);
});

test('empty rollout file: analyze returns zero counts without throwing', async () => {
  const a = await analyzeRollout(writeText('empty.jsonl', ''), { hash: false });
  assert.equal(a.lineCount, 0);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.firstOrdinal, null);
  assert.equal(a.lastOrdinal, null);
  assert.equal(a.metaSeen, false);
  assert.equal(codexCompat(a).blocking, false);
});

test('truncated zstd stream: analyzeRollout rejects instead of returning half a snapshot', async () => {
  const text = textOf(makeRolloutLines(CWD).lines);
  const z = zlib.zstdCompressSync(Buffer.from(text, 'utf8'));
  const truncated = z.subarray(0, Math.max(4, z.length - 20));
  const f = path.join(tmp(), 'truncated.jsonl.zst');
  fs.writeFileSync(f, truncated);
  await assert.rejects(analyzeRollout(f, { hash: false }));
});
