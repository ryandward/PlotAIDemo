import { faker } from "@faker-js/faker";

export type ExperimentStatus =
  | "active"
  | "computing"
  | "error"
  | "inactive"
  | "pending";

export type SampleStatus = "active" | "computing" | "error" | "pending";

export type Priority = "low" | "medium" | "high" | "critical";

export interface Sample {
  id: string;
  status: SampleStatus;
  coverage: string | null;
  cost: number;
}

export interface Experiment {
  id: string;
  name: string;
  status: ExperimentStatus;
  priority: Priority;
  sampleCount: number;
  computeCost: number;
  runtimeHours: number;
  createdDate: string;
  samples: Sample[];
}

// Seed for deterministic data across hot-reloads.
faker.seed(42);

const techniques = [
  "CRISPR Screen",
  "RNA-seq",
  "ChIP-seq",
  "Whole Genome Seq",
  "ATAC-seq",
  "Hi-C",
  "CLIP-seq",
  "Bisulfite-seq",
  "scRNA-seq",
  "Cut&Run",
];

const targets = [
  "HEK293",
  "HeLa",
  "K562",
  "MCF7",
  "A549",
  "U2OS",
  "H3K27ac",
  "H3K4me3",
  "p53",
  "BRCA1",
  "Tumor Panel",
  "iPSC Colony",
];

const coverages = ["12x", "18x", "24x", "28x", "32x", "45x", "60x"];

function makeSampleId(prefix: string, index: number): string {
  return `${prefix}-S${String(index + 1).padStart(3, "0")}`;
}

function makeSamples(prefix: string, count: number): Sample[] {
  return Array.from({ length: count }, (_, i) => {
    const status = faker.helpers.arrayElement<SampleStatus>([
      "active",
      "active",
      "active",
      "computing",
      "pending",
      "error",
    ]);
    return {
      id: makeSampleId(prefix, i),
      status,
      coverage:
        status === "active"
          ? faker.helpers.arrayElement(coverages)
          : null,
      cost: faker.number.float({ min: 0.8, max: 4.5, fractionDigits: 2 }),
    };
  });
}

function priorityFromStatus(status: ExperimentStatus): Priority {
  if (status === "error") return faker.helpers.arrayElement(["high", "critical"]);
  if (status === "computing") return "medium";
  if (status === "active") return "low";
  return "low";
}

function makeExperiment(): Experiment {
  const technique = faker.helpers.arrayElement(techniques);
  const target = faker.helpers.arrayElement(targets);
  const name = `${technique} ${target}`;
  const prefix = target.replace(/\s+/g, "").slice(0, 6).toUpperCase();

  const status = faker.helpers.arrayElement<ExperimentStatus>([
    "active",
    "active",
    "computing",
    "error",
    "inactive",
    "pending",
  ]);

  const sampleCount = faker.number.int({ min: 120, max: 15000 });
  const visibleSamples = faker.number.int({ min: 4, max: 8 });

  return {
    id: faker.string.nanoid(10),
    name,
    status,
    priority: priorityFromStatus(status),
    sampleCount,
    computeCost: faker.number.int({ min: 800, max: 50000 }),
    runtimeHours: faker.number.float({ min: 2, max: 72, fractionDigits: 1 }),
    createdDate: faker.date
      .between({ from: "2024-01-01", to: "2025-12-31" })
      .toISOString()
      .slice(0, 10),
    samples: makeSamples(prefix, visibleSamples),
  };
}

export const experiments: Experiment[] = Array.from(
  { length: 12 },
  makeExperiment,
);
