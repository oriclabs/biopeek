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

test("Snappy copies and the RLE / bit-packed hybrid", () => {
  // "abcd" then a copy of 8 bytes from 4 back
  const s = Pq.snappy(new Uint8Array([12, 3 << 2, 97, 98, 99, 100, (1 << 0) | ((8 - 4) << 2), 4]));
  assert.equal(Buffer.from(s).toString(), "abcdabcdabcd");
  // A run of five 3s, then eight bit-packed values of 3 bits (0..7)
  const bytes = new Uint8Array([10, 3, 3, 0b10001000, 0b11000110, 0b11111010]);
  assert.deepEqual(Array.from(Pq.hybrid(bytes, 0, bytes.length, 3, 13).values), [3, 3, 3, 3, 3, 0, 1, 2, 3, 4, 5, 6, 7]);
});
