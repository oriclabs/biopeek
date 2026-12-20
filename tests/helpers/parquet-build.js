// A small Parquet file for tests: one row group, one PLAIN data page per
// column, uncompressed or Snappy (written as literals only). columns:
// [{ name, type: "int64" | "double" | "string" | "date", optional, values }]
// where a missing value is null.

function varint(n, out) { n = BigInt(n); do { let b = Number(n & 0x7fn); n >>= 7n; if (n) b |= 0x80; out.push(b); } while (n); }
const zigzag = (n) => { n = BigInt(n); return n >= 0n ? n * 2n : -n * 2n - 1n; };

// Thrift compact: fields as [id, type, value]; types i32 5, i64 6, binary 8, list 9, struct 12
function struct(fields, out) {
  let last = 0;
  for (const [id, type, value] of fields) {
    if (value === undefined) continue;
    out.push(((id - last) << 4) | type);
    last = id;
    write(type, value, out);
  }
  out.push(0);
}
function write(type, value, out) {
  if (type === 5 || type === 6) varint(zigzag(value), out);
  else if (type === 8) { const b = Buffer.from(value); varint(b.length, out); out.push(...b); }
  else if (type === 12) struct(value, out);
  else if (type === 9) {
    const [et, items] = value;
    out.push(items.length < 15 ? (items.length << 4) | et : 0xf0 | et);
    if (items.length >= 15) varint(items.length, out);
    for (const it of items) write(et, it, out);
  }
}

function snappy(raw) {
  const out = [];
  varint(raw.length, out);
  for (let at = 0; at < raw.length; at += 60) {
    const n = Math.min(60, raw.length - at);
    out.push((n - 1) << 2, ...raw.subarray(at, at + n));
  }
  return Buffer.from(out);
}

const TYPES = { int64: 2, double: 5, string: 6, date: 1 };

function parquet(columns, { codec = "none" } = {}) {
  const rows = columns[0].values.length, parts = [Buffer.from("PAR1")], chunks = [];
  let offset = 4;
  for (const c of columns) {
    const body = [];
    if (c.optional) {
      // Definition levels: runs of one, as RLE
      const levels = [];
      for (const v of c.values) levels.push(2, v === null ? 0 : 1);
      const len = Buffer.alloc(4); len.writeUInt32LE(levels.length);
      body.push(...len, ...levels);
    }
    for (const v of c.values) {
      if (v === null) continue;
      if (c.type === "int64") { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); body.push(...b); }
      else if (c.type === "double") { const b = Buffer.alloc(8); b.writeDoubleLE(v); body.push(...b); }
      else if (c.type === "date") { const b = Buffer.alloc(4); b.writeInt32LE(v); body.push(...b); }
      else { const s = Buffer.from(v); const b = Buffer.alloc(4); b.writeUInt32LE(s.length); body.push(...b, ...s); }
    }
    const raw = Buffer.from(body), data = codec === "snappy" ? snappy(raw) : raw;
    const head = [];
    struct([[1, 5, 0], [2, 5, raw.length], [3, 5, data.length], [5, 12, [[1, 5, rows], [2, 5, 0], [3, 5, 3], [4, 5, 3]]]], head);
    const page = Buffer.concat([Buffer.from(head), data]);
    chunks.push({ c, offset, size: page.length, raw: head.length + raw.length });
    parts.push(page);
    offset += page.length;
  }
  const schema = [[[4, 8, "schema"], [5, 5, columns.length]]].concat(columns.map((c) => [
    [1, 5, TYPES[c.type]], [3, 5, c.optional ? 1 : 0], [4, 8, c.name], [6, 5, c.type === "string" ? 0 : c.type === "date" ? 6 : undefined]
  ]));
  const meta = [];
  struct([
    [1, 5, 1],
    [2, 9, [12, schema]],
    [3, 6, rows],
    [4, 9, [12, [[
      [1, 9, [12, chunks.map((k) => [[2, 6, k.offset], [3, 12, [
        [1, 5, TYPES[k.c.type]], [2, 9, [5, [0, 3]]], [3, 9, [8, [k.c.name]]], [4, 5, codec === "snappy" ? 1 : 0],
        [5, 6, rows], [6, 6, k.raw], [7, 6, k.size], [9, 6, k.offset],
        [12, 12, [[3, 6, k.c.values.filter((v) => v === null).length]]]
      ]]])]],
      [2, 6, chunks.reduce((a, k) => a + k.raw, 0)],
      [3, 6, rows]
    ]]]],
    [6, 8, "biopeek tests"]
  ], meta);
  const len = Buffer.alloc(4); len.writeUInt32LE(meta.length);
  parts.push(Buffer.from(meta), len, Buffer.from("PAR1"));
  return Buffer.concat(parts);
}

module.exports = { parquet };
