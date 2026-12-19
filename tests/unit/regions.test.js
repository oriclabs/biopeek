// Places on a genome: typed regions, sequence names, and where a row sits.
// Run with: node --test tests/unit/regions.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

test("chr1 and 1 are the same name only when one name fits", () => {
  assert.equal(core.matchSequenceName("1", ["chr1", "chr2"]), "chr1");
  assert.equal(core.matchSequenceName("chrX", ["1", "X"]), "X");
  assert.equal(core.matchSequenceName("CHR2", ["chr1", "chr2"]), "chr2");
  assert.equal(core.matchSequenceName("1", ["chr1", "Chr1"]), null); // two fit
  assert.equal(core.matchSequenceName("1", ["1", "chr1"]), "1"); // the same name wins
  assert.equal(core.matchSequenceName("chrM", ["MT"]), null); // different sequences in hg19 and GRCh37
  assert.equal(core.matchSequenceName("chr10", ["chr1"]), null);
});

test("regions as people type them", () => {
  const names = ["chr1", "2", "HLA-A*01:01:01:01", "NC_000913.3"];
  assert.deepEqual(core.parseRegion("chr1:1,000-2,000", names), { name: "chr1", start: 1000, end: 2000 });
  assert.deepEqual(core.parseRegion("chr2:1k-5.5k", names), { name: "2", start: 1000, end: 5500 });
  assert.deepEqual(core.parseRegion("chr1:1.2M", names), { name: "chr1", start: 1200000, end: null });
  assert.deepEqual(core.parseRegion(" NC_000913.3:5..10 ", names), { name: "NC_000913.3", start: 5, end: 10 });
  assert.deepEqual(core.parseRegion("HLA-A*01:01:01:01", names), { name: "HLA-A*01:01:01:01", start: null, end: null });
  assert.deepEqual(core.parseRegion("HLA-A*01:01:01:01:5-9", names), { name: "HLA-A*01:01:01:01", start: 5, end: 9 });
  assert.deepEqual(core.parseRegion("chr9", names), { name: "chr9", start: null, end: null });
  for (const bad of ["", "chr1:20-10", "chr1:abc", "two words", "chr1:1.5-9"]) assert.equal(core.parseRegion(bad, names), null, bad);
});

test("a row's place, 1-based with both ends included", () => {
  assert.deepEqual(core.rowSpan("bed", ["chr1", 99, 200]), { name: "chr1", start: 100, end: 200 });
  assert.deepEqual(core.rowSpan("vcf", ["chr1", 100, ".", "ACG", "A"]), { name: "chr1", start: 100, end: 102 });
  assert.deepEqual(core.rowSpan("gff", ["chr1", "s", "gene", 10, 20]), { name: "chr1", start: 10, end: 20 });
  assert.deepEqual(core.rowSpan("sam", ["r", 0, "chr1", 100, 60, "5S10M2I3D10N5M2H"]), { name: "chr1", start: 100, end: 127 });
  assert.deepEqual(core.rowSpan("sam", ["r", 4, "chr1", 100, 0, "*"]), { name: "chr1", start: 100, end: 100 });
  assert.equal(core.rowSpan("sam", ["r", 4, "*", 0, 0, "*"]), null);
  assert.equal(core.rowSpan("csv", ["chr1", 5]), null);
});

test("1.005k is 1005, and a range ending before 1 is none", () => {
  assert.deepStrictEqual(core.parseRegion("chr1:1.005k"), { name: "chr1", start: 1005, end: null });
  assert.strictEqual(core.parseRegion("chr1:0-0"), null);
});

test("record counts: SAM headers and a headerless GFF's first row", () => {
  const sam = core.recordCounter("sam");
  sam.add("@HD\tVN:1.6\n@SQ\tSN:chr1\tLN:100\nr1\t0\tchr1\t1\t60\t4M\t*\t0\t0\tACGT\tIIII\n");
  assert.strictEqual(sam.end(), 1);
  const gff = core.recordCounter("gff");
  gff.add("chr1\t.\tgene\t1\t100\t.\t+\t.\tID=g1\nchr1\t.\tgene\t200\t300\t.\t+\t.\tID=g2\n");
  assert.strictEqual(gff.end(), 2);
  const bed = core.recordCounter("bed");
  bed.add("browser position chr1:1-100\nbrowser1\t1\t10\n");
  assert.strictEqual(bed.end(), 1);
});
