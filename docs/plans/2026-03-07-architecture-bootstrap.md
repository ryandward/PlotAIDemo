# NurtureBio Architecture Bootstrap

## Goal

Stand up a colorless, formless CSS architecture that enforces separation
of concerns through cascade layers, 3-tier design tokens, CUBE methodology,
and lint rules — before any brand, color, or component work begins.

## Principles

1. **The river, not the dam.** The UI never owns data. It captures
   snapshots. Every visual state is a reflection of server truth.

2. **Intent before implementation.** Name what something means
   (data-status="error") before deciding what it looks like
   (color: var(--color-danger)). The name survives redesigns.
   The color doesn't.

3. **Geometry before paint.** Every page must work in black and white
   with stable layouts before any color token is populated. If the
   layout breaks without color, the structure is wrong.

4. **Enforce, don't document.** Every architectural rule that can be
   checked by a linter must be. Convention is memory. Lint is law.

5. **Earn complexity.** No component tokens until a block has 3+ states.
   No utility until 2+ blocks use the same single-property override.
   No abstraction until the concrete pattern repeats.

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

The CSS files in `src/styles/` are already created. `index.css`
declares layer order and imports each file into its layer.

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

Both must exit clean before proceeding to Phase 3.

### 2.4 Add npm scripts

```json
{
  "scripts": {
    "dev": "vite",
    "build": "tsc && vite build",
    "lint": "eslint src/ && stylelint 'src/**/*.css'",
    "test": "vitest run",
    "audit:css": "node -e 'require(\"stablekit.ts/stylelint\").auditCSS(\"src/styles/index.css\")'"
  }
}
```

---

## Phase 3: Geometry Pass (Black & White)

Build the entire application layout with no colors. Every page,
every component, every data state — structurally complete in
monochrome.

### 3.1 Identify page layouts

For each page in the application, determine which composition
primitives it needs:

| Layout need | Composition class | Custom property |
|-------------|-------------------|-----------------|
| Vertical content flow | `.flow` | `--flow-space` |
| Stacked sections | `.stack` | `--stack-gap` |
| Horizontal button/tag groups | `.cluster` | `--cluster-gap` |
| Card grids, data grids | `.grid` | `--grid-min`, `--grid-gap` |
| Main + sidebar | `.sidebar` | `--sidebar-width` |
| Centered content column | `.center` | `--center-max` |
| Section vertical padding | `.region` | uses `--space-section` |

If a page needs a layout that doesn't exist, add it to
composition.css as a new named primitive. Do not inline layout
logic in blocks.

### 3.2 Build component shells

For each UI component (card, badge, table row, toolbar, modal):

1. Create a `createPrimitive` definition with variant props.
2. Add a block selector in `blocks.css` with geometry only
   (display, padding, gap, border-radius via semantic token).
3. Do NOT add colors, shadows, or backgrounds yet.
4. List every data-attribute the component will use in
   `exceptions.css` intent vocabulary comment.

Example — a computation status badge:

```ts
// src/components/ui/StatusBadge.ts
import { createPrimitive } from "stablekit";

export const StatusBadge = createPrimitive("span", "status-badge", {
  status: ["active", "inactive", "error", "pending", "computing"],
});
```

```css
/* blocks.css */
.status-badge {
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

At this point the badge renders as a transparent pill with
system-font text. No color. Structurally complete.

### 3.3 Wire StableKit for async data

Every data-dependent view gets StableKit wrappers:

```tsx
<LoadingBoundary loading={query.isLoading} exitDuration={150}>
  <StableText as="h2">{experiment.name}</StableText>
  <StatusBadge status={experiment.status}>
    <StableText>{experiment.status}</StableText>
  </StatusBadge>
</LoadingBoundary>
```

Verify: resize the browser, throttle the network, switch states.
Nothing should jump, shift, or reflow.

### 3.4 Audit composition

Run `npm run audit:css`. Output should show zero hover patterns,
zero state patterns. The only CSS is geometry.

---

## Phase 4: Semantic Token Vocabulary

Before picking colors, name the intents. This is the design
conversation — what concepts does this application express?

### 4.1 Surface vocabulary

How many surface levels does the app need?

| Token | Intent | Where used |
|-------|--------|-----------|
| `--color-surface` | Default page background | body, main content |
| `--color-surface-raised` | Elevated elements | cards, modals, dropdowns |
| `--color-surface-sunken` | Recessed areas | sidebar, table header, input bg |
| `--color-surface-overlay` | Blocking overlays | modal backdrop |

### 4.2 Text vocabulary

| Token | Intent | Where used |
|-------|--------|-----------|
| `--color-text` | Primary readable text | body copy, headings |
| `--color-text-muted` | De-emphasized text | captions, timestamps, helpers |
| `--color-text-inverse` | Text on dark/brand surfaces | buttons, toasts |

### 4.3 Status vocabulary

This is critical for NurtureBio. Each status maps to a computation
outcome. The vocabulary must be unambiguous.

| Token | Intent name | Meaning |
|-------|-------------|---------|
| `--color-danger` | alarming | Computation failed, data integrity concern |
| `--color-warning` | cautionary | Approaching threshold, needs attention soon |
| `--color-success` | confirmed | Computation succeeded, result is trustworthy |
| `--color-info` | informational | Neutral metadata, no action required |
| `--color-pending` | waiting | Computation in progress, outcome unknown |

### 4.4 Interactive vocabulary

| Token | Intent name | Meaning |
|-------|-------------|---------|
| `--color-interactive` | actionable | This element does something when clicked |
| `--color-interactive-hover` | engaged | User is considering this action |
| `--color-interactive-active` | committed | User has initiated the action |

### 4.5 Write the vocabulary into tokens.css

Uncomment the semantic token section. Fill in the names.
Leave the values as `/* var(--...); */` — no colors yet.
The names ARE the deliverable of this phase.

### 4.6 Write the intent mapping into exceptions.css

For every data-attribute value, write the exception rule
referencing the semantic token — even though the token has
no value yet. This documents the mapping:

```css
/* exceptions.css */

/* ── Status: alarming ── */
.status-badge[data-status="error"] {
  color: var(--color-danger);
}

/* ── Status: confirmed ── */
.status-badge[data-status="active"] {
  color: var(--color-success);
}

/* ── Status: waiting ── */
.status-badge[data-status="pending"] {
  color: var(--color-pending);
}
.status-badge[data-status="computing"] {
  color: var(--color-pending);
}

/* ── Status: dormant ── */
.status-badge[data-status="inactive"] {
  color: var(--color-text-muted);
}
```

At this point the app still renders in monochrome — the tokens
resolve to nothing. But the *mapping* is complete. Every intent
is declared, every data-attribute has a home.

---

## Phase 5: Primitives (Color)

Now pick actual colors. This is a one-file change in tokens.css.

### 5.1 Bootstrap palette

Adapt from the StableKit demo palette (blue-undertone neutrals,
indigo-violet brand). Populate `tokens.css` semantic layer:

```css
/* tokens.css — Semantic */
:root {
  /* ── Neutrals: blue-undertone ── */
  --color-surface:          #F3F3F7;
  --color-surface-raised:   #FFFFFF;
  --color-surface-sunken:   #F0F0F5;
  --color-text:             #0A0A0C;
  --color-text-muted:       #6E7087;
  --color-border:           #E4E4EC;

  /* ── Brand: indigo-violet ── */
  --color-brand:            #5B4AEE;
  --color-brand-hover:      #4D3ED6;
  --color-brand-foreground: #FFFFFF;

  /* ── Focus ── */
  --color-ring:             #5B4AEE;

  /* ── Status ── */
  --color-success:          #059669;
  --color-warning:          #D97706;
  --color-danger:           #DC2626;

  /* ── Status surfaces (badges, alerts) ── */
  --color-success-subtle:   #F0FDF6;
  --color-success-border:   #A7F3D0;
  --color-warning-subtle:   #FFFBEB;
  --color-warning-border:   #FDE68A;
  --color-danger-subtle:    #FEF2F2;
  --color-danger-border:    #FECACA;
}
```

Start here. If the NurtureBio brand diverges, change values in
this one block. Every block, utility, and exception already
references these tokens — the entire app re-skins in one edit.

### 5.2 Add a primitive tier only when earned

A primitive scale (e.g. `--indigo-50` through `--indigo-950`)
is only needed when multiple semantic tokens reference different
shades of the same hue. Until then, semantic tokens hold raw
values directly. Earn the indirection.

### 5.3 Verify the tier boundary

```bash
# Should find ZERO hex values outside tokens.css:
grep -rn '#[0-9A-Fa-f]\{3,8\}' src/styles/ --include='*.css' | grep -v tokens.css
```

If anything matches, the tier boundary has leaked. Fix it.

---

## Phase 6: Component Tokens (Earned)

Only when a block has 3+ visual states or the same semantic
token appears 4+ times in one block's rules.

```css
/* tokens.css — Tier 3 */
:root {
  --button-bg:        var(--color-interactive);
  --button-bg-hover:  var(--color-interactive-hover);
  --button-bg-active: var(--color-interactive-active);
  --button-text:      var(--color-text-inverse);
  --button-radius:    var(--radius-control);
}
```

Then blocks.css and exceptions.css reference `--button-bg` instead
of `--color-interactive`. The indirection is earned, not premature.

---

## Phase 7: CI Enforcement

### 7.1 Pre-commit hook

```bash
npm run lint
npm test
```

### 7.2 CI pipeline checks

1. `npm run lint` — zero ESLint + Stylelint errors
2. `npm test` — all tests pass
3. `npm run audit:css` — pattern count below threshold
4. Tier boundary check — no primitive references outside tokens.css

### 7.3 Audit threshold

Set a ceiling on unique patterns per state group. If the audit
reports more than N unique hover patterns (start with 5), the
build fails. This prevents fragmentation from creeping back in.

---

## Decision Log

| Decision | Rationale |
|----------|-----------|
| CUBE CSS methodology | Data-attribute exceptions match our Contract → Presentation model |
| 3-tier tokens | Atlassian, GitLab, MetaMask precedent; lintable tier boundaries |
| CSS cascade layers | Browser-enforced priority; no !important needed |
| No Tailwind palette in JSX | Colors live in CSS, not in component classNames |
| No optimistic updates | $1000+ per computation; UI must not predict outcomes |
| StableKit for geometry | Layout shift in a data-dense app erodes trust |
| Colorless-first development | Forces structural correctness before aesthetic decisions |
| Physical file separation | composition.css cannot contain color; visible in diffs |
| Intent vocabulary in exceptions.css | The "inviting"/"alarming" problem — name it or forget it |

---

## Checklist Before Writing Any Component

- [ ] Is the data-attribute vocabulary for this component listed in exceptions.css?
- [ ] Does the component use createPrimitive (if it's a UI primitive)?
- [ ] Is async data wrapped in LoadingBoundary?
- [ ] Are boolean state swaps using StateSwap, not ternaries?
- [ ] Are multi-state transitions using StateMap or LayoutGroup?
- [ ] Do numeric displays use StableCounter?
- [ ] Does blocks.css reference only semantic/component tokens?
- [ ] Does the component work in black and white (before color)?
- [ ] Does `npm run lint` pass with zero errors?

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
- [Panda CSS — Cascade Layers](https://panda-css.com/docs/concepts/cascade-layers)
- [CSS-Tricks — Organizing Design System Patterns with Layers](https://css-tricks.com/organizing-design-system-component-patterns-with-css-cascade-layers/)
- [Go Make Things — Public and Private Layers in a Design System](https://gomakethings.com/public-and-private-css-cascade-layers-in-a-design-system/)

### Design Token Enforcement

- [Atlassian — ESLint Plugin: Ensure Token Usage](https://atlassian.design/components/eslint-plugin-design-system/ensure-design-token-usage/)
- [Atlassian — No Unsafe Token Usage](https://atlassian.design/components/eslint-plugin-design-system/no-unsafe-design-token-usage/)
- [Atlassian — Use Tokens in Code](https://atlassian.design/foundations/tokens/use-tokens-in-code/)
- [MetaMask — ESLint Plugin Design Tokens](https://github.com/MetaMask/eslint-plugin-design-tokens)
- [Michael Mang — Linting Design Tokens with Stylelint](https://www.michaelmang.dev/blog/linting-design-tokens-with-stylelint/)
- [Martin Fowler — Design Token-Based UI Architecture](https://martinfowler.com/articles/design-token-based-ui-architecture.html)
- [Medium — Design Tokens Enforcement](https://medium.com/@barshaya97_76274/design-tokens-enforcement-977310b2788e)
- [GitLab — Design Tokens](https://design.gitlab.com/product-foundations/design-tokens/)

### CSS Architecture

- [Matthias Ott — How I Structure My CSS](https://matthiasott.com/notes/how-i-structure-my-css)
- [Brad Frost — CSS Architecture for Design Systems](https://bradfrost.com/blog/post/css-architecture-for-design-systems/)
- [Nue.js — Tailwind vs Semantic CSS](https://nuejs.org/blog/tailwind-vs-semantic-css/)
- [MaintainableCSS — Semantics](https://maintainablecss.com/chapters/semantics/)
- [Crinkle — My CSS Architecture](https://crinkle.dev/writing/my-css-architecture)
- [CSS Guidelines (Harry Roberts)](https://cssguidelin.es/)
- [Cory Rylan — Resilient CSS APIs for Design Systems](https://coryrylan.com/blog/resilient-css-apis-design-systems)

### Font Metrics / Fallback Matching

- [Monica Dinculescu — Font Style Matcher](https://meowni.ca/font-style-matcher/)

### Design Systems & Tokens (General)

- [Frontside — Design Tokens and Components](https://frontside.com/blog/2021-01-15-design-tokens-and-components/)
- [Maxime Heckel — Building a Design System from Scratch](https://blog.maximeheckel.com/posts/building-a-design-system-from-scratch/)
- [The Design System Guide — Design Tokens](https://thedesignsystem.guide/design-tokens)
- [W3C Design System](https://design-system.w3.org/)
- [Nue.js — Design Systems](https://nuejs.org/docs/design-systems)
- [Feature-Sliced — Design Tokens Architecture](https://feature-sliced.design/blog/design-tokens-architecture)
