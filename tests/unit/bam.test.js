// The BAM reader against samtools: tests/fixtures/make-bam.py made the files
// and wrote down what samtools 1.24 says about each one.
// Run with: node --test tests/unit/bam.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const bam = require("../../src/bam.js");

const DIR = path.join(__dirname, "..", "fixtures", "bam");
const bytes = (name) => new Uint8Array(fs.readFileSync(path.join(DIR, name)));
const text = (name) => fs.readFileSync(path.join(DIR, name), "utf8");
const json = (name) => JSON.parse(text(name));
const sha = (s) => createHash("sha256").update(s).digest("hex");
const source = (b) => ({ size: b.length, read: async (s, e) => b.slice(s, e) });

async function whole(b) {
  const src = source(b);
  const f = await bam.openBam(src);
  const res = await bam.readRecords(src, f);
  const lines = res.rows.map((r, i) => bam.samLine(r, res.exactTags[i]));
  return { src, f, res, lines, sam: f.text + lines.map((l) => l + "\n").join("") };
}
const region = async (w, index, spec, beg, end) => {
  const tid = w.f.refs.findIndex((r) => r.name === spec);
  const res = await bam.readRegion(w.src, w.f, index, tid, beg, end);
  return res.rows.map((r, i) => bam.samLine(r, res.exactTags[i]));
};

test("every field, flag, CIGAR operation and tag type reads as samtools view -h prints it", async () => {
  const w = await whole(bytes("cases.bam"));
  assert.equal(w.sam, text("cases.sam"));
  assert.equal(w.res.complete, true);
  assert.equal(w.f.complete, true); // has the end-of-file marker
});

test("a file of several compressed blocks reads the same, whatever the size of each read from disk", async () => {
  const w = await whole(bytes("many.bam"));
  const want = json("many.json");
  assert.equal(w.res.rows.length, want.records);
  assert.equal(sha(w.sam), want.sam_sha256);
  const b = bytes("many.bam");
  const small = { size: b.length, read: async (s, e) => b.slice(s, Math.min(e, s + 70000)) };
  const res = await bam.readRecords(small, await bam.openBam(small));
  assert.deepEqual(res.rows, w.res.rows);
});

test("a CIGAR too long for BAM's usual place is read from the CG tag", async () => {
  const w = await whole(bytes("long-cigar.bam"));
  const want = json("long-cigar.json");
  assert.equal(w.res.rows[0][5].match(/\d+[A-Z=]/g).length, want.cigar_parts);
  assert.equal(sha(w.sam), want.sam_sha256);
});

test("a file with a header and no reads opens empty, and says it is complete", async () => {
  const w = await whole(bytes("header-only.bam"));
  assert.equal(w.sam, text("header-only.sam"));
  assert.deepEqual([w.res.rows.length, w.res.complete, w.res.problem], [0, true, null]);
});

test("reads in a region are the ones samtools view gives, for every region asked", async () => {
  const w = await whole(bytes("cases.bam"));
  const index = bam.parseBai(bytes("cases.bam.bai"));
  const regions = json("cases.json").regions;
  const ranges = { "chr1:100-119": ["chr1", 99, 119], "chr1:120-149": ["chr1", 119, 149], "chr1:800-809": ["chr1", 799, 809],
    "chr1:15000-15001": ["chr1", 14999, 15001], "chr1:21010-21010": ["chr1", 21009, 21010], "chr2": ["chr2", 0, 1e9],
    "HLA-A*01:01:01:01": ["HLA-A*01:01:01:01", 0, 1e9], "chr1:59000-60000": ["chr1", 58999, 60000] };
  assert.deepEqual(Object.keys(ranges).sort(), Object.keys(regions).sort());
  for (const [spec, r] of Object.entries(ranges)) assert.deepEqual(await region(w, index, ...r), regions[spec], spec);
  // The mate that did not map sits at its partner's place, so it is there too.
  assert.ok(regions["chr1:800-809"].some((l) => l.startsWith("lost_mate\t133")));

  const m = await whole(bytes("many.bam"));
  const mi = bam.parseBai(bytes("many.bam.bai"));
  for (const [spec, [count, hash]] of Object.entries(json("many.json").regions)) {
    const [, name, beg, end] = spec.match(/^(.+):(\d+)-(\d+)$/);
    const lines = await region(m, mi, name, beg - 1, Number(end));
    assert.equal(lines.length, count, spec);
    assert.equal(sha(lines.join("\n")), hash, spec);
  }
});

test("the index gives the number of reads without reading them", () => {
  assert.equal(bam.indexTotal(bam.parseBai(bytes("many.bam.bai"))), 6050);
  assert.equal(bam.indexTotal(bam.parseBai(bytes("cases.bam.bai"))), 19);
  assert.equal(bam.indexTotal(bam.parseBai(bytes("header-only.bam.bai"))), 0);
});

test("whole-file counts are samtools flagstat's", async () => {
  const names = { total: "total", primary: "primary", secondary: "secondary", supplementary: "supplementary", duplicates: "duplicates",
    primaryDuplicates: "primary duplicates", mapped: "mapped", primaryMapped: "primary mapped", paired: "paired in sequencing",
    read1: "read1", read2: "read2", properlyPaired: "properly paired", withMateMapped: "with itself and mate mapped", singletons: "singletons",
    mateOtherChrom: "with mate mapped to a different chr", mateOtherChromMapq5: "with mate mapped to a different chr (mapQ >= 5)" };
  for (const file of ["cases", "many", "header-only"]) {
    const src = source(bytes(`${file}.bam`));
    const { counts } = await bam.flagstat(src, await bam.openBam(src));
    const want = json(`${file}.json`).flagstat;
    assert.deepEqual(Object.keys(counts).sort(), Object.keys(names).sort());
    for (const [k, name] of Object.entries(names)) {
      assert.deepEqual(counts[k], [want["QC-passed reads"][name], want["QC-failed reads"][name]], `${file}: ${name}`);
    }
  }
});

test("a limit stops early and says there is more", async () => {
  const src = source(bytes("many.bam"));
  const f = await bam.openBam(src);
  const part = await bam.readRecords(src, f, { limit: 100 });
  assert.deepEqual([part.rows.length, part.complete, part.problem], [100, false, null]);
  // Exactly as many reads as the limit: nothing is missing
  const all = await bam.readRecords(src, f, { limit: 6050 });
  assert.deepEqual([all.rows.length, all.complete], [6050, true]);
});

test("a file cut short gives the reads before the cut, and says where it stops", async () => {
  const full = bytes("many.bam");
  const rows = (await whole(full)).res.rows;
  const w = await whole(full.slice(0, 100000));
  assert.ok(w.res.rows.length > 1000 && w.res.rows.length < 6050);
  assert.deepEqual(w.res.rows, rows.slice(0, w.res.rows.length));
  assert.equal(w.res.complete, false);
  assert.match(w.res.problem, /stops in the middle of a compressed block, at byte [\d,]+ of 100,000/);
  // Only the end-of-file marker missing: every read is there
  const unmarked = await whole(full.slice(0, full.length - 28));
  assert.deepEqual([unmarked.res.rows.length, unmarked.f.complete, unmarked.res.problem], [6050, false, null]);
  // Cut inside the header
  await assert.rejects(bam.openBam(source(bytes("cases.bam").slice(0, 60))), /not a readable BAM file: the file stops in the middle of a compressed block/);
});

test("a damaged block is found by its checksum", async () => {
  const b = bytes("many.bam");
  b[60000] ^= 0xff;
  const w = await whole(b);
  assert.match(w.res.problem, /compressed block at byte [\d,]+ is damaged/);
  assert.ok(w.res.rows.length < 6050);
});

test("other files are refused with the reason", async () => {
  await assert.rejects(bam.openBam(source(new Uint8Array(0))), /empty \(0 bytes\)/);
  await assert.rejects(bam.openBam(source(bytes("variants.vcf.gz"))), /not a BAM file/);
  await assert.rejects(bam.openBam(source(new TextEncoder().encode("plain text, long enough to look at"))), /not a readable BAM/);
  assert.throws(() => bam.parseBai(bytes("cases.bam")), /not a \.bai index/);
  assert.throws(() => bam.parseBai(bytes("many.bam.bai").slice(0, 80)), /cut short/);
});

test("a bgzip-compressed text file longer than one block is read to its end", async () => {
  const b = bytes("variants.vcf.gz");
  assert.ok(bam.isBgzf(b));
  const t = await bam.bgzfText(source(b));
  assert.equal(t, require("node:zlib").gunzipSync(b).toString("utf8"));
  assert.equal(t.trim().split("\n").length, 5003);
  await assert.rejects(bam.bgzfText(source(b.slice(0, 20000))), /stops in the middle/);
});

test("numbers in tags are written as C's %g writes them", () => {
  const want = [[0, "0"], [-0, "-0"], [0.1, "0.1"], [1e-5, "1e-05"], [0.0001, "0.0001"], [123456, "123456"], [1234567, "1.23457e+06"],
    [999999.5, "1e+06"], [-2.5, "-2.5"], [100, "100"], [Infinity, "inf"], [NaN, "nan"], [1e100, "1e+100"]];
  for (const [x, s] of want) assert.equal(bam.formatG(x), s);
});
