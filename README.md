# shiori

An installable phone-first web app (PWA) for capturing thoughts, ideas, bugs, and TODO improvements on the go, saving them for later, and queuing ready items to be pulled and worked on by AI coding agents on your Mac.

Runs as a zero-dependency static app at `https://syoon291.github.io/shiori/`. This repo holds code only — personal tasks and sync tokens never enter this repository.

## What it does

- **Inbox:** Instant quick capture with optional Web Speech voice dictation, expandable notes, kind pills (`Idea` / `Task` / `Bug`), project bucket, priority (`Now` / `Next` / `Later`), and one-tap **Save** or **Queue for Agent**. Swipe left on any row to delete with an Undo bar.
- **Queue:** Ready-for-agent and in-progress items sorted by priority (`now` → `next` → `later`) then newest, with **Brief** on each active item (preview and copy one private task) or **Copy queue brief** for the filtered list, `agentNote` status readouts written back by Mac agents, and quick Done / To Inbox actions.
- **News:** The daily AI news digest from ai-radar on the Mac, read from the private `shiori-data` repo (`radar/`) with the sync token: "Try this in our stack" first, then by category, each with its source, score and one-line why. A day picker, Refresh, offline copy, and **Save to Inbox** to turn an item into an idea.
- **Saved:** Live search and filter chips across Project, Kind, and Status to browse saved thoughts, ideas, and completed work.
- **Sync & Settings:**
  - Private GitHub sync to `syoon291/shiori-data` (`app/tasks.json`) using a fine-grained PAT stored in a device-only IndexedDB database (never exported in backups).
  - Record-by-record merge with tombstones so edits and deletes from phone and Mac agents reconcile cleanly.
  - JSON backup export and merge-safe import.
  - Custom project management and WCAG high-contrast display mode (`Match phone` / `On` / `Off`).
- **Mac Agent Bridge (`scripts/shiori-bridge.mjs`):** Zero-dependency Node 20+ CLI using the local authenticated `gh` CLI:
  - `node scripts/shiori-bridge.mjs pull [--out ~/.shiori]` — writes `~/.shiori/tasks.json` and an agent-ready `~/.shiori/INBOX.md`.
  - `node scripts/shiori-bridge.mjs list [--status queued]` — prints tasks cleanly for agents.
  - `node scripts/shiori-bridge.mjs brief <id>` — prints one private, active queue item as a build brief without changing its status. Use the full ID.
  - `node scripts/shiori-bridge.mjs update <id> --status <in_progress|done|inbox> [--note "..."]` — updates status and `agentNote` back to `syoon291/shiori-data` with SHA conflict retry.

## Local checks & tests

```bash
npm run check
npm test
```

## Architecture

See [docs/architecture.md](docs/architecture.md).
