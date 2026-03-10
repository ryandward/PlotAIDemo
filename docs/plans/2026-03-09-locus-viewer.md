# Chromatin State Locus Viewer

## Goal

A mini genome browser component that renders chromatin state annotations across tissues for a given genomic locus. When a user clicks a gene in the expression heatmap (or the agent picks one), the viewer shows what the regulatory landscape looks like at that locus across all 11 tissues.

## Data

**`chromatin_bed.parquet`** — 4.8M rows, 200bp resolution ChromHMM segments:
- `tissue_code`, `chrom`, `start`, `end`, `state_name` (1–13), `item_rgb`

**`gene_coordinates.parquet`** — 31K genes:
- `gene_id`, `chrom`, `gene_start`, `gene_end`, `strand`, `gene_name`, `biotype`

**`super_enhancers.parquet`** — tissue-specific super-enhancer coordinates:
- `tissue_code`, `chrom`, `start`, `end`

## Query

```sql
-- Given a gene, find its locus and pad ±50kb
WITH locus AS (
  SELECT chrom, gene_start - 50000 AS win_start, gene_end + 50000 AS win_end
  FROM gene_coordinates WHERE gene_id = ?
)
SELECT cb.tissue_code, cb.start, cb.end, cb.state_name, cb.item_rgb
FROM chromatin_bed cb, locus l
WHERE cb.chrom = l.chrom
  AND cb.start < l.win_end
  AND cb.end > l.win_start
ORDER BY cb.tissue_code, cb.start
```

At 200bp resolution, a 100kb window + gene body is ~500–1000 segments per tissue, ~5–10K rows total. Fast enough for client-side DuckDB.

Super-enhancers can be overlaid with the same range query pattern.

## Rendering

Canvas-based, one horizontal track per tissue (11 tracks stacked vertically):

```
Gene: SCGB1D1                    chr5: 12,300,000 – 12,450,000
────────────────────────────────────────────────────────────────
Cerebellum   ████░░░░████████░░░░░░░████░░░░████████████░░░░░░
Cortex       ████████░░░░████░░░░████████░░░████░░░░░░░░██████
Colon        ░░░░░░░░████████████████░░░░░░░░░░████████████░░░
...
────────────────────────────────────────────────────────────────
■ Active TSS  ■ Enhancer  ■ Bivalent  ■ Repressed  ■ Quiescent
```

Each segment is a colored rectangle using `item_rgb` from the data. Segments fill the track height, width is proportional to genomic span.

### Geometry

- Track height: ~20px per tissue, 2px gap → ~240px total
- Canvas width: match existing heatmap width or parent container
- Coordinate axis: tick marks at round genomic positions
- Gene body: arrow/rectangle overlay showing the gene span and strand

### Interactions

- Hover: tooltip with tissue, state name, genomic coordinates
- Click: send locus context to the biologist agent
- Zoom/pan: stretch or later feature, not MVP

## Component Structure

```
LocusViewer (new component)
├── props: geneId, geneName, onAdvisorMessage
├── useQuery() to fetch chromatin segments + gene coords
├── Canvas rendering (same setupCanvas pattern as HistoneMarks)
├── Tissue labels (left column, same axis-label style)
├── Coordinate axis (top or bottom)
└── State legend (bottom, colored squares + labels)
```

## Integration Points

1. **Expression heatmap click** → opens locus viewer for that gene (inline or as a new section)
2. **Agent tool** → `show_locus(gene_id)` tool that the biologist can invoke to display a region
3. **Chromatin States chapter** → could embed the viewer to show a representative locus

## State Legend

The 13 ChromHMM states already have RGB colors in the data. Need a mapping of `state_name` (1–13) to human-readable labels. These are standard ChromHMM emission states — the paper or supplementary tables will have the legend.

## Build Sequence

1. State name → label mapping (check paper/data for the 13-state model)
2. `LocusViewer` component with canvas rendering
3. Wire up the range query
4. Add tissue labels + coordinate axis
5. Add tooltip on hover
6. Integrate with expression heatmap click
7. Expose as agent tool

## Open Questions

- Window padding: ±50kb reasonable default? Should it scale with gene size?
- Should super-enhancers render as a separate annotation track or overlay?
- Do we need a standalone chapter/section, or is it a popup/inline expansion?
- The 13-state labels need to be confirmed from the paper's supplementary data
