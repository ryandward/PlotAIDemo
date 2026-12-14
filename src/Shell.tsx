import { useEffect, useRef, useState } from "react";
import type { IconType } from "react-icons";
import {
  LuChartBarStacked,
  LuChartNoAxesColumn,
  LuDatabase,
  LuDna,
  LuGitCompare,
  LuGrid3X3,
  LuMoon,
  LuPanelRight,
  LuStethoscope,
  LuSun,
} from "react-icons/lu";
import { StateMap, StateSwap } from "stablekit.ts";
import { AdvisorPanel } from "./components/AdvisorPanel";
import { Button } from "./components/ui/controls";
import { useAnalystAgent } from "./lib/agent";
import { clearAiError, getAiErrorState, subscribeAiError } from "./lib/aiErrorStore";
import { query } from "./lib/db";
import { hrefFor, useRoute, type ViewId } from "./lib/router";
import { useTheme } from "./lib/useTheme";
import { useViewState } from "./lib/viewState";
import { ChromatinStates } from "./views/ChromatinStates";
import { Conservation } from "./views/Conservation";
import { Expression } from "./views/Expression";
import { HistoneMarks } from "./views/HistoneMarks";
import { Locus } from "./views/Locus";
import { Tables } from "./views/Tables";
import { Variants } from "./views/Variants";

const NAV: readonly { id: ViewId; label: string; icon: IconType }[] = [
  { id: "expression", label: "Expression", icon: LuGrid3X3 },
  { id: "histones", label: "Histones", icon: LuChartNoAxesColumn },
  { id: "chromatin", label: "Chromatin", icon: LuChartBarStacked },
  { id: "locus", label: "Locus", icon: LuDna },
  { id: "variants", label: "Variants", icon: LuStethoscope },
  { id: "conservation", label: "Conservation", icon: LuGitCompare },
  { id: "tables", label: "Tables", icon: LuDatabase },
];

type DbStatus = "loading" | "ready" | "error";

const DB_LABEL: Record<DbStatus, string> = {
  loading: "Connecting",
  ready: "DuckDB ready",
  error: "Database offline",
};

/** Whether the query server answers. Shown in the sidebar footer. */
function useDbStatus(): DbStatus {
  const [status, setStatus] = useState<DbStatus>("loading");
  useEffect(() => {
    let cancelled = false;
    query("SELECT 1 AS ok")
      .then(() => {
        if (!cancelled) setStatus("ready");
      })
      .catch(() => {
        if (!cancelled) setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return status;
}

/**
 * A failed advisor or narration call, reported as a toast.
 *
 * It floats over the content pane and takes no space in the layout: an
 * error that arrives mid-session must not move the page under the reader.
 */
function AiErrorToast() {
  const [aiError, setAiError] = useState(getAiErrorState);
  useEffect(() => subscribeAiError(setAiError), []);
  if (!aiError.message) return null;
  return (
    <div className="toast" role="alert">
      <span className="status-dot" data-status="error" />
      <span>{aiError.message}</span>
      <Button variant="command" size="xs" onClick={clearAiError}>Dismiss</Button>
    </div>
  );
}

/** On a narrow screen the advisor overlays the plots, so it starts closed. */
function advisorOpenByDefault(): boolean {
  return window.matchMedia("(min-width: 75rem)").matches;
}

export function Shell() {
  const agent = useAnalystAgent();
  const route = useRoute();
  const { theme, toggle: toggleTheme } = useTheme();
  const dbStatus = useDbStatus();
  const [advisorOpen, setAdvisorOpen] = useViewState("shell.advisor", advisorOpenByDefault());
  const contentRef = useRef<HTMLElement>(null);

  // A new view starts at its top, not wherever the last one was scrolled to.
  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [route.view]);

  const ask = agent.send;
  const pages: Record<ViewId, React.ReactNode> = {
    expression: <Expression onAsk={ask} />,
    histones: <HistoneMarks onAsk={ask} />,
    chromatin: <ChromatinStates onAsk={ask} />,
    locus: <Locus onAsk={ask} gene={route.params.get("gene")} />,
    variants: <Variants onAsk={ask} />,
    conservation: <Conservation onAsk={ask} />,
    tables: <Tables />,
  };
  const page = pages[route.view];
  const dark = theme === "dark";

  return (
    <>
      <div className="app-layout">
        <aside className="nav-sidebar stack">
          <div className="sidebar-header">
            <a className="sidebar-brand" href={hrefFor("expression")} aria-label="PlotAI home">PlotAI</a>
            <Button
              variant="command"
              size="icon"
              onClick={toggleTheme}
              aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
            >
              <StateSwap state={dark} true={<LuSun />} false={<LuMoon />} />
            </Button>
          </div>
          <nav className="stack" aria-label="Views">
            {NAV.map((item) => (
              <a
                key={item.id}
                className="app-nav-link"
                href={hrefFor(item.id)}
                aria-current={route.view === item.id ? "page" : undefined}
              >
                <item.icon aria-hidden="true" />
                {item.label}
              </a>
            ))}
          </nav>
          <div className="sidebar-footer cluster" title="Son et al. 2023, queried server-side">
            <span className="status-dot" data-status={dbStatus} />
            <StateMap value={dbStatus} map={DB_LABEL} />
          </div>
        </aside>

        <div className="app-layout__main">
          <main className="app-layout__content" ref={contentRef}>
            {page}
          </main>
          <AiErrorToast />
        </div>

        <div className="advisor-summon ghost" data-awake={!advisorOpen}>
          <Button size="sm" onClick={() => setAdvisorOpen(true)} aria-controls="advisor" aria-expanded={advisorOpen}>
            <LuPanelRight aria-hidden="true" />
            Advisor
          </Button>
        </div>

        <AdvisorPanel
          blocks={agent.blocks}
          pending={agent.pending}
          processing={agent.processing}
          needsKey={agent.needsKey}
          keyError={agent.keyError}
          model={agent.model}
          modelOptions={agent.modelOptions}
          apiKeyMasked={agent.apiKeyMasked}
          serverHasKey={agent.serverHasKey}
          approveTool={agent.approveTool}
          feedbackPlot={agent.feedbackPlot}
          plotAction={agent.plotAction}
          reRenderPlot={agent.reRenderPlot}
          send={agent.send}
          setApiKey={agent.setApiKey}
          setModel={agent.setModel}
          clearApiKey={agent.clearApiKey}
          testPlot={agent.testPlot}
          open={advisorOpen}
          onClose={() => setAdvisorOpen(false)}
        />
      </div>
    </>
  );
}
