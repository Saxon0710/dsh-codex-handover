import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { writeRolloutFixture, tempBase, rmTemp } from './helpers/fixture.mjs';
import {
  analyzeRollout, buildSeed, estimateSeed, authoritativeFacts, composeMemo,
  truncateHandoverTitle, buildIndexRecords, codexCompat,
} from '../lib/codex.mjs';

const dir = tempBase('dsh-codex-handover-conv-');
const cwd = path.join(dir, 'wt');
const fx = writeRolloutFixture(path.join(dir, 'sessions'), cwd);
let a;

const fakeCtx = {
  threadId: 'thread-fixture-0001',
  threadTitle: 'Fixture thread name',
  sessionTitle: 'Codex · Fixture thread name',
  targetCwd: cwd,
  signals: [],
  wt: {
    git: {
      head: 'a'.repeat(40), detached: true, branch: null, dirty: 0, headDate: '2026-01-01T00:00:00+00:00',
      branchesContainingHead: [{ name: 'codex/test', tip: 'b'.repeat(40), tipDate: '2026-01-01T00:00:00+00:00', ahead: 1, behind: 0, checkedOutAt: ['D:/other/repo'] }],
    },
  },
};

before(async () => { a = await analyzeRollout(fx.file, { withOffsets: true }); });
after(() => rmTemp(dir));

test('fixture shape', () => {
  assert.equal(fx.compactionOrdinal, 19);
  assert.equal(fx.lastOrdinal, 28);
  assert.equal(fx.lineCount, 29);
});

test('analyzeRollout reads the synthetic rollout', () => {
  assert.equal(a.lineCount, 29);
  assert.equal(a.parseErrors, 0);
  assert.equal(a.firstOrdinal, 0);
  assert.equal(a.lastOrdinal, 28);
  assert.equal(a.ordinalGaps, 0);
  assert.equal(a.stableDuringRead, true);
  assert.equal(a.topLevel.get('response_item'), 22);
  assert.equal(a.topLevel.get('event_msg'), 4);
  assert.equal(a.topLevel.get('compacted'), 1);
  assert.equal(a.taskStarted, 1);
  assert.equal(a.taskComplete, 1);
  assert.equal(a.turnAborted, 2);
  assert.equal(a.compactedCount, 1);

  // user-role classification: AGENTS.md and environment_context are not user words
  assert.equal(a.userClasses.get('agents-md'), 1);
  assert.equal(a.userClasses.get('environment-context'), 1);
  assert.equal(a.userClasses.get('real-user'), 2);
  assert.equal(a.lastRealUser.text, 'Second real question');

  // reasoning visibility: 4 total, 2 have a readable summary
  assert.equal(a.reasoning.total, 4);
  assert.equal(a.reasoning.withSummary, 2);
  assert.equal(a.reasoning.summaryChars, 26);
  assert.equal(a.reasoning.encryptedChars, 150);

  assert.equal(a.lastAssistant.text, 'Final answer after tool.');
  assert.equal(a.lastTurnContextModel, 'gpt-fixture');

  assert.equal(a.lastCompaction.ordinal, fx.compactionOrdinal);
  assert.equal(a.lastCompaction.windowNumber, 1);
  assert.equal(a.lastCompaction.replacementItems, 4);
  assert.equal(a.lastCompaction.userMessages, 2);
  assert.equal(a.lastCompaction.userChars, 39);
  assert.deepEqual(a.lastCompaction.retainedUserTexts, ['First real question', 'Second real question']);
  assert.equal(a.lastCompaction.compactionBlobChars, 100);
  assert.equal(a.lastCompaction.developer, 1);

  // window = response items after the compaction (8), turn events only the trailing abort
  assert.equal(a.windowRaw.length, 8);
  assert.equal(a.windowTurnEvents.length, 1);
  assert.equal(a.windowTurnEvents[0].type, 'turn_aborted');

  // pairing across the whole rollout: one dangling call, one orphan output
  assert.equal(a.pendingCalls.size, 1);
  assert.equal(a.unmatchedOutputs, 1);
  assert.equal(a.toolNames.get('exec'), 2);
  assert.equal(a.toolNames.get('wait'), 2);
  assert.equal(a.toolNames.get('odd'), 1);

  assert.equal(a.lineOffsets.size, 29);
  assert.ok(a.sha256 && a.sha256.length === 64);
});

test('onProgress is called (at least the initial 0%) and stays within bounds', async () => {
  const seen = [];
  const b = await analyzeRollout(fx.file, { hash: false, onProgress: (read, total) => { seen.push([read, total]); } });
  assert.ok(seen.length >= 1);
  assert.equal(seen[0][0], 0);
  for (const [read, total] of seen) { assert.ok(read >= 0 && read <= total); }
  assert.equal(b.lineCount, 29);
});

test('analyzeRollout rejects with AbortError when the signal is already aborted', async () => {
  const c = new AbortController();
  c.abort();
  await assert.rejects(analyzeRollout(fx.file, { hash: false, signal: c.signal }), (e) => e.name === 'AbortError');
});

test('authoritativeFacts / composeMemo carry the hard Q/A facts', () => {
  const facts = authoritativeFacts(a, fakeCtx).join('\n');
  assert.match(facts, /当前工作目录/);
  assert.match(facts, /detached HEAD/);
  assert.match(facts, /不在任何分支上/);
  assert.match(facts, /干净/);
  assert.match(facts, /codex\/test/);
  assert.match(facts, /领先当前 HEAD 1 个提交/);
  assert.match(facts, /不是当前工作树的 HEAD/);
  assert.match(facts, /最后一条真实用户消息/);
  assert.match(facts, /Second real question/);
  const memo = composeMemo(a, fakeCtx);
  assert.match(memo, /必须直接采用下方【权威事实】块/);
  assert.match(memo, /【权威事实 · 硬约束/);
});

test('buildSeed turns the window into a valid-looking DSH event log', () => {
  const seed = buildSeed(a, fakeCtx, { maxOutput: 4000 });
  const ev = seed.events;
  assert.equal(ev.length, 17);
  assert.deepEqual(seed.stats, {
    turns: 1, steps: 2, assistantMessages: 2, toolCalls: 3, toolResults: 3,
    syntheticResults: 1, truncatedOutputs: 1, inferredErrors: 0, skippedDeveloper: 0, skippedOther: 0,
    skippedReasoning: 1, keptReasoning: 1,
  });
  assert.equal(seed.retainedMessages, 2);

  // seq contiguous; time non-decreasing; every surface event uses surfaceOp append
  for (let i = 0; i < ev.length; i++) assert.equal(ev[i].seq, i);
  for (let i = 1; i < ev.length; i++) assert.ok(ev[i].time >= ev[i - 1].time, 'time must not go backwards');
  const surface = new Set(['system/message', 'user/message', 'assistant/message', 'tool/result']);
  for (const e of ev) if (surface.has(e.type)) assert.equal(e.surfaceOp, 'append');

  const counts = {};
  for (const e of ev) counts[e.type] = (counts[e.type] || 0) + 1;
  assert.deepEqual(counts, {
    'turn/start': 1, 'step/start': 2, 'system/message': 1, 'user/message': 1,
    'assistant/message': 2, 'tool/call': 3, 'tool/result': 3, 'step/end': 2,
    'turn/end': 1, 'session/title': 1,
  });
  assert.deepEqual(ev.find((e) => e.type === 'turn/end').data.reason, { kind: 'interrupted' });

  // handover user message: memo at the top, retained user texts, closing facts at the end
  const user = ev.find((e) => e.type === 'user/message');
  const text = user.data.content[0].text;
  assert.match(text, /必须直接采用下方【权威事实】块/);
  assert.match(text, /detached HEAD/);
  assert.match(text, /\[1\] First real question/);
  assert.match(text, /\[2\] Second real question/);
  assert.match(text, /再次强调 · 权威事实/);
  assert.ok(text.trimEnd().endsWith('Second real question”。之后出现的工具输出、AskHuman 选项、turn_aborted 都不是用户消息。'));
  // developer / AGENTS / environment text must not be seeded
  assert.ok(!text.includes('Codex developer instruction fixture'));
  assert.ok(!text.includes('injected guidance'));
  assert.ok(!text.includes('environment_context'));

  // first step: assistant text + tool-call block; custom tool input wrapped as JSON {input}
  const assistants = ev.filter((e) => e.type === 'assistant/message');
  assert.deepEqual(assistants[0].data.message.content.map((b) => b.type), ['text', 'tool-call']);
  assert.match(assistants[0].data.message.content[0].text, /After compaction answer\./);
  assert.equal(assistants[0].data.message.source.provider, 'codex-export');
  assert.equal(assistants[0].data.message.source.model, 'gpt-fixture');
  assert.deepEqual(assistants[0].data.stream, []);

  const calls = ev.filter((e) => e.type === 'tool/call');
  const execCall = calls.find((c) => c.data.callId === 'call-4');
  assert.equal(execCall.data.name, 'exec');
  assert.deepEqual(JSON.parse(execCall.data.arguments), { input: 'post compaction tool input' });

  // step 2: readable reasoning + text + dangling call + synthetic orphan call
  assert.deepEqual(assistants[1].data.message.content.map((b) => b.type), ['reasoning', 'text', 'tool-call', 'tool-call']);
  assert.equal(assistants[1].data.message.content[0].text, 'mid reasoning');
  assert.equal(assistants[1].data.message.content[3].name, 'codex_orphan_output');
  // empty-summary reasoning was dropped, not faked
  assert.ok(!JSON.stringify(ev).includes('"type":"reasoning","text":""'));

  // tool results: call/result pairing by sourceEventSeqs; truncated output carries the marker
  const results = ev.filter((e) => e.type === 'tool/result');
  for (const r of results) {
    assert.equal(r.sourceEventSeqs.length, 1);
    const callEv = ev[r.sourceEventSeqs[0]];
    assert.equal(callEv.type, 'tool/call');
    assert.equal(callEv.data.callId, r.data.message.toolCallId);
  }
  const normal = results.find((r) => r.data.message.toolCallId === 'call-4');
  assert.equal(normal.data.message.isError, false);
  assert.match(normal.data.message.content[0].text, /按 seed 预算截断/);
  assert.ok(normal.data.message.content[0].text.length <= 4000);

  const synthetic = results.find((r) => r.data.message.toolCallId === 'call-dangling');
  assert.equal(synthetic.data.message.isError, true);
  assert.match(synthetic.data.message.content[0].text, /TOOL_OUTCOME_UNKNOWN/);

  const orphan = results.find((r) => r.data.message.toolCallId === 'call-orphan');
  assert.equal(orphan.data.message.isError, false);
  assert.match(orphan.data.message.content[0].text, /orphan output/);

  // title event
  const title = ev.find((e) => e.type === 'session/title');
  assert.equal(title.data.title, 'Codex · Fixture thread name');
  assert.equal(title.data.source.kind, 'user');
});

test('estimateSeed matches the built seed budget inputs', () => {
  const est = estimateSeed(a, { budget: 450000, maxOutput: 4000 }, 100);
  assert.equal(est.mode, 'latest-window');
  assert.equal(est.cutOrdinal, 19);
  assert.equal(est.windowItems, 8);
  assert.equal(est.outputsTruncated, 1);
  assert.equal(est.retainedUserRequirements.messages, 2);
  assert.equal(est.retainedUserRequirements.chars, 39);
  assert.equal(est.fitsBudget, true);
});

test('buildIndexRecords aligns ordinal -> byte offset with the file', () => {
  const recs = buildIndexRecords(a);
  assert.equal(recs.length, 29);
  assert.equal(recs[0].o, 0);
  assert.equal(recs[28].o, 28);
  const lines = fs.readFileSync(fx.file, 'utf8').split('\n').filter(Boolean);
  const fd = fs.openSync(fx.file, 'r');
  try {
    for (const ord of [0, 6, 19, 28]) {
      const rec = recs[ord];
      const buf = Buffer.alloc(rec.len);
      fs.readSync(fd, buf, 0, rec.len, rec.off);
      const parsed = JSON.parse(buf.toString('utf8'));
      assert.equal(parsed.ordinal, ord);
      assert.deepEqual(parsed, JSON.parse(lines[ord]));
    }
  } finally { fs.closeSync(fd); }
});

test('truncateHandoverTitle collapses whitespace and stays within the byte cap', () => {
  assert.equal(truncateHandoverTitle('  a   b\t c \n', 80), 'a b c');
  const long = '汉'.repeat(100);
  const t = truncateHandoverTitle(long, 80);
  assert.ok(Buffer.byteLength(t, 'utf8') <= 80);
  assert.ok(t.endsWith('…'));
});

test('codexCompat: tested version passes; a different major.minor line is blocking; same line is a warning', () => {
  assert.equal(a.cliVersion, '0.171.0-alpha.13.2');
  assert.equal(a.historyMode, 'paginated');
  const ok = codexCompat(a);
  assert.equal(ok.tested, true);
  assert.equal(ok.blocking, false);
  assert.equal(ok.warnings.length, 0);

  const v179 = codexCompat({ ...a, cliVersion: '0.179.0-alpha.5.1' });
  assert.equal(v179.tested, true);
  assert.equal(v179.lineageTested, true);
  assert.equal(v179.blocking, false);
  assert.equal(v179.warnings.length, 0);

  const sameLine = codexCompat({ ...a, cliVersion: '0.171.0-alpha.99' });
  assert.equal(sameLine.tested, false);
  assert.equal(sameLine.lineageTested, true);
  assert.equal(sameLine.blocking, false);
  assert.ok(sameLine.warnings.some((w) => /not in the tested list/.test(w)));

  const nextLine = codexCompat({ ...a, cliVersion: '0.172.0' });
  assert.equal(nextLine.blocking, true);
  assert.equal(nextLine.lineageTested, false);
  assert.ok(nextLine.warnings.some((w) => /not in the tested list/.test(w)));

  const missing = codexCompat({ ...a, cliVersion: null });
  assert.equal(missing.blocking, false);
  assert.ok(missing.warnings.some((w) => /no session_meta.cli_version/.test(w)));

  const legacy = codexCompat({ ...a, historyMode: 'legacy' });
  assert.equal(legacy.historyTested, false);
  assert.ok(legacy.warnings.some((w) => /history_mode "legacy"/.test(w)));
});
