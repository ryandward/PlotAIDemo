import {
  LuDna,
  LuFlaskConical,
  LuActivity,
  LuDatabase,
  LuSettings,
  LuSearch,
  LuScissors,
  LuChartColumnIncreasing,
} from "react-icons/lu";
import { StateMap } from "stablekit.ts";
import { sequencers } from "./data/sequencers";
import type { SequencerHealth } from "./data/sequencers";

const healthMap: Record<SequencerHealth, string> = {
  stable: "STABLE",
  critical: "CRITICAL",
  sequencing: "SEQUENCING",
};

function formatReads(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
  return String(n);
}

function GenomicsDashboard() {
  return (
    <div className="stack">
      <h2 className="section-header">Sequencing Core</h2>
      <div className="grid">
        {sequencers.map((seq) => (
          <article
            key={seq.id}
            className="reactor-card status-pulse"
            data-health={seq.health}
          >
            <div className="stack">
              <div className="cluster">
                <h4>{seq.name}</h4>
                <span className="badge status-tinted" data-health={seq.health}>
                  <StateMap value={seq.health} map={healthMap} />
                </span>
              </div>
              <div className="text-mono text-caption">{seq.runId}</div>
              <div className="cluster">
                <div>
                  <div className="text-label">Reads</div>
                  <div className="text-mono">{formatReads(seq.readsCompleted)} / {formatReads(seq.readsTarget)}</div>
                </div>
                <div>
                  <div className="text-label">Temp</div>
                  <div className="text-mono">{seq.temperature}°C</div>
                </div>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

const PIPELINE_STEPS = [
  { key: "fastqc", label: "FastQC", tool: "qc" },
  { key: "trimmomatic", label: "Trim", tool: "qc" },
  { key: "star", label: "STAR", tool: "aligner" },
  { key: "featurecounts", label: "Counts", tool: "quant" },
  { key: "deseq2", label: "DESeq2", tool: "quant" },
];

const ACTIVE_STEP = 2;
const MOCK_PROGRESS = 42;

function PipelineStepper() {
  const n = PIPELINE_STEPS.length;
  const R = 7;
  const CORE = 2.5;
  const GLOW_R = 12;
  const GAP = 64;
  const PAD = 4;
  const MX = 32;
  const CY = 16;
  const LABEL_Y = 40;
  const H = 50;
  const CONN = GAP - 2 * R - 2 * PAD;

  const W = 2 * MX + (n - 1) * GAP;
  const cx = (i: number) => MX + i * GAP;

  return (
    <svg
      className="stepper"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      role="img"
      aria-label={`Pipeline step ${ACTIVE_STEP + 1} of ${n}: ${PIPELINE_STEPS[ACTIVE_STEP].label}`}
    >
      {/* Connectors */}
      {Array.from({ length: n - 1 }, (_, i) => {
        const reached = i + 1 <= ACTIVE_STEP;
        const x1 = cx(i) + R + PAD;
        const x2 = cx(i + 1) - R - PAD;

        return (
          <g key={`c${i}`}>
            <line
              x1={x1} y1={CY} x2={x2} y2={CY}
              className="stepper-connector"
              data-state={reached ? "reached" : "idle"}
            />
            {i === ACTIVE_STEP && (
              <line
                x1={x1} y1={CY} x2={x2} y2={CY}
                className="stepper-progress"
                strokeDasharray={CONN}
                strokeDashoffset={CONN * (1 - MOCK_PROGRESS / 100)}
              />
            )}
          </g>
        );
      })}

      {/* Nodes */}
      {PIPELINE_STEPS.map((step, i) => {
        const reached = i <= ACTIVE_STEP;
        const current = i === ACTIVE_STEP;
        const state = current ? "active" : reached ? "reached" : "idle";

        return (
          <g
            key={step.key}
            className="stepper-node"
            data-tool={step.tool}
            data-state={state}
            transform={`translate(${cx(i)},${CY})`}
          >
            {reached && !current && (
              <circle className="stepper-glow" r={GLOW_R} />
            )}
            {current && (
              <circle className="stepper-ping" r={R} />
            )}
            <circle className="stepper-ring" r={R} />
            <circle className="stepper-core" r={CORE} />
          </g>
        );
      })}

      {/* Labels */}
      {PIPELINE_STEPS.map((step, i) => {
        const reached = i <= ACTIVE_STEP;
        const current = i === ACTIVE_STEP;
        const state = current ? "active" : reached ? "reached" : "idle";

        return (
          <text
            key={`l-${step.key}`}
            x={cx(i)}
            y={LABEL_Y}
            className="stepper-step-label"
            data-state={state}
          >
            {step.label}
          </text>
        );
      })}
    </svg>
  );
}

function PipelineCanvas() {
  return (
    <div className="canvas-reactor">
      <div className="stack">
        <h2 className="section-header">RNA-seq Pipeline</h2>

        <PipelineStepper />

        <article className="node-bio" data-tool="qc" data-state="complete">
          <div className="cluster">
            <LuSearch />
            <div className="flow">
              <strong>FastQC</strong>
              <small className="text-caption">Raw Reads</small>
            </div>
          </div>
        </article>

        <article className="node-bio" data-tool="qc" data-state="complete">
          <div className="cluster">
            <LuScissors />
            <div className="flow">
              <strong>Trimmomatic</strong>
              <small className="text-caption">Adapter Removal</small>
            </div>
          </div>
        </article>

        <article className="node-bio" data-tool="aligner" data-state="processing">
          <div className="cluster">
            <LuDna />
            <div className="flow">
              <strong>STAR Aligner</strong>
              <small className="text-caption">hg38</small>
            </div>
          </div>
        </article>

        <article className="node-bio" data-tool="quant" data-state="idle">
          <div className="cluster">
            <LuDatabase />
            <div className="flow">
              <strong>featureCounts</strong>
              <small className="text-caption">Gene Quantification</small>
            </div>
          </div>
        </article>

        <article className="node-bio" data-tool="quant" data-state="idle">
          <div className="cluster">
            <LuChartColumnIncreasing />
            <div className="flow">
              <strong>DESeq2</strong>
              <small className="text-caption">Differential Expression</small>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}

export function App() {
  return (
    <>
      <main className="region">
        <div className="grid">
          <section className="page surface-dark">
            <GenomicsDashboard />
          </section>

          <section className="page surface-dark">
            <PipelineCanvas />
          </section>
        </div>
      </main>

      <nav className="taskbar">
        <a className="taskbar-item hover-bio-magnetic" href="#">
          <LuDna />
          <span className="text-label">Genomics</span>
        </a>
        <a className="taskbar-item hover-bio-magnetic" href="#">
          <LuFlaskConical />
          <span className="text-label">Experiments</span>
        </a>
        <a className="taskbar-item hover-bio-magnetic" href="#">
          <LuActivity />
          <span className="text-label">Pipelines</span>
        </a>
        <a className="taskbar-item hover-bio-magnetic" href="#">
          <LuDatabase />
          <span className="text-label">Data</span>
        </a>
        <a className="taskbar-item hover-bio-magnetic" href="#">
          <LuSettings />
          <span className="text-label">Settings</span>
        </a>
      </nav>
    </>
  );
}
