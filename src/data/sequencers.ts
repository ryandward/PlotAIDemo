import { faker } from "@faker-js/faker";

export type SequencerHealth = "stable" | "critical" | "sequencing";

export interface Sequencer {
  id: string;
  name: string;
  health: SequencerHealth;
  runId: string;
  readsCompleted: number;
  readsTarget: number;
  temperature: number;
}

faker.seed(99);

const models = [
  { name: "NovaSeq 6000", prefix: "NV6K" },
  { name: "NovaSeq X Plus", prefix: "NVX" },
  { name: "PacBio Revio", prefix: "REV" },
  { name: "ONT PromethION", prefix: "PION" },
  { name: "NextSeq 2000", prefix: "NS2K" },
  { name: "Element AVITI", prefix: "AVT" },
  { name: "MiSeq", prefix: "MSQ" },
  { name: "MGI DNBSEQ-T7", prefix: "T7" },
];

function makeSequencer(index: number): Sequencer {
  const model = models[index % models.length];
  const bay = String.fromCharCode(65 + (index % 4));

  const health = faker.helpers.arrayElement<SequencerHealth>([
    "stable",
    "stable",
    "sequencing",
    "sequencing",
    "sequencing",
    "critical",
  ]);

  const readsTarget = faker.number.int({ min: 1_000_000, max: 20_000_000_000 });

  return {
    id: faker.string.nanoid(8),
    name: `${model.name} ${bay}`,
    health,
    runId: `${model.prefix}-${faker.string.alphanumeric(6).toUpperCase()}`,
    readsCompleted:
      health === "stable"
        ? readsTarget
        : faker.number.int({ min: 0, max: readsTarget }),
    readsTarget,
    temperature: faker.number.float({
      min: health === "critical" ? 38 : 22,
      max: health === "critical" ? 45 : 28,
      fractionDigits: 1,
    }),
  };
}

export const sequencers: Sequencer[] = Array.from(
  { length: 8 },
  (_, i) => makeSequencer(i),
);
