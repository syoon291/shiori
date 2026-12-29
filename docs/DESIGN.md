---
owns:
  - styles.css
  - scripts/contrast.mjs
status: current
---

# shiori — Design System (`DESIGN.md`)

Apple-native, tactile, zero-dependency phone-first PWA design contract for `shiori` (`390×844` primary, `320×568` floor). Combines Apple HIG / iOS 26 Liquid Glass material craft with `shiori`'s warm editorial bookmark palette and automated WCAG contrast floors (`scripts/contrast.mjs`).

## 1. Palette & Surface Tokens (Contrast-Verified)

The [contrast check](../scripts/contrast.mjs) verifies all four modes in `styles.css`. See the [test manifest](../.claude/test-manifest.json) for the full check.

| Token | Light | Dark | Role |
|---|---|---|---|
| `--bg` | `#f4efe6` | `#141210` | Warm parchment / dark espresso canvas |
| `--surface` | `#fffdf9` | `#1f1c18` | Elevated card & sheet surface |
| `--surface-2` | `#e7dfd3` | `#2c2722` | Inset control wells, segmented tracks, count pills |
| `--ink` | `#1d1916` | `#f2ede6` | Primary text (`>= 7:1` standard, `>= 10:1` high-contrast) |
| `--muted` | `#4b443e` | `#c4bcb2` | Secondary text & metadata (`>= 7:1` standard) |
| `--accent` | `#9c3821` | `#eb8567` | Terracotta bookmark primary action (`>= 4.5:1`) |
| `--accent-soft` | `#f5dfd7` | `#3c221b` | Translucent-feel active tab pill, agent notes, quick Queue action |
| `--idea` / `--task` / `--bug` / `--good` | Semantic tokens | Semantic tokens | Kind badges & status cues (`>= 4.5:1` / `>= 7:1` high-contrast) |

### Liquid Glass Chrome Materials
- **Floating Tab Bar & Sticky Header:** `backdrop-filter: saturate(180%) blur(22px)` over `color-mix(in srgb, var(--surface) 78%, transparent)` with a `1px` specular top inner highlight (`--glass-highlight`) and soft ambient elevation shadow (`--glass-shadow`).
- **High-Contrast Mode (`[data-contrast="more"]`):** Increases surface opacity (`95%`) and uses solid `--line` borders so glass translucency never compromises legibility.

## 2. Typography Scale

- **Controls and reading text:** `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` with `-webkit-font-smoothing: antialiased`.
- **Editorial type:** Native serif wordmark (31px), section titles (30px) and ruled composer (20px on a 28px baseline). Keep buttons, card titles, metadata and long notes in the system sans stack. No web fonts.
- **Input floor:** All `<input>`, `<select>`, and `<textarea>` elements use `>= 16px` font size to prevent iOS Safari focus auto-zoom.
- **Tabular numerals:** `font-variant-numeric: tabular-nums` on every count pill, tab badge, timestamp, AI News score, and Sync fact row.

## 3. Concentric Geometry & Ergonomics

- **Concentric corner radii:** Outer cards (`--radius: 20px`) -> inner controls (`12px`) -> metadata badges (`7px`); bottom sheets (`28px 28px 0 0`); floating tab capsule (`999px`).
- **Tap targets:** Minimum `44×44px` on primary controls and tab buttons; `36–40px` minimum on compact inline row pills with comfortable spacing.
- **Viewport discipline:** `overflow-x: clip` on `html, body`; `overscroll-behavior-y: none` for standalone iOS home-screen stability; `env(safe-area-inset-top/bottom)` breathing room everywhere.

### Capture and review

- Lead the paper surface with For agent / For me and active counts. Keep the microphone, ruled title, optional notes, project and priority in both modes. For agent shows the kind selector and Save / Queue for Agent; For me shows My reminders and one Add reminder button. At 900px and wider the list sits beside it; on phones capture comes first.
- Show task kind as an icon plus text, priority as a word, and time in tabular figures. Sorting is local to the current session. Saved filters wrap rather than running offscreen, and the collapsed control indicates the number in use.
- Keep Queue brief previews full-width and selectable in a read-only textarea (16px type, 180px minimum height, 38dvh maximum). If clipboard access fails, select the text for manual copying.
- Empty Inbox and News illustrations are decorative SVG. Keep the explanation and next action in text.

## 4. Motion & Tactile Feedback

- **Spring physics (CSS `linear()` — zero JS libraries):**
  - `--spring-snappy`: Fast physical press/release rebound (`:active { transform: scale(0.97) }`, tab pill activation, swipe-delete snapback).
  - `--spring-sheet`: Overdamped iOS modal sheet glide for `<dialog>` entry/exit (`@starting-style` + `transition-behavior: allow-discrete`) and floating Undo toast entry.
- **View Transitions:** `document.startViewTransition()` on tab switches with pinned header (`view-transition-name: top-bar`) and pinned floating tab capsule (`view-transition-name: tab-bar`), cross-fading `<main>` (`main-view`) smoothly in `180ms`.
- **Native gestures:** Swipe-left-to-delete on task rows (with instant Undo toast) + drag-down-to-dismiss on bottom sheets via the top grabber pill (`36×5px`).
- **Reduced motion:** Full `@media (prefers-reduced-motion: reduce)` disablement of transforms, spring curves, and View Transitions.

## 5. Anti-Slop Constraints

- No third-party scripts, fonts, icon CDNs, or animation frameworks (strict CSP: `script-src 'self'`).
- No purple-blue generic gradients, decorative status dots, or unrequested gamification/XP chrome.
- Never animate layout properties (`width`, `height`, `top`, `left`); animate GPU-composited `transform` and `opacity` only.
- Every destructive action provides instant recovery via the floating Undo bar.
