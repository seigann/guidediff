# GuideDiff

[English](./README.md) | 简体中文

**面向 AI 结对审码的本地只读分章导读 Diff 工作台。**

GuideDiff 将基于 `@pierre/diffs` 与 Shiki 的本地双栏/单栏 Diff 视图，与由当前 Coding Agent 直接编写的**分章导读（Guide）**结合在一起。在本地 `127.0.0.1` 打开任意单仓 worktree 或多仓目录，按概念与因果顺序阅读改动、留下双栏分侧行级批注，并将结构化批注回传给 Agent；全程对目标仓库只读。

![GuideDiff Dark Modern 分章导读视图](./docs/assets/guide-dark-zh.png)

---

## 核心特性

- **分章导读阅读**：将大型或跨仓改动组织为 1–8 个概念章节，附带总览摘要、文件级说明与受限安全 Markdown 渲染（支持 `**加粗**`、`` `行内代码` ``、列表、代码块及 `> [!IMPORTANT]` / `> [!WARNING]` 提示块），支持**按章聚焦**与**全量流**两种阅读模式。
- **双栏分侧批注与审阅抽屉**：在双栏或单栏 Diff 中点击行号旁 `+`、拖拽多行或右键代码行（双栏下支持单栏文本选区锁定），在旧代码（左栏）或新代码（右栏）独立挂载批注卡片。支持 `[必改]` / `[建议]` / `[疑问]` 意图标签、批注抽屉一键定位并高亮目标行，并通过 `sentSnapshot` 避免多轮返工重复投递。
- **VS Code Modern 深浅双主题与中英双语界面（`en` / `zh-CN`）**：内置 Dark Modern（`dark-plus`）与 Light Modern（`light-plus`）双主题，语法高亮在 Web Worker 异步执行；支持英文与简体中文完整界面本地化，自动跟随浏览器语言，支持 `?lang=` 参数与顶栏一键切换。
- **单仓与多仓只读 Diff 引擎**：自动识别单 Git 仓库/worktree、包含多个子 `.git` 仓库的父目录以及 Orca 任务目录（`.orca-task-folder.json`）。支持 `branch`（相对基线分支的已提交 + 未提交 + 未跟踪）与 `uncommitted` 两种范围，按文件内容指纹追踪 `Viewed` 已阅状态。
- **通用 Coding Agent 开箱即用 + 内置 Orca 自动探测增强**：无需安装 Orca，即可配合 Claude Code、Codex、Cursor、Antigravity 等任意 Agent 使用，一键复制导读生成提示词与格式化批注。检测到本地 Orca CLI 时，自动启用工作区/会话发现、三级目标预选与一键直连投递。

### 双栏分侧批注与批注抽屉

![GuideDiff 双栏分侧批注与批注抽屉](./docs/assets/comments-dark-zh.png)

### Light Modern 浅色主题

![GuideDiff Light Modern 浅色主题](./docs/assets/guide-light-zh.png)

---

## 快速开始

需要 **Node.js >= 22** 与 **pnpm 9**（如未安装 `pnpm`，可先执行 `corepack enable`）。

```bash
git clone https://github.com/seigann/guidediff.git
cd guidediff
pnpm install
pnpm build

# 可选：将 `guidediff` 链接到全局（需确保 pnpm 全局 bin 目录已在 PATH 中）
pnpm link --global
```

> 若未执行 `pnpm link --global`（或未将 pnpm 全局 bin 目录加入 `PATH`），可直接在仓库根目录运行 `./bin/guidediff.mjs`。

打开任意 Git 仓库或多仓工作区：

```bash
guidediff open /path/to/your/workspace
# 未执行全局链接时可直接运行：
./bin/guidediff.mjs open /path/to/your/workspace
```

或手动启动本地服务：

```bash
guidediff serve --port 19430 --ws /path/to/your/workspace
# 浏览器打开 http://127.0.0.1:19430/?ws=/path/to/your/workspace
```

---

## AI 结对审码工作流

GuideDiff 不在后台另起冷启动 LLM，而是由当前掌握任务上下文的 Coding Agent 通过本地 CLI 写入导读，并在返工修复后同轮更新。

```bash
# 1. 获取当前工作区的权威文件 ID、snapshotDigest 与必需 JSON Schema
guidediff guide brief --workspace /path/to/workspace --scope branch

# 2. 强校验（snapshotDigest + 100% 文件集合划分）并写入分章导读
guidediff guide put --workspace /path/to/workspace --scope branch --file /tmp/guide.json

# 3. 在浏览器按章审阅，留下行级/文件级/全局批注并复制或投递回传给 Agent
#    （Agent 修复并同轮重跑 `guide put` 后，在浏览器按 `r` 刷新复审）

# 4. 评审完成后清理导读（保留 Viewed 已阅状态与批注记录）
guidediff guide clear --workspace /path/to/workspace --scope branch
```

### 实时漂移对账

每次 `GET /api/review` 都会将已存储导读与实时 Git Diff 对账，自动标记 `fresh`、`modified`、`removed` 与新增的 `addedFiles`，代码变更后立即提示过期状态。

### 仓内 Agent 技能

仓库内置可直接使用的技能 [`skills/guidediff-pair/SKILL.md`](./skills/guidediff-pair/SKILL.md)。将 `skills/guidediff-pair/` 软链或复制到你的 Coding Agent 技能目录，或在 GuideDiff 空导读页点击复制提示词粘贴给 Agent 即可开启结对审码。

当前存在有效导读时，导出或投递给 Agent 的批注支持附带 `[guidediff-pair]` 同步指令，提示 Agent 改完代码后同轮执行 `guide brief` 与 `guide put` 更新导读。

---

## 键盘快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Mod+P` | 快速打开文件 |
| `Mod+B` | 展开 / 收起左侧栏 |
| `Mod+.` | 展开 / 收起右侧批注抽屉 |
| `Mod+Shift+Y` | 复制全部待发送批注 |
| `j` / `k`（或 `]` / `[`） | 下一个 / 上一个文件 |
| `n` / `N` | 下一个 / 上一个变更块（Hunk） |
| `v` | 切换当前文件 `Viewed` 已阅状态 |
| `x` / `z` | 折叠当前文件卡片 / 撤销折叠 |
| `c` | 为当前文件添加文件级批注 |
| `r` | 刷新当前工作区 Diff 与导读 |

---

## 环境变量

| 变量名 | 说明 |
| --- | --- |
| `PORT` | 覆盖默认服务端口（默认 `19430`） |
| `GUIDEDIFF_STATE_DIR` | 覆盖审阅状态与导读存储目录（默认 `~/.local/state/guidediff`） |
| `GUIDEDIFF_CLI_BIN` | 覆盖提示词与同步指令中输出的 CLI 路径（默认优先 `~/.local/bin/guidediff`，否则 `guidediff`） |
| `GUIDEDIFF_SESSION_ID` | `guide put` 默认记录的归属会话 ID（缺省回退 `ORCA_AGENT_SESSION_ID`；传 `--no-session` 可显式留空） |
| `GUIDEDIFF_DISABLE_ORCA` | 设为 `1` 时强制启用纯通用模式，即使本机安装了 Orca CLI |
| `ORCA_CLI_COMMAND` | 显式指定 Orca CLI 可执行文件路径 |

---

## 安全与只读边界

- **对目标仓库零写入**：GuideDiff 不修改目标仓库文件、不暂存改动、不改动 Git refs 或索引；所有 Git 读取命令均附带 `--no-optional-locks`（`GIT_OPTIONAL_LOCKS=0`），审阅状态独立保存在 `~/.local/state/guidediff/`。
- **仅监听本地回环**：服务固定绑定 `127.0.0.1`（默认端口 `19430`），绝不监听 `0.0.0.0`。
- **Host 与 Origin CSRF 防护**：所有 `/api/*` 路由拒绝非回环 `Host` 请求头，拦截跨站写操作；`/api/deliver` 与 `/api/guide/request` 强制校验严格同源（`http://<host>:<port>`）与 `application/json`。

---

## 开发与验证

```bash
pnpm dev:server   # 使用 tsx 监听启动服务端
pnpm dev:web      # 启动 Vite 前端开发服务
pnpm lint         # 运行 Biome 检查
pnpm typecheck    # 服务端与前端 TypeScript 类型检查
pnpm test         # 运行 Vitest 单元测试
pnpm check        # 一键运行 lint + typecheck + test
pnpm build        # 构建服务端与前端产物
```

架构设计与核心不变量见 [`docs/design.md`](./docs/design.md)。

## 许可证

[MIT](./LICENSE)
