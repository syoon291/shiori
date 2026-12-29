---
owns:
  - index.html
  - "*.js"
  - manifest.webmanifest
  - "scripts/*.mjs"
  - "tests/*.mjs"
status: current
---

# Architecture

`shiori` is a zero-dependency Progressive Web App (plain HTML, CSS, and ES modules) paired with a local Node 20+ CLI bridge for Mac coding agents.

See the [phone design specification](DESIGN.md) and [release entries](worklog/) for presentation rules and shipped changes.

## Module Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell, strict CSP, PWA meta tags, sticky dated header, `#view`, `#announcer`, `#undo-bar`, 5-tab bar with visible Inbox and Queue counts included in each button’s accessible name, `<dialog id="panel-dialog">`. |
| `styles.css` | Phone-first layout (390 px primary, safe down to 320 px) and 4 WCAG-checked theme token blocks (light, dark, light high contrast, dark high contrast). |
| `app.js` | Hash-routed 5-tab controller (`inbox`, `queue`, `news`, `saved`, `sync`), event delegation, swipe delete wiring, auto-sync trigger, service worker registration. |
| `tasks.js` | Pure task/project creation, normalization, sorting, filtering, and Markdown agent brief formatting. |
| `db.js` | IndexedDB wrapper (`shiori` DB for `tasks`, `projects`, `meta`, `deleted` tombstones; separate `shiori-device` DB for device-only sync tokens and state). |
| `merge.js` | Pure record-by-record merge (`mergeStores`, `diffStores`, `withTombstones`, `editedMs`) keeping newer edits and propagating deletions via tombstones. |
| `backup.js` | Pure JSON backup serialization (`buildBackup`) and strict schema/keyPath validation (`parseBackup`). |
| `sync.js` | Pure GitHub Contents API client scoped strictly to `syoon291/shiori-data`: reads and writes `app/tasks.json` with SHA conflict retry and token hygiene, and reads (GET only) the AI news feed at `radar/latest.json`, `radar/<YYYY-MM-DD>.json` and the `radar/` listing. |
| `ui.js` | HTML escaping, scroll-preserving textarea `autoGrow`, `#announcer` screen-reader helper, focus-preserving bottom sheet controller (ignoring touches inside inputs/textareas), single-flight tap guard, and Undo toast bar (`offerUndo`). |
| `contrast.js` | Per-device high-contrast preference (`Match phone` / `On` / `Off`) backed by `localStorage` and `prefers-contrast: more`. |
| `task-sheet.js` | Shared task row renderer, bottom-sheet editor, delete-with-undo helper, and touch swipe-left-to-delete gesture handler. |
| `inbox-view.js` | Inbox tab: quick capture form (with Web Speech dictation where supported) + destination-specific lists (Inbox or Reminders). Newest / Priority changes only the session’s list order; snoozed items stay separate. |
| `queue-view.js` | Queue tab: Active / Finished lists and project filters. Active shows the number of unsnoozed items to copy after filtering, with unlinked sync setup below the tasks. A linked device keeps sync controls and errors above the list. Per-item Brief opens a preview without copying the rest of the queue, and both queue and per-item brief actions single-flight and select recoverable text when clipboard access is refused. |
| `saved-view.js` | Saved tab: live search and a collapsible filter group across all items. Closing filters retains the selection and shows a count. Clearing the filter group keeps the search text. |
| `news.js` | Pure AI news feed logic: `parseFeed` (validates version 1, keeps only http(s) links, clamps scores), `groupFeed` ("Try this in our stack" first, then ai-radar's category order, best score first), and `saveNewsItem` (an Inbox idea through `createTask`). |
| `news-view.js` | News tab: day picker, Refresh, the grouped digest with Save to Inbox per item; caches each fetched day in the device-only DB so it shows offline; hint to Sync & Settings without a token. |
| `sync-view.js` | Sync & Settings tab: GitHub Sync setup/actions, JSON backup export/import, project CRUD, and high contrast toggle. |
| `sw.js` | Precaches the app shell in `shiori-v12` (bump `VERSION` when it changes). Handles only in-scope GETs, trying the network first and falling back to the current shell cache. Activation removes only older `shiori-v<number>` caches. |

## Capture destinations

Inbox opens on **For agent**: Save keeps an item in Inbox; Queue for Agent sends it to the queue. **For me** creates a checklist item with Add reminder, not a scheduled alert. Done moves it to Checked off; Undo returns it to Reminders. Tap an item and change **List / status** to move it between lists. The Inbox badge counts unsnoozed items from both lists.

Personal items use the existing `tasks` store with status `reminder` or `checked`. Both sync and appear in JSON backups. The bridge omits them from `list` and `INBOX.md` and rejects `brief` and `update` for them. **For me is not a privacy boundary:** `pull` still writes the full backup to `tasks.json`.

## AI News feed

ai-radar (a separate private project on the Mac) publishes each morning's AI news digest to the private `shiori-data` repo as `radar/<YYYY-MM-DD>.json` plus `radar/latest.json` (last 14 days kept). Shape: `{version: 1, date, generated, scored, note, items: [{title, url, source, also, discussion, category, score, why, try_it, published}]}`. The News tab reads it with the same device token as sync (read only; shiori never writes `radar/`), refreshes on open at most every 5 minutes or on Refresh, and keeps each fetched day under `newsFeed:<day>` (plus the day list under `newsDays`) in the device-only `shiori-device` DB: never in backups or `app/tasks.json`. Save to Inbox creates a normal `idea` task in General with the why, link, discussion and source in its notes, so it syncs like any other; an item whose link is already a line in some task's notes shows as saved. No digest content ever lives in this public repo.

## Local Mac Agent Bridge

| File | Responsibility |
| --- | --- |
| `scripts/bridge-lib.mjs` | Pure CLI arg parsing, payload validation, `INBOX.md` Markdown digest formatting, CLI list formatting, task creation (`applyTaskAdd`), and task status/`agentNote` updates. |
| `scripts/shiori-bridge.mjs` | Zero-dependency Node CLI using the GitHub CLI to access the private task file for `pull`, `list`, `brief`, `add`, and `update`. Retries SHA conflicts up to three times. |

## Verification & Deployment

- `scripts/check.mjs` + `scripts/contrast.mjs` verify JS syntax, manifest/icons, `sw.js` precache completeness, strict CSP, `pages.yml` staging completeness, and WCAG contrast floors.
- `tests/*.test.mjs` run via `node --test` with zero external packages (including `tests/mobile-regression.test.mjs` covering multiline capture/edit, clipboard denial recovery, personal reminder isolation, repeated-tap single-flight handoffs, and IndexedDB reload persistence).
- `.github/workflows/ci.yml` verifies pull requests; `.github/workflows/pages.yml` stages only the app shell into `_site/` and deploys `main` to GitHub Pages.

## One-item handoff

Under For agent, dictate in Inbox (or use the keyboard), correct the text and choose Queue for Agent. A new dictation appends to the current draft; typing ends recognition. Queue → Brief shows the project and original title before copying a prompt. Clipboard refusal selects the text for manual copy. This is local formatting, not an AI request.

After sync, the Mac equivalent is `node scripts/shiori-bridge.mjs brief <id>`. It reads the existing private backup via the same GitHub client as list and applies the sync merge rules for duplicate records and deletions before selecting the exact ID. Both paths use `buildBrief` in tasks.js, exclude snoozed and non-active items, and never mark work done. Phone and Mac can differ while unsynced or across local date boundaries. Treat stdout and clipboard contents as private.
