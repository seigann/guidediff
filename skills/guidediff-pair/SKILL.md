---
name: guidediff-pair
description: 结对审码：生成并同步 guidediff 分章导读。当用户说「我们一起结对 review」「继续结对 review」「开 review pair」「挂上 guidediff 导读」，或要求以分章导读交付跨仓改动审阅时触发；让 AI 独自审查挑错或日常小改不触发。
---

# guidediff 结对审码（Pair）

用当前会话对改动的完整理解，通过本地 CLI 单源写入并同步分章导读（`Guide`）。命令默认用 `guidediff`（若 `~/.local/bin` 不在 `PATH`，改用 `~/.local/bin/guidediff`）。

## 1. 判定规范工作区根与范围

- 多仓目录取含 `.orca-task-folder.json` 或直接子仓库的根目录；单仓取含 `.git` 的仓库/worktree 根，不传子目录。
- 默认 `scope=branch`（对比基线全量）；仅审未提交改动时用 `scope=uncommitted`。

## 2. 首轮生成导读

1. 执行 `guidediff guide brief --workspace '<root>' --scope <scope>`，读取权威 `file.id`、`snapshotDigest` 与 JSON Schema。
2. 按概念与因果顺序编排 1–8 章写入临时文件（核心契约/入口在前，跨仓集成与测试居中，低信噪比/锁文件归入 `unplacedFiles`），确保 100% 覆盖且无重复或虚构 ID。
3. 执行 `guidediff guide put --workspace '<root>' --scope <scope> --file <tmp.json>`（自动读取 `GUIDEDIFF_SESSION_ID` 或 `ORCA_AGENT_SESSION_ID` 绑定会话；`--no-session` 可显式解除绑定）。
4. 向用户输出直达链接：`http://127.0.0.1:19430/?ws=<urlEncodedRoot>&scope=<scope>&view=guide`。

## 3. 返工同轮同步与收尾

- **返工同步**：收到带 `[guidediff-pair]` 的批注或在已配对工作区改完代码后、回复用户前，同轮重跑 `guide brief` + `guide put` 更新导读并提示按 `R` 刷新复审。
- **审毕清理**：评审结束后执行 `guidediff guide clear --workspace '<root>' --scope <scope>`，仅清理导读，保留 `Viewed` 与批注记录。
- **只读红线**：绝不因生成导读修改目标业务仓库文件或 Git 状态；临时 JSON 放 `/tmp/` 并在入库后清理。
