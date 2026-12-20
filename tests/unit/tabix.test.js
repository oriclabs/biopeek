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
  assert.deepEqual(tabix.parseRegion("chr1:5000"), { name: "chr1", start: 5000, end: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(tabix.parseRegion("X"), { name: "X", start: 1, end: Number.MAX_SAFE_INTEGER });
  // names with ":", and ends past 2^31 (CSI sequences can be that long)
  assert.deepEqual(tabix.parseRegion("HLA-A*01:01:01:01", ["chr6", "HLA-A*01:01:01:01"]), { name: "HLA-A*01:01:01:01", start: 1, end: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(tabix.parseRegion("HLA-A*01:01:01:01:5-9"), { name: "HLA-A*01:01:01:01", start: 5, end: 9 });
  assert.deepEqual(tabix.parseRegion("chr1:3,000,000,000-3,000,000,100"), { name: "chr1", start: 3000000000, end: 3000000100 });
  assert.equal(tabix.parseRegion("chr1:abc"), null);
  assert.equal(tabix.parseRegion("chr1:20-10"), null);
});

test("VCF spans use REF's length and END; BED's are 0-based", () => {
  const vcf = { preset: 2, seq: 1, beg: 2, end: 0, zeroBased: false };
  assert.deepEqual(tabix.lineSpan(["1", "100", ".", "ACG", "A", ".", ".", "DP=3"], vcf), [99, 102]);
  assert.deepEqual(tabix.lineSpan(["1", "100", ".", "N", "<DEL>", ".", ".", "SVTYPE=DEL;END=500"], vcf), [99, 500]);
  assert.deepEqual(tabix.lineSpan(["chr1", "10", "20"], { preset: 0, seq: 1, beg: 2, end: 3, zeroBased: true }), [10, 20]);
  assert.deepEqual(tabix.lineSpan(["I", "gene", "x", "100", "200"], { preset: 1, seq: 1, beg: 4, end: 5, zeroBased: false }), [99, 200]);
  // SAM (tabix -p sam: no end column): the CIGAR's M, D and N, as htslib counts them; 1 base when it has none
  const sam = { preset: 1, seq: 3, beg: 4, end: 0, zeroBased: false };
  assert.deepEqual(tabix.lineSpan(["r1", "0", "chr1", "100", "60", "5S10M2I3D4N6M", "*", "0", "0", "ACGT", "*"], sam), [99, 99 + 23]);
  assert.deepEqual(tabix.lineSpan(["r2", "4", "chr1", "100", "0", "*", "*", "0", "0", "ACGT", "*"], sam), [99, 100]);
});

test("files that are not indexes are refused", () => {
  assert.throws(() => tabix.parseIndex(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])), /not a tabix/);
});

// A .tbi by hand: nRef, the header (VCF columns), names, then per reference nBin, bins, nIntv, offsets
function tbi(parts) {
  const out = [Buffer.from("TBI\x01", "latin1")];
  for (const v of parts) {
    if (typeof v === "string") out.push(Buffer.from(v, "latin1"));
    else { const b = Buffer.alloc(4); b.writeInt32LE(v); out.push(b); }
  }
  return new Uint8Array(Buffer.concat(out));
}
const HEAD = [2, 1, 2, 0, 35, 0, 5, "chr1\0"];

test("an index with a count below zero is refused, not read backwards", () => {
  assert.throws(() => tabix.parseIndex(tbi([-1, ...HEAD])), /count below zero/);
  assert.throws(() => tabix.parseIndex(tbi([1, 2, 1, 2, 0, 35, 0, -5, "chr1\0"])), /count below zero/);
  assert.throws(() => tabix.parseIndex(tbi([1, ...HEAD, -2, 0])), /count below zero/);
  assert.throws(() => tabix.parseIndex(tbi([1, ...HEAD, 1, 4681, -1, 0])), /count below zero/);
  assert.throws(() => tabix.parseIndex(tbi([1, ...HEAD, 0, -1])), /count below zero/);
  // a chunk count far past the bytes there: cut short, before anything is made for it
  assert.throws(() => tabix.parseIndex(tbi([1, ...HEAD, 1, 4681, 0x7fffffff])), /cut short/);
  assert.throws(() => tabix.parseIndex(tbi([2147483647, 2, 1, 2, 0, 35, 0, 0x7ffffff0])), /cut short/);
  const ok = tabix.parseIndex(tbi([1, ...HEAD, 0, 0]));
  assert.deepEqual(ok.names, ["chr1"]);
});

// A .csi by hand: min_shift, depth, l_aux and aux, then nRef and the bins
function csi(minShift, depth, aux, refs) {
  const out = [Buffer.from("CSI\x01", "latin1")], i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); out.push(b); };
  i32(minShift); i32(depth); i32(aux.length); out.push(aux); i32(refs.length);
  for (const bins of refs) {
    i32(bins.length);
    for (const [bin, chunks] of bins) {
      const h = Buffer.alloc(16); h.writeUInt32LE(bin, 0); h.writeUInt32LE(0, 4); h.writeUInt32LE(0, 8); h.writeInt32LE(chunks.length, 12); out.push(h);
      for (const [a, b] of chunks) { const c = Buffer.alloc(16); c.writeUInt32LE(a, 0); c.writeUInt32LE(b, 8); out.push(c); }
    }
  }
  return new Uint8Array(Buffer.concat(out));
}

test("CSI: deep schemes, a small min_shift over a long region, and an index with no column layout", async () => {
  // depth 10 has more than 2^32 / 7 bins: its pseudo-bin is not a 32-bit wrap
  const deep = tabix.parseIndex(csi(14, 10, Buffer.alloc(0), [[[0, [[1, 2]]]]]));
  assert.equal(deep.depth, 10);
  assert.deepEqual(tabix.chunksFor(deep, 0, 0, 100), [[1, 2]]);
  assert.throws(() => tabix.parseIndex(csi(14, 30, Buffer.alloc(0), [])), /bin scheme/);
  assert.throws(() => tabix.parseIndex(csi(-1, 5, Buffer.alloc(0), [])), /bin scheme/);
  // min_shift 0, depth 9: a region of 10^8 bases or more has that many bottom bins; the index's three are looked at instead
  const bottom = (Math.pow(8, 9) - 1) / 7;
  const small = tabix.parseIndex(csi(0, 9, Buffer.alloc(0), [[[bottom + 5, [[10, 20]]], [bottom + 1e8, [[30, 40]]], [1, [[50, 60]]]]]));
  assert.deepEqual(tabix.chunksFor(small, 0, 0, 1e9), [[10, 20], [30, 40], [50, 60]]);
  assert.deepEqual(tabix.chunksFor(small, 0, 6, 1e9), [[30, 40], [50, 60]]);
  // a one-base region lists its own bins, and finds the same
  assert.deepEqual(tabix.chunksFor(small, 0, 5, 6), [[10, 20], [50, 60]]);
  // no aux: a BAM's CSI, which says nothing of text columns
  const bare = tabix.parseIndex(csi(14, 5, Buffer.alloc(0), [[]]));
  assert.equal(bare.format, null);
  const got = await tabix.region({ size: 0, read: async () => new Uint8Array(0) }, { ...bare, names: ["chr1"] }, "chr1", 1, 100);
  assert.deepEqual(got.lines, []);
  assert.match(got.problem, /does not say which columns/);
  assert.throws(() => tabix.parseIndex(csi(14, 5, Buffer.alloc(0), []).subarray(0, 18)), /cut short/);
});
