# Architecture

`shiori` is a zero-dependency Progressive Web App (plain HTML, CSS, and ES modules) paired with a local Node 20+ CLI bridge for Mac coding agents.

## Module Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell, strict CSP, PWA meta tags, sticky header, `#view`, `#announcer`, `#undo-bar`, 5-tab bar, `<dialog id="panel-dialog">`. |
| `styles.css` | Phone-first layout (390 px primary, safe down to 320 px) and 4 WCAG-checked theme token blocks (light, dark, light high contrast, dark high contrast). |
| `app.js` | Hash-routed 5-tab controller (`inbox`, `queue`, `news`, `saved`, `sync`), event delegation, swipe delete wiring, auto-sync trigger, service worker registration. |
| `tasks.js` | Pure task/project creation, normalization, sorting, filtering, and Markdown agent brief formatting. |
| `db.js` | IndexedDB wrapper (`shiori` DB for `tasks`, `projects`, `meta`, `deleted` tombstones; separate `shiori-device` DB for device-only sync tokens and state). |
| `merge.js` | Pure record-by-record merge (`mergeStores`, `diffStores`, `withTombstones`, `editedMs`) keeping newer edits and propagating deletions via tombstones. |
| `backup.js` | Pure JSON backup serialization (`buildBackup`) and strict schema/keyPath validation (`parseBackup`). |
| `sync.js` | Pure GitHub Contents API client scoped strictly to `syoon291/shiori-data`: reads and writes `app/tasks.json` with SHA conflict retry and token hygiene, and reads (GET only) the AI news feed at `radar/latest.json`, `radar/<YYYY-MM-DD>.json` and the `radar/` listing. |
| `ui.js` | HTML escaping, `#announcer` screen-reader helper, focus-preserving bottom sheet controller, single-flight tap guard, and Undo toast bar (`offerUndo`). |
| `contrast.js` | Per-device high-contrast preference (`Match phone` / `On` / `Off`) backed by `localStorage` and `prefers-contrast: more`. |
| `task-sheet.js` | Shared task row renderer, bottom-sheet editor, delete-with-undo helper, and touch swipe-left-to-delete gesture handler. |
| `inbox-view.js` | Inbox tab: quick capture form (with Web Speech dictation where supported) + Inbox list with one-tap Queue. |
| `queue-view.js` | Queue tab: sync status bar, project filter chips, one-tap Copy Agent Brief, In Progress and Ready for Agent lists. |
| `saved-view.js` | Saved tab: live search + Status / Kind / Project filter chips across all items. |
| `news.js` | Pure AI news feed logic: `parseFeed` (validates version 1, keeps only http(s) links, clamps scores), `groupFeed` ("Try this in our stack" first, then ai-radar's category order, best score first), and `saveNewsItem` (an Inbox idea through `createTask`). |
| `news-view.js` | News tab: day picker, Refresh, the grouped digest with Save to Inbox per item; caches each fetched day in the device-only DB so it shows offline; hint to Sync & Settings without a token. |
| `sync-view.js` | Sync & Settings tab: GitHub Sync setup/actions, JSON backup export/import, project CRUD, and high contrast toggle. |
| `sw.js` | Offline service worker (cache `shiori-v3`; bump it when the shell changes) precaching all shell assets; network-first (`cache: "no-cache"`) with offline cache fallback. |

## AI News feed

ai-radar (a separate private project on the Mac) publishes each morning's AI news digest to the private `shiori-data` repo as `radar/<YYYY-MM-DD>.json` plus `radar/latest.json` (last 14 days kept). Shape: `{version: 1, date, generated, scored, note, items: [{title, url, source, also, discussion, category, score, why, try_it, published}]}`. The News tab reads it with the same device token as sync (read only; shiori never writes `radar/`), refreshes on open at most every 5 minutes or on Refresh, and keeps each fetched day under `newsFeed:<day>` (plus the day list under `newsDays`) in the device-only `shiori-device` DB: never in backups or `app/tasks.json`. Save to Inbox creates a normal `idea` task in General with the why, link, discussion and source in its notes, so it syncs like any other; an item whose link is already a line in some task's notes shows as saved. No digest content ever lives in this public repo.

## Local Mac Agent Bridge

| File | Responsibility |
| --- | --- |
| `scripts/bridge-lib.mjs` | Pure CLI arg parsing, payload validation, `INBOX.md` Markdown digest formatting, CLI list formatting, task creation (`applyTaskAdd`), and task status/`agentNote` updates. |
| `scripts/shiori-bridge.mjs` | Zero-dependency Node CLI calling `gh api` against `syoon291/shiori-data` (`app/tasks.json`) for `pull`, `list`, `add`, and `update` (with 3-attempt SHA conflict retry). |

## Verification & Deployment

- `scripts/check.mjs` + `scripts/contrast.mjs` verify JS syntax, manifest/icons, `sw.js` precache completeness, strict CSP, `pages.yml` staging completeness, and WCAG contrast floors.
- `tests/*.test.mjs` run via `node --test` with zero external packages.
- `.github/workflows/ci.yml` verifies every push/PR; `.github/workflows/pages.yml` stages only the app shell into `_site/` and deploys `main` to GitHub Pages.
