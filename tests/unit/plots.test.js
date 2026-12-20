// Plots for recognised tables (src/plots.js): which columns are recognised,
// the volcano's groups, the Manhattan layout and the QQ plot's lambda.
// Run with: node --test tests/unit/plots.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const plots = require("../../src/plots.js");

test("differential expression and GWAS tables are recognised by their columns", () => {
  const de = plots.recognise(["", "baseMean", "log2FoldChange", "lfcSE", "stat", "pvalue", "padj"], ["str", "num", "num", "num", "num", "num", "num"]);
  assert.equal(de.kind, "de");
  assert.deepEqual([de.cols.lfc, de.cols.p, de.cols.adjusted, de.cols.mean, de.cols.meanLog, de.cols.gene], [2, 6, true, 1, false, 0]);
  assert.match(de.why, /log2FoldChange, padj, baseMean/);
  const limma = plots.recognise(["ID", "logFC", "AveExpr", "t", "P.Value", "adj.P.Val", "B"], ["str", "num", "num", "num", "num", "num", "num"]);
  assert.deepEqual([limma.cols.lfc, limma.cols.p, limma.cols.mean, limma.cols.meanLog], [1, 5, 2, true]);
  const gwas = plots.recognise(["SNP", "CHR", "BP", "P"], ["str", "str", "num", "num"]);
  assert.deepEqual([gwas.kind, gwas.cols.chrom, gwas.cols.pos, gwas.cols.p, gwas.cols.variant], ["gwas", 1, 2, 3, 0]);
  assert.equal(plots.recognise(["a", "b"], ["num", "num"]), null);
});

test("volcano groups follow p < alpha and |log2 fold change| >= cut; NA is left out", () => {
  const rows = [["g1", 2, 0.01], ["g2", -3, 0.001], ["g3", 0.5, 1e-10], ["g4", 4, 0.2], ["g5", 1, NaN], ["g6", -1, 0.04999], ["g7", 5, 0]];
  const v = plots.volcano(plots.fromRows(rows, { lfc: 1, p: 2 }));
  assert.deepEqual(v.counts, { up: 2, down: 2, ns: 2, missing: 1 });
  const g7 = v.points.find((d) => d.row === 6);
  assert.ok(g7.capped && g7.y > 10);
  assert.deepEqual(plots.topRows(v.points, 2).map((d) => d.row), [6, 1]);
  assert.deepEqual(plots.volcano(plots.fromRows(rows, { lfc: 1, p: 2 }), { alpha: 0.1, lfc: 2 }).counts, { up: 2, down: 1, ns: 3, missing: 1 });
});

test("MA plots log10 of baseMean, and AveExpr as it is", () => {
  const m = plots.ma(plots.fromRows([["a", 100, 1, 0.01], ["b", 0, 1, 0.01]], { mean: 1, lfc: 2, p: 3 }), false);
  assert.deepEqual(m.points.map((d) => d.x), [2]);
  assert.equal(m.counts.missing, 1);
  assert.deepEqual(plots.ma(plots.fromRows([["a", 7.5, -1, 0.5]], { mean: 1, lfc: 2, p: 3 }), true).points[0], { i: 0, row: 0, x: 7.5, y: -1, group: "ns" });
});

test("Manhattan: chromosomes in genome order, end to end", () => {
  const rows = [["chrX", 50, 1e-9], ["chr2", 30, 0.5], ["chr10", 20, 1e-6], ["chr1", 100, 0.01], ["chr1", 10, 0]];
  const m = plots.manhattan(plots.fromRows(rows, { chrom: 0, pos: 1, p: 2 }));
  assert.deepEqual(m.chroms.map((c) => [c.name, c.start, c.end]), [["chr1", 0, 100], ["chr2", 100, 130], ["chr10", 130, 150], ["chrX", 150, 200]]);
  assert.deepEqual([m.missing, m.genomeWide, m.suggestive], [1, 1, 2]);
});

test("the inverse normal agrees with Python's statistics.NormalDist", () => {
  const ps = [1e-300, 1e-12, 1e-6, 0.001, 0.02, 0.3, 0.5, 0.97, 0.999999];
  const want = [-37.0470962993612, -7.034483825301132, -4.753424308822899, -3.090232306167813, -2.0537489106318225, -0.5244005127080407, 0, 1.8807936081512504, 4.753424308817089];
  ps.forEach((p, i) => assert.ok(Math.abs(plots.qnorm(p) - want[i]) <= 2e-9 * Math.max(1, Math.abs(want[i])), `${p}: ${plots.qnorm(p)} vs ${want[i]}`));
});

test("QQ: uniform p-values give lambda near 1", () => {
  const n = 20001, ps = Array.from({ length: n }, (_, i) => (i + 0.5) / n);
  const src = (list) => plots.fromRows(list.map((p) => [p]), { p: 0 });
  const q = plots.qq(src(ps));
  assert.ok(Math.abs(q.lambda - 1) < 1e-3, String(q.lambda));
  assert.equal(q.n, n);
  // smaller p-values throughout: lambda well above 1
  assert.ok(plots.qq(src(ps.map((p) => p / 1e3))).lambda > 5);
});

test("a whole-file collector gives the same figures as the rows", () => {
  const known = { kind: "gwas", cols: { chrom: 0, pos: 1, p: 2, variant: 3 } };
  const lines = [["1", "100", "1e-9", "rs1"], ["2", "50", "0.2", "rs2"], ["NA", "5", "0.1", "rs3"], ["1", "20", "NA", "rs4"], ["X", "7", "1e-6", "rs5"]];
  const c = plots.collector(known);
  lines.forEach((l) => c.row(l));
  const whole = plots.manhattan(c.result()), loaded = plots.manhattan(plots.fromRows(lines, known.cols));
  assert.deepEqual([whole.missing, whole.genomeWide, whole.suggestive], [2, 1, 2]);
  assert.deepEqual(whole.chroms, loaded.chroms);
  assert.equal(plots.qq(c.result()).lambda, plots.qq(plots.fromRows(lines, known.cols)).lambda);
  const de = plots.collector({ kind: "de", cols: { lfc: 1, p: 2, mean: 3, gene: 0 } });
  [["TP53", "2", "0.001", "50"], ["BRCA1", "NA", "NA", "0"]].forEach((l) => de.row(l));
  const v = plots.volcano(de.result());
  assert.deepEqual(v.counts, { up: 1, down: 0, ns: 0, missing: 1 });
  assert.equal(de.result().name(0), "TP53");
});

test("axis ticks end on ranges far below the numbers' precision", () => {
  // 1e17 + 2 is 1e17: a step of 2 never moved on
  const t = plots.niceTicks(1e17, 1e17 + 16, 5);
  assert.ok(t.length >= 1 && t.length <= 1001);
  assert.deepEqual(plots.niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
});

