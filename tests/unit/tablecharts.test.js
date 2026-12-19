// Table charts' numbers (src/tablecharts.js). Real tables are checked against
// matplotlib, SciPy, pandas and seaborn in scripts/check-tablecharts.mjs;
// these are small cases worked by hand.
const { test } = require("node:test");
const assert = require("node:assert");
const T = require("../../src/tablecharts.js");

const close = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test("box plot figures: type 7 quartiles, Tukey's whiskers, values beyond them", () => {
  close(T.quantile([1, 2, 3, 4], 0.25), 1.75);
  const b = T.boxStats([1, 2, 3, 4, 5, 6, 7, 8, 9, 100, NaN, "x"]);
  assert.equal(b.n, 10);
  close(b.q1, 3.25); close(b.median, 5.5); close(b.q3, 7.75);
  assert.equal(b.whiskerHigh, 9);
  assert.equal(b.whiskerLow, 1);
  assert.deepEqual(b.outliers, [100]);
  // R: bw.nrd0(c(1, 2, 3, 4, 5)) = 0.9 * min(sd, IQR / 1.34) * 5^-0.2
  close(T.bandwidth([1, 2, 3, 4, 5]), 0.9 * Math.min(Math.sqrt(2.5), 2 / 1.34) * Math.pow(5, -0.2));
  // a density integrates to about 1 over a wide grid
  const at = Array.from({ length: 2001 }, (v, i) => -10 + i * 0.01), d = T.density([0, 1, 2], 0.5, at);
  close(d.reduce((s, v) => s + v, 0) * 0.01, 1, 1e-6);
  assert.equal(T.violin([2, 2, 2]), null);
});

test("correlation: Pearson, Spearman with tied ranks, pairs where both have a value", () => {
  assert.deepEqual(Array.from(T.ranks([10, 20, 20, 5])), [2, 3.5, 3.5, 1]);
  const c = T.correlation([[1, 2, 3, 4, NaN], [2, 4, 6, 8, 1], [4, 3, 2, 1, 0], [1, 1, 1, 1, 1]], "pearson");
  close(c.r[0][1], 1); close(c.r[0][2], -1);
  assert.equal(c.n[0][1], 4);
  assert.ok(Number.isNaN(c.r[0][3]));
  const s = T.correlation([[1, 2, 3, 4, 5], [1, 4, 9, 16, 1000]], "spearman");
  close(s.r[0][1], 1);
});

test("clustering: SciPy's merges and leaf order, log and most variable rows", () => {
  // points on a line: 0, 1, 5, 6.5 — merges (0,1) at 1, (2,3) at 1.5, then all
  const Z = T.linkage([[0], [1], [5], [6.5]], "complete");
  assert.deepEqual(Z.map((z) => z.slice(0, 2)), [[0, 1], [2, 3], [4, 5]]);
  assert.deepEqual(Z.map((z) => z[2]), [1, 1.5, 6.5]);
  assert.deepEqual(Z.map((z) => z[3]), [2, 2, 4]);
  close(T.linkage([[0], [1], [5], [6.5]], "average")[2][2], (5 + 6.5 + 4 + 5.5) / 4);
  assert.deepEqual(T.leaves(Z, 4), [0, 1, 2, 3]);
  assert.deepEqual(T.leaves(T.linkage([[5], [0], [6], [1]], "complete"), 4), [0, 2, 1, 3]);
  const table = [["a", 1, 3], ["b", 0, 0], ["c", 100, 300], ["d", -1, 2], ["e", 7, NaN]];
  const h = T.heatmap(table, [1, 2], { scale: "row", log: true, most: 2 });
  assert.equal(h.kept, 3); // d has a value below 0, e has none
  assert.equal(h.dropped, 2);
  assert.deepEqual(h.rows, [0, 2]); // the two most variable after log2(x + 1)
  close(h.values[0][0], -Math.SQRT1_2);
});
