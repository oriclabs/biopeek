// BioPeek's 10x matrix reader against SciPy (every cell's figures, the
// medians, genes detected, the top 20 genes) and, where given, 10x's own
// metrics_summary.csv. node scripts/check-mtx.mjs <dir> [metrics.csv] ...
import { readFileSync, createReadStream, existsSync } from "node:fs";
import { createGunzip, gunzipSync } from "node:zlib";
import { join } from "node:path";
import { createRequire } from "node:module";
const Mtx = createRequire(import.meta.url)("../src/mtx.js");
let pass = 0, fail = 0;
const check = (what, ok, note) => { ok ? pass++ : fail++; if (!ok) console.log("   FAIL " + what + ": " + note); };
const find = (d, names) => { for (const n of names) for (const e of ["", ".gz"]) if (existsSync(join(d, n + e))) return join(d, n + e); return null; };
const text = (p) => { const b = readFileSync(p); return (p.endsWith(".gz") ? gunzipSync(b) : b).toString("utf8"); };
const args = process.argv.slice(2);
for (let a = 0; a < args.length; a++) {
  const d = args[a], metrics = args[a + 1] && args[a + 1].endsWith(".csv") ? args[++a] : null;
  const ref = JSON.parse(readFileSync(join(d, "mtx-reference.json"), "utf8"));
  const genes = Mtx.features(text(find(d, ["features.tsv", "genes.tsv"]))), cells = Mtx.lines(text(find(d, ["barcodes.tsv"])));
  const r = Mtx.reader(Mtx.groupsOf(genes)), path = find(d, ["matrix.mtx"]), t0 = Date.now();
  let stream = createReadStream(path);
  if (path.endsWith(".gz")) stream = stream.pipe(createGunzip());
  stream.setEncoding("utf8");
  for await (const chunk of stream) r.push(chunk);
  const m = r.end(), s = Mtx.summarise(m, cells, genes), ms = Date.now() - t0;
  console.log(`${d.split(/[\\/]/).slice(-2).join("/")}: ${m.rows} x ${m.cols}, ${m.entries.toLocaleString()} entries, ${ms} ms`);
  const c = (n) => s.columns.indexOf(n);
  check("shape", m.rows === ref.rows && m.cols === ref.cols && m.entries === ref.nnz, `${m.rows}x${m.cols}/${m.entries} vs ${ref.rows}x${ref.cols}/${ref.nnz}`);
  const each = (name, col, key, tol) => {
    let bad = -1;
    for (let k = 0; k < ref[key].length; k++) if (Math.abs(s.rows[k][c(col)] - ref[key][k]) > tol) { bad = k; break; }
    check(name + " of every cell", bad < 0, bad < 0 ? "" : `cell ${bad + 1}: ${s.rows[bad][c(col)]} vs ${ref[key][bad]}`);
  };
  each("total counts", "total_counts", "total_counts", 1e-9);
  each("genes", "n_genes_by_counts", "n_genes", 0);
  each("% mitochondrial", "pct_counts_mt", "pct_mt", 1e-4);
  each("% ribosomal", "pct_counts_ribo", "pct_ribo", 1e-4);
  const num = (k) => Number(String(s.stats[k]).replace(/,/g, ""));
  check("median counts", num("Median counts per cell") === ref.median_counts, `${s.stats["Median counts per cell"]} vs ${ref.median_counts}`);
  check("median genes", num("Median genes per cell") === ref.median_genes, `${s.stats["Median genes per cell"]} vs ${ref.median_genes}`);
  check("genes detected", num("Genes detected (in any cell)") === ref.detected, `${s.stats["Genes detected (in any cell)"]} vs ${ref.detected}`);
  check("total counts", num("Total counts") === ref.total, `${s.stats["Total counts"]} vs ${ref.total}`);
  check("top 20 genes", JSON.stringify(s.top.map((g) => [g.name, g.total])) === JSON.stringify(ref.top), JSON.stringify(s.top.slice(0, 3)) + " vs " + JSON.stringify(ref.top.slice(0, 3)));
  check("barcodes", s.rows[0][0] === cells[0] && s.rows[s.rows.length - 1][0] === cells[cells.length - 1], s.rows[0][0]);
  if (metrics) {
    const [h, v] = readFileSync(metrics, "utf8").trim().split(/\r?\n/).map((l) => l.match(/("[^"]*"|[^,]+)/g).map((x) => x.replace(/"/g, "").replace(/,/g, "")));
    const ten = (k) => Number(v[h.indexOf(k)]);
    check("10x Estimated Number of Cells", m.cols === ten("Estimated Number of Cells"), `${m.cols} vs ${ten("Estimated Number of Cells")}`);
    check("10x Median Genes per Cell", num("Median genes per cell") === ten("Median Genes per Cell"), `${s.stats["Median genes per cell"]} vs ${ten("Median Genes per Cell")}`);
    check("10x Median UMI Counts per Cell", num("Median counts per cell") === ten("Median UMI Counts per Cell"), `${s.stats["Median counts per cell"]} vs ${ten("Median UMI Counts per Cell")}`);
    check("10x Total Genes Detected", num("Genes detected (in any cell)") === ten("Total Genes Detected"), `${s.stats["Genes detected (in any cell)"]} vs ${ten("Total Genes Detected")}`);
  }
}
console.log(`\n${pass}/${pass + fail} figures agree`);
process.exit(fail ? 1 : 0);
