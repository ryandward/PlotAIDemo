/**
 * DuckDB WASM singleton — in-browser SQL over Parquet files.
 *
 * Parquet files live in public/data/ and are served by Vite.
 * DuckDB WASM loads them via HTTP range requests (no full download).
 */

import * as duckdb from '@duckdb/duckdb-wasm';
import duckdb_wasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import duckdb_worker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';

let dbInstance: duckdb.AsyncDuckDB | null = null;
let initPromise: Promise<duckdb.AsyncDuckDB> | null = null;

async function initDB(): Promise<duckdb.AsyncDuckDB> {
  // Resolve WASM URL to absolute so the worker can fetch it
  const wasmUrl = new URL(duckdb_wasm, window.location.href).href;

  // Fetch worker script and create same-origin blob URL
  const workerResponse = await fetch(duckdb_worker);
  const workerBlob = new Blob([await workerResponse.text()], { type: 'text/javascript' });
  const workerUrl = URL.createObjectURL(workerBlob);

  const logger = new duckdb.ConsoleLogger();
  const worker = new Worker(workerUrl);
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(wasmUrl);

  // Register all Parquet files from public/data/
  const conn = await db.connect();
  const files = [
    'expression_wide', 'expression_long', 'tissues',
    'tissue_specific_genes', 'species_specific_genes',
    'chip_seq_qc', 'rna_seq_qc', 'mbd_seq_qc',
    'human_gwas', 'dog_gwas', 'tsdmr_stats', 'barkbase',
    'gene_categories', 'chromatin_states', 'chromatin_bed',
    'super_enhancers', 'methylome',
  ];

  for (const file of files) {
    const url = `${window.location.origin}/data/${file}.parquet`;
    await db.registerFileURL(`${file}.parquet`, url, duckdb.DuckDBDataProtocol.HTTP, false);
    await conn.query(`CREATE VIEW ${file} AS SELECT * FROM '${file}.parquet'`);
  }

  await conn.close();
  return db;
}

export async function getDB(): Promise<duckdb.AsyncDuckDB> {
  if (dbInstance) return dbInstance;
  if (!initPromise) {
    initPromise = initDB().then((db) => {
      dbInstance = db;
      return db;
    }).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

export type QueryResult = Record<string, unknown>[];

export async function query(sql: string): Promise<QueryResult> {
  const db = await getDB();
  const conn = await db.connect();
  try {
    const result = await conn.query(sql);
    return result.toArray().map((row) => {
      const obj = row.toJSON();
      for (const key in obj) {
        if (typeof obj[key] === 'bigint') {
          obj[key] = Number(obj[key]);
        }
      }
      return obj;
    });
  } finally {
    await conn.close();
  }
}
