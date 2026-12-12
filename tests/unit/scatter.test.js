// The scatter plot's own arithmetic: which columns, which points are inside
// a selection, which is nearest, and the colours.
// Run with: node --test tests/unit/scatter.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const scatter = require("../../src/scatter.js");

function random(seed) { return () => (seed = (seed * 48271) % 2147483647) / 2147483647; }
const choose = (columns, row) => {
  const rows = [row, row.map((v) => (typeof v === "number" ? v * 3 + 0.5 : v)), row.map((v) => (typeof v === "number" ? v - 7.25 : v))];
  const p = scatter.choosePair(columns, rows, scatter.numberColumns(columns, rows));
  return p && [columns[p.x], columns[p.y], p.equal, p.down];
};

test("x and y are found under the names that tools write", () => {
  assert.deepEqual(choose(["barcode", "nCount", "UMAP_1", "UMAP_2", "cluster"], ["A", 5, 1.5, 2.5, "x"]), ["UMAP_1", "UMAP_2", true, false]); // Seurat
  assert.deepEqual(choose(["", "X_umap2", "X_umap1"], ["A", 1.5, 2.5]), ["X_umap1", "X_umap2", true, false]); // out of order
  assert.deepEqual(choose(["cell", "tSNE_1", "tSNE_2"], ["A", 1.5, 2.5]), ["tSNE_1", "tSNE_2", true, false]);
  assert.deepEqual(choose(["sample", "PC1", "PC2", "PC3"], ["A", 1, 2, 3]), ["PC1", "PC2", false, false]);
  assert.deepEqual(choose(["barcode", "in_tissue", "array_row", "array_col", "pxl_row_in_fullres", "pxl_col_in_fullres"], ["A", 1, 2, 3, 40, 50]), ["pxl_col_in_fullres", "pxl_row_in_fullres", true, true]); // Visium
  assert.deepEqual(choose(["cell_id", "x_centroid", "y_centroid", "transcript_counts"], ["A", 1.5, 2.5, 3]), ["x_centroid", "y_centroid", true, true]); // Xenium
  assert.deepEqual(choose(["y", "x", "z"], [1, 2, 3]), ["x", "y", true, false]);
  assert.deepEqual(choose(["gene", "log2FoldChange", "padj"], ["A", 1.5, 0.5]), ["log2FoldChange", "padj", false, false]);
  assert.equal(choose(["gene", "count"], ["A", 1.5]), null);
});

test("a column that counts the rows is not an axis, and one with words is not a number", () => {
  const columns = ["id", "a", "b", "c"], rows = [[1, 5, 2, "x"], [2, 9, 4, 3], [3, 1, "NA", 3]];
  const numbers = scatter.numberColumns(columns, rows);
  assert.deepEqual(numbers, [0, 1, 2]);
  const p = scatter.choosePair(columns, rows, numbers);
  assert.deepEqual([p.x, p.y], [1, 2]);
});

test("clusters numbered from 0 are categories; measurements are not", () => {
  const rows = Array.from({ length: 200 }, (_, i) => [i % 30, i % 30, i / 7, i % 2 ? "T" : "B"]);
  assert.equal(scatter.isCategory("leiden", rows, 0, true), true);
  assert.equal(scatter.isCategory("n_genes", rows, 1, true), false);
  assert.equal(scatter.isCategory("score", rows, 2, true), false);
  assert.equal(scatter.chooseColour(["leiden", "n_genes", "score", "cell"], rows, [0, 1, 2]), 0);
  assert.equal(scatter.chooseColour(["n", "n_genes", "score", "cell"], rows, [0, 1, 2]), 3);
});

test("points keep their row, and rows without two numbers are counted", () => {
  const rows = [["a", 1, 2], ["b", "", 3], ["c", "NA", 3], ["d", -4, 8], ["e", 5]];
  const p = scatter.points(rows, [0, 1, 2, 3, 4], 1, 2);
  assert.deepEqual([p.n, p.without, [...p.at], p.range], [2, 3, [0, 3], [-4, 1, 2, 8]]);
});

test("lasso and box select exactly the points inside", () => {
  const next = random(7), rows = Array.from({ length: 20000 }, () => [next() * 10 - 5, next() * 10 - 5]);
  const p = scatter.points(rows, rows.map((_, i) => i), 0, 1);
  // A circle's corners: what is inside is known without the polygon
  const n = 720, circle = Array.from({ length: n }, (_, i) => [3 * Math.cos(2 * Math.PI * i / n), 3 * Math.sin(2 * Math.PI * i / n)]);
  const got = scatter.inside(p, circle), inner = 3 * Math.cos(Math.PI / n);
  let inCircle = 0;
  rows.forEach(([x, y], i) => {
    const d = Math.hypot(x, y);
    if (d < inner) { inCircle++; assert.equal(got[i], 1); } else if (d > 3) assert.equal(got[i], 0);
  });
  assert.ok(inCircle > 5000);
  // Not convex: a U. Its notch is outside.
  const u = [[-4, -4], [4, -4], [4, 4], [2, 4], [2, -2], [-2, -2], [-2, 4], [-4, 4]];
  const inU = scatter.inside(p, u);
  rows.forEach(([x, y], i) => assert.equal(inU[i], +(x > -4 && x < 4 && y > -4 && y < 4 && !(x > -2 && x < 2 && y > -2))));
  const box = scatter.inBox(p, -1, 2, 0, 3);
  rows.forEach(([x, y], i) => assert.equal(box[i], +(x >= -1 && x <= 2 && y >= 0 && y <= 3)));
  assert.equal(scatter.inside(p, [[0, 0], [1, 1]]).indexOf(1), -1);
});

test("the nearest point is the one that a look at every point finds", () => {
  const next = random(11), rows = Array.from({ length: 5000 }, () => [next() * 100, next() * 2]);
  const p = scatter.points(rows, rows.map((_, i) => i), 0, 1), g = scatter.grid(p), dx = 2, dy = 0.04;
  let found = 0;
  for (let k = 0; k < 400; k++) {
    const x = next() * 110 - 5, y = next() * 2.2 - 0.1;
    let best = -1, d = 1;
    rows.forEach((r, i) => { const e = ((r[0] - x) / dx) ** 2 + ((r[1] - y) / dy) ** 2; if (e <= d) { d = e; best = i; } });
    assert.equal(scatter.nearest(p, g, x, y, dx, dy), best);
    found += best >= 0;
  }
  assert.ok(found > 300);
  const one = scatter.points([[5, 5]], [0], 0, 1);
  assert.equal(scatter.nearest(one, scatter.grid(one), 5, 5, 1, 1), 0);
});

test("categories are counted, the empty one last and in grey", () => {
  const rows = [["b"], ["a"], ["b"], [""], ["b"], ["a"], ["c"]].map((r) => [1, 1, ...r]);
  const p = scatter.points(rows, rows.map((_, i) => i), 0, 1), c = scatter.categories(p, rows, 2);
  assert.deepEqual(c.list.map((x) => [x.name, x.count]), [["b", 3], ["a", 2], ["c", 1], ["(empty)", 1]]);
  assert.deepEqual([...c.of], [0, 1, 0, 3, 0, 1, 2]);
  assert.equal(c.list[3].colour, "#8c8c8c");
  const many = Array.from({ length: 300 }, (_, i) => [1, 1, "k" + (i % 40)]);
  const m = scatter.categories(scatter.points(many, many.map((_, i) => i), 0, 1), many, 2);
  assert.equal(new Set(m.list.slice(0, 24).map((x) => x.colour)).size, 24);
  assert.equal(new Set(m.list.slice(24).map((x) => x.colour)).size, 1);
  const numbered = [10, 2, 10, 1].map((v) => [1, 1, v]);
  assert.deepEqual(scatter.categories(scatter.points(numbered, [0, 1, 2, 3], 0, 1), numbered, 2).list.map((x) => x.name), ["1", "2", "10"]);
});

test("a number scale stops at the 99th percentile and counts what has no value", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => [1, 1, i === 999 ? 1e6 : i === 5 ? "" : i]);
  const s = scatter.scale(scatter.points(rows, rows.map((_, i) => i), 0, 1), rows, 2);
  assert.deepEqual([s.low, s.high, s.max, s.empty], [0, 990, 1e6, 1]);
  const flat = [[1, 1, 4], [1, 1, 4]];
  assert.deepEqual([scatter.scale(scatter.points(flat, [0, 1], 0, 1), flat, 2).low, scatter.scale(scatter.points(flat, [0, 1], 0, 1), flat, 2).high], [4, 4]);
});

test("the first eight colours stand out from both backgrounds", () => {
  const lum = (h) => [1, 3, 5].map((k) => parseInt(h.substr(k, 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  scatter.PALETTE.slice(0, 8).forEach((c) => { assert.ok(ratio(c, "#0a0e17") >= 3, c + " on dark"); assert.ok(ratio(c, "#ffffff") >= 3, c + " on light"); });
});

test("a missing value (NA, held as NaN) does not stop a column being numbers", () => {
  const rows = [[39.1, 18.7, 1], [NaN, NaN, NaN], ["NA", "", 2], [36.7, Infinity, 1]];
  const numbers = scatter.numberColumns(["length", "depth", "cluster"], rows);
  assert.deepEqual(numbers, [0, 1, 2]);
  assert.deepEqual(scatter.numberColumns(["a"], [[NaN], [NaN]]), []);
  const p = scatter.points(rows, [0, 1, 2, 3], 0, 1);
  assert.equal(p.n, 1);
  assert.equal(p.without, 3);
  const all = scatter.points([[1, 1, 2], [2, 2, NaN], [3, 3, 1]], [0, 1, 2], 0, 1);
  assert.deepEqual(scatter.categories(all, [[1, 1, 2], [2, 2, NaN], [3, 3, 1]], 2).list.map((x) => x.name), ["1", "2", "(empty)"]);
});
