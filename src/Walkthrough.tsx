import { useCallback, useEffect, useRef, useState } from "react";
import { ChromatinStates } from "./chapters/ChromatinStates";
import { Conservation } from "./chapters/Conservation";
import { HistoneMarks } from "./chapters/HistoneMarks";
import { RawData } from "./chapters/RawData";
import { TissueAtlas } from "./chapters/TissueAtlas";
import { VariantTracing } from "./chapters/VariantTracing";
import { AdvisorPanel } from "./components/AdvisorPanel";
import { useAnalystAgent } from "./lib/agent";
import { clearAiError, getAiErrorState, subscribeAiError } from "./lib/aiErrorStore";
import { query } from "./lib/db";

function DBStatus() {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    query("SELECT 1 AS ok")
      .then(() => setStatus("ready"))
      .catch((e) => {
        setStatus("error");
        setErrorMsg(String(e));
      });
  }, []);

  if (status === "loading") return <div className="text-caption color-muted">Connecting to database...</div>;
  if (status === "error") return <div className="error-text">Database connection failed: {errorMsg}</div>;
  return null;
}

function NavBar({ activeSection }: { activeSection: string }) {
  const navRef = useRef<HTMLElement>(null);
  const clusterRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const [navZoom, setNavZoom] = useState(1);

  useEffect(() => {
    function measure() {
      const nav = navRef.current;
      const cluster = clusterRef.current;
      if (!nav || !cluster) return;
      const navStyle = getComputedStyle(nav);
      const available = nav.clientWidth - parseFloat(navStyle.paddingLeft) - parseFloat(navStyle.paddingRight);
      // scrollWidth is unaffected by CSS zoom — already the true intrinsic width
      const gap = parseFloat(getComputedStyle(cluster).columnGap) || 0;
      let intrinsic = 0;
      for (const child of cluster.children) {
        intrinsic += (child as HTMLElement).scrollWidth;
      }
      intrinsic += gap * Math.max(0, cluster.children.length - 1);
      setNavZoom(intrinsic > available ? available / intrinsic : 1);
    }
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const updateIndicator = useCallback(() => {
    const nav = navRef.current;
    const indicator = indicatorRef.current;
    if (!nav || !indicator || !activeSection) {
      if (indicator) indicator.style.opacity = "0";
      return;
    }
    const link = nav.querySelector(`[href="#${activeSection}"]`) as HTMLElement | null;
    if (!link) return;
    const navRect = nav.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    const pad = 4;
    indicator.style.left = `${linkRect.left - navRect.left - pad}px`;
    indicator.style.top = `${linkRect.top - navRect.top - pad}px`;
    indicator.style.width = `${linkRect.width + pad * 2}px`;
    indicator.style.height = `${linkRect.height + pad * 2}px`;
    indicator.style.opacity = "1";
  }, [activeSection, navZoom]);

  useEffect(() => {
    updateIndicator();
  }, [updateIndicator]);

  return (
    <nav className="nav-header" ref={navRef}>
      <div className="cluster" ref={clusterRef} style={{ zoom: navZoom < 1 ? navZoom : undefined } as React.CSSProperties}>
        {SECTIONS.map((s) => (
          <a
            key={s.id}
            className={`nav-link-chapter${activeSection === s.id ? " nav-link-chapter--active" : ""}`}
            href={`#${s.id}`}
            data-label={s.label}
          >
            {s.label}
          </a>
        ))}
      </div>
      <div className="nav-indicator" ref={indicatorRef} />
    </nav>
  );
}

function AiErrorBanner() {
  const [aiError, setAiError] = useState(getAiErrorState);

  useEffect(() => subscribeAiError(setAiError), []);

  if (!aiError.message) return null;

  return (
    <div className="ai-error-banner" role="alert" aria-live="polite">
      <span className="ai-error-banner__message">{aiError.message}</span>
      <button className="button button--secondary ai-error-banner__dismiss" onClick={clearAiError}>
        Dismiss
      </button>
    </div>
  );
}

const SECTIONS = [
  { id: "atlas", label: "Expression" },
  { id: "histones", label: "Histone Marks" },
  { id: "chromatin", label: "Chromatin States" },
  { id: "variants", label: "Disease Variants" },
  { id: "conservation", label: "Conservation" },
  { id: "data", label: "Raw Data" },
] as const;

function useActiveSection() {
  const [active, setActive] = useState<string>("");
  const ratios = useRef<Record<string, number>>({});

  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter(Boolean) as HTMLElement[];
    if (els.length === 0) return;

    // Shrink the observation area so sections aren't "active" until they clear the nav
    const navHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--nav-height")) || 48;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          ratios.current[entry.target.id] = entry.intersectionRatio;
        }
        // Pick the section with the highest visible ratio
        let best = "";
        let bestRatio = 0;
        for (const [id, ratio] of Object.entries(ratios.current)) {
          if (ratio > bestRatio) {
            best = id;
            bestRatio = ratio;
          }
        }
        if (best) setActive(best);
      },
      { rootMargin: `-${navHeight}px 0px 0px 0px`, threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
    );

    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return active;
}

export function Walkthrough() {
  const agent = useAnalystAgent();
  const activeSection = useActiveSection();

  return (
    <>
      <AiErrorBanner />
      <div className="walkthrough-layout">
        <div className="walkthrough-main">
          <NavBar activeSection={activeSection} />
          <main className="center">
            <DBStatus />

          <section id="atlas" className="region">
            <TissueAtlas onAdvisorMessage={agent.send} />
          </section>

          <section id="histones" className="region">
            <HistoneMarks onAdvisorMessage={agent.send} />
          </section>

          <section id="chromatin" className="region">
            <ChromatinStates />
          </section>

          <section id="variants" className="region">
            <VariantTracing />
          </section>

          <section id="conservation" className="region">
            <Conservation />
          </section>

            <section id="data" className="region">
              <RawData />
            </section>
          </main>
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
        />
      </div>
    </>
  );
}
