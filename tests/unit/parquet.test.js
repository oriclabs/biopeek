// Parquet (src/parquet.js) and Zstandard (src/zstd.js). Every value of the
// Apache parquet-testing files and of bio tables at each compression is
// checked against pyarrow in scripts/check-parquet.mjs; Zstandard against
// the zstd library in scripts/check-zstd.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Pq = require("../../src/parquet.js");
const Zstd = require("../../src/zstd.js");
const { parquet } = require("../helpers/parquet-build.js");

const table = [
  { name: "gene", type: "string", values: ["TP53", "BRCA1", "MYC", "EGFR"] },
  { name: "start", type: "int64", values: [7668402, 43044295, 127735434, 55019017] },
  { name: "score", type: "double", optional: true, values: [1.5, null, -0.25, null] },
  { name: "seen", type: "date", optional: true, values: [19000, 0, null, -1] }
];

for (const codec of ["none", "snappy"]) {
  test(`a table, compression ${codec}: values, empty cells, dates and the footer's figures`, async () => {
    const pq = await Pq.open(Pq.bytesSource(new Uint8Array(parquet(table, { codec }))));
    assert.equal(pq.rows, 4);
    assert.equal(pq.createdBy, "biopeek tests");
    const got = await Pq.read(pq, {});
    assert.deepEqual(got.columns, ["gene", "start", "score", "seen"]);
    assert.deepEqual(got.rows, [
      ["TP53", 7668402, 1.5, "2022-01-08"],
      ["BRCA1", 43044295, "", "1970-01-01"],
      ["MYC", 127735434, -0.25, ""],
      ["EGFR", 55019017, "", "1969-12-31"]
    ]);
    assert.equal(got.more, false);
    const s = Pq.summary(pq);
    assert.equal(s.stats["Compression"], codec === "none" ? "none" : "Snappy");
    assert.deepEqual(s.types, ["BYTE_ARRAY string", "INT64", "DOUBLE", "INT32 date"]);
  });
}

test("not a Parquet file, and one cut short", async () => {
  await assert.rejects(Pq.open(Pq.bytesSource(new Uint8Array(Buffer.from("gene\tstart\nTP53\t1\n")))), /PAR1/);
  const whole = parquet(table);
  await assert.rejects(Pq.open(Pq.bytesSource(new Uint8Array(whole.subarray(0, whole.length - 20)))), /PAR1|footer/);
});

test("Zstandard: Huffman literals and FSE sequences, as the zstd library wrote them at level 19", () => {
  const frame = Buffer.from("28b52ffd60d503e50700b6902311b0577380546b307425222db4e44ce4a84b1f001c001d00fc33be5dfc0a04f881965f223ecdf047842f11fc003c300c08bc9c71280802fc9085bfdc995505821f8806bf147c8a09fe84045f22821f71f08f0bcfc8f06562f8310fffb933ab0a083f20157e85844f32c21f11e18b84047766556ddbb66ddbde995511111111111111dd9955cd74f81d1a3ecd0c0f70a891b8a189f70d905baa0d1050621454e60ee9d63a25c7824406f408240d3319d02390a20820b7a0a4c0352d3c819302d7b4f004de5b229ca3ca69c9955ed9b99a63562425577ea64e6e5926ca362f52810877acc8d8a478b100e1c6b0e7458e629f8bd4a3916c9a47aa", "hex");
  let want = "";
  for (let i = 0; i < 60; i++) want += `chr1\t${i * 100}\t${i * 100 + 50}\tgene${i % 7}\n`;
  assert.equal(Buffer.from(Zstd.decompress(new Uint8Array(frame))).toString(), want);
  assert.throws(() => Zstd.decompress(new Uint8Array(frame.subarray(0, 100))), /Damaged|Zstandard/);
  assert.throws(() => Zstd.decompress(new Uint8Array([1, 2, 3, 4, 5])), /Not Zstandard/);
});

// ── Files from hand-made pages, to give the reader damaged ones ──

function varint(n, out) { n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); }
const zigzag = (n) => { n = BigInt(n); return n >= 0n ? n * 2n : -n * 2n - 1n; };
// Thrift compact: fields as [id, type, value]; types i32 5, i64 6, binary 8, list 9, struct 12
function struct(fields, out) {
  let last = 0;
  for (const [id, type, value] of fields) { out.push(((id - last) << 4) | type); last = id; write(type, value, out); }
  out.push(0);
}
function write(type, value, out) {
  if (type === 5 || type === 6) varint(zigzag(value), out);
  else if (type === 8) { const b = Buffer.from(value); varint(b.length, out); out.push(...b); }
  else if (type === 12) struct(value, out);
  else if (type === 9) { const [et, items] = value; out.push(items.length < 15 ? (items.length << 4) | et : 0xf0 | et); if (items.length >= 15) varint(items.length, out); for (const it of items) write(et, it, out); }
}
// A v1 data page: header and body; sizes and encoding can be given wrong
function page(n, body, { enc = 0, usize = body.length, csize = body.length } = {}) {
  const head = [];
  struct([[1, 5, 0], [2, 5, usize], [3, 5, csize], [5, 12, [[1, 5, n], [2, 5, enc], [3, 5, 3], [4, 5, 3]]]], head);
  return Buffer.concat([Buffer.from(head), Buffer.from(body)]);
}
const int32s = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeInt32LE(x, 4 * i)); return b; };
// One required INT32 column "x" in one row group of these pages
function handMade(pages, { codec = 0, values, name = "x" } = {}) {
  const chunk = Buffer.concat(pages), meta = [];
  struct([
    [1, 5, 1],
    [2, 9, [12, [[[4, 8, "schema"], [5, 5, 1]], [[1, 5, 1], [3, 5, 0], [4, 8, name]]]]],
    [3, 6, values],
    [4, 9, [12, [[
      [1, 9, [12, [[[2, 6, 4], [3, 12, [[1, 5, 1], [2, 9, [5, [0]]], [3, 9, [8, [name]]], [4, 5, codec], [5, 6, values], [6, 6, chunk.length], [7, 6, chunk.length], [9, 6, 4]]]]]]],
      [2, 6, chunk.length], [3, 6, values]
    ]]]]
  ], meta);
  const len = Buffer.alloc(4); len.writeUInt32LE(meta.length);
  return new Uint8Array(Buffer.concat([Buffer.from("PAR1"), chunk, Buffer.from(meta), len, Buffer.from("PAR1")]));
}
const readAll = async (bytes, opts) => Pq.read(await Pq.open(Pq.bytesSource(bytes)), opts || { limit: Infinity });

test("hand-made pages read, and only the pages for the rows wanted are decoded", async () => {
  const pages = [page(2, int32s(1, 2)), page(2, int32s(3, 4)), page(2, int32s(5, 6), { csize: -1 })];
  // The third page is damaged: reading 3 rows stops after the second
  const got = await readAll(handMade(pages, { values: 6 }), { limit: 3 });
  assert.deepEqual(got.rows, [[1], [2], [3]]);
  assert.equal(got.more, true);
  await assert.rejects(readAll(handMade(pages, { values: 6 })), /a page of -1 bytes/);
});

test("page sizes and counts are checked before anything is allocated", async () => {
  await assert.rejects(readAll(handMade([page(2, int32s(1, 2), { csize: 500 })], { values: 2 })), /a page of 500 bytes where 8 are left/);
  // Snappy, saying 2 GB once decompressed
  await assert.rejects(readAll(handMade([page(2, [8, 4, 1, 0, 0, 0], { usize: 2000000000 })], { codec: 1, values: 2 })), /says it holds 2000000000 bytes/);
  await assert.rejects(readAll(handMade([page(100000000, int32s(1, 2))], { values: 2 })), /says it holds 100000000 values/);
  // DELTA_BINARY_PACKED with no miniblocks (it used to loop for ever)
  const delta = []; varint(128, delta); varint(0, delta); varint(2, delta); varint(zigzag(1), delta);
  await assert.rejects(readAll(handMade([page(2, delta, { enc: 5 })], { values: 2 })), /DELTA_BINARY_PACKED block of 128 values in 0 miniblocks/);
});

test("LZ4 in Hadoop's framing: a block of two compressed chunks", async () => {
  // A block of 8 bytes as two LZ4 chunks of 4 literal bytes each
  const chunk = (v) => [0x40, ...int32s(v)], be = (n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const body = [...be(8), ...be(5), ...chunk(1), ...be(5), ...chunk(2)];
  const got = await readAll(handMade([page(2, body, { usize: 8 })], { codec: 5, values: 2 }));
  assert.deepEqual(got.rows, [[1], [2]]);
});

test("damaged footers: a list longer than the bytes left, and structs nested without end", async () => {
  const file = (meta) => { const len = Buffer.alloc(4); len.writeUInt32LE(meta.length); return new Uint8Array(Buffer.concat([Buffer.from("PAR1"), Buffer.from(meta), len, Buffer.from("PAR1")])); };
  const list = [0x29, 0xfc]; varint(1e12, list);
  await assert.rejects(Pq.open(Pq.bytesSource(file(list))), /metadata says 1000000000000 items/);
  await assert.rejects(Pq.open(Pq.bytesSource(file(new Array(5000).fill(0x1c)))), /nested too deep/);
});

test("columns named after Object's own keys, dates past 9999 and before 1, decimals of a huge scale", async () => {
  const pq = await Pq.open(Pq.bytesSource(new Uint8Array(parquet([
    { name: "constructor", type: "double", optional: true, values: [1, null] },
    { name: "__proto__", type: "double", optional: true, values: [null, null] }
  ]))));
  const s = Pq.summary(pq);
  assert.equal(s.nulls["constructor"], 1);
  assert.equal(s.nulls["__proto__"], 2);
  assert.equal(s.stats["Columns with empty cells"], "2 of 2");
  assert.deepEqual((await Pq.read(pq, {})).rows, [[1, ""], ["", ""]]);
  const date = { el: { type: 1, logical: { kind: "DATE" } } }, day = (y) => Date.UTC(y, 0, 1) / 86400000;
  assert.equal(Pq.shown(day(10000), date), "10000-01-01");
  assert.equal(Pq.shown(day(-1), date), "-0001-01-01");
  assert.equal(Pq.shown(day(2024), date), "2024-01-01");
  assert.throws(() => Pq.shown(5, { el: { type: 1, logical: { kind: "DECIMAL", scale: 1e9 } } }), (e) => e.unsupported && /scale/.test(e.message));
  assert.equal(Pq.shown(12345, { el: { type: 1, logical: { kind: "DECIMAL", scale: 2 } } }), 123.45);
});

test("Snappy that says more than the page, or copies past its own length", () => {
  assert.throws(() => Pq.snappy(new Uint8Array([12, 3 << 2, 97, 98, 99, 100]), 3), /it says 12 bytes/);
  // 2 bytes: "a", then a copy of 4 from 1 back
  assert.throws(() => Pq.snappy(new Uint8Array([2, 0, 97, 1, 1])), /Damaged Snappy/);
});

test("Snappy copies and the RLE / bit-packed hybrid", () => {
  // "abcd" then a copy of 8 bytes from 4 back
  const s = Pq.snappy(new Uint8Array([12, 3 << 2, 97, 98, 99, 100, (1 << 0) | ((8 - 4) << 2), 4]));
  assert.equal(Buffer.from(s).toString(), "abcdabcdabcd");
  // A run of five 3s, then eight bit-packed values of 3 bits (0..7)
  const bytes = new Uint8Array([10, 3, 3, 0b10001000, 0b11000110, 0b11111010]);
  assert.deepEqual(Array.from(Pq.hybrid(bytes, 0, bytes.length, 3, 13).values), [3, 3, 3, 3, 3, 0, 1, 2, 3, 4, 5, 6, 7]);
});
