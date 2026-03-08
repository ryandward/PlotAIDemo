# Walkthrough — Warm Editorial Shell

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the dark-mode NurtureBio demo with a warm editorial Walkthrough shell for the Son et al. dog epigenome paper.

**Architecture:** Nuke the dark-mode color scheme in primitives.css, replace with warm OKLCH values. Add a frosted-glass nav-header block to semantics.css. Create Walkthrough.tsx with a sticky header and 5 empty chapter sections. All layout uses composition.css primitives (.stack, .cluster, .region). No flex/grid in semantics.

**Tech Stack:** React, CUBE CSS (4 cascade layers), Outfit + DM Sans + JetBrains Mono (Google Fonts CDN, already in index.html)

---

### Task 1: Replace primitives.css — warm editorial color scheme

**Files:**
- Modify: `src/styles/primitives.css`

**Step 1: Replace raw dark-mode scales with warm editorial scale**

In the first `:root` block, remove these scale sections entirely:
- `Scale: Midnight` (lines 39–48)
- `Scale: Cyan` (lines 50–53)
- `Scale: Lavender` (lines 55–58)
- `Scale: Void` (line 61)
- `Scale: Bioluminescent` (lines 63–65)

Replace with:

```css
/* ── Scale: Warm Editorial (OKLCH, hue 55–80) ── */
--warm-ground:    oklch(0.96 0.01 80);
--warm-surface:   oklch(0.99 0.005 80);
--warm-ink:       oklch(0.25 0.04 55);
--warm-muted:     oklch(0.55 0.03 60);
--warm-border:    oklch(0.88 0.02 75);
--warm-amber:     oklch(0.75 0.15 70);
--warm-amber-dim: oklch(0.65 0.10 70);
--warm-amber-subtle: oklch(0.92 0.04 75);
```

**Step 2: Remove dark-mode-only raw values**

Remove these sections from the first `:root` block:
- `Glow` (lines 139–146) — all reference dark-mode colors
- `Filter` (lines 148–153) — bio-glow filter
- `Blueprint` (lines 155–159) — dark grid pattern
- `Transform` — `--scale-magnetic` (line 166)
- `Opacity` — `--opacity-dimmed` and `--opacity-glow-subtle` (lines 169–170)

**Step 3: Update intent aliases**

Replace the entire second `:root` block (intent aliases) with:

```css
:root {
  /* ── Surfaces ── */
  --color-surface:         var(--warm-ground);
  --color-surface-raised:  var(--warm-surface);
  --color-surface-sunken:  oklch(0.94 0.012 78);
  --color-surface-frosted: color-mix(in oklch, var(--warm-surface) 80%, transparent);

  /* ── Text ── */
  --color-text:         var(--warm-ink);
  --color-text-muted:   var(--warm-muted);
  --color-text-inverse: var(--white);

  /* ── Borders ── */
  --color-border:         var(--warm-border);
  --color-border-frosted: color-mix(in oklch, var(--warm-ink) 8%, transparent);

  /* ── Interactive (amber) ── */
  --color-interactive:       var(--warm-amber);
  --color-interactive-hover: var(--warm-amber-dim);

  /* ── Accent (amber) ── */
  --color-accent:     var(--warm-amber);
  --color-accent-dim: var(--warm-amber-dim);

  /* ── Focus ── */
  --color-ring: var(--warm-amber);

  /* ── Status ── */
  --color-success: var(--emerald-600);
  --color-warning: var(--amber-600);
  --color-danger:  var(--red-600);

  /* ── Status surfaces ── */
  --color-success-subtle: var(--emerald-50);
  --color-success-border: var(--emerald-200);
  --color-warning-subtle: var(--amber-50);
  --color-warning-border: var(--amber-200);
  --color-danger-subtle:  var(--red-50);
  --color-danger-border:  var(--red-200);

  /* ── Spacing ── */
  --space-block:   var(--space-4);
  --space-inline:  var(--space-4);
  --space-section: var(--space-12);
  --space-element: var(--space-2);

  /* ── Typography ── */
  --font-body: var(--font-sans);
  --font-code: var(--font-mono);
  --text-body:    var(--text-base);
  --text-heading: var(--text-3xl);
  --text-caption: var(--text-sm);
  --text-label:   var(--text-xs);
  --text-icon:    var(--text-2xl);

  /* ── Motion ── */
  --transition-interact: var(--duration-fast) var(--ease-out);
  --transition-state:    var(--duration-normal) var(--ease-out);
  --transition-layout:   var(--duration-slow) var(--ease-in-out);

  /* ── Radius ── */
  --radius-surface: var(--radius-lg);
  --radius-control: var(--radius-md);
  --radius-pill:    var(--radius-full);

  /* ── Elevation ── */
  --shadow-surface:  var(--shadow-xs);
  --shadow-raised:   var(--shadow-md);
  --shadow-floating: var(--shadow-lg);

  /* ── Z-layers ── */
  --z-nav:     var(--z-sticky);
  --z-dialog:  var(--z-modal);
  --z-popover: var(--z-dropdown);
}
```

**Step 4: Update body element style**

Replace the body rule with:

```css
body {
  font-family: var(--font-body);
  font-size: var(--text-body);
  line-height: var(--leading-normal);
  color: var(--color-text);
  background-color: var(--color-surface);
  padding-inline: var(--center-padding);
  text-rendering: optimizeLegibility;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  letter-spacing: var(--tracking-normal);
}
```

Note: removed `font-feature-settings` (Inter-specific) and changed color/background to warm tokens.

**Step 5: Update link element styles**

```css
a {
  color: var(--color-interactive);
}

a:hover {
  color: var(--color-interactive-hover);
}
```

(These already reference intent aliases — no change needed, just verify.)

**Step 6: Update selection style**

```css
::selection {
  background-color: var(--warm-amber);
  color: var(--white);
}
```

**Step 7: Remove all keyframes**

Delete the entire `/* ── Keyframes (raw choreography) ── */` section (reactorPulse, reactorShimmer, stepperPing, stepperReveal, nodePulse). These all reference dark-mode glow values. The warm editorial theme doesn't need them yet.

**Step 8: Verify the file compiles**

Run: `(cd /home/ryandward/Git/NurtureBioDemo && npx tsc --noEmit)`

Expected: may have errors from App.tsx/semantics.css referencing removed tokens — that's fine, we fix those in the next tasks.

**Step 9: Commit**

```bash
git add src/styles/primitives.css
git commit -m "feat: replace dark-mode color scheme with warm editorial OKLCH palette"
```

---

### Task 2: Clean semantics.css — remove dark-mode blocks, add nav-header

**Files:**
- Modify: `src/styles/semantics.css`

**Step 1: Remove dark-mode blocks**

Remove these block definitions (they reference tokens that no longer exist and won't be used by Walkthrough.tsx):
- `.canopy` block
- `.taskbar` block
- `.taskbar-item` block
- `.canvas-reactor` block
- `.node-bio` block
- `.reactor-card` block
- `.stepper` and all `.stepper-*` rules (stepper-node, stepper-ring, stepper-core, stepper-glow, stepper-ping, stepper-connector, stepper-progress, stepper-step-label, stepper-reveal)
- `.section-header` block (dark-mode specific — references `--color-text-on-dark-muted`)

Remove these dark-mode utilities:
- `.hover-bio-magnetic` and its `@keyframes bioBreath`
- `.surface-dark`
- `.status-pulse`

**Step 2: Add .nav-header block**

Add after the existing `.toolbar` block:

```css
/* ── Nav Header (sticky study navigation) ── */

.nav-header {
  position: sticky;
  top: 0;
  z-index: var(--z-nav);
  background-color: var(--color-surface-frosted);
  backdrop-filter: var(--backdrop-frosted);
  -webkit-backdrop-filter: var(--backdrop-frosted);
  border-bottom: 1px solid var(--color-border);
  padding: var(--space-inline);
}
```

Note: NO flex or grid here. The internal layout of the nav-header uses `.cluster` from composition.css.

**Step 3: Add .nav-link-chapter block**

Add after `.nav-header`:

```css
/* ── Chapter Nav Link ── */

.nav-link-chapter {
  color: var(--color-text-muted);
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
  text-decoration: none;
  transition: color var(--transition-interact);
}

.nav-link-chapter:hover {
  color: var(--color-text);
}
```

**Step 4: Add .study-title block**

```css
/* ── Study Title (nav brand) ── */

.study-title {
  font-family: var(--font-display);
  font-size: var(--text-caption);
  font-weight: var(--weight-bold);
  color: var(--color-text);
  letter-spacing: var(--tracking-snug);
}
```

**Step 5: Verify no flex/grid leaked into semantics**

Grep the file for `display: flex`, `display: grid`, `flex-`, `grid-`. Only pre-existing blocks (badge, toolbar, button, taskbar — if still present) should have them. The new blocks must NOT.

**Step 6: Commit**

```bash
git add src/styles/semantics.css
git commit -m "feat: clean dark-mode blocks, add warm editorial nav-header"
```

---

### Task 3: Clean exceptions.css — remove dark-mode exceptions

**Files:**
- Modify: `src/styles/exceptions.css`

**Step 1: Remove dark-mode exception rules**

Remove these sections (they target blocks that no longer exist):
- `Reactor health → --reactor-glow contract` section (`.reactor-card[data-health]` rules)
- `Pipeline tool → --status-color contract` section (`.node-bio[data-tool]` rules)
- `.node-bio[data-state="processing"]` rule
- `Stepper node → --node-color contract` section (all `.stepper-node` rules)
- `.stepper-connector[data-state]` rules
- `.stepper-step-label[data-state]` rules
- `Pipeline idle state` section (`.node-bio[data-state="idle"]`)
- `.badge[data-health]` rules

Keep: generic status, button variant, priority, chevron, tab-btn, input error, and UI state rules — these are theme-independent.

**Step 2: Commit**

```bash
git add src/styles/exceptions.css
git commit -m "chore: remove dark-mode exceptions for reactor/pipeline/stepper"
```

---

### Task 4: Create Walkthrough.tsx and update main.tsx

**Files:**
- Create: `src/Walkthrough.tsx`
- Modify: `src/main.tsx`

**Step 1: Create Walkthrough.tsx**

```tsx
export function Walkthrough() {
  return (
    <>
      <nav className="nav-header">
        <div className="cluster">
          <strong className="study-title">Son et al. 2023</strong>
          <a className="nav-link-chapter" href="#atlas">Tissue Atlas</a>
          <a className="nav-link-chapter" href="#histones">Histone Marks</a>
          <a className="nav-link-chapter" href="#chromatin">Chromatin States</a>
          <a className="nav-link-chapter" href="#variants">Variant Tracing</a>
          <a className="nav-link-chapter" href="#conservation">Conservation</a>
        </div>
      </nav>

      <main>
        <section id="atlas" className="region">
          <div className="stack">
            <h2>Tissue Transcriptome Atlas</h2>
            <p>11 tissue types profiled with integrative next-generation sequencing.</p>
          </div>
        </section>

        <section id="histones" className="region">
          <div className="stack">
            <h2>Histone Mark Profiling</h2>
            <p>Five histone modifications mapped across all tissue types.</p>
          </div>
        </section>

        <section id="chromatin" className="region">
          <div className="stack">
            <h2>Chromatin States</h2>
            <p>Distinct chromatin states deciphered from combinatorial histone patterns.</p>
          </div>
        </section>

        <section id="variants" className="region">
          <div className="stack">
            <h2>Variant-to-Tissue Tracing</h2>
            <p>Phenotype-associated variants traced to their tissue of origin.</p>
          </div>
        </section>

        <section id="conservation" className="region">
          <div className="stack">
            <h2>Cross-Species Conservation</h2>
            <p>Conserved and dynamic epigenomic changes at tissue- and species-specific resolution.</p>
          </div>
        </section>
      </main>
    </>
  );
}
```

**Step 2: Update main.tsx**

Replace:
```tsx
import { App } from "./App";
```
With:
```tsx
import { Walkthrough } from "./Walkthrough";
```

Replace:
```tsx
<App />
```
With:
```tsx
<Walkthrough />
```

**Step 3: Type-check**

Run: `(cd /home/ryandward/Git/NurtureBioDemo && npx tsc --noEmit)`

Expected: PASS — no errors.

**Step 4: Commit**

```bash
git add src/Walkthrough.tsx src/main.tsx
git commit -m "feat: create Walkthrough shell with warm editorial nav and 5 chapter sections"
```

---

### Post-implementation notes

- `src/App.tsx` is now orphaned (not imported anywhere). Keep as reference or delete manually.
- `src/data/sequencers.ts` and `src/data/experiments.ts` are orphaned. Will be replaced with study-specific data files in future tasks.
- `semantics.css` may still contain orphaned blocks (badge, button, input, table, etc.) — these are harmless and can be cleaned as needed.
- Future tasks will populate each chapter section with mock data panels and StableKit components.
