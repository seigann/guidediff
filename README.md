# GuideDiff

English | [简体中文](./README.zh-CN.md)

**A local, read-only chaptered diff workbench for AI pair-review.**

GuideDiff pairs a fast split/unified diff viewer (`@pierre/diffs` + Shiki) with a conceptual **Chaptered Guide** written directly by the coding agent that already holds your task context. Open any single-repo worktree or multi-repo directory on `127.0.0.1` to read changes in causal order, leave side-scoped line comments, and send structured notes back to your agent without modifying target repositories.

![GuideDiff Dark Modern Chaptered Guide](./docs/assets/guide-dark.png)

---

## Highlights

- **Chaptered Guided Reading**: Organize large or cross-repository changes into 1–8 conceptual chapters with per-file summaries, safe restricted Markdown (`**bold**`, `` `code` ``, lists, fenced code, `> [!IMPORTANT]` / `> [!WARNING]` callouts), and chapter-focused or full-stream reading modes.
- **Side-Scoped Comments & Structured Notes**: Click `+` in the gutter, drag across line numbers, or right-click code lines (with single-column text selection lock in split view) to comment on either the old or new side. Tag comments (`Must fix`, `Suggestion`, `Question`), jump from the review drawer straight to the anchored line, and avoid duplicate rework across rounds via `sentSnapshot`.
- **Dark Modern, Light Modern & Bilingual UI (`en` / `zh-CN`)**: VS Code Modern palettes with `dark-plus` / `light-plus` syntax highlighting offloaded to a Web Worker, word-level diff emphasis, and full English & Simplified Chinese UI localization with browser auto-detection, `?lang=` override, and an instant topbar language switcher.
- **Single-Repo & Multi-Repo Diff Engine**: Works with single Git repositories/worktrees, parent directories containing multiple child `.git` repos, and Orca task folders (`.orca-task-folder.json`). Supports `branch` (merge-base committed + uncommitted + untracked) and `uncommitted` scopes with fingerprint-tracked `Viewed` state.
- **Works with Any Coding Agent (+ Built-In Orca Auto-Detection)**: Runs standalone with Claude Code, Codex, Cursor, Antigravity, or any agent via one-click prompt and Markdown note copy. When local Orca CLI is present, automatically enables worktree/session discovery, 3-tier target pre-selection, and direct note delivery.

### Side-Scoped Inline Comments & Review Drawer

![GuideDiff Side-Scoped Comments and Review Drawer](./docs/assets/comments-dark.png)

### Light Modern Theme

![GuideDiff Light Modern Theme](./docs/assets/guide-light.png)

---

## Quick Start

Requires **Node.js >= 22** and **pnpm 9** (run `corepack enable` if `pnpm` is not already installed).

```bash
git clone https://github.com/seigann/guidediff.git
cd guidediff
pnpm install
pnpm build

# Optional: expose `guidediff` on your PATH (requires pnpm's global bin dir on PATH)
pnpm link --global
```

> If you skip `pnpm link --global` (or don't have pnpm's global bin directory on `PATH`), run `./bin/guidediff.mjs` directly from the repository root.

Open any Git repository or multi-repo directory:

```bash
guidediff open /path/to/your/workspace
# Without linking globally:
./bin/guidediff.mjs open /path/to/your/workspace
```

Or start the local server explicitly:

```bash
guidediff serve --port 19430 --ws /path/to/your/workspace
# Visit http://127.0.0.1:19430/?ws=/path/to/your/workspace
```

---

## AI Pair-Review Workflow

GuideDiff does not spawn a background LLM. Instead, the coding agent working in your session authors the guide via CLI using verified repository metadata, and updates it in the same turn when addressing review notes.

```bash
# 1. Inspect authoritative file IDs, snapshotDigest, and required JSON schema
guidediff guide brief --workspace /path/to/workspace --scope branch

# 2. Validate (snapshotDigest + 100% file set partition) and save the guide
guidediff guide put --workspace /path/to/workspace --scope branch --file /tmp/guide.json

# 3. Review in browser, leave line/file/global notes, copy or deliver back to the agent
#    (Press `r` in the browser to refresh after the agent applies fixes and re-runs `guide put`)

# 4. Clear the guide when finished (preserves Viewed state and comments)
guidediff guide clear --workspace /path/to/workspace --scope branch
```

### Live Drift Reconciliation

Every `GET /api/review` compares the stored guide against the live Git diff and marks files as `fresh`, `modified`, `removed`, or newly `addedFiles`, so stale chapters are surfaced immediately after new edits.

### Built-In Agent Skill

A ready-to-use skill is included at [`skills/guidediff-pair/SKILL.md`](./skills/guidediff-pair/SKILL.md). Symlink or copy `skills/guidediff-pair/` into your coding agent's skills directory, or click the prompt copy button inside GuideDiff's empty **Guide** view and paste it into your agent chat.

When a guide is active, exported or delivered review notes can append a `[guidediff-pair]` footer instructing the agent to re-run `guide brief` and `guide put` after applying fixes.

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Mod+P` | Quick-open file |
| `Mod+B` | Toggle left sidebar |
| `Mod+.` | Toggle right review notes drawer |
| `Mod+Shift+Y` | Copy unsent review notes |
| `j` / `k` (or `]` / `[`) | Next / previous file |
| `n` / `N` | Next / previous diff hunk |
| `v` | Toggle `Viewed` on active file |
| `x` / `z` | Collapse active file card / undo collapse |
| `c` | Add file-level comment on active file |
| `r` | Refresh workspace diff and guide |

---

## Configuration

| Environment Variable | Description |
| --- | --- |
| `PORT` | Override default server port (`19430`) |
| `GUIDEDIFF_STATE_DIR` | Override review & guide state directory (default: `~/.local/state/guidediff`) |
| `GUIDEDIFF_CLI_BIN` | Override CLI command shown in prompts and sync footers (default: `~/.local/bin/guidediff` if present, else `guidediff`) |
| `GUIDEDIFF_SESSION_ID` | Default owner session ID recorded by `guide put` (falls back to `ORCA_AGENT_SESSION_ID`; pass `--no-session` to omit) |
| `GUIDEDIFF_DISABLE_ORCA` | Set to `1` to force standalone universal mode even when Orca CLI is installed |
| `ORCA_CLI_COMMAND` | Explicit path to the Orca CLI binary |

---

## Security & Read-Only Boundaries

- **Read-only on target repositories**: GuideDiff never edits files, stages hunks, or mutates Git refs/index in reviewed repositories. All Git reads run with `--no-optional-locks` (`GIT_OPTIONAL_LOCKS=0`), and review state is stored separately under `~/.local/state/guidediff/`.
- **Loopback-only binding**: Always listens on `127.0.0.1` (default port `19430`), never `0.0.0.0`.
- **Host & Origin CSRF protection**: Rejects non-loopback `Host` headers on `/api/*`, blocks cross-site mutations, and requires exact same-origin (`http://<host>:<port>`) plus `application/json` on `/api/deliver` and `/api/guide/request`.

---

## Development

```bash
pnpm dev:server   # Watch server with tsx
pnpm dev:web      # Vite dev server
pnpm lint         # Biome lint & format check
pnpm typecheck    # TypeScript check (server + web)
pnpm test         # Run Vitest suite
pnpm check        # Run lint + typecheck + test
pnpm build        # Build server and web bundles
```

Architecture notes and invariants are documented in [`docs/design.md`](./docs/design.md).

## License

[MIT](./LICENSE)
