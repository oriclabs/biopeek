// Zstandard (src/zstd.js) on damaged frames made by hand: each must end in
// a clear error, never a loop or a huge allocation. Whole files are checked
// against the zstd library in scripts/check-zstd.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Zstd = require("../../src/zstd.js");

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
// A block header: last flag, type (0 raw, 1 RLE, 2 compressed), size
const block = (last, type, size) => { const h = last | (type << 1) | (size << 3); return [h & 255, (h >> 8) & 255, (h >> 16) & 255]; };
// A frame header of one segment with a one-byte content size
const single = (size) => [...MAGIC, 0x20, size];
// A frame header without a content size (and a window byte)
const unsized = () => [...MAGIC, 0x00, 0x00];
const z = (bytes) => new Uint8Array(bytes);

test("a frame cut short after its header ends in an error, not a loop", () => {
  assert.throws(() => Zstd.decompress(z(unsized())), /cut short/);
  assert.throws(() => Zstd.decompress(z([...single(4), ...block(0, 0, 4), 65, 66, 67, 68])), /cut short/);
  // A raw block that says more bytes than there are
  assert.throws(() => Zstd.decompress(z([...single(100), ...block(1, 0, 100), 1, 2, 3])), /cut short/);
});

test("sizes are checked before decompressing: the frame's, each block's and the caller's limit", () => {
  // The frame says 200 bytes where the caller expects 10
  assert.throws(() => Zstd.decompress(z([...single(200), ...block(1, 1, 200), 65]), 10), /200 bytes where 10/);
  // A block over 128 KB
  assert.throws(() => Zstd.decompress(z([...unsized(), ...block(1, 1, 131073), 65])), /over 128 KB/);
  // A raw block longer than the frame says
  assert.throws(() => Zstd.decompress(z([...single(4), ...block(1, 0, 10), ...new Array(10).fill(65)])), /longer than said/);
  // RLE blocks of 128 KB each, four bytes apiece, stop at the limit
  const bomb = [...unsized()];
  for (let i = 0; i < 9; i++) bomb.push(...block(i === 8 ? 1 : 0, 1, 131072), 65);
  assert.throws(() => Zstd.decompress(z(bomb), undefined, 1048576), /More than 1 MB/);
  assert.equal(Zstd.decompress(z(bomb)).length, 9 * 131072);
});

test("Huffman weights over 11 (RFC 8878) and sequence codes past their table are damage", () => {
  // Compressed literals (one stream, 4 bytes) with direct weights 12 and 1
  const lit = [0x42, 0xc0, 0x00, 0x81, 0xc1, 0x00];
  assert.throws(() => Zstd.decompress(z([...single(4), ...block(1, 2, lit.length + 1), ...lit, 0])), /weight over 11/);
  // No literals, one sequence, literal lengths as RLE of code 200 (there are 36)
  const seq = [0x00, 0x01, 0x40, 200, 0x80];
  assert.throws(() => Zstd.decompress(z([...single(10), ...block(1, 2, seq.length), ...seq])), /sequence code/);
});

test("a repeated offset of 0 is damage, not offset 1", () => {
  // "AAAA" raw, then one sequence with no literals and offset code 1 + bit 1:
  // the third repeat offset, the first one less one: 1 - 1 = 0
  const seq = [0x00, 0x01, 0x54, 0x00, 0x01, 0x00, 0x03];
  const frame = [...single(7), ...block(0, 0, 4), 65, 65, 65, 65, ...block(1, 2, seq.length), ...seq];
  assert.throws(() => Zstd.decompress(z(frame)), /offset 0/);
});
