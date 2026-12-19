// 10x count matrices (src/mtx.js). Whole PBMC matrices are checked against
// SciPy and 10x's metrics in scripts/check-mtx.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Mtx = require("../../src/mtx.js");

test("totals, genes and shares per cell, read in pieces cut anywhere", () => {
  const text = "%%MatrixMarket matrix coordinate integer general\n% a comment\n4 3 6\n1 1 5\n2 1 5\n3 2 2\n4 2 8\n1 3 1\n3 3 3\n";
  const genes = Mtx.features("g1\tCD3E\tGene Expression\ng2\tMT-CO1\tGene Expression\ng3\tRPL13\tGene Expression\ng4\tMS4A1\tGene Expression\n");
  const r = Mtx.reader(Mtx.groupsOf(genes));
  for (let i = 0; i < text.length; i += 7) r.push(text.slice(i, i + 7));
  const m = r.end(), s = Mtx.summarise(m, ["a", "b", "c"], genes);
  assert.deepEqual(s.columns, ["barcode", "total_counts", "n_genes_by_counts", "pct_counts_mt", "pct_counts_ribo"]);
  assert.deepEqual(s.rows, [["a", 10, 2, 50, 0], ["b", 10, 2, 0, 20], ["c", 4, 2, 0, 75]]);
  assert.equal(s.stats["Median counts per cell"], "10");
  assert.equal(s.stats["Genes detected (in any cell)"], "4");
  assert.deepEqual(s.top.map((g) => g.name), ["MS4A1", "CD3E", "MT-CO1", "RPL13"]);
});

test("a symmetric or pattern matrix, a dense one, and one cut short", () => {
  const p = Mtx.reader();
  p.push("%%MatrixMarket matrix coordinate pattern symmetric\n2 2 2\n1 1\n2 1\n");
  const m = p.end();
  assert.deepEqual(Array.from(m.cellSum), [2, 1]);
  assert.throws(() => Mtx.reader().push("%%MatrixMarket matrix array real general\n2 2\n"), /not a coordinate/);
  const cut = Mtx.reader();
  cut.push("%%MatrixMarket matrix coordinate integer general\n3 3 4\n1 1 2\n");
  assert.match(cut.end().problems[0], /4 entries; 1 were read/);
});

test("sizes past what fits, not whole, or a symmetric matrix that is not square, are refused with a reason", () => {
  const size = (line) => () => Mtx.reader().push("%%MatrixMarket matrix coordinate integer general\n" + line + "\n");
  assert.throws(size("33000 1000000000000 5"), /BioPeek reads up to/);
  assert.throws(size("3.5 2 1"), /not three whole numbers/);
  assert.throws(() => Mtx.reader().push("%%MatrixMarket matrix coordinate real symmetric\n3 2 1\n"), /symmetric but is 3 by 2/);
});

test("an entry with no value is a problem, not a 0; a symmetric matrix's sparsity counts both halves", () => {
  const r = Mtx.reader();
  r.push("%%MatrixMarket matrix coordinate integer general\n2 2 2\n1 1 4\n2 2\n");
  const m = r.end();
  assert.equal(m.entries, 1);
  assert.match(m.problems[0], /Line 4 is not an entry/);
  const sym = Mtx.reader();
  sym.push("%%MatrixMarket matrix coordinate real symmetric\n2 2 2\n1 1 1.5\n2 1 2\n");
  const sm = sym.end();
  assert.equal(sm.stored, 3);
  assert.equal(Mtx.summarise(sm, null, null).stats.Sparsity, "25.00% zeros");
});

test("feature types named like built-ins are counted as names", () => {
  const r = Mtx.reader();
  r.push("%%MatrixMarket matrix coordinate integer general\n3 1 1\n1 1 1\n");
  const genes = Mtx.features("g1\tA\tconstructor\ng2\tB\ttoString\ng3\tC\tconstructor\n");
  assert.equal(Mtx.summarise(r.end(), ["c"], genes).stats["Feature types"], "constructor 2, toString 1");
});
