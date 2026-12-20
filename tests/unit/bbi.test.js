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

// A copy of a fixture with some bytes changed
function patched(name, change) {
  const buf = Buffer.from(fs.readFileSync(path.join(DIR, name)));
  change(buf);
  return { size: buf.length, read: async (s, e) => new Uint8Array(buf.buffer, buf.byteOffset + s, Math.min(e, buf.length) - s) };
}

test("a chromosome list or an index whose node points back at itself is refused, not followed for ever", async () => {
  const r = await Bbi.open(source("small.bw"));
  assert.equal(r.le, true);
  const chromRoot = r.header.chromTreeOffset + 32, keySize = 4; // small.bw's names are chr1 and chr2
  await assert.rejects(Bbi.open(patched("small.bw", (b) => {
    b[chromRoot] = 0; b.writeUInt16LE(1, chromRoot + 2);
    b.writeUInt32LE(chromRoot, chromRoot + 4 + keySize); b.writeUInt32LE(0, chromRoot + 8 + keySize);
  })), /chromosome list of this file is damaged/);
  const indexRoot = r.header.fullIndexOffset + 48;
  const looped = await Bbi.open(patched("small.bw", (b) => {
    b[indexRoot] = 0; b.writeUInt16LE(1, indexRoot + 2);
    b.writeUInt32LE(0, indexRoot + 4); b.writeUInt32LE(0, indexRoot + 8); b.writeUInt32LE(0xffffffff, indexRoot + 12); b.writeUInt32LE(0xffffffff, indexRoot + 16);
    b.writeUInt32LE(indexRoot, indexRoot + 20); b.writeUInt32LE(0, indexRoot + 24);
  }));
  await assert.rejects(Bbi.records(looped, "chr1", 0, 60000), /index of this file is damaged/);
});

test("a block that unpacks past the header's buffer size, or lies past the file's end, is refused", async () => {
  const big = await Bbi.open(source("small.bw"), { inflate: async () => new Uint8Array(64 * 1048576) });
  await assert.rejects(Bbi.records(big, "chr1", 0, 60000), /unpacks to more than its header allows/);
  const r = await Bbi.open(source("small.bw"));
  const leafAt = r.header.fullIndexOffset + 48;
  // small.bw's index root is a leaf: its first item's block size, made larger than the file
  const cut = await Bbi.open(patched("small.bw", (b) => { assert.equal(b[leafAt], 1); b.writeUInt32LE(0x7fffffff, leafAt + 4 + 24); }));
  await assert.rejects(Bbi.records(cut, "chr1", 0, 60000), /index of this file is damaged/);
});

test("bins under a base wide: an item fills every bin it overlaps, the last one too", () => {
  const bins = Bbi.binStats([{ start: 10, end: 11, value: 2 }], 10, 11, 2, false);
  assert.deepEqual(bins.map((b) => [b.covered, b.mean]), [[0.5, 2], [0.5, 2]]);
  // whole-base bins are as before
  const wide = Bbi.binStats([{ start: 0, end: 10, value: 1 }, { start: 10, end: 15, value: 3 }], 0, 20, 2, false);
  assert.deepEqual(wide.map((b) => [b.covered, b.mean]), [[10, 1], [5, 3]]);
});
