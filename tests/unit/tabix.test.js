// Tabix region reads (src/tabix.js), on a bgzipped VCF and .tbi made by
// tests/helpers/tabix-build.js: every region gives the lines a plain scan
// of the file gives. Real files are compared with tabix itself by
// scripts/check-tabix.mjs. Run with: node --test tests/unit/tabix.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const bam = require("../../src/bam.js");
const tabix = require("../../src/tabix.js");
const { vcfWithIndex } = require("../helpers/tabix-build.js");

const memory = (buf) => ({ size: buf.length, read: async (s, e) => new Uint8Array(buf.buffer, buf.byteOffset + s, Math.min(e, buf.length) - s) });
async function inflate(buf) {
  const rd = bam.blockReader(memory(buf), 0), parts = [];
  let part;
  while ((part = await rd.next())) parts.push(Buffer.from(part.data));
  return new Uint8Array(Buffer.concat(parts));
}

test("regions give the lines a plain scan gives, at block edges and across sequences", async () => {
  const made = vcfWithIndex(["chr1", "chr2"], 6000, 40);
  const index = tabix.parseIndex(await inflate(made.tbi));
  assert.deepEqual(index.names, ["chr1", "chr2"]);
  assert.deepEqual([index.format.preset, index.format.seq, index.format.beg, index.format.meta], [2, 1, 2, "#"]);
  const src = memory(made.gz);
  const regions = [["chr1", 1, 100], ["chr1", 16380, 16400], ["chr1", 100000, 165000], ["chr2", 1, 1e9], ["chr2", 239990, 240100], ["chr1", 239000, 1e9], ["chr3", 1, 10]];
  for (const [name, start, end] of regions) {
    const got = await tabix.region(src, index, name, start, end);
    const want = made.lines.filter((l) => l.name === name && l.end > start - 1 && l.beg < end).map((l) => l.text);
    assert.deepEqual(got.lines, want, `${name}:${start}-${end}`);
  }
  const header = await tabix.headerText(src, index);
  assert.match(header, /^##fileformat=VCFv4.2\n/);
  assert.match(header, /#CHROM\tPOS[^\n]*\n$/);
});

test("a limit stops early and says there is more", async () => {
  const made = vcfWithIndex(["chr1"], 2000, 30);
  const index = tabix.parseIndex(await inflate(made.tbi));
  const got = await tabix.region(memory(made.gz), index, "chr1", 1, 1e9, { limit: 10 });
  assert.equal(got.lines.length, 10);
  assert.equal(got.more, true);
});

test("bins for a region at every level, and regions as people type them", () => {
  assert.deepEqual(tabix.binsFor(0, 1, 14, 5), [0, 1, 9, 73, 585, 4681]);
  assert.ok(tabix.binsFor(16384 * 3, 16384 * 3 + 1, 14, 5).includes(4681 + 3));
  assert.deepEqual(tabix.parseRegion("chr1:1,000-2,000"), { name: "chr1", start: 1000, end: 2000 });
  assert.deepEqual(tabix.parseRegion("chr1:5000"), { name: "chr1", start: 5000, end: 0x7fffffff });
  assert.deepEqual(tabix.parseRegion("X"), { name: "X", start: 1, end: 0x7fffffff });
  assert.equal(tabix.parseRegion("chr1:20-10"), null);
});

test("VCF spans use REF's length and END; BED's are 0-based", () => {
  const vcf = { preset: 2, seq: 1, beg: 2, end: 0, zeroBased: false };
  assert.deepEqual(tabix.lineSpan(["1", "100", ".", "ACG", "A", ".", ".", "DP=3"], vcf), [99, 102]);
  assert.deepEqual(tabix.lineSpan(["1", "100", ".", "N", "<DEL>", ".", ".", "SVTYPE=DEL;END=500"], vcf), [99, 500]);
  assert.deepEqual(tabix.lineSpan(["chr1", "10", "20"], { preset: 0, seq: 1, beg: 2, end: 3, zeroBased: true }), [10, 20]);
  assert.deepEqual(tabix.lineSpan(["I", "gene", "x", "100", "200"], { preset: 1, seq: 1, beg: 4, end: 5, zeroBased: false }), [99, 200]);
});

test("files that are not indexes are refused", () => {
  assert.throws(() => tabix.parseIndex(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), /not a tabix/);
});
