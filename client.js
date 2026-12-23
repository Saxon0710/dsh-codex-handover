/**
 * dsh-codex-handover — Client half.
 *
 * Sidebar footer action ("Take over Codex" / "接手 Codex") opens a dialog that
 * calls the Host routes /api/codex-handover/preview and /api/codex-handover/import,
 * shows the read-only preview, asks for confirmation, shows a STAGED progress
 * bar fed by NDJSON {type:'progress', phase, percent} lines, then opens the new
 * DSH session via ctx.uiWorkspace.openSession(sessionId).
 *
 * UI strings go through ctx.locale (namespace "codex-handover", zh + en).
 * No Harness Client package is imported; React comes from the module table.
 */
window.__ModuleLoader__.load({
  id: 'dsh-codex-handover',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback, useId, useSyncExternalStore } = React;
    const createPortal = ReactDOM.createPortal;

    const NS = 'codex-handover';
    const MESSAGES = {
      zh: {
        footLabel: '接手 Codex',
        footAria: '从 Codex 接手会话',
        dialogTitle: '从 Codex 接手会话',
        dialogSub: '只读快照 → 新的 DSH 会话 · 不改 Codex 数据 / 不改 git / 不继承 Codex 权限',
        close: '关闭',
        labelPath: 'Codex worktree 路径',
        hintPath: '从 <worktree>/.git 的 gitdir 里的 codex-thread.json 解析归属线程；只读取 Codex 数据。',
        pickDir: '选择目录…',
        pickDirTitle: '打开目录选择器',
        pickDirUnavailable: '当前页面没有目录选择服务',
        labelThread: 'Thread id（可选；留空则用 worktree 的 ownerThreadId）',
        preview: '预览（只读）',
        previewing: '解析中…',
        previewAgain: '重新预览',
        cancelPreview: '取消预览',
        previewCancelled: '预览已取消。',
        confirm: '确认接手 →',
        busyWait: '请稍候…',
        cancelImport: '取消导入',
        importCancelled: '导入已取消。',
        busyPreviewing: '正在只读解析 Codex rollout（大线程可能 10–30 秒）…',
        progressPrefix: '导入进度',
        phaseAnalyze: '解析 rollout',
        phaseSeed: '生成 seed',
        phaseCreate: '创建会话',
        phaseAgent: '初始化 Agent',
        phaseAttach: '挂到 Workspace',
        phaseArchive: '写入档案索引',
        phaseDone: '完成',
        errEmpty: '请填写 Codex worktree 的完整路径（或 thread id）。',
        errNoUiWorkspace: '当前页面没有 uiWorkspace 服务，无法跳转；请从左侧栏手动打开新会话。',
        errOpenSession: '打开会话失败：',
        errPickDir: '选择目录失败：',
        errNoPicker: '当前页面没有目录选择服务，请手动输入路径。',
        errNoResult: '导入响应未给出结果。',
        hintIdle: '提示：预览只读，不改 DSH；点“确认接手”才会创建新会话。',
        kvSnapshot: '快照',
        kvCwd: '工作目录',
        kvGit: 'git',
        kvSeed: 'seed',
        unitLines: '行',
        lastAt: '末次',
        gitDetached: 'detached，无分支',
        gitOnBranch: '分支',
        gitClean: '干净',
        gitDirtyUnit: '项未提交改动',
        gitAheadPrefix: '；分支 ',
        gitAheadMid: ' 领先 ',
        gitAheadUnit: ' 个提交',
        warnTitlePrefix: '⚠ 需要知道的 ',
        warnTitleSuffix: ' 件事',
        seedPrefix: 'latest-window：约 ',
        seedMid: ' token（',
        seedMid2: ' 字符，按 3.5 字符/token 粗估）· ',
        withinBudget: '预算内 ✓',
        overBudget: '超出预算 ✗',
        confirmHintPrefix: '确认后会新建一个 DSH 会话（标题 "Codex · ',
        confirmHintSuffix: '…"），工作目录 = 上面的目标工作目录。不修改 Codex 数据、不改 git；权限用 DSH 自己的默认预设。',
        created: '✅ 已创建 DSH 会话',
        openSession: '打开新会话 →',
        seedStatsPrefix: 'seed ',
        eventsUnit: ' 事件 · ',
        stepsUnit: ' 步 · ',
        callsUnit: ' 次工具调用 · 截断输出 ',
        truncUnit: ' 条',
        attachFailed: '未 attach 到 workspace：',
        noUiWorkspaceHint: '当前页面没有 uiWorkspace 服务：请从左侧栏打开以 "Codex · " 开头的新会话。',
        archiveHint: '在新会话里可以让 Agent 用 codex_archive_search / codex_archive_read / codex_archive_info 查完整原始历史。',
        chooseDirButton: '选择目录…',
      },
      en: {
        footLabel: 'Take over Codex',
        footAria: 'Take over a Codex session',
        dialogTitle: 'Take over a Codex session',
        dialogSub: 'Read-only snapshot → new DSH session · does not change Codex data or git · Codex permissions are not inherited',
        close: 'Close',
        labelPath: 'Codex worktree path',
        hintPath: 'The owning thread is resolved from codex-thread.json in the gitdir of <worktree>/.git; Codex data is only read.',
        pickDir: 'Choose folder…',
        pickDirTitle: 'Open the directory picker',
        pickDirUnavailable: 'No directory picker service on this page',
        labelThread: 'Thread id (optional; defaults to the worktree ownerThreadId)',
        preview: 'Preview (read-only)',
        previewing: 'Analyzing…',
        previewAgain: 'Preview again',
        cancelPreview: 'Cancel preview',
        previewCancelled: 'Preview cancelled.',
        confirm: 'Take over →',
        busyWait: 'Please wait…',
        cancelImport: 'Cancel import',
        importCancelled: 'Import cancelled.',
        busyPreviewing: 'Reading the Codex rollout (large threads can take 10–30 s)…',
        progressPrefix: 'Import progress',
        phaseAnalyze: 'Reading rollout',
        phaseSeed: 'Building seed',
        phaseCreate: 'Creating session',
        phaseAgent: 'Starting agent',
        phaseAttach: 'Attaching to workspace',
        phaseArchive: 'Writing archive index',
        phaseDone: 'Done',
        errEmpty: 'Enter the full Codex worktree path (or a thread id).',
        errNoUiWorkspace: 'This page has no uiWorkspace service, so it cannot navigate; open the new session from the sidebar.',
        errOpenSession: 'Could not open the session: ',
        errPickDir: 'Could not choose a directory: ',
        errNoPicker: 'This page has no directory picker; type the path manually.',
        errNoResult: 'The import response carried no result.',
        hintIdle: 'Preview is read-only and creates nothing; the new session is created only after you press “Take over”.',
        kvSnapshot: 'Snapshot',
        kvCwd: 'Directory',
        kvGit: 'git',
        kvSeed: 'seed',
        unitLines: 'lines',
        lastAt: 'last',
        gitDetached: 'detached, no branch',
        gitOnBranch: 'branch',
        gitClean: 'clean',
        gitDirtyUnit: 'uncommitted changes',
        gitAheadPrefix: '; branch ',
        gitAheadMid: ' is ahead by ',
        gitAheadUnit: ' commits',
        warnTitlePrefix: '⚠ ',
        warnTitleSuffix: ' things to know',
        seedPrefix: 'latest-window: about ',
        seedMid: ' tokens (',
        seedMid2: ' chars; rough 3.5 chars/token estimate) · ',
        withinBudget: 'within budget ✓',
        overBudget: 'over budget ✗',
        confirmHintPrefix: 'A new DSH session will be created (titled "Codex · ',
        confirmHintSuffix: '…"), with the target working directory shown above. Codex data and git are not changed; DSH uses its own default permissions.',
        created: '✅ DSH session created',
        openSession: 'Open new session →',
        seedStatsPrefix: 'seed ',
        eventsUnit: ' events · ',
        stepsUnit: ' steps · ',
        callsUnit: ' tool calls · outputs truncated ',
        truncUnit: '',
        attachFailed: 'not attached to a workspace: ',
        noUiWorkspaceHint: 'No uiWorkspace service on this page: open the session starting with "Codex · " from the sidebar.',
        archiveHint: 'Inside the new session the agent can call codex_archive_search / codex_archive_read / codex_archive_info to query the full original history.',
        chooseDirButton: 'Choose folder…',
      },
    };
    const PHASE_KEYS = { analyze: 'phaseAnalyze', seed: 'phaseSeed', create: 'phaseCreate', agent: 'phaseAgent', attach: 'phaseAttach', archive: 'phaseArchive', done: 'phaseDone' };

    const S = {
      backdrop: { position: 'fixed', inset: 0, zIndex: 2600, background: 'rgba(9, 14, 24, 0.48)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, boxSizing: 'border-box' },
      dialog: { width: 'min(680px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto', boxSizing: 'border-box', background: 'var(--dsw-alias-bg-layer-1, #ffffff)', color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28))', borderRadius: 14, padding: '20px 22px 18px', boxShadow: '0 18px 60px rgba(0,0,0,.30)', fontFamily: 'inherit', fontSize: 14, lineHeight: 1.55 },
      header: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 10 },
      title: { fontSize: 17, fontWeight: 650, lineHeight: 1.3 },
      sub: { marginTop: 4, fontSize: 12.5, color: 'var(--dsw-alias-label-secondary)' },
      closeBtn: { flex: 'none', width: 30, height: 30, borderRadius: 8, border: 'none', background: 'transparent', color: 'var(--dsw-alias-label-secondary)', fontSize: 20, lineHeight: '28px', cursor: 'pointer' },
      label: { display: 'block', marginTop: 12, marginBottom: 5, fontSize: 12.5, fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' },
      input: { width: '100%', boxSizing: 'border-box', height: 36, padding: '0 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4))', background: 'var(--dsw-alias-bg-base, transparent)', color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit', fontSize: 13.5, outline: 'none' },
      hint: { marginTop: 4, fontSize: 12, color: 'var(--dsw-alias-label-secondary)' },
      row: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 14 },
      btn: { height: 34, padding: '0 14px', borderRadius: 8, border: '0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,.4))', background: 'transparent', color: 'var(--dsw-alias-label-primary)', fontFamily: 'inherit', fontSize: 13.5, cursor: 'pointer' },
      btnPrimary: { height: 34, padding: '0 14px', borderRadius: 8, border: 'none', background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #3d6bff))', color: 'var(--dsw-alias-label-primary-foreground, #ffffff)', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 600, cursor: 'pointer' },
      card: { marginTop: 14, padding: '12px 14px', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-2, rgba(128,128,128,.08))', border: '1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.22))' },
      cardTitle: { fontSize: 14.5, fontWeight: 650, marginBottom: 2 },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-all' },
      kv: { display: 'flex', gap: 8, fontSize: 12.8, marginTop: 4 },
      k: { flex: 'none', width: 62, color: 'var(--dsw-alias-label-secondary)' },
      v: { minWidth: 0, wordBreak: 'break-word' },
      warnBox: { marginTop: 10, padding: '9px 12px', borderRadius: 8, borderLeft: '3px solid var(--dsw-alias-state-warn-primary, #d99a00)', background: 'var(--dsw-alias-bg-base, rgba(255,200,0,.08))' },
      warnTitle: { fontSize: 12.5, fontWeight: 650, color: 'var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary, #a97400))', marginBottom: 4 },
      warnItem: { fontSize: 12.4, marginTop: 3, lineHeight: 1.5 },
      error: { marginTop: 12, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-state-error-primary, #c33)', color: 'var(--dsw-alias-state-error-primary, #c33)', fontSize: 12.8, whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
      success: { marginTop: 12, padding: '10px 12px', borderRadius: 8, border: '1px solid var(--dsw-alias-state-success-primary, #2a8a4a)', fontSize: 13 },
      busy: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 14, fontSize: 13, color: 'var(--dsw-alias-label-secondary)' },
      progressLine: { display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 12.5 },
      progressPct: { flex: 'none', fontVariantNumeric: 'tabular-nums' },
      barTrack: { height: 6, marginTop: 6, borderRadius: 999, overflow: 'hidden', background: 'var(--dsw-alias-border-l1, rgba(128,128,128,.3))' },
      barFill: { height: '100%', borderRadius: 999, background: 'var(--dsw-alias-brand-primary, #3d6bff)', transition: 'width 160ms linear' },
      footLabel: { fontSize: 13 },
    };

    const CSS_TEXT = [
      '.dshch-foot{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:32px;padding:0 8px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;cursor:pointer;white-space:nowrap;max-width:100%;}',
      '.dshch-foot:hover{background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12));color:var(--dsw-alias-label-primary);}',
      '.dshch-foot:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #3d6bff);outline-offset:1px;}',
      '.dshch-foot[data-rail="true"]{width:34px;padding:0;}',
      '.dshch-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary, #3d6bff);outline-offset:2px;}',
      '.dshch-btn[disabled]{opacity:.5;cursor:default;}',
      '.dshch-close:hover{background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.12));}',
      '@keyframes dshch-spin{to{transform:rotate(360deg)}}',
      '.dshch-spinner{width:14px;height:14px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2, rgba(128,128,128,.4));border-top-color:var(--dsw-alias-brand-primary, #3d6bff);animation:dshch-spin .8s linear infinite;flex:none;}',
      '.dshch-primary:hover:not([disabled]){background:var(--dsw-alias-button-primary-hover, var(--dsw-alias-button-primary-fill));}',
      '.dshch-secondary:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,.12));}',
      '.dshch-link{color:var(--dsw-alias-brand-primary, #3d6bff);word-break:break-all;}',
      '.dshch-footbar{display:flex;flex-direction:column;align-items:stretch;}',
      '@media (prefers-reduced-motion: reduce){.dshch-bar{transition:none !important;}}',
    ].join('\n');

    async function postJson(route, body, signal) {
      const url = new URL('api/codex-handover/' + route, document.baseURI).href;
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
      const text = await res.text();
      let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
      if (!res.ok) throw new Error('HTTP ' + res.status + (data && data.error ? ': ' + data.error : (text ? ': ' + text.slice(0, 200) : '')));
      if (!data || data.ok === false) throw new Error((data && data.error) || 'request failed');
      return data;
    }
    const fmt = (n) => { const x = Number(n); return Number.isFinite(x) ? x.toLocaleString('en-US') : String(n ?? ''); };
    const shortSha = (s) => String(s ?? '').slice(0, 10);
    const mib = (n) => (Number(n) / 1048576).toFixed(1);

    function Icon() {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 36 36', 'aria-hidden': true, focusable: 'false', style: { flex: 'none' } },
        h('rect', { x: 4, y: 7, width: 12.5, height: 22, rx: 3.5, fill: 'none', stroke: 'currentColor', strokeWidth: 2.2 }),
        h('rect', { x: 19.5, y: 7, width: 12.5, height: 22, rx: 3.5, fill: 'currentColor', opacity: 0.88 }),
        h('path', { d: 'M13.5 18h7.5', stroke: 'var(--dsw-alias-bg-layer-1, #fff)', strokeWidth: 2.4, strokeLinecap: 'round' }),
        h('path', { d: 'M18.4 14.6 21.8 18l-3.4 3.4', stroke: 'var(--dsw-alias-bg-layer-1, #fff)', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round' }));
    }

    function Kv(props) {
      return h('div', { style: S.kv }, h('span', { style: S.k }, props.k), h('span', { style: S.v }, props.children));
    }
    function WarnList(props) {
      const list = props.items || [];
      if (list.length === 0) return null;
      const t = props.t;
      return h('div', { style: S.warnBox, role: 'note', 'aria-label': t('warnTitlePrefix') + list.length + t('warnTitleSuffix') },
        h('div', { style: S.warnTitle }, t('warnTitlePrefix') + list.length + t('warnTitleSuffix')),
        ...list.map((w, i) => h('div', { key: i, style: S.warnItem }, '· ' + w)));
    }

    function Dialog(props) {
      const { onClose, uiWorkspace, sessions, t } = props;
      const titleId = useId();
      const inputRef = useRef(null);
      const abortRef = useRef(null);
      const previewAbortRef = useRef(null);
      const dialogRef = useRef(null);
      const [pathValue, setPathValue] = useState(() => { try { return localStorage.getItem('dsh.codex-handover.lastPath') || ''; } catch { return ''; } });
      const [threadValue, setThreadValue] = useState(() => { try { return localStorage.getItem('dsh.codex-handover.lastThread') || ''; } catch { return ''; } });
      const [phase, setPhase] = useState('idle'); // idle | previewing | previewed | importing | imported
      const [error, setError] = useState(null);
      const [preview, setPreview] = useState(null);
      const [result, setResult] = useState(null);
      const [progress, setProgress] = useState({ percent: 0, phase: 'analyze' });
      const busy = phase === 'previewing' || phase === 'importing';

      useEffect(() => {
        const timer = setTimeout(() => { try { inputRef.current && inputRef.current.focus(); } catch {} }, 30);
        return () => clearTimeout(timer);
      }, []);

      // remember what had focus before the dialog opened, restore it on close (a11y)
      useEffect(() => {
        const previous = typeof document !== 'undefined' ? document.activeElement : null;
        return () => { try { if (previous && typeof previous.focus === 'function') previous.focus(); } catch {} };
      }, []);

      useEffect(() => {
        const onKey = (e) => {
          if (e.key === 'Escape') {
            if (phase === 'previewing') { try { e.stopPropagation(); } catch {} try { previewAbortRef.current && previewAbortRef.current.abort(); } catch {} return; }
            if (!busy) { try { e.stopPropagation(); } catch {} onClose(); }
            return;
          }
          if (e.key === 'Tab') {
            // simple focus trap inside the dialog
            const root = dialogRef.current;
            if (!root) return;
            const els = Array.from(root.querySelectorAll('button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'))
              .filter((el) => el.offsetParent !== null || el === document.activeElement);
            if (!els.length) return;
            const first = els[0]; const last = els[els.length - 1];
            if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          }
        };
        document.addEventListener('keydown', onKey, true);
        return () => document.removeEventListener('keydown', onKey, true);
      }, [busy, phase, onClose]);

      const remember = () => {
        try {
          localStorage.setItem('dsh.codex-handover.lastPath', pathValue.trim());
          localStorage.setItem('dsh.codex-handover.lastThread', threadValue.trim());
        } catch {}
      };

      const runPreview = async () => {
        const wt = pathValue.trim(); const tid = threadValue.trim();
        if (!wt && !tid) { setError(t('errEmpty')); return; }
        setError(null); setPreview(null); setPhase('previewing');
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        previewAbortRef.current = ac;
        try {
          const data = await postJson('preview', { worktreePath: wt || undefined, threadId: tid || undefined }, ac ? ac.signal : undefined);
          setPreview(data.preview); setPhase('previewed'); remember();
        } catch (e) {
          if (e && (e.name === 'AbortError' || (ac && ac.signal.aborted))) setError(t('previewCancelled'));
          else setError(String(e && e.message ? e.message : e));
          setPhase('idle');
        } finally { previewAbortRef.current = null; }
      };

      const cancelPreview = () => { try { previewAbortRef.current && previewAbortRef.current.abort(); } catch {} };

      const runImport = async () => {
        if (!preview) return;
        setError(null); setPhase('importing'); setProgress({ percent: 0, phase: 'analyze' });
        const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
        abortRef.current = ac;
        try {
          const url = new URL('api/codex-handover/import', document.baseURI).href;
          const res = await fetch(url, {
            method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
            body: JSON.stringify({ worktreePath: pathValue.trim() || undefined, threadId: threadValue.trim() || undefined }),
            signal: ac ? ac.signal : undefined,
          });
          if (!res.ok) { let tx = ''; try { tx = await res.text(); } catch {} throw new Error('HTTP ' + res.status + (tx ? ': ' + tx.slice(0, 200) : '')); }
          if (!res.body) throw new Error(t('errNoResult'));
          const reader = res.body.getReader();
          const dec = new TextDecoder();
          let buf = ''; let outcome = null;
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buf += dec.decode(chunk.value, { stream: true });
            let nl;
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
              if (!line.trim()) continue;
              let msg; try { msg = JSON.parse(line); } catch { continue; }
              if (msg.type === 'progress') setProgress({ percent: Number(msg.percent) || 0, phase: String(msg.phase || '') });
              else if (msg.type === 'outcome') outcome = msg.outcome;
            }
          }
          if (!outcome) throw new Error(t('errNoResult'));
          if (!outcome.ok) throw new Error(outcome.error || 'import failed');
          setResult(outcome.result); setPhase('imported'); remember();
          // the new session is not in this page's session list yet: refresh it so the sidebar shows it
          // and openSession() can resolve it (otherwise "sessions.retain: unknown session ...").
          try { if (sessions && typeof sessions.refresh === 'function') await sessions.refresh(); } catch {}
        } catch (e) {
          if (e && (e.name === 'AbortError' || (ac && ac.signal.aborted))) setError(t('importCancelled'));
          else setError(String(e && e.message ? e.message : e));
          setPhase('previewed');
        } finally { abortRef.current = null; }
      };

      const cancelImport = () => { try { abortRef.current && abortRef.current.abort(); } catch {} };

      const openSession = async () => {
        if (!result) return;
        if (!uiWorkspace) { setError(t('errNoUiWorkspace')); return; }
        try {
          try { if (sessions && typeof sessions.refresh === 'function') await sessions.refresh(); } catch {}
          uiWorkspace.openSession(result.sessionId);
          onClose();
        } catch (e) { setError(t('errOpenSession') + String(e && e.message ? e.message : e)); }
      };

      const pickDirectory = async () => {
        if (!uiWorkspace || typeof uiWorkspace.pickDirectory !== 'function') { setError(t('errNoPicker')); return; }
        try { const dir = await uiWorkspace.pickDirectory(); if (dir) { setPathValue(dir); setError(null); } }
        catch (e) { setError(t('errPickDir') + String(e && e.message ? e.message : e)); }
      };

      const editable = !busy && phase !== 'imported';

      const inputBlock = h('div', null,
        h('label', { style: S.label, htmlFor: 'dshch-path' }, t('labelPath')),
        h('div', { style: { display: 'flex', gap: 8 } },
          h('input', {
            id: 'dshch-path', ref: inputRef, type: 'text', style: { ...S.input, flex: '1 1 auto', minWidth: 0, width: 'auto' }, value: pathValue, spellCheck: false, autoComplete: 'off',
            placeholder: 'C:\\Users\\you\\.codex\\worktrees\\<id>\\<repo>', disabled: !editable,
            onChange: (e) => setPathValue(e.target.value),
            onKeyDown: (e) => { if (e.key === 'Enter' && editable && !busy) { e.preventDefault(); runPreview(); } },
          }),
          h('button', {
            type: 'button', className: 'dshch-btn dshch-secondary', style: { ...S.btn, flex: 'none', height: 36, padding: '0 10px' },
            disabled: !editable || !uiWorkspace, title: uiWorkspace ? t('pickDirTitle') : t('pickDirUnavailable'),
            onClick: pickDirectory,
          }, t('pickDir'))),
        h('div', { style: S.hint }, t('hintPath')),
        h('label', { style: S.label, htmlFor: 'dshch-thread' }, t('labelThread')),
        h('input', {
          id: 'dshch-thread', type: 'text', style: S.input, value: threadValue, spellCheck: false, autoComplete: 'off',
          placeholder: '00000000-0000-0000-0000-000000000000', disabled: !editable,
          onChange: (e) => setThreadValue(e.target.value),
        }));

      const previewCard = preview ? h('div', { style: S.card },
        h('div', { style: S.cardTitle }, preview.title || ''),
        h('div', { style: S.mono }, preview.threadId),
        h(Kv, { k: t('kvSnapshot') }, 'ordinal ' + preview.snapshot.firstOrdinal + '..' + preview.snapshot.lastOrdinal + ' · ' + fmt(preview.snapshot.lines) + ' ' + t('unitLines') + ' · ' + mib(preview.snapshot.bytes) + ' MiB · ' + t('lastAt') + ' ' + String(preview.snapshot.lastTs || '').replace('T', ' ')),
        h(Kv, { k: t('kvCwd') }, h('span', { style: S.mono }, preview.targetWorkingDirectory)),
        preview.git ? h(Kv, { k: t('kvGit') }, h('span', null,
          'HEAD ' + shortSha(preview.git.head) + ' · ' + (preview.git.detached ? t('gitDetached') : t('gitOnBranch') + ' ' + preview.git.branch),
          ' · ' + (preview.git.dirty ? preview.git.dirty + ' ' + t('gitDirtyUnit') : t('gitClean')),
          (preview.git.branchesContainingHead || []).slice(0, 1).map((b, i) => b.ahead > 0 ? h('span', { key: i }, t('gitAheadPrefix') + b.name + t('gitAheadMid') + b.ahead + t('gitAheadUnit')) : null))) : null,
        h(Kv, { k: t('kvSeed') }, t('seedPrefix') + fmt(preview.seedEstimate.estimatedTokensAt3_5CharsPerToken) + t('seedMid') + fmt(preview.seedEstimate.estimatedSeedChars) + t('seedMid2') + (preview.seedEstimate.fitsBudget ? t('withinBudget') : t('overBudget'))),
        h(WarnList, { items: preview.warnings || [], t }),
        h('div', { style: S.hint }, t('confirmHintPrefix') + String(preview.title || '').slice(0, 40) + t('confirmHintSuffix'))
      ) : null;

      const resultView = result ? h('div', null,
        h('div', { style: S.success, role: 'status' },
          h('div', { style: { fontWeight: 650 } }, t('created')),
          h('div', { style: { marginTop: 4 } }, result.title),
          h('div', { style: S.mono }, result.sessionId),
          h('div', { style: { marginTop: 4, fontSize: 12.8 } }, 'cwd: ' + result.cwd),
          h('div', { style: { marginTop: 2, fontSize: 12.5, color: 'var(--dsw-alias-label-secondary)' } },
            t('seedStatsPrefix') + fmt(result.seed && result.seed.events) + t('eventsUnit') + fmt(result.seed && result.seed.stats && result.seed.stats.steps) + t('stepsUnit') +
            fmt(result.seed && result.seed.stats && result.seed.stats.toolCalls) + t('callsUnit') + fmt(result.seed && result.seed.stats && result.seed.stats.truncatedOutputs) + t('truncUnit') +
            (result.attached ? '' : ' · ⚠ ' + t('attachFailed') + (result.attachError || ''))),
        ),
        h(WarnList, { items: result.warnings || [], t }),
        error ? h('div', { role: 'alert', style: S.error }, error) : null,
        h('div', { style: S.row },
          h('button', { type: 'button', className: 'dshch-btn dshch-primary', style: S.btnPrimary, onClick: openSession, disabled: !uiWorkspace }, t('openSession')),
          h('button', { type: 'button', className: 'dshch-btn dshch-secondary', style: S.btn, onClick: onClose }, t('close'))),
        uiWorkspace ? null : h('div', { style: S.hint }, t('noUiWorkspaceHint')),
        h('div', { style: S.hint }, t('archiveHint'))
      ) : null;

      const phaseLabel = (p) => t(PHASE_KEYS[p && p.phase] || 'phaseAnalyze');
      const pct = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));

      const formView = !result ? h('div', null,
        inputBlock,
        h('div', { style: S.row },
          h('button', { type: 'button', className: 'dshch-btn dshch-primary', style: S.btnPrimary, disabled: busy || !editable, onClick: runPreview },
            phase === 'previewing' ? t('previewing') : (preview ? t('previewAgain') : t('preview'))),
          phase === 'previewing' ? h('button', { type: 'button', className: 'dshch-btn dshch-secondary', style: S.btn, onClick: cancelPreview }, t('cancelPreview')) : null,
          preview ? h('button', { type: 'button', className: 'dshch-btn dshch-primary', style: S.btnPrimary, disabled: busy || !preview.seedEstimate.fitsBudget, onClick: runImport, title: preview.seedEstimate.fitsBudget ? '' : t('overBudget') }, t('confirm')) : null,
          phase === 'importing' ? h('button', { type: 'button', className: 'dshch-btn dshch-secondary', style: S.btn, onClick: cancelImport }, t('cancelImport')) : null),
        phase === 'previewing' ? h('div', { style: S.busy, role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'dshch-spinner' }), t('busyPreviewing')) : null,
        phase === 'importing' ? h('div', { style: { ...S.busy, alignItems: 'stretch', flexDirection: 'column', gap: 0 }, role: 'status', 'aria-live': 'polite' },
          h('div', { style: S.progressLine },
            h('span', null, t('progressPrefix') + ' · ' + phaseLabel(progress)),
            h('span', { style: S.progressPct }, pct + '%')),
          h('div', { style: S.barTrack, role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-valuetext': phaseLabel(progress) + ' ' + pct + '%', 'aria-label': t('progressPrefix') },
            h('div', { className: 'dshch-bar', style: { ...S.barFill, width: pct + '%' } }))
        ) : null,
        previewCard,
        error ? h('div', { role: 'alert', style: S.error }, error) : null,
        !preview ? h('div', { style: S.hint }, t('hintIdle')) : null
      ) : null;

      return createPortal(
        h(React.Fragment, null,
          h('style', null, CSS_TEXT),
          h('div', { style: S.backdrop, onMouseDown: (e) => { if (e.target === e.currentTarget && !busy) onClose(); } },
            h('div', { ref: dialogRef, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, 'aria-describedby': titleId + '-desc', 'aria-busy': busy, style: S.dialog },
              h('div', { style: S.header },
                h('div', null,
                  h('h2', { id: titleId, style: { ...S.title, margin: 0, fontSize: 17 } }, t('dialogTitle')),
                  h('div', { id: titleId + '-desc', style: S.sub }, t('dialogSub'))),
                h('button', { type: 'button', className: 'dshch-close', style: S.closeBtn, 'aria-label': t('close'), title: t('close'), disabled: busy, onClick: onClose }, '×')),
              resultView || formView))),
        document.body);
    }

    function makeFooterAction(ctx) {
      return function CodexHandoverFooterAction(props) {
        const [open, setOpen] = useState(false);
        // re-render on locale change so t() picks up the active language
        useSyncExternalStore((cb) => ctx.locale.subscribe(cb), () => ctx.locale.getLocale());
        const t = ctx.locale.bind(NS);
        const wide = !props || props.wide !== false;
        const uiWorkspace = ctx.uiWorkspace || (ctx.get ? ctx.get('uiWorkspace') : undefined);
        const sessions = ctx.sessions || (ctx.get ? ctx.get('sessions') : undefined);
        const openDialog = useCallback(() => setOpen(true), []);
        return h(React.Fragment, null,
          h('style', null, CSS_TEXT),
          h('div', { className: 'dshch-footbar' },
            h('button', {
              type: 'button', className: 'dshch-foot', 'data-rail': wide ? 'false' : 'true',
              'aria-label': t('footAria'), title: t('footAria'),
              onClick: openDialog,
            }, h(Icon), wide ? h('span', { style: S.footLabel }, t('footLabel')) : null)),
          open ? h(Dialog, { onClose: () => setOpen(false), uiWorkspace, sessions, t }) : null);
      };
    }

    return {
      inject: ['slots', 'uiWorkspace', 'sessions', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: MESSAGES.zh, en: MESSAGES.en }), 'codex-handover: dictionaries');
        const FooterAction = makeFooterAction(ctx);
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action', id: 'codex-handover', order: 20, label: () => ctx.locale.bind(NS)('footLabel'),
        }, FooterAction));
      },
    };
  },
});
