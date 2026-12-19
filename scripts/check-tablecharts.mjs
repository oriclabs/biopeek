// BioPeek's table charts against matplotlib, SciPy, pandas and seaborn.
// node scripts/check-tablecharts.mjs <reference.json>   (from tablecharts-reference.py)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const T = createRequire(import.meta.url)("../src/tablecharts.js");
const sets = JSON.parse(readFileSync(process.argv[2], "utf8"));
let pass = 0, fail = 0;
const near = (a, b, tol = 1e-9) => (a === null || Number.isNaN(a)) ? (b === null || Number.isNaN(b)) : Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const check = (what, ok, note) => { ok ? pass++ : fail++; if (!ok) console.log("   FAIL " + what + ": " + note); };
for (const s of sets) {
  const t0 = Date.now(), cols = s.numeric.map((c) => s.columns[c].map((v) => (v === null ? NaN : v)));
  if (s.box) {
    s.numeric.forEach((c, ci) => {
      for (const [g, want] of Object.entries(s.box[c])) {
        const vals = cols[ci].filter((v, i) => s.group[i] === g), b = T.boxStats(vals), v = T.violin(b.sorted, 64);
        for (const k of ["n", "q1", "median", "q3", "whiskerLow", "whiskerHigh", "mean"]) check(`${s.name} ${c} ${g} ${k}`, near(b[k], want[k]), `${b[k]} vs ${want[k]}`);
        check(`${s.name} ${c} ${g} outliers`, b.outliers.length === want.outliers, `${b.outliers.length} vs ${want.outliers}`);
        check(`${s.name} ${c} ${g} bandwidth`, near(v.bandwidth, want.bandwidth), `${v.bandwidth} vs ${want.bandwidth}`);
        const worst = Math.max(...want.density.map((d, k) => Math.abs(v.density[k] - d) / Math.max(...want.density)));
        check(`${s.name} ${c} ${g} density`, worst < 1e-9, `largest difference ${worst}`);
      }
    });
  }
  for (const m of ["pearson", "spearman"]) {
    const r = T.correlation(cols, m).r;
    let worst = 0, nan = 0;
    s.corr[m].forEach((row, i) => row.forEach((w, j) => { if ((w === null) !== Number.isNaN(r[i][j])) nan++; else if (w !== null) worst = Math.max(worst, Math.abs(r[i][j] - w)); }));
    check(`${s.name} ${m}`, worst < 1e-12 && !nan, `largest difference ${worst}, ${nan} missing differ`);
  }
  for (const h of s.heat) {
    const ci = s.numeric.map((c, i) => i), table = cols[0].map((v, r) => cols.map((c) => c[r]));
    const got = T.heatmap(table, ci, { scale: h.scale, method: h.method, log: h.log });
    const what = `${s.name} heatmap (${h.log ? "log2, " : ""}${h.scale || "unscaled"}, ${h.method})`;
    check(what + " rows kept", JSON.stringify(got.rows) === JSON.stringify(h.rows) && got.kept === h.kept, `${got.rows.length} vs ${h.rows.length}`);
    check(what + " row order", JSON.stringify(got.order) === JSON.stringify(h.order), `first difference at ${got.order.findIndex((v, k) => v !== h.order[k])}`);
    check(what + " column order", JSON.stringify(got.colOrder) === JSON.stringify(h.colOrder), `${got.colOrder} vs ${h.colOrder}`);
    const top = got.rowZ.map((z) => z[2]).sort((a, b) => a - b).slice(-5);
    check(what + " heights", top.every((v, k) => near(v, h.rowHeights[k], 1e-9)), `${top} vs ${h.rowHeights}`);
  }
  console.log(`${s.name}: ${cols[0].length.toLocaleString()} rows, ${cols.length} columns, ${Date.now() - t0} ms`);
}
console.log(`\n${pass}/${pass + fail} agree with matplotlib, SciPy, pandas and seaborn`);
process.exit(fail ? 1 : 0);
