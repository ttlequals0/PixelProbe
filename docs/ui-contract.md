# UI contract

Design, responsive layout, accessibility, and frontend testing rules for the PixelProbe web interface.

## Scope

This contract applies to all browser templates, stylesheets, and client scripts:

- Templates: `templates/index.html`, `templates/login.html`, `templates/api_docs.html`
- Stylesheets: `static/css/desktop.css`, `static/css/mobile.css`, `static/css/logo-styles.css`
- Scripts: `static/js/theme_init.js`, `static/js/csrf.js`, `static/js/app.js`, `static/js/auth.js`, `static/js/login.js`, `static/js/api_docs.js`
- Tests: `tests/frontend_dom_test.js`, `tests/test_frontend_build.py`

## Visual identity and tokens

PixelProbe keeps its dark charcoal palette (`#0a0a0b`, `#161719`), crisp light palette (`#f4f6f8`, `#ffffff`), emerald accent (`#1ce783`), collapsible sidebar, sticky header, KPI summary strip, filterable results card, and modal workflows.

Define all theme values once in `:root` (light) and `:root.dark-mode, body.dark-mode` (dark). Avoid hardcoded colors or inline presentation `style="..."` attributes in HTML or JS. Keep `templates/login.html` and `templates/api_docs.html` aligned with the same tokens.

### Surface, text, and border tokens

| Token | Light | Dark | Role |
|---|---|---|---|
| `--bg-primary` | `#f4f6f8` | `#0a0a0b` | Page background |
| `--bg-secondary` | `#ffffff` | `#161719` | Cards, sidebar, modals, tables |
| `--bg-tertiary` | `#e9edf2` | `#232528` | Table headers, secondary buttons, inset panels |
| `--bg-hover` | `#dde3ea` | `#2e3136` | Row, nav, and secondary hover surfaces |
| `--text-primary` | `#1a1f24` | `#f3f4f6` | Primary text and values |
| `--text-secondary` | `#525c66` | `#a6b0ba` | Metadata, helper text, column headers |
| `--border-color` | `#d8dfe6` | `#2c2f34` | Card borders, dividers, input outlines |
| `--border-strong` | `#bcc6d1` | `#3e434a` | Hover borders and active dividers |

### Brand and contrast rules

| Token | Light | Dark | Contrast |
|---|---|---|---|
| `--primary-green` | `#1ce783` | `#1ce783` | 12.5:1 with `--primary-black` (`#040405`) |
| `--primary-green-hover` | `#17cc73` | `#17cc73` | 9.6:1 with `--primary-black` |
| `--accent-text` | `#0a7d45` | `#1ce783` | 5.2:1 on `#ffffff` (light); 10.9:1 on `#161719` (dark) |
| `--accent-soft-bg` | `rgba(10, 125, 69, 0.10)` | `rgba(28, 231, 131, 0.12)` | Active nav pill and selected row tint |
| `--focus-ring` | `#0a7d45` | `#1ce783` | >= 3.0:1 against adjacent surfaces |

Do not use `#1ce783` as foreground text in light mode (1.64:1 on white). Use `--accent-text` for green text, links, active nav items, and section headings. Reserve `--primary-green` for filled buttons, active pills, and dark-mode accents.

### Semantic status tokens

Every status badge, alert, and KPI color pairing must meet WCAG 2.1 AA (>= 4.5:1 normal text, >= 3.0:1 large text) in both themes:

| Status | Light text / background | Dark text / background |
|---|---|---|
| `success` | `#0f7a3a` / `#e6f6ec` | `#4ade80` / `rgba(74, 222, 128, 0.14)` |
| `danger` | `#b4232c` / `#fdebec` | `#ff7b86` / `rgba(255, 123, 134, 0.16)` |
| `warning` | `#8a5a00` / `#fff6db` | `#facc15` / `rgba(250, 204, 21, 0.15)` |
| `bitrot` | `#6938c7` / `#f1ebfc` | `#c4a3ff` / `rgba(196, 163, 255, 0.16)` |
| `info` | `#0c6b80` / `#e5f4f8` | `#38bdf8` / `rgba(56, 189, 248, 0.16)` |
| `neutral` | `#495057` / `#e9edf2` | `#cbd5e1` / `rgba(203, 213, 225, 0.12)` |

### Typography, framing, and z-index scale

- Use `--font-primary` (system sans-serif) for UI text and `--font-mono` for paths in detail or log views, hashes, and cron expressions.
- Apply `font-variant-numeric: tabular-nums` to KPI numbers, file sizes, counts, durations, and timestamps.
- Keep mobile form controls (`<= 768px`) at `1rem` (16px) minimum to prevent iOS auto-zoom.
- Frame `.card`, `.stat-card`, `.result-card`, and `.modal-content` with a `1px solid var(--border-color)` border in addition to shadows so dark-mode surfaces stay distinct.
- Use one z-index scale: `--z-sticky-table: 10`, `--z-header: 100`, `--z-dropdown: 500`, `--z-sidebar-overlay: 999`, `--z-sidebar: 1000`, `--z-modal: 2000`, `--z-modal-nested: 2100`, `--z-confirm: 2200`, `--z-toast: 3000`.

### Theme persistence

Read `localStorage.getItem('theme')` (`'light'` or `'dark'`). When unset, follow `window.matchMedia('(prefers-color-scheme: dark)').matches`. Apply the initial theme from an external `'self'` script in `<head>` (`theme_init.js`) before first paint to prevent a white flash in dark mode while keeping strict CSP compliance.

## Accessibility

- **Focus rings**: Every interactive control (`a`, `button`, `input`, `select`, `textarea`, `summary`, `[tabindex]`, sortable `th`) must show a visible `:focus-visible` ring (`2px solid var(--focus-ring); outline-offset: 2px;`).
- **Modals**: Every static and dynamic modal must have `role="dialog"` (`role="alertdialog"` for `#confirm-modal`), `aria-modal="true"`, and `aria-labelledby`. Every `.modal-close` button requires `type="button"` and `aria-label="Close"`. Pressing `Escape` closes the topmost modal, `Tab`/`Shift+Tab` remains inside the active modal, and closing restores focus to the trigger.
- **No native dialogs**: Do not call `window.alert()`, `window.confirm()`, or `window.prompt()`. Use `#confirm-modal` for confirmations (resolving `false` on Cancel, Close, Escape, and backdrop click) and `showNotification()` for transient feedback.
- **Keyboard controls**: Sortable `th[data-sort]` headers accept `Enter`/`Space`, read `e.currentTarget.dataset.sort`, and expose `aria-sort`. Expandable log rows, collapsed sidebar controls, clickable KPI cards, and dropdown menus must work by keyboard.
- **Labels and external links**: Every input and select requires an explicit `<label>` or `aria-label`. All 8 stat cards expose `role="group"`, `aria-label`, and `aria-live="polite"`. External `target="_blank"` links require `rel="noopener noreferrer"`.
- **Motion and touch**: Disable animations and collapse transition durations inside `@media (prefers-reduced-motion: reduce)`. Gate hover transforms (`translateY`, `scale`) inside `@media (hover: hover) and (pointer: fine)`.

## Responsive layout

CSS and JS share the same breakpoints:

- `<= 479px` (compact phone): Mobile drawer, 2x4 KPI grid, horizontal swipeable filter rail, mobile file cards, full-height modals.
- `480px` to `768px` (phone or phablet): Mobile drawer, 2x4 KPI grid (4x2 only in wide landscape `>= 640px`), swipeable filter rail, mobile file cards.
- `769px` to `1023px` (tablet or foldable): Desktop shell with sidebar collapsed by default unless a stored preference exists; compact container-queried table.
- `1024px` to `1279px` (laptop): Desktop shell with expanded sidebar and container-queried table.
- `>= 1280px` (desktop): Balanced 4x2 KPI grid and single-row desktop table.

### Results table container tiers

`#results-table-container` defines `container-type: inline-size; container-name: results; overflow-x: auto;`:

- `> 1100px`: All 9 columns visible with compact single-row inline actions.
- `<= 1100px`: Hide columns 6 (Tool), 7 (Details), and 8 (Scan Date); unlock `td.file-path-cell` (`width: auto; min-width: 200px; max-width: none`); hide `.action-buttons .btn-text` (tooltip and `aria-label` remain).
- `<= 760px`: Also hide column 5 (Type); `td.file-path-cell` `min-width: 160px`.
- `<= 640px`: Also hide column 4 (Size).

### Touch targets, `100dvh`, and safe areas

- Keep interactive controls at `44px x 44px` (`2.75rem`) minimum on mobile and coarse pointers (buttons, nav items, pagination links, modal close buttons, checkboxes, detail toggles, schedule actions, period tabs).
- Size mobile `.sidebar`, `.modal`, and `.modal-content` with `100dvh` and set `min-height: 0; overflow-y: auto;` on `.modal-body`.
- Apply `env(safe-area-inset-top)` directly on `.header`, `.sidebar`, `.modal`, and `.notification` rather than top-padding `.app-wrapper` (which creates a transparent scroll gap above a sticky header).
- Lock background body scrolling while any overlay is open and restore the prior scroll position only when the last overlay closes.

## Component rules

- **Sidebar and header**: Desktop sidebar is `248px` expanded and `60px` collapsed. Collapsed tooltips render in a body-level floating container so sidebar scrolling never clips them. User display and Dark Mode switch use non-link layout rows (`.nav-static-row`). `.sidebar-toggle-btn` keeps `aria-expanded` updated. `API Documentation` links directly to `href="/api-docs"`, and `/api-docs` displays a compact top bar back to `/`.
- **KPI stat cards**: Keep the 8-card order mirrored to filters (`Total`, `Corrupted`, `Warnings`, `Bitrot`, `Healthy`, `Pending`, `Duplicates`, `Integrity`). Use a 4x2 desktop grid and 2x4 mobile grid. Apply semantic tones (`danger`, `warning`, `bitrot`, `info`) when counts are non-zero and muted tones when zero. Clicking any of the first 7 cards activates the matching filter.
- **Filter toolbar and bulk bar**: Render concise filter pills (`All`, `Corrupted`, `Warnings`, `Bitrot`, `Healthy`, `Pending`, `Duplicates`) wrapping cleanly on desktop and scrolling horizontally on mobile. Include a search clear button when the query is non-empty. Honor `filter`, `search`, and `duplicateMode` on exports. Keep dropdown menus inside the viewport with edge-aware alignment (`.align-end`, `.open-up`).
- **Desktop table and mobile cards**: Keep desktop rows compact (~56px) with single-row inline actions, sticky `<thead>`, `.text-truncate` on Details, and subtle selected-row tint. Keep `Mark Good` inline for non-healthy rows and inside the row `Actions` menu for already-healthy rows. On mobile cards, place the badge and 44px checkbox inside a flex `.result-card-header` row so they never overlap, show a 2-line clamped details preview, and use a single 44px action bar (`View` labeled plus compact icon buttons).
- **Empty, loading, stale, and error states**: Render an explicit empty state with a "Reset filters" action when 0 rows match, disable pagination when `totalPages <= 1`, display visible errors on failed requests instead of swallowing them, and disable async submit or action buttons while requests are in flight.
- **Progress and worker grid**: Hide WebKit's native `<details>` marker (`summary::-webkit-details-marker { display: none; }`) to avoid double chevrons on iOS. Refresh stats and table in place on operation completion instead of calling `window.location.reload()`. Use `'file-changes'` consistently across all integrity check triggers and `ProgressManager`.
- **Modals and auth views**:
  - Cap desktop modals with `width: min(95vw, <max>); min-width: 0;`. Never set fixed `min-width: 900px` that overflows tablets.
  - Define all semantic button variants (`.btn-primary`, `.btn-secondary`, `.btn-success`, `.btn-info`, `.btn-warning`, `.btn-danger`), status text or banner classes, `.modal-footer`, and `.pagination-btn`.
  - Wrap long paths and filenames with `overflow-wrap: anywhere` in Media Viewer, Scan Details, Schedules, Exclusions, and System Stats.
  - Keep one canonical schedule interval format across Add and Edit (`interval:<unit>:<value>`, while still reading legacy `<value> <unit>`). Wire Healthcheck Delete (`#healthcheck-delete-btn`) and Test (`#healthcheck-test-btn`) reliably.
  - Escape all dynamic values in System Stats and Trends, keep one `showTrendsModal` matching `/api/trends`, refresh or resize Chart.js on tab or theme changes, and destroy charts on close.
  - Auto-reload Scan Reports on filter change, keep its desktop table scrollable (`overflow-x: auto`), use non-interactive semantic badges on mobile cards, and format Logs as full-width stacked rows on mobile with smart auto-scroll that preserves the user's scroll position.
  - Update Tunables boolean switch `On`/`Off` labels immediately on toggle.
  - Give Account modals (`User Management`, `API Tokens`, `API Token Created`, `Change Password`) sans-serif `.entity-list` styling, explicit `<label>`s, styled `ADMIN` badges, friendly empty states, modern clipboard copy with `"Copied"` feedback, and full Escape/backdrop/focus-trap behavior.

## Security, build, and test checks

- **CSP**: `script-src 'self' https://cdn.jsdelivr.net`. Never add inline `<script>` blocks or inline `on*` event attributes.
- **XSS and CSRF**: Render untrusted strings with `textContent`. Keep `meta[name="csrf-token"]` and `asset_url('csrf.js')` on `index.html` and `login.html`.
- **Verification**: Run these checks before handoff for any UI change:

```bash
npm ci
npm run build
npm run test:dom
source venv/bin/activate
python -m pytest tests/ -q
docker compose config -q
```

Verify both light and dark modes at 375px, 768px, 950px, 1280px, and 1440px+.

[< Documentation index](README.md)
