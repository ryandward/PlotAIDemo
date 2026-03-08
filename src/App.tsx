import {
  LuDna,
  LuFlaskConical,
  LuActivity,
  LuDatabase,
  LuSettings,
} from "react-icons/lu";
import { StateMap } from "stablekit.ts";
import { experiments } from "./data/experiments";
import type { Experiment, ExperimentStatus, SampleStatus } from "./data/experiments";

const experimentStatusMap: Record<ExperimentStatus, string> = {
  active: "active",
  computing: "computing",
  error: "error",
  inactive: "inactive",
  pending: "pending",
};

const sampleStatusMap: Record<SampleStatus, string> = {
  active: "active",
  computing: "computing",
  error: "error",
  pending: "pending",
};

const selected = experiments[0];

function formatCost(n: number): string {
  return n >= 1000
    ? `$${(n / 1000).toFixed(1)}k`
    : `$${n.toLocaleString()}`;
}

function formatRuntime(hours: number): string {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return `${h}h ${m}m`;
}

function ExperimentCard({ experiment }: { experiment: Experiment }) {
  const isSpicy =
    experiment.priority === "critical" || experiment.priority === "high";
  return (
    <article
      className={`card hover-surface${isSpicy ? " status-tinted" : ""}`}
      data-priority={experiment.priority}
    >
      <div className="flow">
        <div className="cluster">
          <h4>{experiment.name}</h4>
          <span className="badge status-tinted" data-status={experiment.status}>
            <StateMap value={experiment.status} map={experimentStatusMap} />
          </span>
        </div>
        <small className="text-caption">
          {experiment.sampleCount.toLocaleString()} samples ·{" "}
          {formatCost(experiment.computeCost)}
        </small>
      </div>
    </article>
  );
}

function ExperimentDetail({ experiment }: { experiment: Experiment }) {
  return (
    <div className="stack">
      <div className="cluster">
        <h2>{experiment.name}</h2>
        <span className="badge status-tinted" data-status={experiment.status}>
          <StateMap value={experiment.status} map={experimentStatusMap} />
        </span>
      </div>

      <div className="cluster">
        <div className="card">
          <div className="text-label">Samples</div>
          <div className="text-heading">
            {experiment.sampleCount.toLocaleString()}
          </div>
        </div>
        <div className="card">
          <div className="text-label">Compute</div>
          <div className="text-heading">
            {formatCost(experiment.computeCost)}
          </div>
        </div>
        <div className="card">
          <div className="text-label">Runtime</div>
          <div className="text-heading">
            {formatRuntime(experiment.runtimeHours)}
          </div>
        </div>
      </div>

      <table className="table">
        <thead>
          <tr>
            <th>Sample ID</th>
            <th>Status</th>
            <th>Coverage</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {experiment.samples.map((sample) => (
            <tr key={sample.id}>
              <td className="text-mono">{sample.id}</td>
              <td>
                <span
                  className="badge status-tinted"
                  data-status={sample.status}
                >
                  <StateMap value={sample.status} map={sampleStatusMap} />
                </span>
              </td>
              <td className={sample.coverage ? "" : "color-muted"}>
                {sample.coverage ?? "—"}
              </td>
              <td>${sample.cost.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function App() {
  return (
    <>
      <main className="region">
        <div className="grid">
          <section className="page">
            <div className="stack">
              <h2>Experiments</h2>
              {experiments.map((exp) => (
                <ExperimentCard key={exp.id} experiment={exp} />
              ))}
            </div>
          </section>

          <section className="page">
            <ExperimentDetail experiment={selected} />
          </section>
        </div>
      </main>

      <nav className="taskbar">
        <a className="taskbar-item hover-accent" href="#">
          <LuDna />
          <span className="text-label">Genomics</span>
        </a>
        <a className="taskbar-item hover-accent" href="#">
          <LuFlaskConical />
          <span className="text-label">Experiments</span>
        </a>
        <a className="taskbar-item hover-accent" href="#">
          <LuActivity />
          <span className="text-label">Pipelines</span>
        </a>
        <a className="taskbar-item hover-accent" href="#">
          <LuDatabase />
          <span className="text-label">Data</span>
        </a>
        <a className="taskbar-item hover-accent" href="#">
          <LuSettings />
          <span className="text-label">Settings</span>
        </a>
      </nav>
    </>
  );
}
