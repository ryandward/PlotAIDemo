import { spawn } from "child_process";
import { randomUUID } from "crypto";
import express from "express";
import { mkdir, readFile, rm } from "fs/promises";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ── R package list (single source of truth: r-packages.txt) ─────
import { readFileSync } from "fs";
const R_PACKAGES = readFileSync(join(__dirname, "r-packages.txt"), "utf-8")
  .split("\n")
  .map((l) => l.trim())
  .filter(Boolean);

// ── Persistent R worker ──────────────────────────────────────────
//
// One R process serves every R job, one at a time, from a queue. The goal is
// that a bad job costs only itself: a job that runs too long is stopped and
// the jobs waiting behind it still run, and no number of bad jobs takes R
// away from everyone until the next deploy.

let _rWorker = null;
const _rQueue = []; // { job, timeout, timer, resolve, reject }; the head is the running job when _rBusy
let _rBusy = false;
let _httpgdPort = null; // Set when R worker reports HTTPGD_PORT:XXXX
let _rEnabled = true;
/** Crashes since the last job that succeeded. A stopped slow job is not a crash. */
let _rCrashes = 0;
const R_MAX_CRASHES = 3;
/** How long one job may run. The clock starts when the job starts, not while it waits its turn. */
const R_JOB_TIMEOUT_MS = Number(process.env.R_JOB_TIMEOUT_MS) || 30_000;
/** After repeated crashes R rests this long, then is tried again. */
const R_COOLDOWN_MS = Number(process.env.R_COOLDOWN_MS) || 60_000;
const R_RESPAWN_DELAY_MS = 500;

function _disableRWorker(reason, { permanent = false } = {}) {
  if (!_rEnabled) return;
  _rEnabled = false;
  console.error(`R worker disabled: ${reason}`);

  while (_rQueue.length > 0) {
    const entry = _rQueue.shift();
    clearTimeout(entry.timer);
    entry.reject(new Error(`R worker unavailable: ${reason}`));
  }
  _rBusy = false;
  _httpgdPort = null;

  // Crashing three times in a row is usually one poisonous input or a spike
  // in memory, and it passes. Only a missing Rscript cannot fix itself.
  if (permanent) return;
  setTimeout(() => {
    _rEnabled = true;
    _rCrashes = 0;
    console.log("R worker: enabled again after cooling down");
    _drainRQueue();
  }, R_COOLDOWN_MS).unref();
}

function _respawnSoon() {
  setTimeout(() => {
    getRWorker();
    // Jobs that were waiting must be picked up here. Nothing else restarts
    // the queue until the next new job arrives.
    _drainRQueue();
  }, R_RESPAWN_DELAY_MS);
}

function spawnRWorker() {
  const proc = spawn("Rscript", [join(__dirname, "r-worker.R")], {
    cwd: __dirname,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let lineBuf = "";
  proc.stdout.on("data", (chunk) => {
    // A worker that was stopped can still flush a line. It answers no job.
    if (_rWorker !== proc) return;
    lineBuf += chunk.toString();
    let nl;
    while ((nl = lineBuf.indexOf("\n")) !== -1) {
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (line) _onRResponse(line);
    }
  });

  proc.stderr.on("data", (chunk) => {
    const msg = chunk.toString().trim();
    if (msg === "READY") {
      console.log("R worker: ready (libraries loaded)");
      return;
    }
    // Parse httpgd port announcement
    const portMatch = msg.match(/HTTPGD_PORT:(\d+)/);
    if (portMatch) {
      if (_rWorker === proc) _httpgdPort = parseInt(portMatch[1], 10);
      console.log(`R worker: httpgd running on port ${portMatch[1]}`);
      return;
    }
    if (msg) console.error("R worker stderr:", msg);
  });

  proc.on("exit", (code) => {
    // A worker stopped for a slow job was already replaced by the code that
    // stopped it. Its exit is expected and is not a crash.
    if (_rWorker !== proc) return;
    _rWorker = null;
    _httpgdPort = null; // httpgd dies with the worker
    if (!_rEnabled) return;

    _rCrashes += 1;
    console.error(`R worker exited with code ${code} (crash ${_rCrashes} of ${R_MAX_CRASHES} in a row)`);
    // The job it was running dies with it. The jobs behind that one do not.
    if (_rBusy && _rQueue.length > 0) {
      const entry = _rQueue.shift();
      clearTimeout(entry.timer);
      entry.reject(new Error(`R worker crashed (exit ${code})`));
    }
    _rBusy = false;

    if (_rCrashes >= R_MAX_CRASHES) {
      _disableRWorker(`crashed ${R_MAX_CRASHES} times in a row`);
      return;
    }
    _respawnSoon();
  });

  proc.on("error", (err) => {
    if (_rWorker === proc) _rWorker = null;
    _disableRWorker(err?.message || "failed to spawn Rscript", { permanent: true });
  });

  return proc;
}

function getRWorker() {
  if (!_rEnabled) return null;
  if (_rWorker && !_rWorker.killed) return _rWorker;
  _rWorker = spawnRWorker();
  return _rWorker;
}

function _onRResponse(line) {
  if (!_rBusy || _rQueue.length === 0) {
    console.error("R worker: unexpected response (no running job):", line.slice(0, 200));
    return;
  }
  const entry = _rQueue.shift();
  clearTimeout(entry.timer);
  _rBusy = false;
  _rCrashes = 0;
  try {
    entry.resolve(JSON.parse(line));
  } catch {
    entry.reject(new Error(`R worker returned invalid JSON: ${line.slice(0, 200)}`));
  }
  _drainRQueue();
}

/** Stops the running job because it ran too long, and replaces the worker it was running in. */
function _stopSlowJob(entry) {
  if (_rQueue[0] !== entry || !_rBusy) return;
  _rQueue.shift();
  _rBusy = false;
  entry.reject(new Error(`R job ran longer than ${Math.round(entry.timeout / 1000)} s and was stopped`));
  console.error(`R worker: stopped a job after ${Math.round(entry.timeout / 1000)} s; ${_rQueue.length} job(s) waiting`);

  const worker = _rWorker;
  _rWorker = null; // marks this worker's exit as expected
  _httpgdPort = null;
  if (worker) worker.kill("SIGKILL");
  _respawnSoon();
}

function _drainRQueue() {
  if (_rBusy || _rQueue.length === 0) return;
  if (!_rEnabled) {
    while (_rQueue.length > 0) _rQueue.shift().reject(new Error("R worker disabled"));
    return;
  }
  const worker = getRWorker();
  if (!worker) {
    while (_rQueue.length > 0) _rQueue.shift().reject(new Error("R worker unavailable"));
    return;
  }
  _rBusy = true;
  const entry = _rQueue[0];
  entry.timer = setTimeout(() => _stopSlowJob(entry), entry.timeout);
  worker.stdin.write(JSON.stringify(entry.job) + "\n");
}

function runR(job, timeout = R_JOB_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    if (!_rEnabled) {
      reject(new Error("R worker disabled"));
      return;
    }
    _rQueue.push({ job, timeout, timer: null, resolve, reject });
    _drainRQueue();
  });
}

// Start R worker eagerly so libraries load during server boot
getRWorker();

// ── DuckDB singleton (lifted from GenomeHub) ──────────────────────

let _initPromise = null;

const PARQUET_DIR = join(__dirname, "public", "data");

const TABLES = [
  "expression_wide", "expression_long", "tissues",
  "tissue_specific_genes", "species_specific_genes",
  "chip_seq_qc", "rna_seq_qc", "mbd_seq_qc",
  "human_gwas", "dog_gwas", "tsdmr_stats", "barkbase",
  "gene_categories", "chromatin_states", "chromatin_bed",
  "super_enhancers", "methylome", "gene_coordinates",
];

async function getDuckDB() {
  if (_initPromise) return _initPromise;

  _initPromise = (async () => {
    const { DuckDBInstance } = await import("@duckdb/node-api");
    const db = await DuckDBInstance.create(":memory:");

    const conn = await db.connect();
    try {
      for (const table of TABLES) {
        const path = join(PARQUET_DIR, `${table}.parquet`).replace(/'/g, "''");
        // Filter bad rows from super_enhancers (has "Domain" as tissue_code — header leak)
        if (table === "super_enhancers") {
          await conn.run(
            `CREATE VIEW ${table} AS SELECT tissue_code, chrom, "start" AS start_bp, "end" AS end_bp FROM read_parquet('${path}') WHERE tissue_code != 'Domain'`,
          );
        } else if (table === "chromatin_bed") {
          await conn.run(
            `CREATE VIEW ${table}_raw AS SELECT *, "start" AS start_bp, "end" AS end_bp FROM read_parquet('${path}')`,
          );
        } else if (table === "methylome") {
          await conn.run(
            `CREATE VIEW ${table} AS SELECT *, "start" AS start_bp, "end" AS end_bp FROM read_parquet('${path}')`,
          );
        } else {
          await conn.run(
            `CREATE VIEW ${table} AS SELECT * FROM read_parquet('${path}')`,
          );
        }
      }
      // ChromHMM state labels (from Son et al. 2023 Fig. 4A)
      await conn.run(`CREATE TABLE chromatin_labels(state_number INT, state_label VARCHAR, state_full_name VARCHAR, state_category VARCHAR);
        INSERT INTO chromatin_labels VALUES
          (1,  'TssA',       'Active TSS',               'Promoter'),
          (2,  'TssWk',      'Weak TSS',                 'Promoter'),
          (3,  'TssAFlnk1',  'Flanking Active TSS 1',    'Promoter'),
          (4,  'TssAFlnk2',  'Flanking Active TSS 2',    'Promoter'),
          (5,  'EnhA',       'Active Enhancer',           'Enhancer'),
          (6,  'EnhWk',      'Weak Enhancer',             'Enhancer'),
          (7,  'EnhPd',      'Poised Enhancer',           'Enhancer'),
          (8,  'TssEnhBiv',  'Bivalent TSS/Enhancer',     'Bivalent'),
          (9,  'ReprP',      'Repressed Polycomb',        'Repressive'),
          (10, 'Repr',       'Repressed',                 'Repressive'),
          (11, 'ZNF/Rpts',   'ZNF Genes & Repeats',      'Other'),
          (12, 'Het',        'Heterochromatin',            'Other'),
          (13, 'Quies',      'Quiescent/Low',              'Other');`);

      // Enriched chromatin views with functional labels
      await conn.run(`CREATE VIEW chromatin_bed AS
        SELECT r.tissue_code, r.chrom, r.start_bp, r.end_bp,
          r.state_name, cl.state_label, cl.state_full_name, cl.state_category
        FROM chromatin_bed_raw r
        LEFT JOIN chromatin_labels cl ON TRY_CAST(r.state_name AS INT) = cl.state_number`);

      await conn.run(`CREATE VIEW chromatin_states_labeled AS
        SELECT cs.tissue_code, cs.state_name,
          cl.state_label, cl.state_full_name, cl.state_category,
          cs.segment_count, cs.total_bp
        FROM chromatin_states cs
        LEFT JOIN chromatin_labels cl ON TRY_CAST(cs.state_name AS INT) = cl.state_number`);

      // Unified gene annotation view — combines tissue- and species-specific
      await conn.run(`CREATE VIEW gene_annotations AS
        SELECT *, 'tissue' AS source FROM tissue_specific_genes
        UNION ALL
        SELECT *, 'species' AS source FROM species_specific_genes`);

      // Pre-computed tissue specificity — filters out noise (max_fpkm < 1 = not real expression)
      await conn.run(`CREATE VIEW gene_specificity AS
        WITH unpivoted AS (
          SELECT gene_id,
            UNNEST(['CL','CR','CO','KI','LI','LU','MG','OV','PA','SP','ST']) AS tissue_code,
            UNNEST([CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST]) AS fpkm
          FROM expression_wide
        ),
        ranked AS (
          SELECT *,
            RANK() OVER (PARTITION BY gene_id ORDER BY fpkm DESC) AS tissue_rank,
            MAX(fpkm) OVER (PARTITION BY gene_id) AS max_fpkm,
            AVG(fpkm) OVER (PARTITION BY gene_id) AS mean_fpkm,
            STDDEV(fpkm) OVER (PARTITION BY gene_id) AS std_fpkm
          FROM unpivoted
          WHERE gene_id IN (SELECT gene_id FROM expression_wide WHERE GREATEST(CL,CR,CO,KI,LI,LU,MG,OV,PA,SP,ST) >= 1)
        )
        SELECT
          gene_id,
          tissue_code,
          fpkm,
          tissue_rank,
          max_fpkm,
          mean_fpkm,
          CASE WHEN std_fpkm > 0 THEN (fpkm - mean_fpkm) / std_fpkm ELSE 0 END AS z_score,
          CASE WHEN max_fpkm > 0 THEN fpkm / max_fpkm ELSE 0 END AS fraction_of_max
        FROM ranked`);

      // Per-tissue distribution stats — know the landscape before interpreting any point
      await conn.run(`CREATE VIEW tissue_distributions AS
        WITH unpivoted AS (
          SELECT gene_id,
            UNNEST(['CL','CR','CO','KI','LI','LU','MG','OV','PA','SP','ST']) AS tissue_code,
            UNNEST([CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST]) AS fpkm
          FROM expression_wide
        )
        SELECT
          tissue_code,
          COUNT(*) AS n_genes,
          MEDIAN(fpkm) AS median_fpkm,
          QUANTILE_CONT(fpkm, 0.25) AS q25,
          QUANTILE_CONT(fpkm, 0.75) AS q75,
          QUANTILE_CONT(fpkm, 0.90) AS p90,
          QUANTILE_CONT(fpkm, 0.95) AS p95,
          QUANTILE_CONT(fpkm, 0.99) AS p99,
          AVG(fpkm) AS mean_fpkm,
          MAX(fpkm) AS max_fpkm
        FROM unpivoted
        GROUP BY tissue_code`);

      // Per-gene-per-tissue: where does this gene sit in that tissue's distribution?
      await conn.run(`CREATE VIEW gene_percentiles AS
        WITH unpivoted AS (
          SELECT gene_id,
            UNNEST(['CL','CR','CO','KI','LI','LU','MG','OV','PA','SP','ST']) AS tissue_code,
            UNNEST([CL, CR, CO, KI, LI, LU, MG, OV, PA, SP, ST]) AS fpkm
          FROM expression_wide
        )
        SELECT
          gene_id,
          tissue_code,
          fpkm,
          PERCENT_RANK() OVER (PARTITION BY tissue_code ORDER BY fpkm) AS percentile
        FROM unpivoted`);

      // One row per tissue — regulatory landscape at a glance
      await conn.run(`CREATE VIEW tissue_regulatory_landscape AS
        WITH se AS (
          SELECT tissue_code, COUNT(*) AS se_count,
            AVG(end_bp - start_bp)::DOUBLE AS avg_se_bp,
            SUM(end_bp - start_bp)::DOUBLE AS total_se_bp
          FROM super_enhancers GROUP BY tissue_code
        ),
        dmr AS (
          SELECT tissue_code,
            TRY_CAST(hyper_100bp AS DOUBLE) AS hyper_dmrs,
            TRY_CAST(hypo_100bp AS DOUBLE) AS hypo_dmrs
          FROM tsdmr_stats
          WHERE TRY_CAST(hyper_100bp AS DOUBLE) IS NOT NULL
            AND tissue_code NOT IN ('CRCL', 'Total count')
        ),
        cs AS (
          SELECT tissue_code, COUNT(DISTINCT state_name) AS n_states,
            SUM(total_bp)::DOUBLE AS total_chromatin_bp
          FROM chromatin_states GROUP BY tissue_code
        )
        SELECT
          t.tissue_code,
          td.median_fpkm, td.q25, td.q75, td.p99,
          se.se_count, se.avg_se_bp, se.total_se_bp,
          dmr.hyper_dmrs, dmr.hypo_dmrs,
          cs.n_states, cs.total_chromatin_bp
        FROM (SELECT UNNEST(['CL','CR','CO','KI','LI','LU','MG','OV','PA','SP','ST']) AS tissue_code) t
        LEFT JOIN tissue_distributions td ON t.tissue_code = td.tissue_code
        LEFT JOIN se ON t.tissue_code = se.tissue_code
        LEFT JOIN dmr ON t.tissue_code = dmr.tissue_code
        LEFT JOIN cs ON t.tissue_code = cs.tissue_code`);

      // Enriched gene annotations — GTF names fill gaps the paper's tables miss
      await conn.run(`CREATE VIEW gene_names AS
        SELECT
          gc.gene_id, gc.chrom, gc.gene_start, gc.gene_end, gc.strand, gc.biotype,
          COALESCE(ga."Gene name", gc.gene_name) AS gene_name,
          ga."Human gene name" AS human_gene_name,
          ga.k_cluster,
          ga.source AS annotation_source
        FROM gene_coordinates gc
        LEFT JOIN gene_annotations ga ON gc.gene_id = ga.GeneID`);

      // Pre-computed: which super enhancers overlap each gene? (tissue-specific)
      await conn.run(`CREATE VIEW gene_enhancers AS
        SELECT
          gc.gene_id,
          COALESCE(ga."Gene name", gc.gene_name) AS gene_name,
          se.tissue_code,
          gc.chrom,
          gc.gene_start, gc.gene_end,
          se.start_bp AS se_start, se.end_bp AS se_end,
          (se.end_bp - se.start_bp) AS se_size_bp,
          (LEAST(se.end_bp, gc.gene_end) - GREATEST(se.start_bp, gc.gene_start)) AS overlap_bp
        FROM gene_coordinates gc
        JOIN super_enhancers se
          ON gc.chrom = se.chrom
          AND gc.gene_start < se.end_bp
          AND gc.gene_end > se.start_bp
        LEFT JOIN gene_annotations ga ON gc.gene_id = ga.GeneID`);

      // Pre-computed: chromatin state at each gene locus (tissue-specific)
      await conn.run(`CREATE VIEW gene_chromatin AS
        SELECT
          gc.gene_id,
          COALESCE(ga."Gene name", gc.gene_name) AS gene_name,
          cb.tissue_code,
          cb.state_label, cb.state_category,
          gc.chrom,
          SUM(LEAST(cb.end_bp, gc.gene_end) - GREATEST(cb.start_bp, gc.gene_start)) AS overlap_bp
        FROM gene_coordinates gc
        JOIN chromatin_bed cb
          ON gc.chrom = cb.chrom
          AND gc.gene_start < cb.end_bp
          AND gc.gene_end > cb.start_bp
        LEFT JOIN gene_annotations ga ON gc.gene_id = ga.GeneID
        GROUP BY gc.gene_id, gc.gene_name, ga."Gene name", cb.tissue_code, cb.state_label, cb.state_category, gc.chrom`);

      // Pre-computed: super enhancers overlapping chromatin states (tissue-specific)
      await conn.run(`CREATE VIEW enhancer_chromatin AS
        SELECT
          se.tissue_code,
          se.chrom,
          se.start_bp AS se_start, se.end_bp AS se_end,
          cb.state_label, cb.state_category,
          SUM(LEAST(se.end_bp, cb.end_bp) - GREATEST(se.start_bp, cb.start_bp)) AS overlap_bp
        FROM super_enhancers se
        JOIN chromatin_bed cb
          ON se.tissue_code = cb.tissue_code
          AND se.chrom = cb.chrom
          AND se.start_bp < cb.end_bp
          AND se.end_bp > cb.start_bp
        GROUP BY se.tissue_code, se.chrom, se.start_bp, se.end_bp, cb.state_label, cb.state_category`);

      const viewCount = TABLES.length + 10;
      console.log(`DuckDB: registered ${viewCount} views (incl. overlap views)`);
    } finally {
      conn.closeSync();
    }

    return db;
  })();

  return _initPromise;
}

// ── Query endpoint ────────────────────────────────────────────────

app.use(express.json({ limit: "5mb" }));

app.post("/api/query", async (req, res) => {
  const { sql } = req.body ?? {};
  if (!sql || typeof sql !== "string") {
    return res.status(400).json({ error: "Missing sql" });
  }

  try {
    const db = await getDuckDB();
    const conn = await db.connect();
    try {
      const result = await conn.runAndReadAll(sql);
      const columns = result.columnNames();
      const rows = [];
      const chunks = result.getColumns();

      const numRows = chunks[0]?.length ?? 0;
      for (let r = 0; r < numRows; r++) {
        const row = {};
        for (let c = 0; c < columns.length; c++) {
          let val = chunks[c][r];
          if (typeof val === "bigint") val = Number(val);
          else if (val instanceof Date) val = val.toISOString();
          else if (ArrayBuffer.isView(val)) val = Array.from(val);
          else if (val !== null && typeof val === "object" && typeof val.toString === "function" && val.constructor?.name !== "Object" && !Array.isArray(val)) {
            // DuckDB special types (DuckDBDecimalValue, etc.) — coerce to number or string
            const n = Number(val.toString());
            val = Number.isNaN(n) ? val.toString() : n;
          }
          // Round floats to 2 decimal places to save tokens
          if (typeof val === "number" && !Number.isInteger(val)) {
            val = Math.round(val * 100) / 100;
          }
          row[columns[c]] = val;
        }
        rows.push(row);
      }

      res.json(rows);
    } finally {
      conn.closeSync();
    }
  } catch (err) {
    console.error("Query error:", err.message);
    res.status(400).json({ error: err.message });
  }
});

// ── R rendering endpoint ─────────────────────────────────────────

app.post("/api/render", async (req, res) => {
  const { sql, code, width = 600, height = 450 } = req.body ?? {};
  if (!sql || typeof sql !== "string" || !code || typeof code !== "string") {
    return res.status(400).json({ error: "Missing sql or code" });
  }

  const tmpdir = join("/tmp", `render-${randomUUID()}`);
  const dataPath = join(tmpdir, "data.csv");
  const pngPath = join(tmpdir, "plot.png");

  try {
    await mkdir(tmpdir, { recursive: true });

    const db = await getDuckDB();
    const conn = await db.connect();
    try {
      await conn.run(`COPY (${sql}) TO '${dataPath.replace(/'/g, "''")}' (FORMAT CSV, HEADER)`);
    } finally {
      conn.closeSync();
    }

    // httpgd mode: no png_path needed, R worker returns plot index
    const job = _httpgdPort
      ? { data_path: dataPath, code, type: "plot" }
      : { data_path: dataPath, code, type: "plot", png_path: pngPath, width: Number(width), height: Number(height) };

    const result = await runR(job);

    if (!result.ok) {
      return res.status(400).json({ error: `R error: ${result.error}` });
    }

    // httpgd mode — return plot index, frontend fetches image from httpgd proxy
    if (result.plot_index != null) {
      return res.json({ plotIndex: result.plot_index });
    }

    // PNG fallback
    let png;
    try {
      png = await readFile(pngPath);
    } catch {
      return res.status(400).json({ error: "R produced no plot — check the code for errors." });
    }

    res.setHeader("Content-Type", "image/png");
    res.send(png);
  } catch (err) {
    console.error("Render error:", err.message);
    res.status(500).json({ error: err.message });
  } finally {
    rm(tmpdir, { recursive: true, force: true }).catch(() => {});
  }
});

// ── Sandbox render endpoint (JSON-only, for manual R iteration) ──

app.post("/api/sandbox/render", async (req, res) => {
  const { sql, code } = req.body ?? {};
  if (!sql || typeof sql !== "string" || !code || typeof code !== "string") {
    return res.status(400).json({ error: "Missing sql or code" });
  }

  const tmpdir = join("/tmp", `sandbox-${randomUUID()}`);
  const dataPath = join(tmpdir, "data.csv");

  try {
    await mkdir(tmpdir, { recursive: true });

    const db = await getDuckDB();
    const conn = await db.connect();
    try {
      await conn.run(`COPY (${sql}) TO '${dataPath.replace(/'/g, "''")}' (FORMAT CSV, HEADER)`);
    } finally {
      conn.closeSync();
    }

    const result = await runR({ data_path: dataPath, code, type: "plot" });

    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }

    res.json({ plotIndex: result.plot_index ?? null, warnings: result.warnings ?? null });
  } catch (err) {
    console.error("Sandbox render error:", err.message);
    res.status(500).json({ error: err.message });
  } finally {
    rm(tmpdir, { recursive: true, force: true }).catch(() => {});
  }
});

// ── R stats endpoint (text output, no plot) ─────────────────────

app.post("/api/rstat", async (req, res) => {
  const { sql, code } = req.body ?? {};
  if (!sql || typeof sql !== "string" || !code || typeof code !== "string") {
    return res.status(400).json({ error: "Missing sql or code" });
  }

  const tmpdir = join("/tmp", `rstat-${randomUUID()}`);
  const dataPath = join(tmpdir, "data.csv");

  try {
    await mkdir(tmpdir, { recursive: true });

    const db = await getDuckDB();
    const conn = await db.connect();
    try {
      await conn.run(`COPY (${sql}) TO '${dataPath.replace(/'/g, "''")}' (FORMAT CSV, HEADER)`);
    } finally {
      conn.closeSync();
    }

    const result = await runR({ data_path: dataPath, code });

    if (!result.ok) {
      return res.status(400).json({ error: `R error: ${result.error}` });
    }

    res.json({ output: result.output || "", warnings: result.warnings || undefined });
  } catch (err) {
    console.error("Rstat error:", err.message);
    res.status(500).json({ error: err.message });
  } finally {
    rm(tmpdir, { recursive: true, force: true }).catch(() => {});
  }
});

// ── R package list endpoint ──────────────────────────────────────
app.get("/api/r-packages", (_req, res) => {
  res.json({ packages: R_PACKAGES });
});

// ── Advisor status — lets the client know if a key is needed ─────
app.get("/api/advisor-status", (_req, res) => {
  res.json({ keyConfigured: !!process.env.ANTHROPIC_API_KEY });
});

// Claude API relay — direct fetch instead of proxy (avoids ECONNRESET on Railway)
if (!process.env.ANTHROPIC_API_KEY) {
  console.warn("WARNING: ANTHROPIC_API_KEY not set — advisor will not work");
}
app.post("/api/claude/v1/messages", async (req, res) => {
  const apiPath = "/v1/messages";
  try {
    const clientKey = req.headers["x-anthropic-key"];
    const resolvedKey = clientKey || process.env.ANTHROPIC_API_KEY || "";
    if (!resolvedKey) {
      return res.status(401).json({
        error: {
          type: "authentication_error",
          message: "No Anthropic API key configured. Set ANTHROPIC_API_KEY or provide x-anthropic-key.",
        },
      });
    }
    const keySource = clientKey ? "client" : process.env.ANTHROPIC_API_KEY ? "env" : "NONE";
    const masked = resolvedKey ? resolvedKey.slice(0, 10) + "…" + resolvedKey.slice(-4) : "(empty)";
    console.log(`Claude relay: using ${keySource} key ${masked}`);
    const upstreamHeaders = {
      "Content-Type": "application/json",
      "x-api-key": resolvedKey,
      // The browser SDK sends the API version its types were built for.
      "anthropic-version": req.headers["anthropic-version"] || "2023-06-01",
    };
    const beta = req.headers["anthropic-beta"];
    if (beta) upstreamHeaders["anthropic-beta"] = beta;
    const upstream = await fetch(`https://api.anthropic.com${apiPath}`, {
      method: "POST",
      headers: upstreamHeaders,
      body: JSON.stringify(req.body),
    });
    res.status(upstream.status);
    for (const [key, value] of upstream.headers) {
      if (!["content-encoding", "transfer-encoding", "connection"].includes(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    }
    // Stream SSE responses, buffer everything else
    if (req.body.stream) {
      if (!upstream.body) {
        return res.status(502).json({ error: "Relay error: upstream stream body missing" });
      }
      const reader = upstream.body.getReader();
      const pump = async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) { res.end(); return; }
          res.write(value);
        }
      };
      pump().catch((streamErr) => {
        console.error("Claude relay stream error:", streamErr?.message || streamErr);
        res.end();
      });
    } else {
      const body = await upstream.text();
      res.send(body);
    }
  } catch (err) {
    console.error("Claude relay error:", err.message);
    res.status(502).json({ error: `Relay error: ${err.message}` });
  }
});

// ── httpgd proxy — forward /api/httpgd/* to R worker's httpgd server ──
app.get("/api/httpgd/{*splat}", async (req, res) => {
  if (!_httpgdPort) {
    return res.status(503).json({ error: "httpgd not available" });
  }
  // Strip /api/httpgd prefix → forward to httpgd server
  const rawPath = req.url.replace(/^\/api\/httpgd/, "");
  // Strip &download=filename before forwarding to httpgd
  const downloadMatch = rawPath.match(/[&?]download=([^&]+)/);
  const upstreamPath = rawPath.replace(/[&?]download=[^&]+/, "");
  try {
    const upstream = await fetch(`http://127.0.0.1:${_httpgdPort}${upstreamPath}`);
    res.status(upstream.status);
    for (const [key, value] of upstream.headers) {
      if (!["content-encoding", "transfer-encoding", "connection"].includes(key.toLowerCase())) {
        res.setHeader(key, value);
      }
    }
    if (downloadMatch) {
      res.setHeader("Content-Disposition", `attachment; filename="${decodeURIComponent(downloadMatch[1])}"`);
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch (err) {
    console.error("httpgd proxy error:", err.message);
    res.status(502).json({ error: `httpgd proxy error: ${err.message}` });
  }
});

// Serve Vite build output
app.use(express.static(join(__dirname, "dist")));

// SPA fallback — all non-API routes serve index.html
app.get("/{*splat}", (_req, res) => {
  res.sendFile(join(__dirname, "dist", "index.html"));
});

app.listen(PORT, () => {
  console.log(`PlotAIDemo running on port ${PORT}`);
});
