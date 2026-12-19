// A bgzipped file and its tabix index, made here for tests: BGZF blocks of
// at most 64,000 bytes, split anywhere (as bgzip does), and a .tbi with
// bins, chunks and the linear index as the tabix specification lays them
// out. The real files are checked against tabix by scripts/check-tabix.mjs.

const zlib = require("node:zlib");

function crc32(buf) {
  let crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    let c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function block(data) {
  const body = zlib.deflateRawSync(data, { level: 1 });
  const h = Buffer.from([31, 139, 8, 4, 0, 0, 0, 0, 0, 255, 6, 0, 66, 67, 2, 0, 0, 0]);
  h.writeUInt16LE(h.length + body.length + 8 - 1, 16);
  const t = Buffer.alloc(8);
  t.writeUInt32LE(crc32(data), 0);
  t.writeUInt32LE(data.length, 4);
  return Buffer.concat([h, body, t]);
}
const EOF = block(Buffer.alloc(0));

// BGZF of text, and the virtual offset of every byte position asked for
function bgzf(text, positions) {
  const raw = Buffer.isBuffer(text) ? text : Buffer.from(text, "utf8"), out = [], offsets = new Map();
  let compressed = 0, want = 0;
  positions = positions.slice().sort((a, b) => a - b);
  for (let at = 0; at < raw.length; at += 64000) {
    const end = Math.min(raw.length, at + 64000);
    while (want < positions.length && positions[want] < end) { offsets.set(positions[want], compressed * 65536 + (positions[want] - at)); want++; }
    const b = block(raw.subarray(at, end));
    out.push(b);
    compressed += b.length;
  }
  while (want < positions.length) { offsets.set(positions[want], compressed * 65536); want++; }
  out.push(EOF);
  return { bytes: Buffer.concat(out), offsets };
}

function reg2bin(beg, end) {
  end--;
  if (beg >> 14 === end >> 14) return ((1 << 15) - 1) / 7 + (beg >> 14);
  if (beg >> 17 === end >> 17) return ((1 << 12) - 1) / 7 + (beg >> 17);
  if (beg >> 20 === end >> 20) return ((1 << 9) - 1) / 7 + (beg >> 20);
  if (beg >> 23 === end >> 23) return ((1 << 6) - 1) / 7 + (beg >> 23);
  if (beg >> 26 === end >> 26) return ((1 << 3) - 1) / 7 + (beg >> 26);
  return 0;
}

// A VCF of `n` records per sequence (names), sorted, with its .tbi.
// Returns { gz, tbi, lines: [{ name, beg, end, text }] } (beg 0-based, end excluded).
function vcfWithIndex(names, n, step) {
  const head = "##fileformat=VCFv4.2\n##contig=<ID=" + names.join(">\n##contig=<ID=") + ">\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n";
  const lines = [], starts = [], parts = [head];
  let length = Buffer.byteLength(head); // the text is ASCII: a running count, not a measure each time
  for (const name of names) {
    for (let i = 0; i < n; i++) {
      const pos = 1 + i * step + (i % 7), ref = i % 5 === 0 ? "ACGT" : "A";
      const line = `${name}\t${pos}\t.\t${ref}\tG\t${30 + (i % 50)}\tPASS\tDP=${i % 90};NOTE=record_${name}_${i}_padding_to_make_the_file_larger`;
      starts.push(length);
      lines.push({ name, beg: pos - 1, end: pos - 1 + ref.length, text: line });
      parts.push(line, "\n");
      length += line.length + 1;
    }
  }
  const text = parts.join(""), endAt = length;
  const { bytes, offsets } = bgzf(text, starts.concat([endAt]));
  // the index
  const refs = names.map(() => ({ bins: new Map(), linear: [] }));
  lines.forEach((l, k) => {
    const r = refs[names.indexOf(l.name)], start = offsets.get(starts[k]), stop = offsets.get(k + 1 < starts.length ? starts[k + 1] : endAt);
    const bin = reg2bin(l.beg, l.end), chunks = r.bins.get(bin) || [];
    const last = chunks[chunks.length - 1];
    if (last && last[1] === start) last[1] = stop; else chunks.push([start, stop]);
    r.bins.set(bin, chunks);
    for (let w = l.beg >> 14; w <= (l.end - 1) >> 14; w++) if (r.linear[w] === undefined) r.linear[w] = start;
  });
  const bin = [];
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); bin.push(b); };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); bin.push(b); };
  const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); bin.push(b); };
  bin.push(Buffer.from("TBI\x01", "latin1"));
  const nm = Buffer.from(names.join("\0") + "\0", "latin1");
  i32(names.length); i32(2); i32(1); i32(2); i32(0); i32("#".charCodeAt(0)); i32(0); i32(nm.length); bin.push(nm);
  for (const r of refs) {
    i32(r.bins.size);
    for (const [bin, chunks] of r.bins) { u32(bin); i32(chunks.length); chunks.forEach((c) => { u64(c[0]); u64(c[1]); }); }
    for (let w = r.linear.length - 1, next = 0; w >= 0; w--) { if (r.linear[w] === undefined) r.linear[w] = next; else next = r.linear[w]; }
    i32(r.linear.length);
    r.linear.forEach((v) => u64(v));
  }
  return { gz: bytes, tbi: bgzf(Buffer.concat(bin), []).bytes, lines, text };
}

module.exports = { vcfWithIndex, bgzf, reg2bin };
