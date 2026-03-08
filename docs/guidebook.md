# NurtureBioDemo — Technical Guidebook

How the Tissue Transcriptome Atlas heatmap works under the hood.

---

## 1. Log₂ Z-Score Normalization

### The Problem

Raw FPKM values span six orders of magnitude. Pancreas genes peak at 14 million FPKM while cerebellum tops out around 225K. Any linear or even simple ratio-based normalization gets dominated by pancreas.

Previous approaches tried:
- **max/mean specificity**: Saturates at `n_tissues` (11.0) for any gene expressed in exactly one tissue. Hundreds of genes tie at 11.0, making rank ordering arbitrary.
- **Tau index**: Same saturation — every single-tissue gene scores identically.

### The Solution: Per-Gene Z-Score on Log₂-Transformed Values

**Step 1 — Log₂ compression:**

For each gene `g` and tissue `t`:

```
l(g,t) = log₂(FPKM(g,t) + 1)
```

The `+1` prevents `log₂(0)`. This compresses the dynamic range from [0, 14M] to roughly [0, 23.7].

**Step 2 — Per-gene mean and standard deviation:**

```
μ(g) = (1/N) Σ l(g,t)     across all N tissues
σ(g) = sqrt( (1/(N-1)) Σ (l(g,t) - μ(g))² )
```

We use `N-1` (Bessel's correction) for unbiased sample variance with N=11 tissues.

**Step 3 — Z-score:**

```
z(g,t) = (l(g,t) - μ(g)) / σ(g)
```

A z-score of 2.0 means this gene's expression in tissue `t` is 2 standard deviations above its own cross-tissue mean. This makes scores comparable across genes regardless of absolute expression level.

**Step 4 — Tissue specificity:**

```
max_z(g) = max over all t of z(g,t)
top_tissue(g) = argmax over all t of z(g,t)
```

Genes with high `max_z` are tissue-specific. The `specificityMin` slider filters on this value (default ≥ 1.5).

### SQL Implementation (7-CTE Query)

```sql
WITH names AS (
  -- Gene symbol mapping from two lookup tables
  SELECT GeneID, "Gene name" FROM tissue_specific_genes
  UNION
  SELECT GeneID, "Gene name" FROM species_specific_genes
),
base AS (
  -- Expression floor filter + log₂ transform
  SELECT gene_id, <raw_cols>, LOG2("<tissue>" + 1) AS l_<tissue>, ...
  FROM expression_wide
  WHERE GREATEST(<raw_cols>) > <exprFloor>
),
with_mu AS (
  -- Per-gene mean of log₂ values
  SELECT *, (l_BN + l_CB + ... + l_TS) / 11.0 AS mu
  FROM base
),
with_sigma AS (
  -- Per-gene std dev (Bessel-corrected, N-1 = 10)
  SELECT *, SQRT((POWER(l_BN - mu, 2) + ... ) / 10.0) AS sigma
  FROM with_mu
),
zscored AS (
  -- Z-score per tissue
  SELECT *, (l_BN - mu) / NULLIF(sigma, 0) AS z_BN, ...
  FROM with_sigma
),
with_max AS (
  SELECT *, GREATEST(z_BN, z_CB, ...) AS max_z
  FROM zscored
),
with_top AS (
  -- Assign top tissue and filter by specificity threshold
  SELECT *, CASE WHEN z_BN = max_z THEN 'BN' WHEN ... END AS top_tissue
  FROM with_max
  WHERE max_z >= <specificityMin>
)
```

### Balanced vs. Tissue-Sorted Mode

**Balanced mode** (`sortTissue = null`): Uses `ROW_NUMBER() OVER (PARTITION BY top_tissue ORDER BY max_z DESC)` to pick the top N genes per tissue. This prevents any one tissue from dominating.

**Tissue-sorted mode**: Orders all qualifying genes by `z_<tissue> DESC` and takes the top `genesPerTissue * 11`.

---

## 2. Rendering Architecture

### Separation of Concerns

The heatmap splits rendering between Canvas (cells) and DOM (everything else):

| Layer | Renderer | Why |
|-------|----------|-----|
| Colored cells | Canvas 2D | SpringAnimator drives 60fps paint; only rectangles, no text |
| Tissue labels | DOM `<span>` | Selectable, accessible, sharp at any DPI, CSS-rotated |
| Gene labels | DOM `<div>` | Selectable, text-overflow ellipsis, accessible |
| Tooltip | DOM `<div>` | Positioned absolutely over canvas wrapper |
| Legend | DOM gradient | CSS `linear-gradient`, no canvas painting |
| Loading skeleton | DOM `<div>` | CSS shimmer animation via `.heatmap-skeleton` |

### CSS Grid Layout

```
+───────────────+────────────────────+
│  (empty)      │  Tissue labels     │  ← rotated 60°, each CELL_STEP wide
├───────────────┼────────────────────┤
│  Gene labels  │  <canvas>          │  ← canvas paints only colored cells
│  (flex col)   │  + tooltip overlay │
├───────────────┼────────────────────┤
│  (empty)      │  Legend gradient   │
+───────────────+────────────────────+

grid-template-columns: LABEL_W(100px)  CELLS_W(374px)
```

### Loading Strategy

During query execution, the grid shows a `.heatmap-skeleton` shimmer div spanning both columns, sized to `expectedRows * CELL_STEP`. This prevents layout shift during the fetch.

Once data arrives, the skeleton is replaced by gene labels + canvas. The container wraps the actual data — no dead space for missing rows.

---

## 3. Canvas Color Mapping

The heatmap uses a warm editorial palette defined in `src/lib/canvas.ts`:

```
heatmapColor(t):  t ∈ [0, 1]
  0.0 → cream    hsl(40, 15%, 94%)
  0.5 → amber    hsl(35, 43%, 59%)
  1.0 → walnut   hsl(30, 70%, 24%)
```

The normalization input `t` for each cell:

```
t = log₂(FPKM + 1) / max_log₂
```

where `max_log₂` is the maximum log₂(FPKM+1) across all genes × tissues currently displayed.

The DOM legend renders the same scale as a CSS gradient:
```css
linear-gradient(to right, hsl(40, 15%, 94%), hsl(35, 43%, 59%), hsl(30, 70%, 24%))
```

---

## 4. Canvas Hit-Testing (Hover Tooltip)

### Coordinate Math

Labels are now DOM elements, so the canvas coordinate space starts at (0, 0) — no label offsets.

```
Given mouse position (x, y) relative to canvas top-left:

col = floor(x / CELL_STEP)
row = floor(y / CELL_STEP)
```

Where `CELL_STEP = CELL + GAP = 34`.

### Gap Detection

After computing `row` and `col`, we verify the mouse is over a cell, not a gap:

```
cellX = x - col * CELL_STEP
cellY = y - row * CELL_STEP

if cellX > CELL or cellY > CELL → mouse is in gap, dismiss tooltip
```

### Optimization

A `lastCellRef` (React ref, not state) tracks the previous `{row, col}`. If the mouse moves within the same cell, we skip `setTooltip()` entirely to avoid unnecessary re-renders.

### Tooltip Positioning

The tooltip `<div>` is absolutely positioned inside the canvas wrapper (`position: relative`):

```
left = min((col + 1) * CELL_STEP + 4, CELLS_W - 180)   // clamp right edge
top  = max(row * CELL_STEP - 8, 0)                      // slight upward offset
```

The tooltip is `pointerEvents: "none"` so it doesn't interfere with canvas mouse events.

---

## 5. SpringAnimator Integration

The heatmap pre-allocates `MAX_ROWS * COLS` (110 × 11 = 1,210) spring bins. When data arrives, we fill a normalized `Float64Array` and push it to `SpringAnimator.setNormalized()`. The animator drives the `paint` callback at 60fps, interpolating each bin from its current position toward its target with spring physics.

For the heatmap, normalization is:

```
for each gene g, tissue t:
  normalized[g * COLS + t] = log₂(FPKM(g,t) + 1) / max_log₂
```

Unused bins (when fewer than MAX_ROWS genes are displayed) are filled with `0`, causing them to spring down to zero opacity.

---

## 6. Geometry Constants Reference

| Constant | Value | Purpose |
|----------|-------|---------|
| `COLS` | 11 | Number of tissues (from `TISSUE_CODES`) |
| `CELL` | 32px | Heatmap cell size |
| `GAP` | 2px | Space between cells |
| `CELL_STEP` | 34px | CELL + GAP — grid stride |
| `LABEL_W` | 100px | Gene label column width (CSS grid) |
| `TISSUE_LABEL_H` | 80px | Height of rotated tissue label row |
| `CELLS_W` | 374px | COLS × CELL_STEP — canvas width |
| `MAX_PER_TISSUE` | 10 | Maximum genes per tissue slider |
| `MAX_ROWS` | 110 | MAX_PER_TISSUE × COLS (SpringAnimator pre-allocation) |

Canvas height is dynamic, sized to actual data:
```
cellsH = dataRows × CELL_STEP
```

Skeleton height during loading is sized to expected data:
```
skeletonH = expectedRows × CELL_STEP
         = (genesPerTissue × COLS) × 34
```
