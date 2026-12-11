# Architecture

`shiori` is a zero-dependency Progressive Web App (plain HTML, CSS, and ES modules) paired with a local Node 20+ CLI bridge for Mac coding agents.

## Module Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell, strict CSP, PWA meta tags, sticky header, `#view`, `#announcer`, `#undo-bar`, 4-tab bar, `<dialog id="panel-dialog">`. |
| `styles.css` | Phone-first layout (390 px primary, safe down to 320 px) and 4 WCAG-checked theme token blocks (light, dark, light high contrast, dark high contrast). |
| `app.js` | Hash-routed 4-tab controller (`inbox`, `queue`, `saved`, `sync`), event delegation, swipe delete wiring, auto-sync trigger, service worker registration. |
| `tasks.js` | Pure task/project creation, normalization, sorting, filtering, and Markdown agent brief formatting. |
| `db.js` | IndexedDB wrapper (`shiori` DB for `tasks`, `projects`, `meta`, `deleted` tombstones; separate `shiori-device` DB for device-only sync tokens and state). |
| `merge.js` | Pure record-by-record merge (`mergeStores`, `diffStores`, `withTombstones`, `editedMs`) keeping newer edits and propagating deletions via tombstones. |
| `backup.js` | Pure JSON backup serialization (`buildBackup`) and strict schema/keyPath validation (`parseBackup`). |
| `sync.js` | Pure GitHub Contents API client scoped strictly to `syoon291/shiori-data` at `app/tasks.json` with SHA conflict retry and token hygiene. |
| `ui.js` | HTML escaping, `#announcer` screen-reader helper, focus-preserving bottom sheet controller, single-flight tap guard, and Undo toast bar (`offerUndo`). |
| `contrast.js` | Per-device high-contrast preference (`Match phone` / `On` / `Off`) backed by `localStorage` and `prefers-contrast: more`. |
| `task-sheet.js` | Shared task row renderer, bottom-sheet editor, delete-with-undo helper, and touch swipe-left-to-delete gesture handler. |
| `inbox-view.js` | Inbox tab: quick capture form (with Web Speech dictation where supported) + Inbox list with one-tap Queue. |
| `queue-view.js` | Queue tab: sync status bar, project filter chips, one-tap Copy Agent Brief, In Progress and Ready for Agent lists. |
| `saved-view.js` | Saved tab: live search + Status / Kind / Project filter chips across all items. |
| `sync-view.js` | Sync & Settings tab: GitHub Sync setup/actions, JSON backup export/import, project CRUD, and high contrast toggle. |
| `sw.js` | Offline service worker precaching all shell assets; network-first (`cache: "no-cache"`) with offline cache fallback. |

## Local Mac Agent Bridge

| File | Responsibility |
| --- | --- |
| `scripts/bridge-lib.mjs` | Pure CLI arg parsing, payload validation, `INBOX.md` Markdown digest formatting, CLI list formatting, and task status/`agentNote` updates. |
| `scripts/shiori-bridge.mjs` | Zero-dependency Node CLI calling `gh api` against `syoon291/shiori-data` (`app/tasks.json`) for `pull`, `list`, and `update` (with 3-attempt SHA conflict retry). |

## Verification & Deployment

- `scripts/check.mjs` + `scripts/contrast.mjs` verify JS syntax, manifest/icons, `sw.js` precache completeness, strict CSP, `pages.yml` staging completeness, and WCAG contrast floors.
- `tests/*.test.mjs` run via `node --test` with zero external packages.
- `.github/workflows/ci.yml` verifies every push/PR; `.github/workflows/pages.yml` stages only the app shell into `_site/` and deploys `main` to GitHub Pages.
