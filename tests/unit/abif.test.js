// Sanger trace files (src/abif.js), on a small ABIF file built here.
// scripts/check-abif.mjs compares real files with Biopython.
// Run with: node --test tests/unit/abif.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const abif = require("../../src/abif.js");

// An ABIF file: "ABIF", version 101, the root entry, then data and the
// directory. entries: [name, number, type, size, Uint8Array of big-endian data]
function build(entries) {
  const data = [], dir = [];
  let at = 34;
  for (const [name, num, type, size, bytes] of entries) {
    const e = new DataView(new ArrayBuffer(28));
    for (let i = 0; i < 4; i++) e.setUint8(i, name.charCodeAt(i));
    e.setInt32(4, num); e.setInt16(8, type); e.setInt16(10, size); e.setInt32(12, bytes.length / size); e.setInt32(16, bytes.length);
    if (bytes.length <= 4) bytes.forEach((b, i) => e.setUint8(20 + i, b));
    else { e.setInt32(20, at); data.push(bytes); at += bytes.length; }
    dir.push(new Uint8Array(e.buffer));
  }
  const head = new DataView(new ArrayBuffer(34));
  [0x41, 0x42, 0x49, 0x46].forEach((b, i) => head.setUint8(i, b));
  head.setInt16(4, 101);
  head.setInt32(18, entries.length); head.setInt32(26, at);
  const parts = [new Uint8Array(head.buffer), ...data, ...dir], out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; parts.forEach((p) => { out.set(p, o); o += p.length; });
  return out.buffer;
}
const chars = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const shorts = (list) => { const v = new DataView(new ArrayBuffer(list.length * 2)); list.forEach((x, i) => v.setInt16(i * 2, x)); return new Uint8Array(v.buffer); };

test("an ABIF file's base calls, qualities, peaks, traces and run", () => {
  const seq = "ACGTACGTACGTACGTACGTACGTA", q = [5, 8, 30, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 40, 10, 2, 2, 2];
  const buf = build([
    ["PBAS", 2, 2, 1, chars(seq)], ["PCON", 2, 2, 1, Uint8Array.from(q)], ["PLOC", 2, 4, 2, shorts(seq.split("").map((_, i) => 10 + i * 12))],
    ["FWO_", 1, 2, 1, chars("GATC")], ["DATA", 9, 4, 2, shorts([1, 2, 3])], ["DATA", 10, 4, 2, shorts([4, 5, 6])],
    ["DATA", 11, 4, 2, shorts([7, 8, 9])], ["DATA", 12, 4, 2, shorts([10, 11, -1])], ["SMPL", 1, 18, 1, chars("\x04read")],
    ["RUND", 1, 10, 4, Uint8Array.from([0x07, 0xd9, 2, 19])], ["RUNT", 1, 11, 4, Uint8Array.from([1, 19, 30, 0])],
  ]);
  const r = abif.read(buf);
  assert.equal(r.sequence, seq);
  assert.deepEqual(r.qualities, q);
  assert.deepEqual(r.peaks.slice(0, 3), [10, 22, 34]);
  assert.deepEqual([r.order, r.traces.G, r.traces.T, r.traces.C], ["GATC", [1, 2, 3], [7, 8, 9], [10, 11, -1]]);
  assert.deepEqual(r.details.slice(0, 1), [["Sample", "read"]]);
  assert.equal(r.details.find((d) => d[0] === "Run started")[1], "2009-02-19 01:19:30");
  // Mott: the low-quality ends go (Biopython's slice also stops before the
  // last good base, and BioPeek keeps to it)
  assert.deepEqual(r.trim, [2, 20]);
  const s = abif.stats(r);
  assert.deepEqual([s.Bases, s["Q20 bases"], s["Q30 bases"], s["Trimmed length"]], [25, 19, 19, 18]);
  assert.equal(abif.fastq(r, "read", true).split("\n")[1], seq.substring(2, 20));
});

test("files that are not ABIF, or end too soon, are refused with a reason", () => {
  assert.throws(() => abif.read(chars("This is not a trace file").buffer), /does not start with ABIF/);
  assert.throws(() => abif.read(chars("ABIF\x00\x65").buffer), /header/);
});

test("Mott trimming keeps short reads whole and drops a read with no good base", () => {
  assert.deepEqual(abif.mottTrim([0, 0, 0]), [0, 3]);
  assert.deepEqual(abif.mottTrim(new Array(30).fill(0)), [0, 0]);
});
