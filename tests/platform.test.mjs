// Cross-platform behavior: path keys (case rules), path literal scanning and attachment paths.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { normKey, scanWorkingDirSignals, extractPathLiterals, extractAttachmentPaths, inspectWorktree } from '../lib/codex.mjs';
import { createWorktreeFixture, tempBase, rmTemp } from './helpers/fixture.mjs';

const bases = [];
function mk() { const d = tempBase('dsh-codex-handover-platform-'); bases.push(d); return d; }
after(() => { for (const b of bases) rmTemp(b); });

test('normKey: case-insensitive only on Windows; POSIX keeps case and strips trailing slashes', () => {
  if (process.platform === 'win32') {
    assert.equal(normKey('C:/Some/Fixture/Path/'), normKey('c:\\some\\fixture\\path'));
  } else {
    assert.equal(normKey('/definitely/not/a/real/fixture/path/'), '/definitely/not/a/real/fixture/path');
    assert.notEqual(normKey('/definitely/Not/A/Real/Fixture/Path'), normKey('/definitely/not/a/real/fixture/path'));
    assert.equal(normKey('/'), '/');
  }
});

test('scanWorkingDirSignals finds an absolute path literal of another git repo (POSIX or Windows)', () => {
  const base = mk();
  const fx = createWorktreeFixture(base);
  const info = inspectWorktree(fx.wt);
  // quote style as it appears in real tool inputs; path may contain spaces on any OS
  const calls = [{ input: 'cd "' + fx.repo + '" && git status --short' }];
  const sig = scanWorkingDirSignals(calls, info.resolved);
  assert.equal(sig.length, 1);
  assert.equal(normKey(sig[0].path), normKey(fx.repo));
  assert.equal(sig[0].branch, 'codex/test');
  assert.equal(sig[0].refs, 1);
  // the worktree itself is never reported as a "signal"
  const none = scanWorkingDirSignals([{ input: 'ls ' + fx.wt }], info.resolved);
  assert.equal(none.length, 0);
});

test('path literal and attachment extraction follow the current platform path syntax', () => {
  if (process.platform === 'win32') {
    const lit = 'C:\\tmp\\fixture-repo\\src\\file.js';
    assert.deepEqual(extractPathLiterals('see "' + lit + '"'), [lit]);
    const att = 'C:\\tmp\\fixture\\attachments\\shot.png';
    assert.deepEqual(extractAttachmentPaths('see ' + att), [att]);
  } else {
    const lit = '/tmp/fixture-repo/src/file.js';
    assert.deepEqual(extractPathLiterals('see "' + lit + '"'), [lit]);
    const att = '/tmp/fixture/attachments/shot.png';
    assert.deepEqual(extractAttachmentPaths('see ' + att), [att]);
    // URL paths must not be mistaken for local absolute paths
    assert.deepEqual(extractPathLiterals('curl https://example.invalid/api/v1/items'), []);
  }
});
