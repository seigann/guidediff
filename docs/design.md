# GuideDiff 设计文档

> 当前版本：`v0.6.0`（大改动审阅、评论归档与受控代码搜索）｜ 代表场景：`/workspace/tasks/feat-cross-repo`（多仓工作区，含 `ui-core` 与 `web-app`）

## 1. 核心理念与护栏

平时是零侵入、随开随看的单/多仓只读 Diff 审码台；仅在复杂改动按需开启 `Pair` 时，当前掌握完整任务上下文的 Coding Agent 才接管 `Guide` 分章导读，并在返工时同轮同步代码与导读。

- **人机读写边界**：人只看跨仓 Diff、打 `Viewed` 勾、留行级/文件级/全局批注并拍板；改代码、切分支、管联调环境、提提交全归 Agent。
- **默认 Unpaired（裸看 0 税）**：日常小改动无需预注册、无需执行任何 CLI，打开 `http://127.0.0.1:19430/?ws=<path>` 即可裸看 Diff 并复制或发送纯净批注。
- **按需 Paired（原会话单源伴生）**：复杂跨仓提审或显式开 `Pair` 时，原 Coding Agent 通过本地 `guidediff guide brief/put` 单源写入 `Guide` 并在返工同轮更新；服务端绝不另起冷启动野生 AI 子进程，只做 Fail-Fast 强校验、漂移对账与只读渲染。
- **单仓双态渐进增强（`orcaAvailable`）**：通用 Coding Agent 内核不依赖 Orca；服务启动与请求期自动探测本地 Orca CLI（`ORCA_CLI_COMMAND` / `~/.orca/cli/bin/orca` / macOS App 路径，Linux 绝不回退裸 `orca`）。未装 Orca 或设置 `GUIDEDIFF_DISABLE_ORCA=1` 时优雅降级为纯通用复制/导出体验，0 报错；装有 Orca 时自动启用工作区发现、三级会话预选与一键直连投递。
- **长期「三不做」封顶护栏**：
  1. 零 Git 写操作：目标仓库全程仅执行 `git --no-optional-locks`（`GIT_OPTIONAL_LOCKS=0`），不改文件、索引或分支。
  2. 无页内 AI 聊天栏：不另养割裂对话上下文，交互统一走结构化批注回传原 Coding Agent。
  3. 无数据库与重后台：服务仅监听回环 `127.0.0.1:19430`，状态以分文件 JSON 存于 `~/.local/state/guidediff/`（支持 `GUIDEDIFF_STATE_DIR` 覆盖）。

## 2. 核心架构不变量

- **分文件原子持久化（`src/server/stateStore.ts`）**：`workspaces/<hash>.json`（`viewed` + `comments`）与 `guides/<hash>.<scope>.json` 物理分离，由 `enqueueWrite()` 按文件串行队列与 `atomicWriteJson` 原子重命名保证并发零覆盖。
- **单源强校验与实时对账（`src/server/guide.ts`）**：不暴露 HTTP `PUT/DELETE /api/guide`；CLI `guide put` 校验 `snapshotDigest` 与 100% 文件集合划分，每次 `GET /api/review` 由 `reconcileGuide()` 实时计算 `fresh`/`modified`/`removed`/`addedFiles`。
- **路径规范化与跨机器 CLI 解析（`src/server/workspace.ts`、`src/shared/guideFormat.ts`）**：工作区路径统一经 `realpathSync` 规范化并拒绝子目录和控制字符；`src/shared/guideFormat.ts` 保持浏览器安全（不引入 `node:os`），服务端通过 `resolveInstalledCliBin()`（`GUIDEDIFF_CLI_BIN` → `~/.local/bin/guidediff` → `guidediff`）经 `/api/review` 与 `/api/health` 下发给前端。

- **差异身份与显示预算**：列表、按需详情和投递共用规范单文件指纹。前端仅挂载视区及其附近的差异，保留编辑草稿与展开上下文。自动已阅须有真实视口渲染凭据。
- **评论归档**：评论按 scope 隔离，只有显式解决或批量确认才能进入历史。投递成功回写发前冻结的快照与文件指纹。清理历史校验精确 ID、scope 和评论版本。
- **只读代码搜索**：文件范围来自当前变更清单。字面量搜索受字节、并发和时间预算限制，随响应断开取消。结果以快照版本和带侧别的行坐标导航。

- **历史提交只读审阅**：独立预览按当前工作区的第一父领先范围授权，只读 Git 对象。批注和已阅状态仍归属工作区的 `branch` 或 `uncommitted`。

## 3. `v0.4.0` 能力规格

### 3.1 无 Orca 优雅降级与双态契约（`orcaCli.ts`、`server/index.ts`、`GuideRequestPanel.tsx`、`RightDrawer.tsx`）

- **探测与服务端行为**：`GET /api/review`、`GET /api/health` 与 `GET /api/orca/targets?ws=` 均携带 `orcaAvailable: boolean`。当 `orcaAvailable === false` 时：
  - `GET /api/workspaces` 跳过 `orca worktree list`，仅返回 `recent-workspaces.json`（0 报错）；
  - `GET /api/orca/targets?ws=` 正常返回 HTTP `200`：`{ orcaAvailable: false, sessions: [], bots: [] }`；
  - `POST /api/deliver` 与 `POST /api/guide/request` 保持严格同源守卫，并在 Orca 不可用时返回 HTTP `503`；
  - `guidediff open [path]` 优先在 Orca Tab 打开，否则尝试系统默认浏览器（macOS `open` / Linux `xdg-open`）并始终打印 URL。
- **前端双态 UI**：
  - **`orcaAvailable === false`**：`Guide` 空态/过期面板隐藏会话列表与红字报错，展示「一键复制导读生成提示词」与可复制 CLI 命令；右侧抽屉切为「发送给 Agent」，直接展示批注预览与默认开启的 `[guidediff-pair]` 同轮同步指令开关，底部主按钮为「复制批注（粘贴给 Agent）」（批注清单快捷「复制备注」保持纯净）。
  - **`orcaAvailable === true`**：完整启用 Orca 会话/Bot 发现、三级目标预选与一键投递。

### 3.2 导读会话归属持久化（`cli.ts`、`guide.ts`、`stateStore.ts`、`types.ts`）

- **数据结构**：`guides/<hash>.<scope>.json` 顶层及 `StoredReviewGuide`、`ReconciledReviewGuide` 携带 `ownerSessionId: string | null`，缺省或非法值自动归一为 `null`。
- **采集顺序**：`guide put` 支持互斥参数 `--session <id>` 与 `--no-session`：
  1. `--no-session` → 落盘 `null`；
  2. `--session <id>` → 白名单校验并规范化后落盘；
  3. 缺省依次读 `process.env.GUIDEDIFF_SESSION_ID || process.env.ORCA_AGENT_SESSION_ID`。
- **白名单格式校验**：所有非空会话 ID 均经 `/^(?:orca_session_id:)?([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/` 校验，含控制字符或非法格式直接 Fail-Fast 报错退出。

### 3.3 Orca 三级目标预选与跨工作区隔离（`targetResolution.ts`、`RightDrawer.tsx`、`GuideRequestPanel.tsx`）

共享纯函数 `resolveDefaultTarget(targets, ownerSessionId)` 统一驱动批注投递抽屉与导读生成/更新面板：

| 优先级 | 触发条件 | 默认选中与 UI 行为 |
| --- | --- | --- |
| **P1（Paired 锁定）** | `ownerSessionId` 按 `stripSessionPrefix()` 命中在线会话 | 自动选中 `session:<id>` 并置顶首位（标「已配对会话」）；原会话离线时提示并降级 P2 |
| **P2（目录唯一预选）** | P1 未命中，且 `matchesWorkspace === true` 活跃会话**恰好 1 个** | 自动预选该会话（标「当前工作区会话」），保持裸看态免手选 |
| **P3（显式手选防串台）** | P1 未命中，且目录匹配命中 **0 个** 或 **>= 2 个** | 置空 `selectedKey = ''` 并禁用发送，禁止回退 `bots[0]`、禁止盲选首条、禁止选中 `paused` Bot |

- **路径边界匹配与工作区隔离**：`worktreeIdMatchesWorkspacePath()` 采用路径边界精确相等，避免前缀目录误命中；`RightDrawer` 监听 `wsPath` 变化无条件重置目标缓存防串台。

### 3.4 投递安全护栏、多轮返工同步与仓内技能（`skills/guidediff-pair/SKILL.md`）

- **严格同源与服务端反查**：`POST /api/deliver` 与 `POST /api/guide/request` 均执行 `validateStrictSameOriginHeaders(req.headers, actualPort)` + `Content-Type: application/json`，并实时反查权威目标（`404` / `409` / `503`）。
- **按状态附带导读同步指令**：存在 `Guide` 时，投递正文与可选 Agent 导出预览尾部附加一行经 `posixSingleQuote()` 转义的同步指令：
  ```text
  [guidediff-pair] 改完上述批注后，请同轮执行 `guidediff guide brief --workspace '<root>' --scope <scope>` 与 `guidediff guide put --workspace '<root>' --scope <scope> --file <tmp-guide.json>` 同步导读，再提示按 R 刷新。
  ```
- **多轮闭环流转（`/workspace/tasks/feat-cross-repo`）**：
  1. 第 1 轮：Agent（或 `dev-bot` / `review-bot`）执行 `guide brief + guide put` → 审阅者勾 `ui-core` 为 `Viewed`，在 `web-app` 留批注并回传（含 `[guidediff-pair]` 同步指令）。
  2. 第 2 轮：Agent 修复 `web-app` 并同轮重跑 `guide brief + guide put` → 审阅者按 `R` 刷新：未改的 `ui-core` 保持 `Viewed` 折叠，已改的 `web-app` 按指纹失效回退，已发批注保留「已发送」，新导读无过期黄条。
- **仓内按需技能**：`skills/guidediff-pair/SKILL.md` 随仓开源，可直接接入 Claude Code、Codex、Cursor、Antigravity 等任意支持 Skill 的 Coding Agent。

## 4. 演进路线图与验收基线

- **`v0.1–v0.3`**：单/多仓只读 Diff、`Viewed` 指纹追踪、批注去重投递、聚焦标签与键盘流、CLI 单源 `Guide` 强校验与漂移对账。
- **`v0.4.0`**：更名为 `guidediff`、单仓双态（通用 Coding Agent + 内置 Orca 自动探测增强）、`ownerSessionId` 归属与三级预选、严格同源与服务端反查、`[guidediff-pair]` 同轮同步与内置技能。
- **`v0.5.0`**：VS Code Modern 深浅双主题（`dark-plus` / `light-plus`）、中英双语 Web 国际化（`i18next` + `react-i18next`，自动语言识别与顶栏切换）、按章聚焦 / 全量流双阅读模式、双栏分侧行级批注与意图标签（`[必改]` / `[建议]` / `[疑问]` 兼容英文别名）、单栏选区锁定与右键批注菜单、底部状态栏与批注跳转定位高亮。
- **`v0.6.0`（当前）**：全局差异预算与视区挂载，已发评论待复核与历史归档，工作区差异和全文搜索，聚焦 Tab 内查找。
- **验收门禁**：`pnpm check && pnpm build` 全绿 + 双模式（有 Orca / 无 Orca）无头浏览器实测 0 console/page 错误 + 全仓隐私扫描 0 命中。
