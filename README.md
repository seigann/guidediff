# GuideDiff

**Local, read-only multi-repo diff and guided pair-review desk for coding agents — with built-in Orca auto-detection.**

Reviewing large or cross-repository AI-generated changes in a flat file tree is slow and noisy. **GuideDiff** pairs a fast local `@pierre/diffs` split/unified diff viewer with a **single-source chaptered Guide** written directly by the coding agent that already holds your task context, turning review and rework into a tight, zero-hallucination pair-review loop.

---

## Core Features

- **Multi-Repo & Single-Repo Read-Only Diff Engine**: Supports single Git repos/worktrees, multi-repo directories (auto-scanning child `.git` repos), and Orca task folders (`.orca-task-folder.json`). Aggregated `branch` (merge-base committed + uncommitted + untracked) and `uncommitted` scopes with fingerprint-tracked `Viewed` status.
- **Agent-Authored Chaptered Guides (`guide brief` / `guide put`)**: Instead of spinning up a cold-start background LLM, your own coding agent (Claude Code, Codex, Cursor, Antigravity, etc.) reads the authoritative file list and `snapshotDigest`, organizes changes into 1–8 conceptual chapters, and submits via CLI with strict **100% set-partition & digest validation**. Live drift reconciliation flags modified, added, or removed files automatically.
- **Inline, File-Level & Global Review Notes**: Click `+` or drag across line numbers in split or unified view to leave structured comments with code context snippets, deduplicated across rounds via `sentSnapshot`.
- **Works Everywhere + Built-In Orca Progressive Enhancement**:
  - **Universal Coding Agent Mode (no Orca required)**: Auto-detects when Orca is not installed; zero errors. One-click copy for Guide generation prompts and formatted review notes (with an optional `[guidediff-pair]` sync footer toggle) to paste straight into Claude Code, Codex, Cursor, or any agent chat.
  - **Orca Native Mode (auto-detected)**: When local Orca CLI is present, automatically discovers worktrees, active sessions, and bots — enabling 3-tier smart target pre-selection (P1 paired session lock, P2 unique workspace session, P3 explicit selection guard) and one-click delivery directly into your session or bot.
- **Desktop Keyboard Flow**: `Mod+P` quick-open, `j`/`k` files, `n`/`N` hunks, `v` viewed, `x`/`z` collapse/undo, `c` file comment, `r` refresh, `Mod+B` sidebar, `Mod+.` drawer, `Mod+Shift+Y` copy pure notes.

---

## 30-Second Quick Start

Requires **Node.js >= 22**.

```bash
git clone https://github.com/seigann/guidediff.git
cd guidediff
npm install
npm run build

# Optional: link `guidediff` onto your PATH
npm link

# Open any Git repository or multi-repo workspace
guidediff open /path/to/your/workspace
# (or without npm link: ./bin/guidediff.mjs open /path/to/your/workspace)
```

Or run the server directly:

```bash
guidediff serve --port 19430 --ws /path/to/your/workspace
# Open http://127.0.0.1:19430/?ws=/path/to/your/workspace
```

---

## Pair-Reviewing with Any Coding Agent (`skills/guidediff-pair`)

This repository ships with a ready-to-use agent skill at [`skills/guidediff-pair/SKILL.md`](./skills/guidediff-pair/SKILL.md).

Install or symlink `skills/guidediff-pair/` into your coding agent's skills directory (e.g. Claude Code, Codex, Cursor, or Antigravity), then trigger pair-review on demand with phrases like:

- 「我们一起结对 review」 / 「继续结对 review」 / 「开 review pair」 / 「挂上 guidediff 导读」

Or click **一键复制导读生成提示词** inside GuideDiff's empty **Guide** tab and paste it directly to your agent.

### CLI Guide Workflow

```bash
# 1. Inspect authoritative file IDs, snapshotDigest, and required JSON schema
guidediff guide brief --workspace /path/to/workspace --scope branch

# 2. Validate (100% file coverage + snapshotDigest) and save the chaptered guide
guidediff guide put --workspace /path/to/workspace --scope branch --file /tmp/guide.json

# 3. Clear the guide when review is done (preserves Viewed state & comments)
guidediff guide clear --workspace /path/to/workspace --scope branch
```

### Environment Variables

| Variable | Purpose |
| --- | --- |
| `GUIDEDIFF_STATE_DIR` | Override state directory (default: `~/.local/state/guidediff`) |
| `GUIDEDIFF_CLI_BIN` | Override CLI command printed in prompts and sync footers (default: `~/.local/bin/guidediff` if present, else `guidediff`) |
| `GUIDEDIFF_SESSION_ID` | Default owner session ID recorded by `guide put` (falls back to `ORCA_AGENT_SESSION_ID`) |
| `GUIDEDIFF_DISABLE_ORCA` | Set to `1` to force pure universal mode even when Orca is installed |
| `ORCA_CLI_COMMAND` | Explicit path to the Orca CLI binary (never falls back to bare `orca` on Linux) |

---

## Security & Read-Only Guardrails

- **Zero target-repo writes**: GuideDiff never edits files, stages changes, or mutates Git refs/index in reviewed repositories. Every Git read command runs with `--no-optional-locks` (`GIT_OPTIONAL_LOCKS=0`). Review state lives separately under `~/.local/state/guidediff/`.
- **Loopback-only binding**: Always binds to `127.0.0.1` (default port `19430`, never `0.0.0.0`).
- **Host & Origin CSRF protection**: Rejects non-loopback `Host` headers on all `/api/*` routes, blocks cross-site mutations, and enforces exact same-origin (`http://<host>:<port>`) + `application/json` checks on active delivery endpoints (`/api/deliver`, `/api/guide/request`).

---

## Development & Verification

```bash
npm run typecheck
npm test
npm run build
```

See [`docs/design.md`](./docs/design.md) for architecture details and invariants.

## License

[MIT](./LICENSE)
