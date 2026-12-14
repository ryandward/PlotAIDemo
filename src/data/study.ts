/**
 * Static constants for the Son et al. 2023 dog epigenome dataset.
 *
 * Heavy data lives in Parquet files queried server-side via DuckDB. This
 * file holds only what a view needs before any query returns: the tissues,
 * the histone marks and the headline counts.
 *
 * Chromatin state names are deliberately not here. The server owns them (the
 * `chromatin_labels` table behind `chromatin_states_labeled`), and a second
 * copy on the client is how the two drifted apart before.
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

export function isTissueCode(value: string): value is TissueCode {
  return (TISSUE_CODES as readonly string[]).includes(value);
}

/** A tissue's display name, or the raw code for one the study does not name. */
export function tissueName(code: string): string {
  return isTissueCode(code) ? TISSUE_NAMES[code] : code;
}

/**
 * The five histone modifications the study profiled by ChIP-seq. `key` is the
 * value in `chip_seq_qc.histone_mark`.
 */
export const HISTONE_MARKS = [
  { id: "H3K4me3",  key: "k4me3",  role: "Active promoters" },
  { id: "H3K4me1",  key: "k4me1",  role: "Enhancers, primed and active" },
  { id: "H3K27ac",  key: "k27ac",  role: "Active enhancers and promoters" },
  { id: "H3K27me3", key: "k27me3", role: "Polycomb repression" },
  { id: "H3K9me3",  key: "k9me3",  role: "Heterochromatin" },
] as const;

export const STUDY_STATS = {
  tissues: 11,
  histoneMarks: 5,
  chromatinStates: 13,
  genesProfiled: 24_644,
  chipSeqSamples: 131,
  rnaSeqSamples: 22,
} as const;
