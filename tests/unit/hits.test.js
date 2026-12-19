// PAF and BLAST tabular (src/hits.js). Real minimap2 and BLAST+ output is
// checked against paftools.js stat, pandas and BLAST's own counts in
// scripts/check-hits.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Hits = require("../../src/hits.js");

const PAF = [
  "q1\t1000\t0\t600\t+\tt1\t5000\t100\t700\t580\t605\t60\ttp:A:P\tNM:i:25\ts2:i:10\tcg:Z:300M3I297M2D",
  "q1\t1000\t500\t900\t-\tt1\t5000\t2000\t2400\t390\t400\t60\ttp:A:P\tNM:i:10\ts2:i:0\tcg:Z:400M",
  "q1\t1000\t0\t300\t+\tt2\t800\t0\t300\t250\t300\t0\ttp:A:S\tNM:i:50\tcg:Z:300M",
  "q2\t200\t10\t190\t+\tt1\t5000\t4000\t4180\t175\t180\t40\ttp:A:P\tNM:i:5\ts2:i:3\tcg:Z:180M"
].join("\n") + "\n";

test("PAF: recognised before BED, tags as columns, and paftools.js stat's figures", () => {
  assert.equal(Hits.kindOf(PAF), "paf");
  const p = Hits.parsePaf(PAF);
  assert.deepEqual(p.columns.slice(12), ["tp", "NM", "s2", "cg"]);
  assert.equal(p.rows[2][13], 50);
  const f = Hits.pafFigures(p.paf.rows);
  assert.equal(f.primary, 3);
  assert.equal(f.secondary, 1);
  assert.equal(f.queries, 2);
  assert.equal(f.queryBases, 1200);
  // q1: [0,600) and [500,900) cover 900; q2: 180
  assert.equal(f.mapped, 1080);
  // 25 - 3 - 2, 10, 5
  assert.equal(f.subs, 35);
  assert.deepEqual(f.ins, [1, 0, 0, 0, 0, 0]);
  assert.deepEqual(f.del, [1, 0, 0, 0, 0, 0]);
  assert.equal(f.targets, 2);
  assert.match(Hits.dotPlot(p.paf.rows), /forward 3.*reverse 1/s);
});

test("BLAST -outfmt 6: the 12 standard columns", () => {
  const t = "q1\ts1\t99.5\t200\t1\t0\t1\t200\t11\t210\t1e-100\t370\nq1\ts2\t80.0\t150\t30\t0\t1\t150\t1\t150\t2e-04\t90\nq2\ts1\t95\t100\t5\t0\t1\t100\t5\t104\t3e-40\t180\n";
  assert.equal(Hits.kindOf(t), "blast");
  const b = Hits.parseBlast(t), f = Hits.blastFigures(b.blast);
  assert.deepEqual(b.columns, Hits.BLAST_STD);
  assert.equal(f.hits, 3);
  assert.equal(f.queriesWithHits, 2);
  assert.equal(f.subjects, 2);
  assert.equal(f.strong, 2);
  assert.ok(Math.abs(f.bestPident - (99.5 + 95) / 2) < 1e-12);
});

test("BLAST -outfmt 7: columns from # Fields, queries searched, and BLAST's own hit counts", () => {
  const t = `# BLASTN 2.17.0+
# Query: q1
# Database: db
# Fields: query acc.ver, subject acc.ver, % identity, alignment length, mismatches, gap opens, q. start, q. end, s. start, s. end, evalue, bit score, query length
# 2 hits found
q1\ts1\t99.5\t200\t1\t0\t1\t200\t11\t210\t1e-100\t370\t200
q1\ts2\t80.0\t150\t30\t0\t1\t150\t1\t150\t2e-04\t90\t200
# BLASTN 2.17.0+
# Query: q2
# Database: db
# 0 hits found
# BLAST processed 2 queries
`;
  assert.equal(Hits.kindOf(t), "blast");
  const b = Hits.parseBlast(t);
  assert.deepEqual(b.columns.slice(0, 3), ["qaccver", "saccver", "pident"]);
  assert.equal(b.columns[12], "qlen");
  assert.equal(b.blast.queries, 2);
  assert.equal(b.blast.zero, 1);
  assert.equal(b.stats["Hits per query against BLAST's own counts"], "Agree for all 2 queries");
  assert.equal(b.stats["Queries searched"], "2 (1 with no hits)");
});

test("lines of other formats are not taken for PAF or BLAST", () => {
  assert.equal(Hits.kindOf("chr1\t100\t200\tpeak\t0\t+\t100\t200\t0\t1\t100\t0\n"), null);
  assert.equal(Hits.kindOf("gene,log2fc\nA,1\n"), null);
});
