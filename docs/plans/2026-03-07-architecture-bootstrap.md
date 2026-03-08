# NurtureBio Architecture Bootstrap

## Goal

Stand up a fully-styled CSS architecture using CUBE methodology:
cascade layers, design tokens, global base styles, composition
primitives, a named interaction vocabulary, and lint enforcement.
After loading the stylesheets, a page with zero classes should already
look good — readable typography, proper spacing, correct colors.

## Principles

1. **The cascade does the heavy lifting.** Global styles on base HTML
   elements handle typography, color, spacing, and rhythm. By the
   time you write a block, most of the styling is already done.
   (Bell: "By the time you get down to the block level, most of
   your styling has actually been done.")

2. **Intent before implementation.** Name what something means
   (data-status="error") before deciding what it looks like
   (color: var(--color-danger)). The name survives redesigns.
   The color doesn't.

3. **Enforce, don't document.** Every architectural rule that can
   be checked by a linter must be. Convention is memory. Lint is law.

4. **Earn complexity.** No utility until 2+ blocks use the same
   single-property override. No abstraction until the concrete
   pattern repeats.

---

## How CSS Decides Who Wins

When two CSS rules try to style the same element, the browser
uses three tiebreakers, checked in order:

**1. Layer.** A rule in a later `@layer` beats a rule in an
earlier one, regardless of everything else. This is the nuclear
option — it overrides specificity and source order.

**2. Specificity.** If two rules are in the same layer, the more
specific selector wins. `.card[data-status="error"]` beats `.card`
because the attribute selector adds weight. But
`.hover-lift:hover` has the *same* specificity as
`.card[data-status="error"]` — both are two selectors. Tie.

**3. Source order.** If layer and specificity are both tied,
whichever rule appears last in the stylesheet wins. This is
fragile. Rearrange your imports and things break silently.

The `@layer` declaration tells the browser, upfront, which
categories of rules outrank which. A rule in the `exceptions`
layer always beats a rule in the `utilities` layer, always beats
`blocks`, always beats `composition`. No ties, no ambiguity, no
silent breakage from import reordering.

Without `@layer`, the only tools are specificity (write more
specific selectors) and source order (hope your files load right).
People used `!important` as an escape hatch, but that creates an
arms race. `@layer` makes the priority order explicit and
permanent.

This is why exceptions cannot live in the same file as blocks.
If they share a layer, a utility hover effect and a data-driven
error state have equal specificity, and source order decides which
one the user sees. Put them in separate layers and the data always
wins — which is the whole point of an architecture that separates
data from presentation.

---

## Architecture: Seven Files, Seven Layers

There are seven CSS files. The order is not alphabetical, not
arbitrary, and not negotiable. Each file depends on the one
before it, and the browser enforces priority through `@layer`.

```
@layer reset, tokens, globals, composition, blocks, utilities, exceptions;
```

That line says: "Here are seven buckets. Exceptions beat
utilities beat blocks beat composition beat globals beat tokens
beat reset. Always."

### 1. `reset.css` — the level playing field

Depends on: nothing.

Strips browser defaults. Box-sizing, margin zero, font inheritance.
This file is the same in every project. It has no opinions, no
tokens, no knowledge of what application it serves. You copy it
wholesale and never touch it.

### 2. `tokens.css` — every raw value, in one place

Depends on: nothing.

A flat file of custom properties on `:root`. Raw values at the top
(`--neutral-50: #F3F3F7`), intent-based aliases below
(`--color-surface: var(--neutral-50)`). Aliases reference raw values
for maintainability — change one hex, reskin the app. The cascade
layers handle enforcement.

This file has no selectors. No rulesets. Just declarations. It
sits between reset and globals because globals needs to reference
it. It sits after reset because tokens are opinions, and reset
has none.

### 3. `globals.css` — what bare HTML looks like

Depends on: tokens.

The first file that makes project-specific decisions. It applies
tokens to base HTML elements: body gets the font, headings get
sizes, links get the brand color, focus gets a ring. After this
file loads, a page with zero classes already looks good.

This is not a CUBE layer — CUBE has four letters, and this isn't
one of them. It's the CSS foundation that CUBE sits on top of.
It's separate from reset because reset doesn't know tokens exist.
It's separate from tokens because tokens are declarations and
globals applies them. The three files can't merge without
breaking the dependency chain.

### 4. `composition.css` — Composition (the C)

Depends on: tokens.

Layout primitives from Every Layout: flow, stack, cluster, grid,
sidebar, center, region. Geometry only — display, flex, grid, gap,
margin, padding. Never color, background, shadow, or font.

Comes after globals so composition classes override global element
styles. When a heading inside a `.stack` needs different spacing
than the global `* + *` rule, composition wins.

### 5. `blocks.css` — Block (the B)

Depends on: tokens, composition.

Component-scoped styles: card, badge, button, input, table. By the
time globals, composition, and utilities have done their work,
blocks are tiny. A card is padding, border-radius, and a border.
That's it.

Comes after composition so block-specific layout overrides
composition defaults when a component needs its own internal
structure.

### 6. `utilities.css` — Utility (the U)

Depends on: tokens.

Two kinds: token appliers (`.text-caption`, `.surface-raised`) and
the named interaction vocabulary (`.hover-lift`, `.status-tinted`,
`.active-press`). One job each.

Comes after blocks so utilities override block defaults. You write
`.card` with its default appearance, then add `.hover-lift` to
layer on behavior. If blocks came after utilities, the block would
always win and utilities would be dead code.

### 7. `exceptions.css` — Exception (the E)

Depends on: tokens, utilities.

The only place where data drives visuals. Every selector targets
a `[data-*]` attribute. Exceptions set `--status-color`, which
utilities like `.status-tinted` consume.

Last because exceptions are the final word. When
`data-status="error"` is set, it overrides everything — the
block's default, the utility's default, everything. If exceptions
weren't last, a lower-priority rule could override a data-driven
state, and the whole point of separating data from presentation
falls apart.

### `index.css` — the entry point

```css
@layer reset, tokens, globals, composition, blocks, utilities, exceptions;

@import "./reset.css" layer(reset);
@import "./tokens.css" layer(tokens);
@import "./globals.css" layer(globals);
@import "./composition.css" layer(composition);
@import "./blocks.css" layer(blocks);
@import "./utilities.css" layer(utilities);
@import "./exceptions.css" layer(exceptions);
```

The first line declares the priority order. The imports assign
each file to its layer. This is the only file that knows about
layers — everything else is just CSS.

### What a page author actually sees

A component imports `index.css` once (typically in `main.tsx`):

```tsx
import "./styles/index.css";
```

After that, they never write `@layer` or `@import`. They write
HTML with classes and data-attributes:

```tsx
// src/pages/ExperimentList.tsx

export function ExperimentList({ experiments }) {
  return (
    <main className="center">
      <div className="region">
        <div className="stack">
          <h1>Experiments</h1>
          <p>Gene expression analysis results.</p>

          <div className="grid">
            {experiments.map(exp => (
              <article key={exp.id} className="card hover-lift surface-raised">
                <div className="flow">
                  <h3>{exp.name}</h3>
                  <p className="text-caption">{exp.description}</p>

                  <div className="cluster">
                    <Badge status={exp.status} className="status-tinted">
                      {exp.status}
                    </Badge>
                    <span className="text-caption color-muted">
                      {exp.date}
                    </span>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
```

Nothing in this file references a color, a font size, a shadow,
or a hex value. Every visual decision is a class name or a
data-attribute. Here's what each layer contributed:

| What you see in the code | Which layer handled it |
|--------------------------|----------------------|
| `<h1>`, `<h3>`, `<p>` just work — right font, right size, right color | **globals** — base element styles |
| `.center` constrains width, `.region` adds section padding | **composition** — layout geometry |
| `.stack` spaces children vertically, `.grid` makes columns | **composition** — layout geometry |
| `.flow` adds rhythm between siblings | **composition** — layout geometry |
| `.card` adds padding, border-radius, border | **block** — component details |
| `.hover-lift` elevates the card on hover | **utility** — named interaction |
| `.surface-raised` gives it a white background + shadow | **utility** — token applier |
| `.status-tinted` tints the badge | **utility** — reads `--status-color` contract |
| `.text-caption`, `.color-muted` | **utility** — token appliers |
| `data-status="active"` on the Badge | **exception** — sets `--status-color: var(--color-success)` |

The page author's job is to pick the right class names and
set the right data-attributes. Seven CSS files make that
work. The page author touches zero of them.

### How to compose a real page

You don't create `.rna-seq-grid` or `.experiment-layout`.
You compose by nesting the primitives. Each one does one
thing, and nesting them builds the page:

```tsx
// An RNA-seq experiment results page

<main className="center">              {/* constrain width */}
  <div className="region">             {/* vertical section padding */}
    <div className="stack">            {/* space children vertically */}

      <h1>RNA-seq: {experiment.name}</h1>
      <p className="text-caption">{experiment.description}</p>

      {/* Summary stats in a horizontal row that wraps */}
      <div className="cluster">
        <Badge status={experiment.status} className="status-tinted">
          {experiment.status}
        </Badge>
        <span className="text-caption color-muted">
          {experiment.sampleCount} samples
        </span>
        <span className="text-caption color-muted">
          {experiment.geneCount} genes
        </span>
      </div>

      {/* Main content: table + sidebar */}
      <div className="sidebar">
        <div className="stack">        {/* left: stacked content */}
          <h2>Differential Expression</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Gene</th>
                <th>log2FC</th>
                <th>padj</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {genes.map(gene => (
                <tr key={gene.id}>
                  <td className="text-mono">{gene.symbol}</td>
                  <td>{gene.log2fc}</td>
                  <td>{gene.padj}</td>
                  <td>
                    <Badge status={gene.significance}
                           className="status-tinted">
                      {gene.significance}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="stack">        {/* right: sidebar */}
          <h3>QC Metrics</h3>
          <div className="card surface-raised">
            <div className="flow">
              <p>Mapping rate</p>
              <p className="text-heading">{experiment.mappingRate}%</p>
            </div>
          </div>
          <div className="card surface-raised">
            <div className="flow">
              <p>Duplication rate</p>
              <p className="text-heading">{experiment.dupRate}%</p>
            </div>
          </div>
        </div>
      </div>

    </div>
  </div>
</main>
```

No new CSS was written. The page is:

- `.center` > `.region` > `.stack` — centered, padded, vertically spaced
- `.cluster` — stats in a horizontal wrapping row
- `.sidebar` — table on the left, QC cards on the right
- `.card.surface-raised` with `.flow` — metric cards with rhythm
- `.table` — block with semantic tokens
- `.badge.status-tinted` with `data-status` — server state drives color

Every layout decision is a composition primitive. Every visual
decision is a utility or exception. The page author never opens
a CSS file.

**When do you write new CSS?** When a component needs
block-specific detail that no primitive covers — like a volcano
plot container with a fixed aspect ratio. That's a new block in
blocks.css. But the page layout is always composed from
primitives, never from domain-named CSS classes.

---

## The CSS Files (Already Created)

### `tokens.css` — Design Tokens

The only file where raw values live. Raw values at the top,
intent-based aliases below. Aliases reference raw values so
you can re-skin the app by changing hex values in one place.
The cascade layers handle which files can use what.

### `globals.css` — The Cascade Does the Work

Applies tokens to base HTML elements. After this file loads,
a classless page is already styled:

- `body` gets font, color, background from semantic tokens
- `h1`–`h4` get sizes from the type scale
- `* + *` establishes flow rhythm (lobotomized owl)
- `a` gets interactive color
- `:focus-visible` gets a ring
- `p` gets `max-width: 65ch` for readability
- `::selection` uses brand color

No classes. No components. Just the cascade.

### `composition.css` — Layout Primitives

Geometry only. From Every Layout:

| Primitive | Purpose | Custom property |
|-----------|---------|-----------------|
| `.flow` | Vertical rhythm between siblings | `--flow-space` |
| `.stack` | Vertical flex with gap | `--stack-gap` |
| `.cluster` | Horizontal flex, wrapping | `--cluster-gap` |
| `.grid` | Auto-fill responsive grid | `--grid-min`, `--grid-gap` |
| `.sidebar` | Main + sidebar layout | `--sidebar-width` |
| `.center` | Max-width + auto margins | `--center-max` |
| `.region` | Section vertical padding | uses `--space-section` |

If a page needs a layout that doesn't exist, add it here.
Never inline layout logic in blocks.

### `utilities.css` — Named Interaction Vocabulary

Two kinds of utilities:

**Token appliers** — apply one semantic token:
`.text-caption`, `.weight-bold`, `.surface-raised`,
`.radius-pill`, `.color-muted`

**Interaction vocabulary** — named behaviors, reusable across blocks:

| Utility | Behavior | Contract |
|---------|----------|----------|
| `.hover-surface` | Background highlights on hover | — |
| `.hover-lift` | Gains elevation on hover | — |
| `.hover-deepen` | Deepens existing shadow | — |
| `.hover-tint` | Text tints on hover | `--hover-color` |
| `.hover-fill` | Background fills on hover | `--hover-color` |
| `.active-press` | Scale-down on press | — |
| `.disabled-dim` | Half opacity, no interaction | — |
| `.toggle-on` | Tint + border from toggle color | `--toggle-color` |
| `.status-tinted` | Text + subtle bg from status | `--status-color` |
| `.status-solid` | Solid bg from status | `--status-color` |

**Custom property contracts:** The utility reads the property,
the consumer sets it on the element. This is how one utility
serves many colors without class proliferation.

```html
<!-- status-tinted reads --status-color, exception sets it -->
<span class="badge status-tinted" data-status="active">
  Active
</span>
```

In exceptions.css, the mapping:

```css
.badge[data-status="active"] { --status-color: var(--color-success); }
```

### `blocks.css` — Component Details (Tiny)

By the time globals, composition, and utilities have done their
work, blocks are small. A card block might only need:

```css
.card {
  padding: var(--space-block);
  border-radius: var(--radius-surface);
  border: 1px solid var(--color-border);
}
```

That's it. Background comes from `.surface-raised` utility.
Elevation comes from `.hover-lift` utility. Typography comes
from globals. Layout comes from `.flow` or `.stack` composition.

Rules:
1. Reference intent-based aliases, not raw values.
2. No `[data-*]` selectors — those belong in exceptions.
3. Hover/focus/active for the block itself goes here.
   Data-driven state goes in exceptions.
4. Prefer composition classes for layout over inline flex/grid.

### `exceptions.css` — Data-Attribute State Variations

The only place where data drives visuals. Every selector
targets a `[data-*]` attribute.

Intent vocabulary:

| Attribute | Values | Meaning |
|-----------|--------|---------|
| `data-status` | active, inactive, error, pending | Server-driven computation status |
| `data-state` | open, closed, loading, expanded | UI state |
| `data-variant` | primary, secondary, ghost | Visual variation |
| `data-priority` | low, medium, high, critical | Urgency level |

Each value maps to a named intent and sets `--status-color`
for the status utilities to consume:

```css
.badge[data-status="error"] {
  --status-color: var(--color-danger);
}

.badge[data-status="active"] {
  --status-color: var(--color-success);
}
```

---

## Phase 1: Project Scaffolding

### 1.1 Initialize the project

```bash
cd ~/Git/NurtureBioDemo
npm init -y
```

Install core dependencies:

```bash
npm install react react-dom stablekit.ts
npm install -D typescript vite @vitejs/plugin-react
npm install -D eslint stylelint vitest
npm install -D @testing-library/react @testing-library/jest-dom jsdom
```

### 1.2 TypeScript config

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "declaration": true,
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["src"]
}
```

### 1.3 Vite config

Create `vite.config.ts`:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": "/src" },
  },
});
```

### 1.4 Entry point

Create `index.html` at root, `src/main.tsx`, `src/App.tsx`.

`src/main.tsx` imports styles first:

```tsx
import "./styles/index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
```

The CSS files in `src/styles/` are already created and populated.

---

## Phase 2: Lint Enforcement

### 2.1 ESLint config

Create `eslint.config.js`:

```js
import { createArchitectureLint } from "stablekit/eslint";

export default createArchitectureLint({
  stateTokens: [],          // populate as design vocabulary grows
  variantProps: [],          // populate as createPrimitive components are built
  banColorUtilities: true,   // no Tailwind palette colors in className
  classNameBlocked: [],      // populate with firewalled primitive names
});
```

### 2.2 Stylelint config

Create `stylelint.config.js`:

```js
import { createStyleLint } from "stablekit/stylelint";

export default createStyleLint({
  functionalTokens: [],     // populate with status token prefixes
  runtimeTokens: [],         // populate with JS-set custom property prefixes
  files: ["src/**/*.css"],
});
```

### 2.3 Verify zero errors

```bash
npx eslint src/
npx stylelint "src/**/*.css"
```

Both must exit clean before proceeding.

### 2.4 Add npm scripts

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "lint": "eslint src/ && stylelint 'src/**/*.css'",
    "test": "vitest run"
  }
}
```

---

## Phase 3: Build Pages Top-Down

With the full CUBE stack loaded, build pages using the layers
in the order they were designed to be used:

### 3.1 Verify the classless baseline

Before writing any component, open a page with just HTML:

```tsx
<main>
  <h1>NurtureBio</h1>
  <p>Gene expression analysis platform.</p>
  <a href="/experiments">View experiments</a>
</main>
```

This should already look good. Readable font, proper color,
spaced headings, colored links, focus rings. If it doesn't,
fix globals.css — don't compensate in blocks.

### 3.2 Add composition for layout

Wrap content in layout primitives:

```tsx
<main class="center">
  <div class="region">
    <div class="stack">
      <h1>Experiments</h1>
      <div class="grid">
        {experiments.map(e => <ExperimentCard key={e.id} experiment={e} />)}
      </div>
    </div>
  </div>
</main>
```

### 3.3 Build blocks (they should be tiny)

A block only handles what globals + composition + utilities
don't cover. Example card block:

```css
/* blocks.css */
.card {
  padding: var(--space-block);
  border-radius: var(--radius-surface);
  border: 1px solid var(--color-border);
}
```

The component applies utilities for behavior:

```tsx
<article class="card hover-lift surface-raised">
  <div class="flow">
    <h3>{experiment.name}</h3>
    <p class="text-caption">{experiment.description}</p>
  </div>
</article>
```

### 3.4 Use createPrimitive for UI primitives

```ts
import { createPrimitive } from "stablekit";

export const Badge = createPrimitive("span", "badge", {
  status: ["active", "inactive", "error", "pending", "computing"],
});
```

```css
/* blocks.css */
.badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-element);
  padding-inline: var(--space-inline);
  padding-block: var(--space-1);
  border-radius: var(--radius-pill);
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
}
```

### 3.5 Map exceptions for data-driven state

```css
/* exceptions.css */
.badge[data-status="active"]   { --status-color: var(--color-success); }
.badge[data-status="error"]    { --status-color: var(--color-danger); }
.badge[data-status="pending"]  { --status-color: var(--color-warning); }
.badge[data-status="inactive"] { --status-color: var(--color-text-muted); }
```

The badge uses `.status-tinted` utility to consume `--status-color`:

```tsx
<Badge status="active" class="status-tinted">Active</Badge>
```

### 3.6 Wire StableKit for async data

Every data-dependent view gets StableKit wrappers:

```tsx
<LoadingBoundary loading={query.isLoading} exitDuration={150}>
  <StableText as="h2">{experiment.name}</StableText>
  <Badge status={experiment.status} class="status-tinted">
    <StableText>{experiment.status}</StableText>
  </Badge>
</LoadingBoundary>
```

---

## Phase 4: CI Enforcement

### 4.1 Pre-commit hook

```bash
npm run lint
npm test
```

### 4.2 CI pipeline checks

1. `npm run lint` — zero ESLint + Stylelint errors
2. `npm test` — all tests pass
3. Token boundary check — no raw value references outside tokens.css

### 4.3 Token boundary verification

```bash
# Should find ZERO hex values outside tokens.css:
grep -rn '#[0-9A-Fa-f]\{3,8\}' src/styles/ --include='*.css' | grep -v tokens.css
```

---

## Decision Log

| Decision | Rationale |
|----------|-----------|
| CUBE CSS methodology | Data-attribute exceptions match our Contract → Presentation model. The cascade does most of the work. |
| 7 cascade layers | reset → tokens → globals → composition → blocks → utilities → exceptions. Browser-enforced priority. |
| Globals layer | Base element styles so blocks stay tiny. A classless page should look good. |
| Every Layout composition | Intrinsic layout primitives. No breakpoints, no magic numbers. Browser decides. |
| Named interaction vocabulary | 11 utilities (hover-lift, status-tinted, etc.) prevent interaction fragmentation. |
| Custom property contracts | Utility reads `--status-color`, consumer sets it. One utility, many colors. |
| Flat token file | Raw values + intent aliases in one file. Cascade layers handle enforcement. |
| No Tailwind palette in JSX | Colors live in CSS, not in component classNames. |
| No optimistic updates | $1000+ per computation. UI must not predict outcomes. |
| StableKit for geometry | Layout shift in a data-dense app erodes trust. |

---

## Data Pipeline: Offline Profiling

### The Problem

Components need to know the shape of data before it arrives: how many
columns, how many distinct values, the longest string in a column.
Without this, geometry is either hardcoded (magic numbers that break
when data changes) or computed at render time (layout shift).

### The Solution: Build-Time Profile

A Python script profiles all Parquet files offline and writes a static
JSON manifest. The app imports this manifest synchronously — values
are available at module initialization, before any render or effect.

```
scripts/profile-parquet.py → src/data/profile.json → src/data/profile.ts → components
```

**Run the profiler after any data change:**

```bash
pipenv run python scripts/profile-parquet.py
```

The profiler reads from `public/data/*.parquet` and writes to
`src/data/profile.json`. It lives in `src/data/` (not `public/data/`)
because Vite bundles it as a static import — the profile is baked into
the JS bundle at build time. No network request, no async, no loading state.

### What the profiler captures

For every column in every Parquet file:

| Field | Type | When |
|-------|------|------|
| `type` | string | Always |
| `distinct` | number | Always |
| `values` | string[] | When distinct count <= 50 |
| `min`, `max` | number | Numeric columns |
| `max_length` | number | VARCHAR columns |
| `longest` | string | VARCHAR columns |

### Using the profile in components

```ts
import { columnValues, rowCount, longestValue } from "../data/profile";

// Available at module level — no hooks, no effects, no async
const TISSUE_CODES = columnValues("expression_wide", "tissue");
const LONGEST_GENE = longestValue("expression_wide", "gene_id");
```

These constants drive canvas geometry, grid column widths, and
StableKit `reserve` props. Because they resolve at import time,
components can compute exact layout before the first render.

### Data-Driven Geometry with StableKit

The profile feeds directly into StableKit components to pre-allocate
space:

```tsx
<SizeRatchet axis="width" resetKey={sortTissue}>
  <StableCounter
    value=""
    reserve={LONGEST_GENE}
    style={{ height: 0, overflow: "hidden" }}
  />
  {/* actual gene labels */}
</SizeRatchet>
```

`StableCounter` renders a hidden ghost node with the longest possible
value. `SizeRatchet` locks the width at its maximum. Together they
guarantee the column never resizes when data loads or filters change.

**The rule:** If a dimension depends on data content, it must come
from the profiler, not from a magic number or runtime measurement.

### Canvas Rendering (`src/lib/canvas.ts`)

Canvas-based visualizations (heatmaps, ChIP-seq signals) use a
separate color pipeline from the CSS theme:

- **Theme colors** (warm amber) — CSS tokens for UI chrome
- **Data colors** (blue scale) — `heatmapColor()` in canvas.ts

These must use different hues to avoid visual confusion between
UI decoration and data encoding. The heatmap uses blue
(`hsl(220-235)`) because the theme uses warm amber (`hsl(55-80)`).

### Nav Ejection Pattern

The sticky navbar ejects when the heatmap's sticky headers reach it,
using IntersectionObserver + CSS exception:

```tsx
// Sentinel div above the heatmap
<div ref={sentinelRef} />
```

```tsx
// Observer sets data-attribute on nav
navEl.setAttribute("data-state", isIntersecting ? "" : "ejected");
```

```css
/* exceptions.css */
.nav-header[data-state="ejected"] {
  transform: translateY(-100%);
}
```

JS sets state. CSS handles visuals. No inline z-index calculations.

---

## Checklist Before Writing Any Component

- [ ] Does the classless HTML already look reasonable? (If not, fix globals)
- [ ] Is the layout handled by composition primitives? (Not inline flex/grid in blocks)
- [ ] Does the block only contain leftover details? (Not typography, color, or layout)
- [ ] Are interaction behaviors named utilities? (hover-lift, not ad-hoc :hover rules)
- [ ] Are data-driven states in exceptions.css? (Not in blocks)
- [ ] Does the component use createPrimitive (if it's a UI primitive)?
- [ ] Is async data wrapped in LoadingBoundary?
- [ ] Are boolean state swaps using StateSwap, not ternaries?
- [ ] Does `npm run lint` pass with zero errors?
- [ ] Are data-dependent dimensions from the profiler, not magic numbers?
- [ ] Has `pipenv run python scripts/profile-parquet.py` been re-run after data changes?
- [ ] Are canvas data colors on a different hue from the CSS theme?

---

## References

### CUBE CSS

- [CUBE CSS — Official Docs](https://cube.fyi/)
- [CUBE Exceptions Layer](https://cube.fyi/exception.html)
- [Andy Bell — CUBE CSS](https://piccalil.li/blog/cube-css/)
- [CSS-Tricks — CUBE CSS](https://css-tricks.com/cube-css/)
- [Piccalilli Community — Why Data-Attributes?](https://community.piccalil.li/t/cube-why-data-attributes/185)
- [LogRocket — CUBE CSS Alternative Methodology](https://blog.logrocket.com/cube-css-alternative-css-methodology/)
- [Handoff — CUBE CSS Intro](https://handoff.design/css-architecture/cube-css-intro.html)
- [Smashing Podcast — Andy Bell on CUBE](https://www.smashingmagazine.com/2020/06/smashing-podcast-episode-19/)

### Data-Attributes for State

- [Crinkles — CSS Data-Attributes](https://crinkles.dev/writing/css-data-attributes/)
- [Stuff & Nonsense — Data-Attributes for Style Variations](https://stuffandnonsense.co.uk/blog/using-data-attributes-for-style-variations)
- [Dev.to — Binding CSS and JS with Data-Attributes](https://dev.to/kevtiq/binding-css-and-javascript-with-html-data-attributes-1pl0)

### CSS Cascade Layers

- [MDN — @layer](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@layer)
- [CSS-Tricks — Cascade Layers](https://css-tricks.com/css-cascade-layers/)
- [Smashing Magazine — Introduction to Cascade Layers](https://www.smashingmagazine.com/2022/01/introduction-css-cascade-layers/)
- [Miriam Suzanne — Cascade Layers](https://www.miriamsuzanne.com/2022/09/06/layers/)
- [CSS Cascade Layers Explainer (Oddbird)](https://css.oddbird.net/layers/explainer/)
- [CSS-Tricks — Organizing Design System Patterns with Layers](https://css-tricks.com/organizing-design-system-component-patterns-with-css-cascade-layers/)
- [Go Make Things — Public and Private Layers in a Design System](https://gomakethings.com/public-and-private-css-cascade-layers-in-a-design-system/)

### Design Token Enforcement

- [Atlassian — ESLint Plugin: Ensure Token Usage](https://atlassian.design/components/eslint-plugin-design-system/ensure-design-token-usage/)
- [Atlassian — No Unsafe Token Usage](https://atlassian.design/components/eslint-plugin-design-system/no-unsafe-design-token-usage/)
- [Atlassian — Use Tokens in Code](https://atlassian.design/foundations/tokens/use-tokens-in-code/)
- [MetaMask — ESLint Plugin Design Tokens](https://github.com/MetaMask/eslint-plugin-design-tokens)
- [Michael Mang — Linting Design Tokens with Stylelint](https://www.michaelmang.dev/blog/linting-design-tokens-with-stylelint/)
- [Martin Fowler — Design Token-Based UI Architecture](https://martinfowler.com/articles/design-token-based-ui-architecture.html)
- [GitLab — Design Tokens](https://design.gitlab.com/product-foundations/design-tokens/)

### CSS Architecture

- [Matthias Ott — How I Structure My CSS](https://matthiasott.com/notes/how-i-structure-my-css)
- [Brad Frost — CSS Architecture for Design Systems](https://bradfrost.com/blog/post/css-architecture-for-design-systems/)
- [Nue.js — Tailwind vs Semantic CSS](https://nuejs.org/blog/tailwind-vs-semantic-css/)
- [MaintainableCSS — Semantics](https://maintainablecss.com/chapters/semantics/)
- [CSS Guidelines (Harry Roberts)](https://cssguidelin.es/)
- [Cory Rylan — Resilient CSS APIs for Design Systems](https://coryrylan.com/blog/resilient-css-apis-design-systems)

### Layout Primitives

- [Every Layout](https://every-layout.dev/) — Stack, Cluster, Sidebar, Switcher, Grid, Center, Cover, Frame

### Font Metrics / Fallback Matching

- [Monica Dinculescu — Font Style Matcher](https://meowni.ca/font-style-matcher/)

### Design Systems & Tokens (General)

- [Frontside — Design Tokens and Components](https://frontside.com/blog/2021-01-15-design-tokens-and-components/)
- [Maxime Heckel — Building a Design System from Scratch](https://blog.maximeheckel.com/posts/building-a-design-system-from-scratch/)
- [The Design System Guide — Design Tokens](https://thedesignsystem.guide/design-tokens)
- [Nue.js — Design Systems](https://nuejs.org/docs/design-systems)
- [Feature-Sliced — Design Tokens Architecture](https://feature-sliced.design/blog/design-tokens-architecture)
