// What two files share (src/intersect.js). Real pairs are compared with
// bedtools and bcftools isec by scripts/check-intersect.mjs; these pin the
// rules found there. Run with: node --test tests/unit/intersect.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const I = require("../../src/intersect.js");

const iv = (list) => list.map(([s, e]) => ({ chrom: "c", start: s, end: e }));

test("overlaps by a base or more; a 0-length interval covers a base each side, as bedtools takes it", () => {
  const r = I.intervals(iv([[10, 20], [20, 20], [30, 30], [40, 50], [60, 70]]), iv([[20, 30], [35, 35], [45, 45], [70, 80], [15, 15]]));
  assert.deepEqual(Array.from(r.aShared), [1, 1, 1, 1, 0]); // [60,70) only touches [70,80)
  assert.deepEqual(Array.from(r.bShared), [1, 0, 1, 0, 1]);
  assert.deepEqual(r.jaccard, { intersection: 6, union: 53, jaccard: 6 / 53, intersections: 4 });
});

test("chromosomes are kept apart, and a long interval before short ones still counts", () => {
  const a = [{ chrom: "1", start: 0, end: 1000 }, { chrom: "2", start: 500, end: 600 }];
  const b = [{ chrom: "1", start: 100, end: 110 }, { chrom: "1", start: 900, end: 950 }, { chrom: "1", start: 2000, end: 2100 }, { chrom: "3", start: 500, end: 600 }];
  const r = I.intervals(a, b);
  assert.deepEqual(Array.from(r.aShared), [1, 0]);
  assert.deepEqual(Array.from(r.bShared), [1, 1, 0, 0]);
  // merged before counting: A covers 1,100 bases, B 260
  assert.equal(r.jaccard.intersection, 60);
  assert.equal(r.jaccard.union, 1100 + 260 - 60);
});

test("variants match on CHROM, POS, REF and the set of ALT alleles, in either case", () => {
  const a = [["1", 100, ".", "A", "G,T"], ["1", 200, ".", "A", "G"], ["1", 500, ".", "a", "g"]];
  const b = [["1", 100, ".", "A", "T,G"], ["1", 200, ".", "A", "G,C"], ["1", 500, ".", "A", "G"]];
  assert.deepEqual(Array.from(I.variants(a, b).aShared), [1, 0, 1]);
});

test("rows by key", () => {
  const r = I.byKey(["TP53", "BRCA1", "EGFR"], ["EGFR", "KRAS"]);
  assert.deepEqual(Array.from(r.aShared), [0, 0, 1]);
  assert.deepEqual(Array.from(r.bShared), [1, 0]);
});

test("a 0-length interval at 0 overlaps the first base: bedtools also widens it to [-1, 1)", () => {
  // bedtools' Record::adjustZeroLength does start--, end++ with no clamp at 0;
  // either way the only base it can share is base 0
  const r = I.intervals(iv([[0, 0]]), iv([[0, 1], [1, 5]]));
  assert.deepEqual(Array.from(r.aShared), [1]);
  assert.deepEqual(Array.from(r.bShared), [1, 0]);
});

