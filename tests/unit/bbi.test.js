// bigWig and bigBed (src/bbi.js) on small files made by UCSC's wigToBigWig
// and bedToBigBed (tests/fixtures/bbi). Real ENCODE files are compared with
// UCSC's own tools by scripts/check-bbi.mjs.
// Run with: node --test tests/unit/bbi.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const Bbi = require("../../src/bbi.js");

const DIR = path.join(__dirname, "..", "fixtures", "bbi");
function source(name) {
  const buf = fs.readFileSync(path.join(DIR, name));
  return { size: buf.length, read: async (s, e) => new Uint8Array(buf.buffer, buf.byteOffset + s, Math.min(e, buf.length) - s) };
}
const f32 = (v) => Math.fround(v);

test("a bigWig: header figures as bigWigInfo gives them, and every record of a fixedStep and a variableStep section", async () => {
  const r = await Bbi.open(source("small.bw"));
  assert.equal(r.kind, "bigwig");
  assert.deepEqual(r.chroms.map((c) => [c.name, c.size]), [["chr1", 60000], ["chr2", 40000]]);
  const inf = Bbi.info(r);
  assert.equal(inf.basesCovered, 24216); // bigWigInfo's figures for this file
  assert.equal(inf.mean.toFixed(6), "4.608337");
  assert.equal(inf.zoomLevels, 3);
  const one = (await Bbi.records(r, "chr1", 0, 60000)).records;
  assert.equal(one.length, 400);
  one.forEach((x, i) => assert.deepEqual([x.start, x.end, x.value], [1000 + i * 100, 1050 + i * 100, f32((i % 37) / 4)]));
  const two = (await Bbi.records(r, "chr2", 0, 40000)).records;
  assert.equal(two.length, 200);
  two.forEach((x, i) => assert.deepEqual([x.start, x.end, x.value], [100 + i * 150, 120 + i * 150, f32((i % 11) + 0.5)]));
  // a region, at record edges
  const part = (await Bbi.records(r, "chr1", 1049, 1101)).records;
  assert.deepEqual(part.map((x) => x.start), [1000, 1100]);
  assert.equal((await Bbi.records(r, "chrX", 0, 10)).records.length, 0);
});

test("zoom levels: the coarsest at most half a drawn bin, and its bins' means", async () => {
  const r = await Bbi.open(source("small.bw"));
  assert.equal(Bbi.zoomFor(r, 1000, 1000), null);
  // levels of 3,034, 12,136 and 48,544 bases: 2 drawn bins of 30,000 take 12,136
  assert.deepEqual(r.zooms.map((x) => x.reduction), [3034, 12136, 48544]);
  const z = Bbi.zoomFor(r, 60000, 2);
  assert.equal(z.reduction, 12136);
  const bins = await Bbi.zoomRecords(r, z, "chr1", 0, 60000);
  assert.ok(bins.length >= 4);
  // each bin's mean lies among the values it summarises, (i % 37) / 4
  bins.forEach((b) => { const m = b.sum / b.validCount; assert.ok(m >= 0 && m <= 9 && b.min <= m && m <= b.max); });
  const full = Bbi.binStats((await Bbi.records(r, "chr1", 0, 60000)).records, 0, 60000, 6, false);
  assert.equal(full[0].covered, 4500); // [0, 10000): records from 1000 to 9900, 50 bases each
});

test("a bigBed: its items, autoSql fields and records with the rest of each line", async () => {
  const r = await Bbi.open(source("small.bb"));
  assert.equal(r.kind, "bigbed");
  assert.equal(Bbi.info(r).items, 60);
  assert.deepEqual(Bbi.fieldNames(r), ["chrom", "chromStart", "chromEnd", "name", "score", "strand", "signalValue", "pValue", "qValue", "peak"]);
  const want = fs.readFileSync(path.join(DIR, "small.narrowPeak"), "utf8").replace(/\r/g, "").trim().split("\n");
  const got = (await Bbi.records(r, null, 0, 0)).records.map((x) => [x.chrom, x.start, x.end, x.rest].join("\t"));
  assert.deepEqual(got, want);
  const first = await Bbi.records(r, null, 0, 0, { limit: 5 });
  assert.equal(first.records.length, 5);
  assert.equal(first.more, true);
});

test("files that are neither are refused", async () => {
  const bytes = new Uint8Array(100);
  await assert.rejects(Bbi.open({ size: 100, read: async (s, e) => bytes.subarray(s, e) }), /not a bigWig or bigBed/);
});
