// The Stats view's figures in src/viewer-core.js, against certified or
// independently known results.
// Run with: node --test tests/unit/stats.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

// ── Spread: the NIST StRD univariate accuracy data sets ─────────────────
// https://www.itl.nist.gov/div898/strd/univ/homepage.html. NIST certifies
// the sample SD (n - 1); BioPeek gives the population SD (n), so the
// certified value is scaled by sqrt((n - 1) / n).

function numAcc(base, n) {
  // base + 0.2, then base + 0.1 and base + 0.3 by turns (NumAcc2-4)
  const out = [base + 0.2];
  for (let i = 1; i < n; i++) out.push(base + (i % 2 ? 0.1 : 0.3));
  return out;
}

const NIST = [
  { name: "NumAcc1", values: [10000001, 10000003, 10000002], mean: 10000002, sd: 1 },
  { name: "NumAcc2", values: numAcc(1, 1001), mean: 1.2, sd: 0.1 },
  { name: "NumAcc3", values: numAcc(1000000, 1001), mean: 1000000.2, sd: 0.1 },
  { name: "NumAcc4", values: numAcc(10000000, 1001), mean: 10000000.2, sd: 0.1 }
];

for (const set of NIST) {
  const n = set.values.length;
  const populationSd = set.sd * Math.sqrt((n - 1) / n);

  test(`${set.name}: the SD of values in memory matches NIST`, () => {
    const m = core.meanAndVariance(set.values);
    assert.ok(Math.abs(m.mean - set.mean) < 1e-9 * Math.abs(set.mean), `mean ${m.mean}`);
    assert.ok(Math.abs(Math.sqrt(m.variance) - populationSd) / populationSd < 1e-6, `sd ${Math.sqrt(m.variance)} vs ${populationSd}`);
  });

  test(`${set.name}: the SD of a file read in pieces matches NIST`, () => {
    const r = core.runningMoments();
    set.values.forEach((v) => r.add(v));
    const m = r.result();
    assert.ok(Math.abs(Math.sqrt(m.variance) - populationSd) / populationSd < 1e-6, `sd ${Math.sqrt(m.variance)} vs ${populationSd}`);
  });
}

// ── Whole-file summaries ────────────────────────────────────────────────

function summaryOf(parsed, feed) {
  const s = core.wholeFileSummary(parsed);
  feed(s);
  return s.result();
}

test("FASTA: the summary matches fastaStats of the same records", () => {
  const records = [
    { id: "a", sequence: "ACGTNNACGT" },
    { id: "b", sequence: "GGGCCC" },
    { id: "c", sequence: "ATATATATATATATAT" }
  ];
  const whole = summaryOf({ format: "fasta" }, (s) => {
    records.forEach((r) => {
      s.fastaLine(">" + r.id);
      // split over lines, as files wrap them
      for (let i = 0; i < r.sequence.length; i += 4) s.fastaLine(r.sequence.slice(i, i + 4));
    });
  });
  const loaded = core.fastaStats(records.map((r) => ({ length: r.sequence.length, sequence: r.sequence })));
  assert.deepStrictEqual(whole, loaded);
  // N50 by hand: lengths 16, 10, 6 of 32; 16 is half
  assert.strictEqual(whole.N50, 16);
});

test("FASTQ: Q30 counts bases, and reads by their exact mean", () => {
  // Phred+33: "?" is 30, "5" is 20. Read 1 mean 29.75 is not a Q30 read,
  // though avg_qual shows it as 29.8 and a rounded 30 would count.
  const whole = summaryOf({ format: "fastq" }, (s) => {
    s.fastqRead(4, "???>"); // 30 30 30 29: mean 29.75, 3 bases at Q30
    s.fastqRead(2, "??");   // mean 30
    s.fastqRead(2, "55");   // mean 20
  });
  assert.strictEqual(whole.Reads, 3);
  assert.strictEqual(whole["Total bp"], 8);
  assert.strictEqual(whole["Q30 bases"], (5 / 8 * 100).toFixed(1) + "%");
  assert.strictEqual(whole["Q30+ reads"], (1 / 3 * 100).toFixed(1) + "%");
  assert.strictEqual(whole["Mean quality"], ((29.75 + 30 + 20) / 3).toFixed(1));
});

test("BED: covered bases merge overlaps, in order or not (as bedtools merge)", () => {
  const rows = [["chr1", 0, 100], ["chr1", 50, 150], ["chr1", 200, 300], ["chr2", 10, 20], ["chr1", 120, 210]];
  const unsorted = summaryOf({ format: "bed" }, (s) => rows.forEach((r) => s.row(r)));
  // chr1: 0-300 (all joined by 120-210) = 300, chr2: 10
  assert.strictEqual(unsorted["Total bp covered"], 310);
  assert.strictEqual(unsorted["Total bp covered"], core.bedCoveredBases(rows));
  const sorted = summaryOf({ format: "bed" }, (s) => rows.slice().sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]).forEach((r) => s.row(r)));
  assert.strictEqual(sorted["Total bp covered"], 310);
  assert.strictEqual(sorted.Regions, 5);
  assert.strictEqual(sorted["Avg region size"], Math.round((100 + 100 + 100 + 10 + 90) / 5));
});

test("narrowPeak: the median width is exact", () => {
  const peak = (s, e, signal, q) => ["chr1", s, e, "p", 0, ".", signal, 5, q, 50];
  const whole = summaryOf({ format: "bed", subtype: "narrowpeak" }, (s) => {
    [peak(0, 100, 10, 2), peak(200, 250, 20, 1), peak(300, 600, 30, -1), peak(700, 710, 40, 3)].forEach((r) => s.row(r));
  });
  assert.strictEqual(whole["Median width"], 75); // widths 10 50 100 300
  assert.strictEqual(whole["Mean signal"], 25);
  assert.strictEqual(whole["q < 0.05"], 2); // -log10 q of 2 and 3; -1 is none
});

test("CSV: means count numbers that a piece of the file read as text", () => {
  const parsed = { format: "csv", columns: ["gene", "value"], colTypes: ["str", "num"] };
  const whole = summaryOf(parsed, (s) => {
    s.row(["a", 1]); s.row(["b", "3"]); s.row(["c", "NA"]); s.row(["d", ""]);
  });
  assert.strictEqual(whole["value (mean)"], "2.00");
  assert.strictEqual(whole.Rows, 4);
});

// ── Previews ────────────────────────────────────────────────────────────

test("a FASTA preview ends before its last, maybe cut, record", () => {
  const text = ">a\nACGT\n>b\nAC";
  assert.strictEqual(text.slice(0, core.wholeRecordsEnd(text, "fasta")), ">a\nACGT\n");
  assert.strictEqual(core.fastaCutRecord(">a\nACGT\n"), true); // the only record
  assert.strictEqual(core.fastaCutRecord(">a\nACGT\n>b\nAC\n"), false);
  // One long record stays, cut at a whole line
  assert.strictEqual(core.wholeRecordsEnd(">chr21\nNNNN\nACGT\nAC", "fasta"), ">chr21\nNNNN\nACGT\n".length);
});
