import type { ReactNode } from "react";
import { StableCounter } from "stablekit.ts";

export interface StatItem {
  label: string;
  value: string;
  /** The widest the value can get, so a loading figure never shifts its neighbours. */
  reserve: string;
}

interface PageHeaderProps {
  title: string;
  lede: ReactNode;
  stats?: readonly StatItem[];
}

/** The top of a view: what it is, what it shows, and the figures that frame it. */
export function PageHeader({ title, lede, stats = [] }: PageHeaderProps) {
  return (
    <header className="page-header">
      <h1 className="page-title">{title}</h1>
      <p className="page-lede">{lede}</p>
      <dl className="stat-row">
        {stats.map((stat) => (
          <div key={stat.label} className="stat">
            <dd>
              <StableCounter className="stat__value" value={stat.value} reserve={stat.reserve} />
            </dd>
            <dt className="stat__label">{stat.label}</dt>
          </div>
        ))}
      </dl>
    </header>
  );
}

interface PageProps {
  children: ReactNode;
}

export function Page({ children }: PageProps) {
  return <div className="page page--wide">{children}</div>;
}
