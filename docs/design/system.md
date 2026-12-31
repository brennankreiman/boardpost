# boardpost design system

Status: **v0, Phase 0 (P0-FE-1).** This file is the source of truth for tokens and components. Every screen in `docs/design/phase-N/` and every stylesheet in `public/` uses the tokens named here. The theme token contract (PT-ENG-1) builds on this file. Token names are stable: once a name ships, rename it only through a deprecation alias.

## 2027 update: schedule look, step 1 (type and paper)

The PO picked the "schedule look" (studio mockups, 2026-12-31). Step 1 changes only the base tokens. Where the sections below disagree, this section wins.

- **Type.** These replace DM Sans and Google Fonts. All are self-hosted and OFL, under `public/fonts`.
  - `--font-body`: **Inter** (variable 400–700), for text, UI and **event names** (600).
  - `--font-serif`: **Newsreader** 500, display optical size. Used for big headings: month headings and dialog titles such as "Add an event".
  - `--font-display`: **Syne**, now the wordmark only.
- **Font weight.** A typical first visit (latin subsets) loads Inter 48 KB, Syne 35 KB and Newsreader 24 KB, about 107 KB in total. Before, it was DM Sans 62 KB plus Syne 35 KB, about 97 KB. Latin-ext subsets load only when a page uses those characters.
- **Paper.** A flat warm off-white, `--color-bg: #faf8f3`, with no gradient and no grain (the `.grain` layer and `--grain-opacity` are removed). The new values:
  - `--color-text`: `#1c1a16`, 16.4:1
  - `--color-text-muted`: `#5d584e`, 6.7:1 on paper and 5.9:1 on `--color-bg-alt` `#eeeae1`
  - `--color-danger`: unchanged, 6.2:1 on paper
  - borders: warm-ink rgba

  The lime accent `#c8f135` and brand green `#1f2a18` don't change.
- **Next steps** (separate PRs): the month strip and month headings, then hairline rows with the month timeline and category legend, then "Add this month to my calendar".



Everything below comes from the CSS that exists today. Nothing is invented without saying so.

| File | Where it lives | What it adds |
|---|---|---|
| `public/styles.css` | Default branch `main`. Identical on `filter-ui-submit-defaults`, `local-events`, and `event-detail`. | Root variables, header, filters, board rows, buttons, pill, empty/error, submit dialog |
| `public/detail.css` | **Pending merge via P0-ORC-1 PRs.** `origin/cursor/filter-ui-submit-defaults` (also `event-detail`, `monthly-themes`). Markup: that branch's `public/index.html` (`#detail-dialog`) and `public/app.js`. Viewport switch: `usesDesktopDetail()` in `public/lib/event-detail.js`. | Textarea, expanded row (mobile), event detail dialog (desktop) |
| `public/local.css` | **Pending merge via P0-ORC-1 PRs.** `origin/cursor/local-events`. Markup: `public/local.html`, `public/local.js`. | Local board: header action wrap, event name button, place line, a second version of the detail dialog and textarea |
| `public/themes/*.css` | **Pending merge via P0-ORC-1 PRs.** `origin/cursor/filter-ui-submit-defaults`, `monthly-themes` | 16 themes, scoped by `[data-theme]`. They use **no** custom properties. See "Themes" below. |

Nothing from the pending branches is merged into this branch. This doc describes them so the P0-ORC-1 PRs have one target to reconcile against.

Docs only: this task changes no CSS. The token names, the `:root` block (section 8), and the fixes (section 9) are the contract that later FE tasks and PT-ENG-1 apply.

Contrast ratios were computed with the WCAG 2.1 relative luminance formula. Translucent backgrounds were composited over the page color that sits under them, and the result was measured. The worst case is the darkest gradient stop, `#c5d8b8`. QA then sampled real rendered pixels (grain included); those results are in 1.3 under "Measured on real pixels" and override the computed marginal rows.

---

## 1. Color

### 1.1 Color tokens

The first column is the name the system uses from now on. "Today" is the current variable or hardcoded value. During migration, the current short names (`--ink`, `--muted`, and the rest) stay as aliases of the new names, so nothing breaks while files move over.

| Token | Value | Today | Use |
|---|---|---|---|
| `--color-text` | `#12160f` | `--ink` | Body text, headings, input text |
| `--color-text-muted` | `#4a5842` (**changed**, see 1.3) | `--muted` `#5c6b52` | Labels, secondary text, meta labels, empty/error copy |
| `--color-bg` | `#e8efe2` | `--paper` | Page base color, and the fallback under the gradient |
| `--color-bg-alt` | `#d5e0cc` | `--paper-2` | Declared but **unused** today. Keep it for alternate bands. |
| `--color-bg-gradient` | the three-layer gradient from `body` | hardcoded in `body` | Page background. It uses `#f4ffd4`, `#c5d8b8`, `#f3f7ee`, `#cfdcbc` (see 1.2). |
| `--color-surface` | `rgba(255, 255, 255, 0.55)` | hardcoded `.event-row` | Event row / card |
| `--color-surface-hover` | `rgba(255, 255, 255, 0.82)` | hardcoded `.event-row:hover` | Row hover |
| `--color-surface-active` | `rgba(255, 255, 255, 0.9)` | hardcoded `.is-expanded` (0.9 in detail.css, 0.88 in local.css) | Expanded row. Use 0.9. |
| `--color-surface-subtle` | `rgba(255, 255, 255, 0.35)` | hardcoded `.empty`, `.error-state` | Empty and error panels |
| `--color-surface-raised` | `#f7faf3` | hardcoded on both dialogs | Dialog sheet |
| `--color-field` | `rgba(255, 255, 255, 0.72)` | hardcoded `.field input/select/textarea` | Input background |
| `--color-field-focus` | `#ffffff` | hardcoded `#fff` | Input background on focus |
| `--color-brand` | `#1f2a18` | `--lane` | Dark brand green. Register button, pill ground, focus border, links |
| `--color-brand-hover` | `#2c3b22` | hardcoded `.btn-register:hover` | Hover on brand fills |
| `--color-on-brand` | `#f4ffe8` | hardcoded `.btn-register` | Text on `--color-brand` |
| `--color-accent` | `#c8f135` | `--signal` | Lime. Primary button fill, pill text |
| `--color-accent-hover` | `#d8ff4f` | hardcoded `.btn-primary:hover` | Primary button hover |
| `--color-on-accent` | `#15200c` | `--signal-ink` | Text on `--color-accent` |
| `--color-danger` | `#a33a2a` | `--danger` | Error text, deadline warning |
| `--color-success` | `#1f2a18` | `--lane` via `.form-note[data-kind="ok"]` | Success note. Aliases `--color-brand` today, so a theme can split it. |
| `--color-border` | `rgba(18, 22, 15, 0.14)` | `--line` | Decorative dividers and card edges. Not for anything that must be seen (see 1.3). |
| `--color-border-strong` | `rgba(18, 22, 15, 0.14)` (today, same as above); proposed `rgba(18, 22, 15, 0.5)` | new | Input and ghost-button edges. Needs 3:1. |
| `--color-border-hover` | `rgba(31, 42, 24, 0.28)` | hardcoded on row hover and expanded | Row hover border |
| `--color-backdrop` | `rgba(18, 22, 15, 0.45)` | hardcoded on both `::backdrop`s | Dialog backdrop |
| `--color-focus` | `#1f2a18` | `--lane` | Focus outline color |
| `--color-focus-glow` | `rgba(200, 241, 53, 0.45)` | hardcoded input focus shadow | Decorative lime glow around a focused field. It is **not** a focus indicator by itself (1.11:1). |

### 1.2 Gradient

```css
--color-bg-gradient:
  radial-gradient(1200px 600px at 10% -10%, #f4ffd4 0%, transparent 55%),
  radial-gradient(900px 500px at 100% 0%, #c5d8b8 0%, transparent 50%),
  linear-gradient(165deg, #f3f7ee 0%, var(--color-bg) 45%, #cfdcbc 100%);
```

The four stop colors are hardcoded. Name them `--color-bg-glow` (`#f4ffd4`), `--color-bg-shade` (`#c5d8b8`), `--color-bg-top` (`#f3f7ee`), and `--color-bg-bottom` (`#cfdcbc`), so a theme can recolor the page without rewriting the gradient.

### 1.3 Contrast (WCAG 2.1 AA)

AA needs 4.5:1 for normal text, 3:1 for large text (24px, or 18.66px bold), and 3:1 for UI component boundaries and focus indicators (1.4.11).

**Text pairs**

| Text | Background | Ratio | Result |
|---|---|---|---|
| `--color-text` | any page, surface, field, or dialog background | 12.10 (darkest page stop) to 18.09 | Pass |
| `--color-on-accent` on `--color-accent` (primary button) | | 12.94 | Pass |
| `--color-on-accent` on `--color-accent-hover` | | 14.74 | Pass |
| `--color-accent` on `--color-brand` (category pill) | | 11.47 | Pass |
| `--color-on-brand` on `--color-brand` (Register) | | 14.48 | Pass |
| `--color-on-brand` on `--color-brand-hover` | | 11.57 | Pass |
| `--color-brand` (link, success note) | any background | 9.90 to 14.80 | Pass |
| `--color-danger` | dialog `#f7faf3` | 6.23 | Pass |
| `--color-danger` | row surface over darkest page | 5.48 | Pass |
| `--color-danger` | bare page, darkest stop `#c5d8b8` | 4.35 | **Fail** if it is ever placed straight on the page. It isn't today. |
| muted `#5c6b52` (today) | page top `#f3f7ee` | 5.26 | Pass |
| muted `#5c6b52` | `--color-bg` `#e8efe2` | 4.86 | **Fail in practice**: desktop filter labels measure 4.49 at their darkest pixels (see below) |
| muted `#5c6b52` | page shade `#c5d8b8` | 3.77 | **Fail**. On a phone the top-right radial (900×500px) covers the whole header, so the tagline and filter labels sit on this color. |
| muted `#5c6b52` | page bottom `#cfdcbc` | 3.97 | **Fail** |
| muted `#5c6b52` | empty/error panel over shade | 4.40 | **Fail** |
| muted `#5c6b52` | row surface over shade | 4.76 | **Pass in practice**: rows measure about 5.2, because they rarely sit over the darkest stop (see below) |
| muted `#5c6b52` | dialog / field | 5.41 / 5.11 | Pass |
| `.field em` (muted at `opacity: 0.75`) | dialog | 3.23 | **Fail**: the "(optional)" hint |
| `.field em` | page shade | 2.57 | **Fail** |
| Placeholder (UA default, about `#757575`) | field over page shade | 4.13 | **Fail**: placeholder color is not set |
| **Proposed** `--color-text-muted` `#4a5842` | page shade / empty / row / field / dialog | 5.02 / 5.85 / 6.33 / 6.80 / 7.20 | Pass everywhere |

**Measured on real pixels** (QA, 2026-12-04). `index.html` served by `server.js` in headless Chrome. Text was made transparent, then every background pixel inside each muted element's box was compared with the text color, with grain included. Values are mean / darkest 5% (p05). A p05 below 4.5 fails.

| Element | 375px, `#5c6b52` | 1280px, `#5c6b52` |
|---|---|---|
| `.tagline` | 4.41 / 4.10 **Fail** | 4.95 / 4.81 |
| Filter labels | 4.91 / 4.71 | 4.83 / 4.49 **Fail** |
| `#result-count` | 4.90 / 4.76 | 4.80 / 4.66 |
| `.event-location` | 5.29 / 5.23 | 5.23 / 5.15 |
| `.meta-label` | 5.28 / 5.21 | 5.23 / 5.16 |

With the proposed `#4a5842`, the lowest p05 anywhere is **5.45**, which passes. The grain darkens less than the gradient varies on its own. QA independently recomputed every ratio in this section and matched within ±0.01.

**Fix:** set `--color-text-muted: #4a5842`. Remove `opacity: 0.75` from `.field em` and use the weight change alone. Set `::placeholder { color: var(--color-text-muted); opacity: 1; }`.

**Non-text pairs (1.4.11)**

| Element | Ratio | Result |
|---|---|---|
| Input border `--color-border` (14% ink) against the field and the page | 1.34 to 1.78 | **Fail**: the input edge is the only thing that marks the field on the page |
| Ghost button border (same `--line`) | about 1.3 to 1.8 | **Fail** for "Clear filters" and "Cancel" |
| Input focus glow (45% lime) against white | 1.11 to 1.14 | **Fail** as an indicator. It passes only because the border turns `--color-brand` (14.97:1) at the same moment, and that border is 1px. |
| Focus outline `--color-brand` on dialog (detail.css) | 14.20 | Pass |
| Primary button lime against page top | 1.20 | Allowed: the label text identifies the button. No fix needed. |
| **Proposed** `--color-border-strong` at `rgba(18,22,15,0.5)` | 3.41 against the dialog, 3.56 against a field on the dialog, 4.22 against a field on the page shade | Pass |

### 1.4 Color is not the only signal (1.4.1)

`.deadline.warn` turns "Register by" red when the deadline is 0 to 14 days out (`app.js`, `deadlineWarn`). Color is the only cue. **Fail.** Add text or an icon too, for example a "Closes soon" badge (see 6.6).

---

## 2. Typography

### 2.1 Families

| Token | Value | Today |
|---|---|---|
| `--font-display` | `"Syne", sans-serif` | same |
| `--font-body` | `"DM Sans", sans-serif` | same |

Both load from Google Fonts in `index.html` (DM Sans 400/500/600/700 plus italic 400; Syne 600/700/800). Syne 600 is loaded but never used.

Add a system fallback so text doesn't jump while the font loads, e.g. `"DM Sans", system-ui, sans-serif`.

### 2.2 Type scale

Today's CSS uses 15 different sizes between 0.7rem and 1.7rem. The scale folds them into eight steps. The right-hand column lists every size each step replaces.

| Token | Value | px at 16px | Replaces |
|---|---|---|---|
| `--text-2xs` | `0.75rem` | 12 | 0.7 (`.meta-label`), 0.75 (`.category-pill`), 0.78 (`.field` label, `.btn-clear`) |
| `--text-xs` | `0.875rem` | 14 | new. Use it for fine print. |
| `--text-sm` | `0.92rem` | 14.7 | 0.9 (`.event-location`), 0.92 (`.form-note`, `.event-place`), 0.95 (`.btn`, `.board-meta`) |
| `--text-md` | `1rem` | 16 | 0.98 (inputs, `.meta-value`), 1 (`.detail-location`), 1.02 (`.detail-copy`) |
| `--text-lg` | `1.05rem` | 16.8 | `.tagline` |
| `--text-xl` | `1.15rem` | 18.4 | `.event-name`, `.event-name-btn` |
| `--text-2xl` | `1.6rem` | 25.6 | 1.55 (`.event-dialog h2`, local `.detail-dialog h2`), 1.6 (`.icon-close` glyph), 1.7 (detail.css `.detail-dialog h2`) |
| `--text-display` | `clamp(2rem, min(max(2.6rem, 7vw), 12vw - 0.4rem), 4.4rem)` | 32 to 70.4 (41.6 from about 400px wide; smaller below so the wordmark fits) | `.brand` |

**Inputs must be `--text-md` (16px).** Today they are 0.98rem, which is 15.68px. iOS Safari zooms the page when it focuses any input under 16px. That breaks the mobile-first rule.

`.meta-label` at 0.7rem is 11.2px: uppercase, 600 weight. Raise it to `--text-2xs` (12px). Nothing below 12px.

### 2.3 Weights, leading, tracking

| Token | Value | Use today |
|---|---|---|
| `--weight-regular` | 400 | body |
| `--weight-medium` | 500 | input text, `.field em` |
| `--weight-semibold` | 600 | labels, meta values, `.btn-clear` |
| `--weight-bold` | 700 | buttons, event name, pill, dialog titles |
| `--weight-black` | 800 | `.brand` |
| `--leading-tight` | 0.95 | `.brand` |
| `--leading-snug` | 1.15 | dialog titles (detail.css) |
| `--leading-control` | 1.2 | inputs and selects. Buttons use 1 today; move them to 1.2 so a wrapped label stays readable. |
| `--leading-body` | 1.45 | `body`, textarea (detail.css; local.css uses 1.4, use 1.45) |
| `--leading-prose` | 1.55 | `.detail-copy` |
| `--tracking-display` | `-0.04em` | `.brand` |
| `--tracking-heading` | `-0.03em` | dialog titles |
| `--tracking-title` | `-0.02em` | event name |
| `--tracking-caps` | `0.04em` | field labels, pill (`.meta-label` uses 0.05em; fold into 0.04em) |
| `--measure-prose` | `65ch` | `.detail-copy` max width |

---

## 3. Spacing and layout

### 3.1 Space scale

Today's CSS uses 22 distinct rem values for padding, margin, and gap. They fall into these steps:

| Token | Value | Replaces |
|---|---|---|
| `--space-3xs` | `0.2rem` | 0.15, 0.2 |
| `--space-2xs` | `0.35rem` | 0.35, 0.4 |
| `--space-xs` | `0.6rem` | 0.55, 0.6, 0.65 |
| `--space-sm` | `0.85rem` | 0.75, 0.85, 0.9, 0.95 |
| `--space-md` | `1rem` | 1 |
| `--space-lg` | `1.25rem` | 1.1, 1.15, 1.2, 1.25 |
| `--space-xl` | `1.4rem` | 1.35, 1.4, 1.45, 1.5 |
| `--space-2xl` | `2.5rem` | 2.5 (header top padding, empty-state padding) |
| `--space-3xl` | `4rem` | 4 (`main` bottom padding) |
| `--page-gutter` | `clamp(1.25rem, 4vw, 3.5rem)` | header and `main` side padding |

Control padding is a pair. Keep these as component tokens, not space steps:

| Token | Value | Use |
|---|---|---|
| `--control-pad` | `0.75rem 0.9rem` | inputs, selects, textarea |
| `--button-pad` | `0.8rem 1.2rem` | `.btn` |
| `--button-pad-compact` | `0.55rem 0.85rem` | `.btn-clear` |
| `--control-height` | `2.75rem` (44px) | Today `.btn-clear` sets `2.7rem` (43.2px) so it lines up with the inputs. Use 2.75rem so every control reaches 44px. |

### 3.2 Radius

| Token | Value | Today |
|---|---|---|
| `--radius-sm` | `10px` | hardcoded on inputs and textarea |
| `--radius-md` | `14px` | `--radius` (keep `--radius` as an alias) |
| `--radius-lg` | `18px` | hardcoded on both dialogs |
| `--radius-pill` | `999px` | hardcoded on `.btn` and `.category-pill` |

### 3.3 Elevation and effects

| Token | Value | Today |
|---|---|---|
| `--shadow-dialog` | `0 18px 40px rgba(18, 22, 15, 0.12)` | `--shadow` (keep as alias) |
| `--blur-surface` | `8px` | `.event-row` `backdrop-filter` |
| `--blur-backdrop` | `3px` | `::backdrop` `backdrop-filter` |
| `--grain-opacity` | `0.35` | `.grain` |

### 3.4 Motion

| Token | Value | Today |
|---|---|---|
| `--duration-fast` | `0.15s` | buttons, inputs |
| `--duration-base` | `0.2s` | row hover |
| `--duration-enter` | `0.7s` | `rise` keyframe on header, filters, meta, board |
| `--stagger` | `0.04s` | `rise` delays today are 0, 0.08, 0.12, 0.16s |
| `--ease` | `ease` | everywhere |
| `--lift-hover` | `translateY(-2px)` row, `-1px` button | hardcoded |

**Missing:** no `prefers-reduced-motion` rule. The entrance animation and hover lifts always run. That is AAA (2.3.3), not AA, but add it anyway:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
```

### 3.5 Breakpoints

Custom properties can't be used in media queries, so these are named constants. Write them as literal values with this comment, e.g. `@media (min-width: 40rem) /* --bp-sm */`.

| Name | Value | Today |
|---|---|---|
| `--bp-sm` | `40rem` (640px) | `max-width: 640px` in styles.css and local.css |
| `--bp-md` | `48rem` (768px) | `max-width: 767px` and `min-width: 768px` in detail.css only |
| `--bp-lg` | `60rem` (960px) | `max-width: 960px` in styles.css |

**Flag: the CSS is desktop first.** Every query is `max-width` and overrides a desktop default. The rules require mobile first.

**Policy (approved by the PM, 2026-12-04):** convert to mobile first when a file is touched, not all at once.
- New CSS starts at the single-column layout and adds `min-width` queries at `--bp-sm`, `--bp-md`, `--bp-lg`.
- When a task edits a rule block that sits inside a `max-width` query, or the base rule that query overrides, that task rewrites the block as base plus `min-width`. It leaves untouched blocks alone.
- A rewrite must not change the rendered layout at 360, 640, 768, 960, and 1280px. The PR includes before and after screenshots at those widths.
- Never mix `max-width` and `min-width` for the same selector in one file. detail.css switches row-expand to dialog at 768px, while everything else switches at 640px and 960px. That works today but is a third breakpoint; decide in Phase 1 wireframes whether to keep it.

---

## 4. Focus

| Token | Value |
|---|---|
| `--focus-ring` | `2px solid var(--color-focus)` |
| `--focus-offset` | `2px` (buttons, links), `3px` (detail.css today) |

Rule: every interactive element shows `outline: var(--focus-ring); outline-offset: var(--focus-offset);` on `:focus-visible`. Fields may keep the lime glow on top of it.

Gaps today:

- Inputs set `outline: none` and draw focus with `box-shadow`. Windows High Contrast / forced-colors mode drops box shadows, so focus disappears there. Use `outline: 2px solid transparent` at minimum, or the real outline.
- `.btn`, `.btn-ghost`, `.icon-close`, and the "add an event" button in the empty state have no focus style. They fall back to the browser default, which is hard to see on lime.
- Only detail.css sets `:focus-visible`, and only on the detail dialog controls.

---

## 5. Hardcoded values to replace with tokens

Change each when its file is next edited. Don't do a big-bang refactor.

| File | Selector | Value | Token |
|---|---|---|---|
| styles.css | `body` background | `#f4ffd4`, `#c5d8b8`, `#f3f7ee`, `#cfdcbc` | `--color-bg-glow`, `-shade`, `-top`, `-bottom` |
| styles.css | `.field input/select` | `10px`, `rgba(255,255,255,0.72)`, `0.75rem 0.9rem`, `0.98rem` | `--radius-sm`, `--color-field`, `--control-pad`, `--text-md` |
| styles.css | `.field input:focus` | `#fff`, `rgba(200,241,53,0.45)` | `--color-field-focus`, `--color-focus-glow` |
| styles.css | `.event-row` | `rgba(255,255,255,0.55)`, `blur(8px)` | `--color-surface`, `--blur-surface` |
| styles.css | `.event-row:hover` | `rgba(255,255,255,0.82)`, `rgba(31,42,24,0.28)` | `--color-surface-hover`, `--color-border-hover` |
| styles.css | `.btn`, `.category-pill` | `999px` | `--radius-pill` |
| styles.css | `.btn-primary:hover` | `#d8ff4f` | `--color-accent-hover` |
| styles.css | `.btn-register` | `#f4ffe8`; hover `#2c3b22` | `--color-on-brand`, `--color-brand-hover` |
| styles.css | `.empty`, `.error-state` | `rgba(255,255,255,0.35)` | `--color-surface-subtle` |
| styles.css | `.event-dialog` | `18px`, `#f7faf3` | `--radius-lg`, `--color-surface-raised` |
| styles.css | `::backdrop` | `rgba(18,22,15,0.45)`, `blur(3px)` | `--color-backdrop`, `--blur-backdrop` |
| styles.css | `.btn-clear` | `height: 2.7rem` | `--control-height` |
| styles.css | all | 15 font sizes, 22 spacing values, 3 durations | type, space, motion scales above |
| detail.css | `.field textarea` | duplicate of the input rule | merge with `.field input, .field select` |
| detail.css | `.event-row.is-expanded` | `rgba(255,255,255,0.9)`, `rgba(31,42,24,0.28)` | `--color-surface-active`, `--color-border-hover` |
| detail.css | `.detail-dialog` | `18px`, `#f7faf3`, backdrop again | as `.event-dialog` |
| local.css | `.field textarea`, `.detail-dialog`, `.event-detail` | third and fourth copies of the same rules, with different values | see 6.4 |
| local.css | `.event-row.is-expanded` | `rgba(255,255,255,0.88)` | `--color-surface-active` (0.9) |
| app.js | category pill | inline `style="margin-top:0.55rem"` | a class, e.g. `.event-main .category-pill { margin-top: var(--space-xs); }`. Inline styles also block a future strict CSP. |

---

## 6. Components

Each component lists its classes, its tokens, its states, and its accessibility notes. "Today" means the default branch unless a file is named.

### 6.0 Component source index

| Component | Source file (branch) | Selectors |
|---|---|---|
| Page shell, header | `styles.css` (default) | `body`, `.grain`, `.site-header`, `.brand`, `.brand a`, `.tagline`, `.header-actions`, `main` |
| Header actions (wrap) | `local.css` (`local-events`, pending) | `.header-actions` (adds `gap`, `flex-wrap`) |
| Filter bar | `styles.css` (default) | `.filters`, `.filters > .grow`, `.date-clear-row`, `.date-range`, `.clear-slot`, `.btn-clear` |
| Result count | `styles.css` (default) | `.board-meta`, `.board-meta p`, `#result-count` |
| Board and rows | `styles.css` (default) | `.board`, `.event-row`, `.event-row:hover`, `.event-name`, `.event-location`, `.meta-label`, `.meta-value`, `.deadline.warn .meta-value` |
| Row, expandable | `detail.css` (`filter-ui-submit-defaults`, pending) | `.event-row` (cursor), `.event-row a/button`, `.event-row.is-expanded`, `.event-row.is-expanded:hover`, `.event-row.is-expanded > :not(.event-main):not(.event-detail)` |
| Row, local variant | `local.css` (`local-events`, pending) | `.event-name-btn`, `.event-name-btn:hover`, `.event-place`, `.event-row`, `.event-row.is-expanded` |
| Expanded row detail (mobile) | `detail.css` and `local.css` (pending; conflicting) | `.event-detail`, `.detail-facts`, `.detail-actions`, `.detail-copy` / `.detail-description`, `.detail-kicker` (local only), `.detail-location`, `.detail-dismiss` |
| Category badge | `styles.css` (default) | `.category-pill`; inline `style` in `app.js` |
| Buttons | `styles.css` (default) | `.btn`, `.btn:hover`, `.btn-primary`, `.btn-primary:hover`, `.btn-ghost`, `.btn-register`, `.btn-register:hover`, `.icon-close`, `.empty button` |
| Form fields | `styles.css` (default) | `.field`, `.field em`, `.field input`, `.field select`, `:focus` on both |
| Textarea | `detail.css` and `local.css` (pending; two copies) | `.field textarea`, `.field textarea:focus` |
| Submit dialog | `styles.css` (default); `local.css` adds scrolling | `.event-dialog`, `.event-dialog::backdrop`, `.event-dialog form`, `.event-dialog header`, `.event-dialog h2`, `.form-grid`, `.span-2`, `.form-actions` |
| Form note | `styles.css` (default) | `.form-note`, `.form-note[data-kind="error"]`, `.form-note[data-kind="ok"]` |
| Detail dialog (desktop) | `detail.css` (pending) | `.detail-dialog`, `::backdrop`, `.detail-sheet`, `.detail-top`, `.detail-heading`, `.detail-dialog h2`, `.detail-dialog .icon-close`, `:focus-visible` rules, `[hidden]` rule |
| Detail dialog (local) | `local.css` (pending) | `.detail-dialog`, `::backdrop`, `.detail-card`, `.detail-card header`, `.detail-dialog h2` |
| Empty and error states | `styles.css` (default) | `.empty`, `.error-state` |
| Entrance motion | `styles.css` (default) | `@keyframes rise` |
| Themes | `themes/*.css` (pending) | `[data-theme="<name>"] …` |

### 6.1 Buttons

| Variant | Class | Fill / text | Use |
|---|---|---|---|
| Primary | `.btn.btn-primary` | `--color-accent` / `--color-on-accent` | One per view: "Submit an event", "Submit for review" |
| Secondary (ghost) | `.btn.btn-ghost` | transparent / `--color-text`, `--color-border-strong` edge | "Cancel", "Clear filters" |
| Brand | `.btn.btn-register` | `--color-brand` / `--color-on-brand` | Outbound actions on a row: "Register". Rename to `.btn-brand` in Phase 1 and keep `.btn-register` as an alias. |
| Compact | `.btn-clear` (add `.btn-sm`) | modifier | Sits in the filter row, `--control-height` tall |
| Icon | `.icon-close` | transparent / `--color-text-muted` | Dialog close (×) |
| Text | `.empty button` (add `.btn-text`) | none / `--color-brand`, bold | Inline action in copy |

Base: pill radius, `--button-pad`, `--text-sm` bold, `--leading-control`, `gap: var(--space-2xs)`.

States: rest, hover (lift `-1px`, hover fill), `:focus-visible` (`--focus-ring`), active (no lift), disabled. **Disabled has no style today.** `app.js` sets `submitBtn.disabled = true` while the form submits, but the button still looks live and still lifts on hover. Add `.btn:disabled, .btn[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; transform: none; }` and keep the label readable. Disabled controls are exempt from contrast, but don't drop below 3:1 without reason.

A11y:
- `.icon-close` is a bare 1.6rem "×" with no padding, so its target is about 26px. Give it a 44×44px box (`--control-height` square). Its `aria-label="Close"` is right.
- Primary lime on the light page has only 1.20:1 edge contrast. That's allowed because the label identifies it, but never use a primary button without a text label.
- A link styled as a button stays an `<a>` (Register). An action stays a `<button>`.

### 6.2 Filters

Markup: `section.filters[aria-label="Filter events"]` holds Search (`.field.grow`), Category (select), and `.date-clear-row` (From/To in `.date-range`, plus `.clear-slot` with the compact ghost button).

Layout (mobile first, as it should be written):
- Base: one column, `gap: var(--space-sm)`.
- `>= --bp-sm`: Search and Category side by side. Dates and Clear on the next row.
- `>= --bp-lg`: Search 1.6fr, Category 1fr. Dates in a 2-up grid with Clear beside them.

Behavior: filtering is live and updates `#result-count`. Clear resets all four fields.

A11y:
- Every control has a visible `<label>`. Keep it that way. No placeholder-only fields.
- `#board` carries `aria-live="polite"`. A screen reader then reads out the whole re-rendered list on every keystroke. Move `aria-live` (or `role="status"`) to `#result-count`, and take it off `#board`.

### 6.3 Event row (card)

Classes: `article.event-row` > `.event-main` (`.event-name` or `.event-name-btn`, `.event-location` or `.event-place`, `.category-pill`), three meta cells (`.meta-label` + `.meta-value`), `.event-actions`.

Tokens: `--color-surface`, `--color-border`, `--radius-md`, `--blur-surface`, padding `var(--space-lg)`, gap `var(--space-md)`; board gap `var(--space-xs)`.

Layout: base one column. `>= --bp-sm` two columns, with `.event-main` and `.event-actions` spanning the row. `>= --bp-lg` uses `minmax(0,1.5fr) repeat(4, minmax(0,0.85fr)) auto`.

States: rest, hover (`--color-surface-hover`, `--color-border-hover`, lift `-2px`), expanded (`.is-expanded`: `--color-surface-active`, no lift, meta cells hidden, `.event-detail` shown), deadline warning (`.deadline.warn`).

Two versions of the event name exist:
- `.event-name` (`p`, default branch): not interactive.
- `.event-name-btn` (local.css): a real `<button>`, which is the keyboard path into the detail view. **Use this.** On `filter-ui-submit-defaults`, detail.css makes the whole `.event-row` clickable with `cursor: pointer`, and `app.js` puts `aria-expanded` on the `<article>` itself. An `<article>` has no tabindex and no button role, so keyboard users have no way in, and `aria-expanded` is not valid on that role. Click on the row is a mouse shortcut. The button is the accessible control, with `aria-expanded` on mobile (row expands) and `aria-haspopup="dialog"` on desktop.

Location line: `.event-location` is muted 0.9rem. local.css `.event-place` is ink, semibold, 0.92rem. Pick one in Phase 1. Recommendation: `.event-place`, because location is a primary scan field.

### 6.4 Event detail (expanded row and dialog)

Pattern from detail.css: below 768px the row expands in place (`.event-detail`). From 768px up the event opens in `dialog.detail-dialog`.

detail.css and local.css each define this component, with different values. Canonical values:

| Property | detail.css | local.css | Canonical |
|---|---|---|---|
| `.event-detail` gap | 0.9rem | 0.75rem | `--space-sm` |
| `.detail-facts` columns | 3 up, `auto-fit minmax(8.5rem,1fr)` under 768px | 2 up, 1 under 640px | `repeat(auto-fit, minmax(8.5rem, 1fr))` at every width |
| Dialog width | `min(40rem, 100vw - 2rem)` | `min(560px, 100vw - 2rem)` | `min(40rem, 100vw - 2rem)`. The submit dialog stays 560px (35rem). |
| Dialog max height | `min(42rem, 100vh - 2rem)` | `min(720px, 100vh - 2rem)` | `min(42rem, 100dvh - 2rem)` (`dvh` so the mobile URL bar doesn't hide the footer) |
| Dialog h2 | 1.7rem, line 1.15 | 1.55rem | `--text-2xl`, `--leading-snug` |
| Body copy | `.detail-copy`, 1.02rem, 1.55, 65ch | `.detail-description` | `.detail-copy`, `--text-md`, `--leading-prose`, `--measure-prose` |
| Sheet class | `.detail-sheet` | `.detail-card` | `.detail-sheet` |

local.css adds `.detail-kicker` (muted, semibold line above the facts). Keep it as an optional slot.

### 6.5 Dialog

Classes: `dialog.event-dialog` (submit), `dialog.detail-dialog` (detail). Both share one base. Make it a single `.dialog` class in Phase 1, and keep the two names as modifiers.

Tokens: `--color-surface-raised`, `--color-border`, `--radius-lg`, `--shadow-dialog`, `--color-backdrop`, `--blur-backdrop`; padding `var(--space-xl)`; header gap `var(--space-md)`, header margin `var(--space-lg)`.

Anatomy: `header` (h2 + `.icon-close`), body, `footer.form-actions` (right-aligned, `gap: var(--space-xs)`; secondary first, primary last).

Behavior and a11y:
- Open with `showModal()` so focus is trapped, Esc closes, and the page behind is inert. Return focus to the opener on close.
- Give the dialog `aria-labelledby` pointing at its h2. `#detail-dialog` already does (`detail-title`) on both branches. `#event-dialog` does not, on any branch.
- `max-height` plus `overflow: auto` (local.css adds this to `.event-dialog`; detail.css has it on `.detail-dialog`). Both dialogs need it: on a short phone the submit form is taller than the screen.
- `overscroll-behavior: contain` (detail.css) on both.

### 6.6 Badges

| Badge | Class | Tokens | Notes |
|---|---|---|---|
| Category | `.category-pill` | `--color-brand` ground, `--color-accent` text, `--radius-pill`, `--text-2xs` bold caps, `--tracking-caps`, padding `var(--space-3xs) var(--space-xs)` | 11.47:1. Text only, never color-coded per category, which keeps it accessible. |
| Closes soon | `.badge-warn` (**new**) | `--color-danger` text on `--color-surface-raised`, or a danger edge | Needed to fix the 1.4.1 failure in 1.4. Text: "Closes soon". |

Future status badges (pending, published, rejected) come in Phase 1 and must pair color with a word.

### 6.7 Form fields

Classes: `label.field` wrapping a `span` label and the control. `.field em` is the "(optional)" hint. `.span-2` spans both grid columns.

Controls: `input`, `select`, `textarea` (detail.css and local.css). One shared rule for all three:

- `--color-field` background, `1px solid var(--color-border-strong)` (**changed**; see 1.3), `--radius-sm`, `--control-pad`, `--text-md` at `--weight-medium` (**changed** from 0.98rem), `--color-text`.
- Textarea adds `resize: vertical; min-height: 6.5rem; line-height: var(--leading-body)`.
- Label: `--text-2xs`, semibold, uppercase, `--tracking-caps`, `--color-text-muted`; gap to control `var(--space-2xs)`.

States: rest, hover (none today; optional `--color-border-hover`), focus (border `--color-focus`, `--color-field-focus` background, lime glow, plus outline per section 4), invalid, disabled.

**Invalid is not defined today.** The form relies on the browser's own required-field bubbles and one note at the bottom. Add:
- `[aria-invalid="true"]` gets a `--color-danger` border.
- Per-field message in `.field-error` (`--text-sm`, `--color-danger`), linked by `aria-describedby`.
- Don't style `:invalid` alone, because it fires before the user has typed anything.

Form grid: `.form-grid` is one column at base, and two from `--bp-sm` up, with `gap: var(--space-sm)`.

Hints: the "(optional)" `em` goes to full `--color-text-muted` with no opacity (fixes 3.23:1). Mark required fields with the `required` attribute. Visually, the system marks the optional ones, which matches the copy today.

### 6.8 Form note (inline status)

`p.form-note[data-kind]`: `--text-sm`, margin-top `var(--space-sm)`.

| `data-kind` | Color | Ratio on dialog |
|---|---|---|
| `error` | `--color-danger` | 6.23 |
| `ok` | `--color-success`, semibold | 14.20 |

Add `role="status"` (ok) or `role="alert"` (error) so screen readers announce it. Today `#form-note` is just shown or hidden.

### 6.9 Empty state

`.empty`: `--space-2xl` by `--space-lg` padding, centered, `--color-text-muted`, `1px dashed var(--color-border)`, `--radius-md`, `--color-surface-subtle`.

Copy today: result count "No events match these filters." and panel "Try clearing filters, or add an event." with an inline `.btn-text`.

Contrast: today's muted on this panel is 4.40:1 and **fails**. It passes at 5.85:1 with the new `--color-text-muted`.

### 6.10 Loading state

Today: `#result-count` reads "Loading events…" and `#board` is empty. There is no skeleton and no spinner.

System:
- Keep the text in `#result-count`, which becomes the live region (see 6.2).
- Set `aria-busy="true"` on `#board` while loading.
- Optional skeleton rows: `.event-row.is-skeleton`, with blocks in `--color-bg-alt` and no shimmer when `prefers-reduced-motion` is set. Only show them after about 300ms, so a fast load doesn't flash.

### 6.11 Error state

`.error-state` shares the `.empty` panel. Copy today: result count "Could not load events." and panel "Something went wrong loading the board."

Gaps: there is no retry. Add a `.btn-ghost` "Try again" button that re-runs the load. Write copy in `docs/design/phase-1/`. Muted text fails here the same way it does in the empty state, and passes with the new token.

Submit errors use the form note (6.8), not this panel.

### 6.12 Local board pieces (`local-events`, pending merge via P0-ORC-1 PRs)

`public/local.html` is a second page. It loads `styles.css` and then `local.css`, and reuses the board's shell, filters, rows, dialogs, and states. Differences:

| Piece | Source | Notes |
|---|---|---|
| Header nav | `local.html` `.header-actions`: `a.btn.btn-ghost` "Board" plus `.btn-primary` "Submit a local event"; `local.css` `.header-actions { gap; flex-wrap }` | First cross-page nav. On the same branch, `index.html` links back with `a.btn.btn-ghost` "Local". Two ghost-button links are a stopgap. Phase 1 wireframes decide the nav pattern. |
| Filter bar, four controls | `local.html` `.filters`: Search, Category, Region, City, then the date row | No new CSS. The two-column `.filters` grid places four controls as 2×2 on desktop. That works, but it is not designed. Wireframe it in Phase 1. |
| Event name as a button | `local.css` `.event-name-btn` | The keyboard path into the detail (see 6.3). `local.js` puts `aria-expanded` on the `<article>`, not on the button. Move it to the button. |
| Place line | `local.css` `.event-place` | City, region, and location, joined by `placeLine()` in `local.js`. `--color-text` semibold, `--text-sm`. |
| Expanded row | `local.css` `.event-detail`, `.detail-kicker`, `.detail-description`, `.detail-facts`, `.detail-actions` | Same pattern as detail.css. Canonical values are in 6.4. |
| Detail dialog | `local.html` `#detail-dialog > .detail-card`; `local.css` `.detail-dialog`, `.detail-card` | Same component as the detail.css dialog. Use `.detail-sheet` (6.4). |
| Submit form, extra fields | `local.html` `#event-form`: City (required), Region with `<datalist>`, Description `<textarea maxlength="600">`, More info URL | Textarea styled per 6.7. Validation for these fields is `public/lib/validate-local-submission.js` (owned by the API owner). No CSS here. |
| Submit dialog scroll | `local.css` `.event-dialog { max-height; overflow: auto }` | Needed on the main board too (6.5). |

### 6.13 Event detail behavior (both boards)

Decided 2026-12-04 to settle QA-P0-04 (`docs/qa/phase-0.md` §7). Both boards implement this exactly, in P0-FE-2. "Opener" means the event's `.event-name-btn`.

| Behavior | Intended | Main today (`filter-ui-submit-defaults`) | Local today (`local-events`) |
|---|---|---|---|
| Treatment | Below `--bp-md` (768px, `usesDesktopDetail()`): expand the row in place. From 768px: modal `#detail-dialog`. | same | same |
| URL on open | `?event=<id>` with `history.pushState`, so Back closes the detail. Switching straight from one open event to another uses `replaceState`, so detail views don't stack. | `replaceState` (Back leaves the page) | `pushState` |
| URL on close (close button, Esc, backdrop, toggle) | If the current entry is one we pushed (`history.state?.eventId`), call `history.back()`. Otherwise (opened from a deep link), use `replaceState` to drop `event`. Either way, closing never adds a history entry. | `replaceState` | `pushState` (each close adds an entry) |
| Back / Forward | `popstate` reads `?event=` and opens or closes to match | not handled | handled |
| Second activation of the opener | Toggles: closes the expanded row. `aria-expanded` follows. | ignored | toggles |
| Backdrop click (dialog) | Closes the detail dialog. **Not** the submit dialog: a stray click there would lose typed input. | doesn't close | closes |
| Esc | Closes the dialog (native). Collapses an expanded row when focus isn't in an input, select, or textarea. | both | dialog only |
| Focus on close | Back to the opener, found by event id after re-render. If it's no longer rendered, `#result-count`. See the P0-FE-2 change list, item B. | not handled | not handled |
| Viewport crosses 768px with a detail open | The detail **stays open** and changes treatment (dialog to expanded row, or back). The URL is unchanged. Nothing is announced. | dialog closes and `?event=` is cleared (QA-P0-02) | same bug |
| Deep link to an unknown id | No detail. Drop `event` with `replaceState` and show the "isn't on the board" notice (`docs/design/phase-1/board-states.md` §3.7; until Phase 1, drop it silently). | keeps `?event=` | drops it silently |
| Deep link to an event that is loaded but hidden by the current filters | Open it in the **dialog at any width**, because there is no row to expand. Closing returns focus to `#result-count`. | dialog on desktop, nothing on narrow screens | same as main (`applyDetail` looks up `loadedEvents` without a visibility check) |

**Implementation note for QA-P0-02.** `HTMLDialogElement.close()` fires `close` asynchronously, so a flag set before the call and cleared right after it has already reset when the handler runs. Use a one-shot flag that the handler itself consumes:

```js
let programmaticClose = false;
function closeDialogQuietly() {
  if (!detailDialog.open) return;
  programmaticClose = true;
  detailDialog.close();
}
detailDialog.addEventListener("close", () => {
  if (programmaticClose) { programmaticClose = false; return; }
  dismissDetail(); // user closed it with Esc; buttons and backdrop call dismissDetail() directly
});
```

Also reset `programmaticClose = false` in `showModal()` paths, so a close that never fired can't swallow the next real one.

---

## 7. Themes

The 16 theme files (`public/themes/*.css`, about 200 lines each) define **no** custom properties and read none. Each one restyles every selector under `[data-theme="name"]` with literal values, including its own fonts, colors, and sizes. Because of that, a change to a component means 16 edits, and nothing guarantees a theme passes contrast.

For PT-ENG-1, the contract is:

1. A theme is a set of overrides for the **color tokens** in section 1, plus `--font-display` and `--font-body`, on `[data-theme="name"]`. It may also override `--radius-*`, `--shadow-dialog`, and `--grain-opacity`.
2. Spacing, type scale, breakpoints, and focus behavior are not themeable. They are layout and accessibility.
3. Each theme must pass every text and non-text pair in 1.3 using its own values. That check should be a test: a script that reads the theme's tokens and computes the ratios.
4. The current themes move onto the contract one at a time in Phase T. Until then they keep working as they are.
5. **Derived tokens resolve where they are declared** (found by QA). A custom property such as `--color-success: var(--color-brand)` is computed on the element that declares it. Descendants inherit the computed value, not the formula. If the derived tokens lived only on `:root`, a theme on a descendant element (the gallery uses `<div data-theme="frost">`) that overrides `--color-brand` would **not** change `--color-success`, `--color-focus`, `--focus-ring`, or any deprecated alias (`--lane`, `--muted`, `--line`, …). Rule:
   - **Base tokens** (literal values) are declared on `:root`. A theme overrides only base tokens.
   - **Derived tokens and deprecated aliases** (anything defined with `var()`) are declared on `:root, [data-theme]`, so they re-resolve inside every theme scope. Section 8 is split this way.
   - A theme never redeclares a derived token, so the derived list stays in one place.
   - `data-theme` works on `<html>` and on any descendant (the gallery). PT-QA-1 tests a descendant-scoped theme: override `--color-brand` on `[data-theme]` and check that `--color-success`, `--focus-ring`, and `--lane` follow it.

---

## 8. Root block

This is the target token block for `styles.css`. It is not applied yet. The first FE task that edits `styles.css` adds it. There are two blocks: base tokens on `:root`, then derived tokens and aliases on `:root, [data-theme]` (section 7, rule 5).

```css
:root {
  /* color */
  --color-text: #12160f;
  --color-text-muted: #4a5842;
  --color-bg: #e8efe2;
  --color-bg-alt: #d5e0cc;
  --color-bg-glow: #f4ffd4;
  --color-bg-shade: #c5d8b8;
  --color-bg-top: #f3f7ee;
  --color-bg-bottom: #cfdcbc;
  --color-surface: rgba(255, 255, 255, 0.55);
  --color-surface-hover: rgba(255, 255, 255, 0.82);
  --color-surface-active: rgba(255, 255, 255, 0.9);
  --color-surface-subtle: rgba(255, 255, 255, 0.35);
  --color-surface-raised: #f7faf3;
  --color-field: rgba(255, 255, 255, 0.72);
  --color-field-focus: #ffffff;
  --color-brand: #1f2a18;
  --color-brand-hover: #2c3b22;
  --color-on-brand: #f4ffe8;
  --color-accent: #c8f135;
  --color-accent-hover: #d8ff4f;
  --color-on-accent: #15200c;
  --color-danger: #a33a2a;
  --color-border: rgba(18, 22, 15, 0.14);
  --color-border-strong: rgba(18, 22, 15, 0.5);
  --color-border-hover: rgba(31, 42, 24, 0.28);
  --color-backdrop: rgba(18, 22, 15, 0.45);
  --color-focus-glow: rgba(200, 241, 53, 0.45);

  /* type */
  --font-display: "Syne", system-ui, sans-serif;
  --font-body: "DM Sans", system-ui, sans-serif;
  --text-2xs: 0.75rem;
  --text-xs: 0.875rem;
  --text-sm: 0.92rem;
  --text-md: 1rem;
  --text-lg: 1.05rem;
  --text-xl: 1.15rem;
  --text-2xl: 1.6rem;
  --text-display: clamp(2rem, min(max(2.6rem, 7vw), 12vw - 0.4rem), 4.4rem);
  --weight-regular: 400;
  --weight-medium: 500;
  --weight-semibold: 600;
  --weight-bold: 700;
  --weight-black: 800;
  --leading-tight: 0.95;
  --leading-snug: 1.15;
  --leading-control: 1.2;
  --leading-body: 1.45;
  --leading-prose: 1.55;
  --tracking-display: -0.04em;
  --tracking-heading: -0.03em;
  --tracking-title: -0.02em;
  --tracking-caps: 0.04em;
  --measure-prose: 65ch;

  /* space */
  --space-3xs: 0.2rem;
  --space-2xs: 0.35rem;
  --space-xs: 0.6rem;
  --space-sm: 0.85rem;
  --space-md: 1rem;
  --space-lg: 1.25rem;
  --space-xl: 1.4rem;
  --space-2xl: 2.5rem;
  --space-3xl: 4rem;
  --page-gutter: clamp(1.25rem, 4vw, 3.5rem);
  --control-pad: 0.75rem 0.9rem;
  --control-height: 2.75rem;
  --button-pad: 0.8rem 1.2rem;
  --button-pad-compact: 0.55rem 0.85rem;

  /* shape and effects */
  --radius-sm: 10px;
  --radius-md: 14px;
  --radius-lg: 18px;
  --radius-pill: 999px;
  --shadow-dialog: 0 18px 40px rgba(18, 22, 15, 0.12);
  --blur-surface: 8px;
  --blur-backdrop: 3px;
  --grain-opacity: 0.35;

  /* motion */
  --duration-fast: 0.15s;
  --duration-base: 0.2s;
  --duration-enter: 0.7s;
  --stagger: 0.04s;
  --ease: ease;

  /* focus */
  --focus-offset: 2px;
}

/* Derived tokens and aliases. Declared on every theme scope so they
   re-resolve against that scope's base tokens. Themes never set these. */
:root,
[data-theme] {
  --color-success: var(--color-brand);
  --color-focus: var(--color-brand);
  --focus-ring: 2px solid var(--color-focus);

  /* deprecated aliases: remove after every file uses the new names */
  --ink: var(--color-text);
  --paper: var(--color-bg);
  --paper-2: var(--color-bg-alt);
  --lane: var(--color-brand);
  --signal: var(--color-accent);
  --signal-ink: var(--color-on-accent);
  --muted: var(--color-text-muted);
  --line: var(--color-border);
  --danger: var(--color-danger);
  --shadow: var(--shadow-dialog);
  --radius: var(--radius-md);
}
```

## 9. Summary of failures to fix

| # | Issue | WCAG | Fix | Section |
|---|---|---|---|---|
| 1 | Muted text 3.77 to 4.40:1 on the page shade and empty/error panels | 1.4.3 | `--color-text-muted: #4a5842` | 1.3 |
| 2 | "(optional)" hint at 75% opacity, 2.57 to 3.23:1 | 1.4.3 | remove the opacity | 6.7 |
| 3 | Placeholder color unset, about 4.13:1 | 1.4.3 | `::placeholder` uses muted | 1.3 |
| 4 | Input and ghost-button borders 1.34 to 1.78:1 | 1.4.11 | `--color-border-strong` | 1.3 |
| 5 | Deadline warning is color only | 1.4.1 | "Closes soon" badge | 1.4, 6.6 |
| 6 | Focus is box-shadow only on fields, browser default on buttons, and lost in forced-colors mode | 2.4.7, 1.4.11 | `--focus-ring` on `:focus-visible` everywhere | 4 |
| 7 | Clickable `<article>` with no keyboard path (detail.css) | 2.1.1 | `.event-name-btn` as the control | 6.3 |
| 8 | Whole board is a live region | 4.1.3 (noise) | live region on `#result-count` | 6.2 |
| 9 | Form note isn't announced | 4.1.3 | `role="status"` / `role="alert"` | 6.8 |
| 10 | Submit dialog has no accessible name | 4.1.2 | `aria-labelledby` | 6.5 |
| Advisory | Inputs at 15.68px zoom the page on iOS | mobile | `--text-md` | 2.2 |
| Advisory | Close button target is about 26px | 2.5.5 (AAA) | 44px box | 6.1 |
| Advisory | No reduced-motion handling | 2.3.3 (AAA) | media query | 3.4 |
| Advisory | Media queries are desktop first | house rule | `min-width` rewrite | 3.5 |
