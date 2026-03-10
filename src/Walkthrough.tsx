import { useEffect, useState } from "react";
import { TissueAtlas } from "./chapters/TissueAtlas";
import { HistoneMarks } from "./chapters/HistoneMarks";
import { ChromatinStates } from "./chapters/ChromatinStates";
import { VariantTracing } from "./chapters/VariantTracing";
import { Conservation } from "./chapters/Conservation";
import { RawData } from "./chapters/RawData";
import { AdvisorPanel } from "./components/AdvisorPanel";
import { useAnalystAgent } from "./lib/useAnalystAgent";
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

export function Walkthrough() {
  const agent = useAnalystAgent();

  return (
    <>
      <nav className="nav-header">
        <div className="cluster">
          <strong className="study-title">Son et al. 2023</strong>
          <a className="nav-link-chapter" href="#atlas">Tissue Atlas</a>
          <a className="nav-link-chapter" href="#histones">Histone Marks</a>
          <a className="nav-link-chapter" href="#chromatin">Chromatin States</a>
          <a className="nav-link-chapter" href="#variants">GWAS</a>
          <a className="nav-link-chapter" href="#conservation">Conservation</a>
          <a className="nav-link-chapter" href="#data">Raw Data</a>
        </div>
      </nav>

      <div className="walkthrough-layout">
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

        <AdvisorPanel
          blocks={agent.blocks}
          pending={agent.pending}
          processing={agent.processing}
          needsKey={agent.needsKey}
          approveTool={agent.approveTool}
          feedbackPlot={agent.feedbackPlot}
          setApiKey={agent.setApiKey}
        />
      </div>
    </>
  );
}
