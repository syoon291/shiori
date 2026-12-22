# shiori

Start at `docs/architecture.md` for the module layout, data model, sync protocol, and bridge CLI.

Read docs/DESIGN.md for UI work and .claude/test-manifest.json for fast checks.

## Commands

- Local Mac agent bridge:
  - `node scripts/shiori-bridge.mjs pull`
  - `node scripts/shiori-bridge.mjs list --status queued`
  - `node scripts/shiori-bridge.mjs brief <id>` (one active item, private stdout, no status change)
  - `node scripts/shiori-bridge.mjs update <id> --status <in_progress|done|inbox> --note "..."`

## Gotchas

- **Public repo — code only:** Never commit real personal tasks, private repo tokens, or exports in code, test fixtures, or commit messages.
- **Zero dependencies & no build step:** Plain HTML, CSS, and ES modules only. Every app module and asset loaded by `index.html` must be precached in `sw.js` (`SHELL`) and staged in `.github/workflows/pages.yml`.
- **Strict CSP:** `script-src 'self'`, `connect-src 'self' https://api.github.com`. No inline scripts or `on*=` handlers; only `sync.js` may call `api.github.com`, and it touches only `app/tasks.json` (read/write) and `radar/` (read only; the AI news feed ai-radar writes).
- **IndexedDB schema evolution:** Bump `DB_VERSION` in `db.js` (appending to `UPGRADES`) and `SCHEMA` in `backup.js` together. Never rename or drop existing user data.
- **Contrast floors:** `scripts/contrast.mjs` enforces WCAG ratios across light, dark, light high-contrast, and dark high-contrast themes.
