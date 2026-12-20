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
  // GC: N is not a base of either kind; an all-N read counts at 0%, as in
  // FastQC. Every read counts once, spread over the percentages its GC
  // could round to: GGGGCCCCAA, 8 of 10, is 75% to 85%
  assert.ok(Math.abs(p.gcCounts.reduce((a, b) => a + b, 0) - 6) < 1e-9);
  assert.ok(Math.abs(p.gcCounts.slice(75, 86).reduce((a, b) => a + b, 0) - 1) < 1e-9);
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

test("GC per read counts every read once, a read of only N at 0%, spread over the percentages it could round to", () => {
  const p = C.fastqProfile([["GGCC", "IIII"], ["AATT", "IIII"], ["NNNN", "IIII"], ["GCAT", "IIII"]]);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + " is not " + b);
  const sum = (from, to) => p.gcCounts.slice(from, to + 1).reduce((a, b) => a + b, 0);
  near(sum(0, 100), 4);
  // AATT, 0 of 4: 0% to 12.5%; NNNN at 0%
  near(sum(0, 12), 2);
  near(p.gcCounts[0], 1 + 0.5 / 12.5);
  // GCAT, 2 of 4: 37.5% to 62.5%, evenly either side of 50%
  near(sum(38, 62), 1);
  near(p.gcCounts[45], p.gcCounts[55]);
  // GGCC, 4 of 4: 87.5% to 100%
  near(sum(88, 100), 1);
  near(p.gc.reduce((a, g) => a + g[1], 0), 100);
  // bases: N is not a base of either kind
  assert.equal(p.gcPercent, 50);
});

test("a 101-base read's GC is not rounded into a bin of its own: 50 and 51 GC fall either side of 50%", () => {
  const read = (g) => "G".repeat(g) + "A".repeat(101 - g);
  const p = C.fastqProfile([[read(50), "I".repeat(101)], [read(51), "I".repeat(101)]]);
  // Rounded, both were 50%: now each is spread over its own range
  assert.ok(p.gcCounts[50] < 2 && p.gcCounts[50] > 0.9);
  assert.ok(p.gcCounts[49] > 0 && p.gcCounts[51] > 0);
});

