/**
 * Static constants and type definitions for the Son et al. 2023 walkthrough.
 *
 * Heavy data lives in Parquet files queried server-side via DuckDB.
 * This file holds only shape constants, tissue metadata, and
 * chromatin state definitions that components need at import time.
 */

export const TISSUE_CODES = [
  "CL", "CR", "CO", "KI", "LI", "LU", "MG", "OV", "PA", "SP", "ST",
] as const;

export type TissueCode = (typeof TISSUE_CODES)[number];

export const TISSUE_NAMES: Record<TissueCode, string> = {
  CL: "Cerebellum",
  CR: "Cortex",
  CO: "Colon",
  KI: "Kidney",
  LI: "Liver",
  LU: "Lung",
  MG: "Mammary Gland",
  OV: "Ovary",
  PA: "Pancreas",
  SP: "Spleen",
  ST: "Stomach",
};

export const HISTONE_MARKS = [
  { id: "H3K4me3",  key: "k4me3",  role: "Active Promoter",     color: "hsl(140, 65%, 40%)" },
  { id: "H3K4me1",  key: "k4me1",  role: "Poised Enhancer",     color: "hsl(40, 75%, 50%)" },
  { id: "H3K27ac",  key: "k27ac",  role: "Active Enhancer",     color: "hsl(20, 80%, 55%)" },
  { id: "H3K27me3", key: "k27me3", role: "Polycomb Repression", color: "hsl(270, 40%, 50%)" },
  { id: "H3K36me3", key: "k36me3", role: "Transcribed Body",    color: "hsl(210, 55%, 50%)" },
] as const;

export const CHROMATIN_STATES = [
  { id: "E1",  name: "Active TSS" },
  { id: "E2",  name: "Flanking TSS" },
  { id: "E3",  name: "Strong Enhancer" },
  { id: "E4",  name: "Weak Enhancer" },
  { id: "E5",  name: "Enhancer/Gene" },
  { id: "E6",  name: "Txn Elongation" },
  { id: "E7",  name: "Weak Txn" },
  { id: "E8",  name: "Insulator" },
  { id: "E9",  name: "Heterochromatin" },
  { id: "E10", name: "Bivalent TSS" },
  { id: "E11", name: "Bivalent Enhancer" },
  { id: "E12", name: "Polycomb Repressed" },
  { id: "E13", name: "Quiescent" },
] as const;

/**
 * Column label height for rotated axis labels.
 * height = longestLabel * charWidth * sin(angle) + padding
 * Matches --col-angle: 60deg in semantics.css.
 */
const COL_ANGLE_RAD = (60 * Math.PI) / 180;
const CHAR_WIDTH = 7; // approximate px per char at text-label size in font-code
const longestTissue = Object.values(TISSUE_NAMES).reduce((a, b) => a.length >= b.length ? a : b);
export const COL_LABEL_HEIGHT = Math.ceil((longestTissue.length + 1) * CHAR_WIDTH * Math.sin(COL_ANGLE_RAD)) + 8;

export const STUDY_STATS = {
  tissues: 11,
  histoneMarks: 5,
  chromatinStates: 13,
  genesProfiled: 24_644,
  chipSeqSamples: 131,
  rnaSeqSamples: 22,
} as const;
