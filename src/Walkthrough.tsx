export function Walkthrough() {
  return (
    <>
      <nav className="nav-header">
        <div className="cluster">
          <strong className="study-title">Son et al. 2023</strong>
          <a className="nav-link-chapter" href="#atlas">Tissue Atlas</a>
          <a className="nav-link-chapter" href="#histones">Histone Marks</a>
          <a className="nav-link-chapter" href="#chromatin">Chromatin States</a>
          <a className="nav-link-chapter" href="#variants">Variant Tracing</a>
          <a className="nav-link-chapter" href="#conservation">Conservation</a>
        </div>
      </nav>

      <main>
        <section id="atlas" className="region">
          <div className="stack">
            <h2>Tissue Transcriptome Atlas</h2>
            <p>11 tissue types profiled with integrative next-generation sequencing.</p>
          </div>
        </section>

        <section id="histones" className="region">
          <div className="stack">
            <h2>Histone Mark Profiling</h2>
            <p>Five histone modifications mapped across all tissue types.</p>
          </div>
        </section>

        <section id="chromatin" className="region">
          <div className="stack">
            <h2>Chromatin States</h2>
            <p>Distinct chromatin states deciphered from combinatorial histone patterns.</p>
          </div>
        </section>

        <section id="variants" className="region">
          <div className="stack">
            <h2>Variant-to-Tissue Tracing</h2>
            <p>Phenotype-associated variants traced to their tissue of origin.</p>
          </div>
        </section>

        <section id="conservation" className="region">
          <div className="stack">
            <h2>Cross-Species Conservation</h2>
            <p>Conserved and dynamic epigenomic changes at tissue- and species-specific resolution.</p>
          </div>
        </section>
      </main>
    </>
  );
}
