# dsh-codex-handover

[English](README.en.md) | 中文

> **状态：早期版本（0.1.0）——Windows / macOS / Linux 支持（Linux 已在 WSL Ubuntu 24.04 + Node 24 实测 42/42；macOS 只在早期 CI 通过过（当时测试更少；当前 42-test suite 的 macOS 结果仍待 runner））；DSH 0.3.0-rc.4 + Codex 0.171 / 0.179 alpha 实测原型，尚未达到开源发布标准。** 详见 `OPEN-SOURCE-STATUS.md` 与 `docs/ARCHITECTURE.md`。

把本地 Codex 的 worktree 线程**只读快照**接手为一个原生 DSH Session（工作目录还是同一个 worktree），并给新会话一个只读档案，用来按需查完整原始历史。

- 入口：斜杠命令 `/codex-takeover`、工具 `codex_handover_preview` / `codex_handover_import`、左侧栏底部的 **“接手 Codex”** 按钮 → 对话框。
- 对话框：worktree 路径（手输或 “选择目录…”）+ 可选 thread id → 只读预览卡片 → 确认接手 → 分阶段进度条 + 百分比 → 成功卡片 → “打开新会话”。
- 导入后的会话里可用：`codex_archive_info`、`codex_archive_search`、`codex_archive_read`。
- 管理/自动化：`codex_handover_manage`（列出导入 / 归档会话）、`codex_handover_continue`（恢复导入会话并送一条 prompt）。
- 只读 Codex 数据（`~/.codex`）；不改 git；不继承 Codex 的权限 / 模型 / 工具。
- 界面文案：中 / 英（DSH `ctx.locale`，命名空间 `codex-handover`）。

## 安装 / 启用

前置：DSH `0.3.0-rc.4` desktop（唯一实测版本）、运行 DSH 的 Node ≥ 22.15、`git` 在 PATH 上，Windows / macOS / Linux 之一。

`dsh-codex-handover` 尚未发布到 npm（2026-12-22 查 registry 为 404），目前请从 GitHub 源码安装：

1. 克隆仓库：

   ```powershell
   git clone https://github.com/Saxon0710/dsh-codex-handover.git
   ```

2. 在 DSH 里安装本地 bundle：让 Agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填克隆目录的绝对路径；或在 DSH 插件管理界面里使用本地目录安装入口。成功结果是 bundle `dsh-codex-handover`、`application: applied`。
3. 确认 bundle `dsh-codex-handover` 已启用（插件行 `codex-handover` enabled）。若安装/reload 后侧栏按钮没出现，刷新页面或重启 DSH。
4. 验证：侧栏底部的 **“接手 Codex”** 按钮；或在任意会话输入 `/codex-takeover help`；或让 Agent 调用 `codex_handover_preview`。
5. 卸载/禁用：在插件管理里禁用或移除 bundle `dsh-codex-handover`。仅 disable 不会删除已导入会话与 `$DSH_HOME/storages/codex-handover/` 档案。

## 用法

在任意 DSH 会话里：

```text
/codex-takeover preview "<path to your Codex worktree>"
/codex-takeover import  "<path to your Codex worktree>"
```

例如 Windows 上一般是 `C:\Users\<you>\.codex\worktrees\<id>\<project>`；macOS / Linux / WSL 上是 `~/.codex/worktrees/<id>/<project>`（从 Codex Desktop 的 worktree 目录复制即可）。

也可以让 Agent 调 `codex_handover_preview` → 用户确认 → `codex_handover_import`。

- **preview**：只读。解析 worktree → `<gitdir>/codex-thread.json` 的 `ownerThreadId` → `~/.codex/state_5.sqlite` 的 `threads` 行 → rollout JSONL。返回线程、快照（ordinal / 行数 / 字节 / sha256）、git 状态、警告、`latest-window` seed 估算。不写任何文件。
- **import**：读同一份快照（默认最新 ordinal），生成 DSH 原生 Session，并写入档案 sidecar。
  - 目标工作目录 = 给定 worktree（可用 `--cwd <dir>` 或对话框显式改）。
  - seed = 最后一次 `compacted` 之后的 `response_item` 窗口（工具输出按 `maxOutput` 字符/条截断）+ Codex 压缩保留的用户消息（原文）+ 由 DSH 生成的接手备忘（明确标注不是原文，含【权威事实】Q/A 块）。
  - 新建会话 id 形如 `session-<uuid>`，标题 `Codex · <原线程名>`，并 attach 到对应 Workspace（目录不存在记录时自动 `workspaceRegistry.create` 一个 `… (Codex)` 的 Workspace）。
  - 复用 DSH 既有路径：`sessionData.create(id, {cwd, createdAt, isSeeded:false}, {seed})` → `agents.createFromData(data, {mode:'create'})` → `dispose()` → `workspace.attachSession(id)`。seed 的合法性由 DSH 的 `sessionData.create` 校验。
- 档案 sidecar：`$DSH_HOME/storages/codex-handover/<dshSessionId>/manifest.json` 与 `index.jsonl`（ordinal → rollout 字节偏移的轻量索引，不复制原文）。
- Host 路由（仅 owner peer，可被页面调用）：`POST /api/codex-handover/preview`（JSON）与 `POST /api/codex-handover/import`（NDJSON 流：`{type:'progress', phase, percent}` 行 + 最终 `{type:'outcome', outcome}` 行）。

## 新会话里的档案工具

| 工具 | 作用 |
|---|---|
| `codex_archive_info()` | 来源线程、rollout 快照指纹、导入选项、seed 统计 |
| `codex_archive_search({query, limit})` | 在**整条**原始线程里做大小写不敏感子串搜索（≥3 字符走 FTS5 trigram 索引；<3 字符回退线性）；返回 ordinal、时间、类型、片段 |
| `codex_archive_read({ordinal})` / `({from, to})` | 读原始条目：消息原文、工具入参与输出（完整；仅按 maxChars 裁剪显示）、可读 reasoning 摘要；加密 reasoning 明确标注不可读 |

这些工具只在由本插件导入的会话里可用：全局注册，但在 `agent/created`（以及插件加载时对已有 live agents）对没有 manifest 的 agent 用 `agent.ctx.tools.restrict({deny:[...]})` 隐藏——实测普通会话里调用会得到 `unknown tool "codex_archive_info"`；有 manifest 的导入会话继续可用。

`codex_handover_preview` / `codex_handover_import` 是全局工具，所有会话可见。`codex_handover_import` 会**真的创建会话**：只在用户明确要求接手时调用。

`codex_handover_continue({sessionId, prompt})` 会用 profile 默认模型（`agentDefaultModel.currentSelection()`）恢复该会话；先用 `agent.inject()` 注入“接手提醒 + 本会话权威事实”上下文（**不改用户原文**），再 `agent.followup()` 发送原始 prompt。若 `agent.inject` 不可用则回退为前缀拼接。

`codex_handover_manage({action:'list'})` 列出 manifest 支撑的导入会话（带 diagnostics）；`{action:'archive', sessionId}` 通过 workspace registry 归档一个会话（可逆，UI 里可 unarchive）——只接受 manifest 支撑的导入会话（含 failed 的半成品）；其它 sessionId 会被拒绝。 另有 `action:'unlock'`（需 `threadId`，清手写 handover lock）与 `action:'reindex'`（需 `sessionId`，重建 FTS 搜索索引）；archive 成功时会释放属于该会话的锁。

## 默认值 / 限制（当前版本的诚实边界）

- `latest-window`：最后一次压缩后的窗口。没有压缩过的线程会用整段历史（可能超预算，此时 import 会报错并提示调小 `maxOutput` 或调大 `budget`）。
- 不导入：Codex 的 `developer` 消息、`additional_tools`、遥测（token_count / token_usage_record / world_state / item_completed）、`<environment_context>`、`AGENTS.md` 注入（DSH 自己会从工作目录加载指令）、Codex 的模型 / 审批 / 沙箱 / 工具。
- 不可读：`reasoning.encrypted_content`（绝大多数条目只有密文）、压缩 `compaction` 密文摘要。
- `isError` 默认 false；仅当工具输出明确出现非零退出码模式（如 `Exit code: 1`、`Process exited with code 2`、`"exit_code": 2`）时才保守推断为 true（启发式，不保证全部错误都能识别；`stats.inferredErrors` 统计）。assistant 的 commentary / phase 丢失；步的切分是启发式。
- 历史工具名（exec / wait / ask …）对 DSH 不可用：模型可能去调它们（实测触发过 unknown tool）。
- 不写回 Codex、不做双向同步；不自动 git checkout/switch/merge；worktree 是 detached HEAD 时会警告并按用户给的 worktree 原样继续。
- 并发 / 所有权：DSH 侧 handover lock（`storages/codex-handover/locks/<threadId>.json`，v2）用 `O_EXCL` 原子获取；同线程导入默认被已有 owner 锁拒绝（除非 `forceTakeover:true` / `--force-takeover`）；archive 释放本会话的锁，`codex_handover_manage action:'unlock'` 可手动清锁。Codex 侧 `~/.codex/thread-writer-locks/<threadId>.lock`：能解析到存活 pid 或 mtime < 15 分钟 → 判定活跃，import 默认拒绝（forceTakeover 可覆盖）；否则只 warning。rollout 最近 5 分钟有写入仍只是 warning。
- **自动漂移**：已导入会话被 resume 时，若 source rollout 的 size/mtime 变了 → 在 `agent/created` 里用 `agent.inject` 注入一条【DSH 漂移提醒】进入下一步；`codex_archive_info` / `codex_handover_manage list` 也显示 drift（changed），不阻止继续用旧快照。
- 幂等：相同快照（rollout 路径+size+mtime+lastOrdinal+sha256）重复导入会返回已有会话（deduplicated=true），`forceNew` / `--new` 才强制新建；源变化后是新快照 → 新会话并提示 supersedes。import 不是原子事务：现在会先写 manifest（importState=preparing），失败时标 `failed`，若已创建会话会尝试 `archiveSession`（尽力而为；DSH 没有删除 API，仍可能留下需手工归档的会话）。
- 取消：导入中对话框出现“取消导入”按钮（AbortController）→ 请求 abort → 服务端 analyzeRollout/各阶段检查 signal 抛 AbortError（若已建会话仍按失败路径尝试归档）。预览仍不可取消。
- 平台：支持 **Windows / macOS / Linux**（package.json `os: ["win32","darwin","linux"]`；`apply()` 仅拦截未知平台）。POSIX 下 `normKey` 用 `path.posix` 且**不转小写**（大小写敏感）、比较前用 realpath 规范化；路径字面量扫描 / 附件路径按平台分支（Windows 盘符正则或 POSIX 绝对路径）。`archived_sessions/*.jsonl.zst` 已支持：Node ≥22.15 的 zlib zstd 解压；索引偏移是解压后文本的字节偏移；manifest 记录 compression:"zstd" 与 uncompressedSize。**Windows / Linux（WSL Ubuntu 24.04 + Node 24）本地实测 42/42；macOS 在 GitHub Actions macos-latest 也 42/42（CI run 50953116272）**。WSL：Node/Codex 都在 WSL 内时等同 Linux；Codex 在 Windows 而 DSH 在 WSL 的跨系统路径映射（C:\ → /mnt/c）未支持。DSH 只测过 `0.3.0-rc.4`（desktop profile）。
- **Codex 版本守卫**：`session_meta.cli_version` 不在已测试的 `0.171` / `0.179` 系列（实际测试 `0.171.0-alpha.13.2`、`0.179.0-alpha.5.1`）→ 预览给警告、import **默认拒绝**并提示；可用 `allowUntestedCodexVersion`（profile config）/ `--allow-untested` / 工具参数 `allowUntestedCodexVersion` 放行。同系列其它补丁/预发布版本只警告；`history_mode` 不是 `paginated` 只警告（legacy 仅有同形状合成 fixture，无真实样本）；缺 `session_meta` / `cli_version` 也只警告。
- 模型 / preset：导入会话不带 `agentOptions`（与官方 DeepSeek chat import 相同），靠 DSH 默认或用户选择；没有默认模型的 profile 直接 resume 会报 `has no provider/model`。
- 对话框：中 / 英 i18n；有“选择目录…”按钮；导入有真实分阶段进度（analyze 按字节 1→58%，seed 62%，create 64→79%，agent 80→87%，attach 89→92%，archive 93→100%）；预览仍为转圈。浅色主题、英文界面、键盘 / a11y 全流程未系统验证。
- `codex_archive_search`：≥3 字符的查询首次使用时在 sidecar 建 FTS5 trigram 索引（`search.sqlite`，由 `node:sqlite` 提供）；短查询/索引不可用时回退线性扫描；`codex_handover_manage action:'reindex'` 可重建。zstd `.jsonl.zst` 的 `codex_archive_read` 使用有界 LRU 缓存（`zstdCacheBytes`，默认 64 MiB；按 size+mtime 失效）。
- 自动化测试见“开发与测试”一节（42 个测试；Windows / Linux WSL 本地跑过，GitHub Actions 三 OS 通过）。真实 DSH Host e2e 只在 Windows 上人工跑过；CI 不跑真实 DSH。

## 配置

`cordis.patch.yml` 行 `codex-handover` 的 config：

| 字段 | 默认 | 含义 |
|---|---:|---|
| `budget` | 450000 | latest-window seed 字符预算；超了 import 拒绝 |
| `maxOutput` | 4000 | 单条工具输出进 seed 的字符上限（完整原文仍可 archive 读到） |
| `signalCalls` | 400 | preview 扫多少个最近工具入参来推断“实际工作目录”信号 |
| `allowUntestedCodexVersion` | false | 为 true 时允许导入不在已测试 0.171 / 0.179 系列的 Codex rollout（默认拒绝） |

## 兼容性 / 版本矩阵

| 组件 | 版本 / 情况 | 状态 |
|---|---|---|
| DSH | `0.3.0-rc.4` desktop | ✅ 实测（Windows 真实 preview → import → continue → archive 工具） |
| DSH | 其他版本 | ⚠️ 未测试（`engines.dsh` 为 `^0.3.0-rc.4`） |
| Codex rollout | `cli_version 0.171.0-alpha.13.2` / `history_mode: paginated` | ✅ 实测（本机线程；fixture 同样） |
| Codex rollout | `cli_version 0.179.0-alpha.5.1` / `history_mode: paginated`（真实 forked/attached 线程：`forked_from_id`、`firstOrdinal=61133` 非 0） | ✅ 实测（13 个 0.179 线程解析：parseErrors 0 / ordinal gaps 0；其中 fork 线程 seed 159 events、35,153 chars；非 0 ordinal 的索引/读取/搜索已回归） |
| Codex rollout | `cli_version 0.172.0`（fixture） | 🚫 默认拒绝导入（预览 warning；`allowUntestedCodexVersion` / `--allow-untested` 可放行） |
| Codex rollout | `cli_version 0.169.0-alpha.11.1`（真实 archived `.jsonl.zst`） | ⚠️ 只验证过 preview（解析成功）；import 被版本守卫默认拒绝 |
| Codex archive | `.jsonl.zst`（`archived_sessions/`） | ✅ 支持并测试（zstd 解压） |
| Codex history_mode | `paginated` | ✅ 实测 |
| Codex history_mode | `legacy` | ⚠️ 只有同形合成 fixture（只 warning）；没有真实 legacy 样本 |
| Node | 24.5（Windows 本机、WSL Ubuntu 24.04）、CI Node 24.x | ✅ 42/42 tests；`engines.node >= 22.15` 是 zstd/sqlite 最低要求 |
| OS | Windows | ✅ 真机 DSH e2e |
| OS | Linux（WSL Ubuntu 24.04） | ✅ 42/42 tests（本地）；无真实 DSH e2e |
| OS | macOS | ✅ CI 42/42 tests（macos-latest）；无真机 DSH e2e |

**版本守卫规则**：`session_meta.cli_version` 的 major.minor 不在 `0.171` / `0.179` 线 → 预览警告、import 默认拒绝；同线其它补丁/预发布只警告；`history_mode` 不是 `paginated` 只警告；缺 `session_meta` / `cli_version` 只警告。要尝试未测试版本：profile config `allowUntestedCodexVersion: true`、命令行 `--allow-untested`、工具参数 `allowUntestedCodexVersion: true` 或 HTTP route body 同名 boolean。**放行不等于支持**：解析器只是按现有结构容错。

## 依赖

无 npm 依赖（Node 内置 `node:sqlite` 仅在读 `state_5.sqlite` 时用，缺失则降级为仅 rollout 解析）。不 import DSH 包，全部通过 Cordis 服务（Host：`tools`、`commands`、`sessionData`、`agents`、`workspaceRegistry`、可选 `connection`；Client：`slots`、`uiWorkspace`、`sessions`、`locale`）。

## 许可

MIT，见 [LICENSE](LICENSE)。与 OpenAI / Codex 无关联；Codex 是 OpenAI 的产品名。

## 面向发布者的说明

- 元数据已填好：`name` = `dsh-codex-handover`、`author` = saxon、仓库 = https://github.com/Saxon0710/dsh-codex-handover ；发布前仍缺的项目见 `OPEN-SOURCE-STATUS.md`。
- 公开仓库只包含插件包、测试与 CI。作者本机的调查 / 验证记录（含个人路径、内网地址、会话 id、截图）**不入库**；安装 / 使用见上面的 README。

## 开发与测试

```powershell
npm test          # or: node --test
npm run test:coverage   # node --test + built-in coverage + thresholds (lines 70 / branches 50 / funcs 80)
```

- 零依赖：Node 内置 `node:test` + `node:assert`；需要 Node ≥ 22.15（`node:sqlite`、zlib zstd）和 `git`。
- 覆盖率门槛：`npm run test:coverage` 用 Node 内置覆盖率；要求 lines ≥ 70% / branches ≥ 50% / functions ≥ 80%（当前约 77% / 63% / 89%）；CI 跑这个命令。
- 测试用**合成 fixture**（`tests/helpers/fixture.mjs`：29 行合成 rollout、临时 git 仓库 + detached worktree、临时 `state_5.sqlite`）；不读写真实 `~/.codex`。
- 42 个测试覆盖：rollout 解析（用户消息分类 / reasoning 可见性 / compaction / 未配对调用）、`composeMemo` 权威事实、`buildSeed` 事件结构（seq / time / surfaceOp / tool-call↔result 配对 / 截断 / 合成结果 / 只读 reasoning）、`estimateSeed`、索引 ordinal→byte offset 对齐、标题字节截断、`codexCompat` 版本守卫、worktree + state_5.sqlite 解析（detached、分支 ahead、歧义拒绝）、`importTarget` 与假 DSH services 的调用、manifest/index/lock 写盘、幂等 / forceNew、失败清理、signal abort、zstd 压缩 rollout（分析/索引偏移/导入/读取/搜索）、`legacy` history_mode fixture、`0.172.0` 其他 minor（blocking + allowUntested）、无 worktree 的 thread-only preview、Windows/POSIX 路径键与路径字面量/附件扫描（platform tests）。
- CI：`.github/workflows/ci.yml`（windows-latest / ubuntu-latest / macos-latest，Node 24；语法检查 + `npm test`）。CI 不跑真实 DSH 的 e2e。真实 `archived_sessions/*.jsonl.zst` 预览已实测（旧版 0.169 被版本守卫拒绝，符合预期）；legacy 仅有同形状合成 fixture。