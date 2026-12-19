// The Compare view's FASTQ figures (src/compare.js). Whole real files are
// compared with FastQC by scripts/check-compare.mjs; these pin the rules.
// Run with: node --test tests/unit/compare.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const C = require("../../src/compare.js");

test("duplication bins start one past the number before them, as FastQC's figures show", () => {
  const at = (n) => C.LEVELS[C.levelOf(n)];
  assert.deepEqual([1, 9, 10, 50, 51, 100, 101, 500, 501, 1000, 1001, 5000, 5001, 10000, 10001].map(at),
    ["1", "9", ">10", ">10", ">50", ">50", ">100", ">100", ">500", ">500", ">1k", ">1k", ">5k", ">5k", ">10k"]);
});

test("a small file: duplication, overrepresented sequences, adapters, GC and quality", () => {
  const adapter = "AGATCGGAAGAG";
  const reads = [
    ["ACGTACGTAC", "IIIIIIIIII"], ["ACGTACGTAC", "IIIIIIIIII"], ["ACGTACGTAC", "!!!!!!!!!!"],
    ["GGGGCCCCAA", "IIIIIIIIII"],
    ["TT" + adapter + "TT", "IIIIIIIIIIIIIIII"],
    ["NNNNNNNNNN", "IIIIIIIIII"]
  ];
  const p = C.fastqProfile(reads);
  assert.equal(p.reads, 6);
  // 4 distinct sequences in 6 reads: 66.67% left after deduplication
  assert.ok(Math.abs(p.duplication.deduplicatedPercent - 4 / 6 * 100) < 1e-9);
  assert.equal(p.duplication.levels[0].ofTotal, 50); // three reads seen once
  assert.equal(p.duplication.levels[2].ofTotal, 50); // three copies of one
  assert.equal(p.duplication.estimated, false);
  assert.equal(p.overrepresented[0].sequence, "ACGTACGTAC");
  assert.equal(p.overrepresented[0].count, 3);
  assert.equal(p.overrepresented[0].percent, 50);
  // the adapter starts at base 3 and counts from there to the end
  const ad = p.adapters.find((a) => a.name === "Illumina Universal Adapter");
  assert.equal(ad.curve.length, 16 - 12 + 1);
  assert.deepEqual(ad.curve.map((c) => +c[1].toFixed(4)), [0, 0, 16.6667, 16.6667, 16.6667]);
  // GC: N is not a base of either kind; an all-N read has no GC value
  assert.equal(p.gcCounts.reduce((a, b) => a + b, 0), 5);
  assert.equal(p.gcCounts[80], 1); // GGGGCCCCAA
  // quality at base 1: (40 + 40 + 0 + 40 + 40 + 40) / 6
  assert.ok(Math.abs(p.meanQuality[0][1] - 200 / 6) < 1e-9);
});

test("reads over 50 bases are compared by their first 50", () => {
  const base = "A".repeat(50);
  const p = C.fastqProfile([[base + "C", ""], [base + "G", ""], [base, ""]]);
  assert.equal(p.duplication.distinct, 1);
  assert.equal(p.overrepresented[0].count, 3);
});

test("past 100,000 distinct sequences, the tracked ones stand for those not tracked", () => {
  // 150,000 different reads: 100,000 tracked, each a 2/3 chance of being seen
  const pr = C.profiler();
  for (let i = 0; i < 150000; i++) pr.add(i.toString(4).padStart(10, "0").replace(/0/g, "A").replace(/1/g, "C").replace(/2/g, "G").replace(/3/g, "T"), "");
  const p = pr.result();
  assert.equal(p.duplication.distinct, 100000);
  assert.equal(p.duplication.trackedUntil, 100000);
  assert.equal(p.duplication.estimated, true);
  assert.ok(Math.abs(p.duplication.deduplicatedPercent - 100) < 1e-9);
  assert.ok(Math.abs(C.seenChance(1, 150000, 100000) - 2 / 3) < 1e-12);
  assert.equal(C.seenChance(5, 100, 100), 1);
});

test("counted values on common bins, zero where a file has none", () => {
  const out = C.sharedCounts([{ name: "a", counts: [[100, 3], [102, 1]] }, { name: "b", counts: [[101, 2]] }]);
  assert.deepEqual(out.series[0].points, [[100, 75], [101, 0], [102, 25]]);
  assert.deepEqual(out.series[1].points, [[100, 0], [101, 100], [102, 0]]);
});

test("axis ticks end on ranges far below the numbers' precision", () => {
  // 1e17 + 2 is 1e17: a step of 2 never moved on
  const t = C.niceTicks(1e17, 1e17 + 16, 5);
  assert.ok(t.length >= 1 && t.length <= 1001);
  assert.deepEqual(C.niceTicks(0, 10, 5), [0, 2, 4, 6, 8, 10]);
});

test("the GC share of reads counts the reads that have one: a read of only N has none", () => {
  const p = C.fastqProfile([["GGCC", "IIII"], ["AATT", "IIII"], ["NNNN", "IIII"], ["GCAT", "IIII"]]);
  const at = (k) => p.gc[k][1];
  assert.deepEqual([at(0), at(50), at(100)], [1 / 3 * 100, 1 / 3 * 100, 1 / 3 * 100]);
  assert.equal(p.gcCounts.reduce((a, b) => a + b, 0), 3);
  assert.equal(p.gcPercent, 50);
});

