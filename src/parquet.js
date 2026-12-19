// Apache Parquet, read in the page without a library. The footer (Thrift
// compact protocol) gives the schema, the row groups and each column
// chunk's place; only the row groups needed for the rows shown are read.
// Pages: v1 and v2 data pages and dictionary pages. Encodings: PLAIN,
// dictionary (PLAIN_DICTIONARY, RLE_DICTIONARY), RLE booleans,
// DELTA_BINARY_PACKED, DELTA_LENGTH_BYTE_ARRAY, DELTA_BYTE_ARRAY and
// BYTE_STREAM_SPLIT. Compression: none, Snappy, gzip, ZSTD (zstd.js) and
// LZ4 (raw, and Hadoop's framing); a column compressed otherwise (Brotli,
// LZO) is named and left empty. Flat columns, struct fields (as "a.b") and lists
// of one level; types and logical types as pyarrow shows them.
// scripts/check-parquet.mjs compares every value with pyarrow.
(function(root) {
  "use strict";

  var TYPE = ["BOOLEAN", "INT32", "INT64", "INT96", "FLOAT", "DOUBLE", "BYTE_ARRAY", "FIXED_LEN_BYTE_ARRAY"];
  var CODEC = ["none", "Snappy", "gzip", "LZO", "Brotli", "LZ4 (Hadoop)", "ZSTD", "LZ4"];
  var ENCODING = { 0: "PLAIN", 2: "PLAIN_DICTIONARY", 3: "RLE", 4: "BIT_PACKED", 5: "DELTA_BINARY_PACKED", 6: "DELTA_LENGTH_BYTE_ARRAY", 7: "DELTA_BYTE_ARRAY", 8: "RLE_DICTIONARY", 9: "BYTE_STREAM_SPLIT" };
  // Encodings as the stats name them (RLE is in every file, for levels)
  var SHORT = { 0: "plain", 2: "dictionary", 8: "dictionary", 5: "delta", 6: "delta lengths", 7: "delta strings", 9: "byte stream split" };
  var utf8 = new TextDecoder("utf-8"), utf8Strict = new TextDecoder("utf-8", { fatal: true });

  function isParquet(u8) { return u8[0] === 0x50 && u8[1] === 0x41 && u8[2] === 0x52 && u8[3] === 0x31; }

  // ── Thrift compact protocol ─────────────────────────────────────

  function Reader(u8, pos) { this.u8 = u8; this.pos = pos || 0; }
  Reader.prototype.varint = function() {
    var n = 0, mul = 1, b;
    do { b = this.u8[this.pos++]; n += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
    return n;
  };
  Reader.prototype.zigzag = function() { var n = this.varint(); return n % 2 ? -(n + 1) / 2 : n / 2; };
  Reader.prototype.value = function(type) {
    var u8 = this.u8;
    switch (type) {
      case 1: return true;
      case 2: return false;
      case 3: { var b = u8[this.pos++]; return b > 127 ? b - 256 : b; }
      case 4: case 5: case 6: return this.zigzag();
      case 7: { var d = new DataView(u8.buffer, u8.byteOffset + this.pos, 8).getFloat64(0, true); this.pos += 8; return d; }
      case 8: { var len = this.varint(), s = u8.subarray(this.pos, this.pos + len); this.pos += len; return s; }
      case 9: case 10: {
        var h = u8[this.pos++], size = h >> 4, et = h & 0x0f, out = [];
        if (size === 15) size = this.varint();
        for (var i = 0; i < size; i++) out.push(et === 1 || et === 2 ? u8[this.pos++] === 1 : this.value(et));
        return out;
      }
      case 11: {
        var n = this.varint(), m = {};
        if (!n) return m;
        var kv = u8[this.pos++];
        for (var j = 0; j < n; j++) { var k = this.value(kv >> 4); m[k] = this.value(kv & 0x0f); }
        return m;
      }
      case 12: return this.struct();
    }
    throw new Error("A damaged Parquet footer (Thrift type " + type + ")");
  };
  Reader.prototype.struct = function() {
    var out = {}, last = 0;
    for (;;) {
      var b = this.u8[this.pos++];
      if (b === 0) return out;
      var type = b & 0x0f, delta = b >> 4, id = delta ? last + delta : this.zigzag();
      last = id;
      out[id] = this.value(type);
    }
  };
  function str(v) { return v === undefined ? undefined : utf8.decode(v); }

  // ── The footer ──────────────────────────────────────────────────

  function unit(u) { return !u ? null : u[1] ? "ms" : u[2] ? "us" : u[3] ? "ns" : null; }
  function logical(x) {
    if (!x) return null;
    if (x[1]) return { kind: "STRING" };
    if (x[2]) return { kind: "MAP" };
    if (x[3]) return { kind: "LIST" };
    if (x[4]) return { kind: "ENUM" };
    if (x[5]) return { kind: "DECIMAL", scale: x[5][1] || 0, precision: x[5][2] };
    if (x[6]) return { kind: "DATE" };
    if (x[7]) return { kind: "TIME", unit: unit(x[7][2]) };
    if (x[8]) return { kind: "TIMESTAMP", unit: unit(x[8][2]), utc: !!x[8][1] };
    if (x[10]) return { kind: "INTEGER", bits: x[10][1], signed: x[10][2] !== false };
    if (x[12]) return { kind: "JSON" };
    if (x[13]) return { kind: "BSON" };
    if (x[14]) return { kind: "UUID" };
    if (x[15]) return { kind: "FLOAT16" };
    return null;
  }
  function schemaOf(x) {
    var el = { type: x[1], typeLength: x[2], repetition: x[3], name: str(x[4]), children: x[5], converted: x[6], scale: x[7], precision: x[8], logical: logical(x[10]) };
    // Converted types the writer gave without a logical type
    if (!el.logical && el.converted !== undefined) {
      var c = el.converted;
      el.logical = c === 0 ? { kind: "STRING" } : c === 4 ? { kind: "ENUM" } : c === 19 ? { kind: "JSON" } : c === 5 ? { kind: "DECIMAL", scale: el.scale || 0, precision: el.precision }
        : c === 6 ? { kind: "DATE" } : c === 7 ? { kind: "TIME", unit: "ms" } : c === 8 ? { kind: "TIME", unit: "us" } : c === 9 ? { kind: "TIMESTAMP", unit: "ms" } : c === 10 ? { kind: "TIMESTAMP", unit: "us" }
        : c >= 11 && c <= 14 ? { kind: "INTEGER", bits: [8, 16, 32, 64][c - 11], signed: false } : c >= 15 && c <= 18 ? { kind: "INTEGER", bits: [8, 16, 32, 64][c - 15], signed: true }
        : c === 3 ? { kind: "LIST" } : c === 1 || c === 2 ? { kind: "MAP" } : null;
    }
    return el;
  }
  function statsOf(x) { return x ? { max: x[5] || x[1], min: x[6] || x[2], nulls: x[3], distinct: x[4] } : null; }
  function chunkOf(x) {
    var m = x[3] || {};
    return { path: (m[3] || []).map(str), type: m[1], codec: m[4], encodings: m[2] || [], numValues: m[5], uncompressed: m[6], compressed: m[7],
      dataOffset: m[9], dictOffset: m[11], stats: statsOf(m[12]) };
  }

  // Leaves of the schema, each with its levels and the name it is shown by
  function leavesOf(schema) {
    var leaves = [], i = 1;
    // listDef: the definition level at which a list is there (empty or not)
    function walk(parentPath, def, rep, listOf, listDef) {
      var el = schema[i++], path = parentPath.concat(el.name);
      var d = def + (el.repetition === 1 || el.repetition === 2 ? 1 : 0), r = rep + (el.repetition === 2 ? 1 : 0);
      // A repeated field outside a LIST group is a list of its own
      if (el.repetition === 2 && !(listOf && listDef !== null)) { listOf = path; listDef = def; }
      if (el.children) {
        var isList = el.logical && el.logical.kind === "LIST";
        var unsupported = el.logical && el.logical.kind === "MAP";
        var start = leaves.length;
        for (var k = 0; k < el.children; k++) walk(path, d, r, isList ? path : listOf, isList ? d : listDef);
        if (unsupported) for (var j = start; j < leaves.length; j++) leaves[j].unsupported = "a map";
        return;
      }
      leaves.push({ el: el, path: path, maxDef: d, maxRep: r, listDef: listDef === null ? 0 : listDef, name: (listOf && r ? listOf : path).join("."), listed: r > 0 });
    }
    while (i < schema.length) walk([], 0, 0, null, null);
    var named = {};
    leaves.forEach(function(l) { named[l.name] = (named[l.name] || 0) + 1; });
    leaves.forEach(function(l) {
      if (l.maxRep > 1) l.unsupported = "a list of lists";
      else if (named[l.name] > 1 && l.maxRep) l.unsupported = "a list of records";
    });
    return leaves;
  }

  function open(source) {
    var size = source.size;
    if (size < 12) return Promise.reject(new Error("Too short for a Parquet file"));
    return source.read(size - 8, 8).then(function(tail) {
      if (!isParquet(tail.subarray(4))) throw new Error("No PAR1 at the end of the file: not a Parquet file, or cut short");
      var len = new DataView(tail.buffer, tail.byteOffset, 8).getUint32(0, true);
      if (len + 12 > size) throw new Error("The footer is longer than the file");
      return source.read(size - 8 - len, len);
    }).then(function(foot) {
      var m = new Reader(foot, 0).struct();
      var schema = (m[2] || []).map(schemaOf);
      var groups = (m[4] || []).map(function(g) { return { columns: (g[1] || []).map(chunkOf), bytes: g[2], rows: g[3] }; });
      var kv = {};
      (m[5] || []).forEach(function(p) { kv[str(p[1])] = str(p[2]); });
      var leaves = leavesOf(schema);
      return { source: source, size: size, version: m[1], schema: schema, rows: m[3], groups: groups, createdBy: str(m[6]), kv: kv, leaves: leaves };
    });
  }

  // ── Decompression ───────────────────────────────────────────────

  function snappy(src) {
    var pos = 0, len = 0, shift = 1, b;
    do { b = src[pos++]; len += (b & 0x7f) * shift; shift *= 128; } while (b & 0x80);
    var out = new Uint8Array(len), o = 0;
    while (pos < src.length) {
      var tag = src[pos++], kind = tag & 3, n, off;
      if (kind === 0) {
        n = tag >> 2;
        if (n >= 60) { var bytes = n - 59; n = 0; for (var k = 0; k < bytes; k++) n |= src[pos++] << (8 * k); n >>>= 0; }
        n += 1;
        out.set(src.subarray(pos, pos + n), o); pos += n; o += n;
        continue;
      }
      if (kind === 1) { n = ((tag >> 2) & 7) + 4; off = ((tag >> 5) << 8) | src[pos++]; }
      else if (kind === 2) { n = (tag >> 2) + 1; off = src[pos] | (src[pos + 1] << 8); pos += 2; }
      else { n = (tag >> 2) + 1; off = (src[pos] | (src[pos + 1] << 8) | (src[pos + 2] << 16) | (src[pos + 3] << 24)) >>> 0; pos += 4; }
      if (!off || off > o) throw new Error("Damaged Snappy data");
      for (var j = 0; j < n; j++, o++) out[o] = out[o - off];
    }
    return out;
  }
  function lz4Block(src, out) {
    var pos = 0, o = 0;
    while (pos < src.length) {
      var token = src[pos++], lit = token >> 4, b;
      if (lit === 15) do { b = src[pos++]; lit += b; } while (b === 255);
      out.set(src.subarray(pos, pos + lit), o); pos += lit; o += lit;
      if (pos >= src.length) break;
      var off = src[pos] | (src[pos + 1] << 8), n = token & 15;
      pos += 2;
      if (n === 15) do { b = src[pos++]; n += b; } while (b === 255);
      n += 4;
      if (!off || off > o) throw new Error("Damaged LZ4 data");
      for (var j = 0; j < n; j++, o++) out[o] = out[o - off];
    }
    return o;
  }
  // Hadoop's LZ4 frames blocks with big-endian sizes; some writers used the
  // raw block format under the same codec number
  function lz4Hadoop(src, size) {
    var out = new Uint8Array(size), o = 0, pos = 0;
    try {
      while (pos + 8 <= src.length) {
        var full = (src[pos] << 24 | src[pos + 1] << 16 | src[pos + 2] << 8 | src[pos + 3]) >>> 0, part = (src[pos + 4] << 24 | src[pos + 5] << 16 | src[pos + 6] << 8 | src[pos + 7]) >>> 0;
        pos += 8;
        if (o + full > size || pos + part > src.length) throw new Error("not framed");
        var made = lz4Block(src.subarray(pos, pos + part), out.subarray(o, o + full));
        if (made !== full) throw new Error("not framed");
        pos += part; o += full;
      }
      if (o === size) return out;
    } catch (e) { /* not framed: raw */ }
    out = new Uint8Array(size);
    lz4Block(src, out);
    return out;
  }
  function inflate(src, codec, size) {
    if (codec === 0) return Promise.resolve(src);
    if (codec === 1) return Promise.resolve(snappy(src));
    if (codec === 7) { var out = new Uint8Array(size); lz4Block(src, out); return Promise.resolve(out); }
    if (codec === 5) return Promise.resolve(lz4Hadoop(src, size));
    if (codec === 6) {
      var Z = root.BioPeekZstd || (typeof require === "function" ? require("./zstd.js") : null);
      if (Z) return Promise.resolve(Z.decompress(src, size));
    }
    if (codec === 4) {
      // Brotli: where the browser decompresses it
      try { var br = new Blob([src]).stream().pipeThrough(new DecompressionStream("brotli")); return new Response(br).arrayBuffer().then(function(b) { return new Uint8Array(b); }); }
      catch (e) { /* not in this browser */ }
    }
    if (codec === 2) {
      var stream = new Blob([src]).stream().pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).arrayBuffer().then(function(b) { return new Uint8Array(b); });
    }
    return Promise.reject(new Unsupported(CODEC[codec] || "codec " + codec));
  }
  function Unsupported(what) { this.message = what; this.unsupported = true; }

  // ── Encodings ───────────────────────────────────────────────────

  // The RLE / bit-packed hybrid, `count` values of `bw` bits from u8[pos, end)
  function hybrid(u8, pos, end, bw, count, out) {
    out = out || new Int32Array(count);
    var n = 0, bytes = (bw + 7) >> 3, mask = bw >= 32 ? 0xffffffff : (1 << bw) - 1;
    while (n < count && pos < end) {
      var h = 0, mul = 1, b;
      do { b = u8[pos++]; h += (b & 0x7f) * mul; mul *= 128; } while (b & 0x80);
      if (h % 2) {
        var groups = (h - 1) / 2, values = groups * 8, bit = 0, start = pos;
        for (var i = 0; i < values && n < count; i++) {
          var v = 0, got = 0;
          while (got < bw) {
            var at = start + ((bit + got) >> 3), sh = (bit + got) & 7, take = Math.min(8 - sh, bw - got);
            v |= ((u8[at] >> sh) & ((1 << take) - 1)) << got;
            got += take;
          }
          out[n++] = v & mask;
          bit += bw;
        }
        pos = start + groups * bw;
      } else {
        var run = h / 2, val = 0;
        for (var k = 0; k < bytes; k++) val |= u8[pos++] << (8 * k);
        for (var j = 0; j < run && n < count; j++) out[n++] = val;
      }
    }
    return { values: out, pos: pos };
  }

  // DELTA_BINARY_PACKED: BigInts, as INT64 deltas can pass 2^53
  function deltaBinary(u8, pos) {
    var r = new Reader(u8, pos);
    var blockSize = r.varint(), mini = r.varint(), total = r.varint();
    var zz = function() { var n = 0n, sh = 0n, b; do { b = u8[r.pos++]; n |= BigInt(b & 0x7f) << sh; sh += 7n; } while (b & 0x80); return (n >> 1n) ^ -(n & 1n); };
    var first = zz(), out = new Array(total), n = 0, last = first, perMini = blockSize / mini;
    if (total) out[n++] = first;
    while (n < total) {
      var minDelta = zz(), widths = u8.subarray(r.pos, r.pos + mini);
      r.pos += mini;
      for (var m = 0; m < mini && n < total; m++) {
        var bw = widths[m], start = r.pos, bit = 0;
        for (var i = 0; i < perMini && n < total; i++) {
          var v = 0n;
          for (var got = 0; got < bw; ) {
            var at = start + ((bit + got) >> 3), sh = (bit + got) & 7, take = Math.min(8 - sh, bw - got);
            v |= BigInt((u8[at] >> sh) & ((1 << take) - 1)) << BigInt(got);
            got += take;
          }
          bit += bw;
          last = last + minDelta + v;
          out[n++] = last;
        }
        r.pos = start + perMini * bw / 8;
      }
    }
    return { values: out, pos: r.pos };
  }
  function deltaLengths(u8, pos, count) {
    var lens = deltaBinary(u8, pos), at = lens.pos, out = new Array(count);
    for (var i = 0; i < count; i++) { var l = Number(lens.values[i]); out[i] = u8.subarray(at, at + l); at += l; }
    return { values: out, pos: at };
  }
  function deltaStrings(u8, pos, count) {
    var pre = deltaBinary(u8, pos), suf = deltaLengths(u8, pre.pos, count), out = new Array(count), prev = new Uint8Array(0);
    for (var i = 0; i < count; i++) {
      var p = Number(pre.values[i]), s = suf.values[i], v = new Uint8Array(p + s.length);
      v.set(prev.subarray(0, p)); v.set(s, p);
      out[i] = prev = v;
    }
    return { values: out, pos: suf.pos };
  }

  function plain(u8, pos, count, leaf) {
    var t = leaf.el.type, dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), out = new Array(count), i;
    switch (t) {
      case 0: for (i = 0; i < count; i++) out[i] = (u8[pos + (i >> 3)] >> (i & 7)) & 1 ? true : false; pos += (count + 7) >> 3; break;
      case 1: for (i = 0; i < count; i++, pos += 4) out[i] = dv.getInt32(pos, true); break;
      case 2: for (i = 0; i < count; i++, pos += 8) out[i] = dv.getBigInt64(pos, true); break;
      case 3: for (i = 0; i < count; i++, pos += 12) out[i] = u8.subarray(pos, pos + 12); break;
      case 4: for (i = 0; i < count; i++, pos += 4) out[i] = dv.getFloat32(pos, true); break;
      case 5: for (i = 0; i < count; i++, pos += 8) out[i] = dv.getFloat64(pos, true); break;
      case 6: for (i = 0; i < count; i++) { var l = dv.getUint32(pos, true); out[i] = u8.subarray(pos + 4, pos + 4 + l); pos += 4 + l; } break;
      case 7: { var w = leaf.el.typeLength; for (i = 0; i < count; i++, pos += w) out[i] = u8.subarray(pos, pos + w); break; }
    }
    return { values: out, pos: pos };
  }
  function byteStreamSplit(u8, pos, end, count, leaf) {
    var t = leaf.el.type, w = t === 4 || t === 1 ? 4 : t === 5 || t === 2 ? 8 : leaf.el.typeLength, joined = new Uint8Array(count * w);
    for (var i = 0; i < count; i++) for (var b = 0; b < w; b++) joined[i * w + b] = u8[pos + b * count + i];
    return plain(joined, 0, count, leaf);
  }

  function decodeValues(enc, u8, pos, end, count, leaf, dict) {
    if (enc === 0) return plain(u8, pos, count, leaf).values;
    if (enc === 2 || enc === 8) {
      if (!dict) throw new Error("A dictionary-encoded page without its dictionary");
      var bw = u8[pos], idx = hybrid(u8, pos + 1, end, bw, count).values, out = new Array(count);
      for (var i = 0; i < count; i++) out[i] = dict[idx[i]];
      return out;
    }
    if (enc === 3) {
      // RLE booleans: a 4-byte length, then the hybrid at width 1
      var bits = hybrid(u8, pos + 4, end, 1, count).values, b = new Array(count);
      for (var k = 0; k < count; k++) b[k] = bits[k] === 1;
      return b;
    }
    if (enc === 5) { var d = deltaBinary(u8, pos).values; return leaf.el.type === 1 ? d.map(function(x) { return Number(BigInt.asIntN(32, x)); }) : d.map(function(x) { return BigInt.asIntN(64, x); }); }
    if (enc === 6) return deltaLengths(u8, pos, count).values;
    if (enc === 7) return deltaStrings(u8, pos, count).values;
    if (enc === 9) return byteStreamSplit(u8, pos, end, count, leaf).values;
    throw new Unsupported("the " + (ENCODING[enc] || "encoding " + enc) + " encoding");
  }

  // ── Values as pyarrow shows them ────────────────────────────────

  function pad(n, w) { n = String(n); while (n.length < w) n = "0" + n; return n; }
  function stamp(ms, frac, digits) {
    var d = new Date(ms);
    if (isNaN(d.getTime())) return String(ms);
    var y = d.getUTCFullYear(), s = (y < 0 ? "-" + pad(-y, 4) : pad(y, 4)) + "-" + pad(d.getUTCMonth() + 1, 2) + "-" + pad(d.getUTCDate(), 2) + " " + pad(d.getUTCHours(), 2) + ":" + pad(d.getUTCMinutes(), 2) + ":" + pad(d.getUTCSeconds(), 2);
    return frac ? s + "." + pad(frac, digits) : s;
  }
  // A whole number of `unit`s since 1970 (a BigInt) as a date and time
  function fromEpoch(v, u) {
    var per = u === "ms" ? 1000n : u === "us" ? 1000000n : 1000000000n, digits = u === "ms" ? 3 : u === "us" ? 6 : 9;
    var secs = v / per, frac = v % per;
    if (frac < 0n) { frac += per; secs -= 1n; }
    return stamp(Number(secs) * 1000, Number(frac), digits);
  }
  function timeOf(v, u) {
    var per = u === "ms" ? 1000n : u === "us" ? 1000000n : 1000000000n, digits = u === "ms" ? 3 : u === "us" ? 6 : 9;
    v = BigInt(v);
    var secs = Number(v / per), frac = Number(v % per);
    var s = pad(Math.floor(secs / 3600), 2) + ":" + pad(Math.floor(secs / 60) % 60, 2) + ":" + pad(secs % 60, 2);
    return frac ? s + "." + pad(frac, digits) : s;
  }
  function bigOfBytes(b) {
    var v = 0n;
    for (var i = 0; i < b.length; i++) v = (v << 8n) | BigInt(b[i]);
    if (b.length && b[0] & 0x80) v -= 1n << BigInt(8 * b.length);
    return v;
  }
  function decimal(v, scale) {
    v = BigInt(v);
    if (!scale) return Number(v);
    var neg = v < 0n, a = neg ? -v : v, p = 10n ** BigInt(scale), whole = a / p, frac = a % p;
    return Number((neg ? "-" : "") + whole + "." + pad(frac, scale));
  }
  function half(b) {
    var h = b[0] | (b[1] << 8), s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff;
    return e === 0 ? s * Math.pow(2, -14) * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * Math.pow(2, e - 15) * (1 + f / 1024);
  }
  function hex(b) { var s = ""; for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? "0" : "") + b[i].toString(16); return s; }

  function shown(v, leaf) {
    if (v === null || v === undefined) return "";
    var el = leaf.el, lg = el.logical, k = lg && lg.kind;
    switch (el.type) {
      case 0: return v ? "true" : "false";
      case 1:
        if (k === "DATE") return stamp(v * 86400000, 0, 0).slice(0, 10);
        if (k === "DECIMAL") return decimal(v, lg.scale);
        if (k === "TIME") return timeOf(v, lg.unit || "ms");
        if (k === "INTEGER" && !lg.signed) return v >>> 0;
        return v;
      case 2:
        if (k === "TIMESTAMP") return fromEpoch(v, lg.unit);
        if (k === "DECIMAL") return decimal(v, lg.scale);
        if (k === "TIME") return timeOf(v, lg.unit);
        if (k === "INTEGER" && !lg.signed) v = BigInt.asUintN(64, v);
        return v >= -9007199254740991n && v <= 9007199254740991n ? Number(v) : v.toString();
      case 3: {
        // INT96: nanoseconds of the day, then the Julian day
        var dv = new DataView(v.buffer, v.byteOffset, 12), ns = dv.getBigUint64(0, true), day = dv.getInt32(8, true);
        return fromEpoch(BigInt(day - 2440588) * 86400000000000n + ns, "ns");
      }
      case 4: case 5: return v;
      case 6: case 7:
        if (k === "DECIMAL") return decimal(bigOfBytes(v), lg.scale);
        if (k === "UUID") { var h = hex(v); return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20); }
        if (k === "FLOAT16") return half(v);
        if (k === "STRING" || k === "ENUM" || k === "JSON") return utf8.decode(v);
        // Bytes: as text when they are UTF-8, else hexadecimal
        try { return utf8Strict.decode(v); } catch (e) { return "0x" + hex(v); }
    }
    return String(v);
  }

  // ── Reading a column chunk ──────────────────────────────────────

  function readChunk(pq, chunk, leaf, rows) {
    var start = chunk.dictOffset > 0 && chunk.dictOffset < chunk.dataOffset ? chunk.dictOffset : chunk.dataOffset;
    return pq.source.read(start, chunk.compressed).then(function(u8) {
      var pos = 0, dict = null, defs = [], reps = [], values = [], seen = 0;
      var step = function() {
        if (seen >= chunk.numValues || pos >= u8.length) return Promise.resolve();
        var r = new Reader(u8, pos), h = r.struct(), body = u8.subarray(r.pos, r.pos + h[3]);
        pos = r.pos + h[3];
        var type = h[1];
        if (type === 2) {
          var dh = h[7] || {};
          return inflate(body, chunk.codec, h[2]).then(function(page) { dict = plain(page, 0, dh[1], leaf).values; return step(); });
        }
        if (type === 0) {
          var ph = h[5] || {}, n = ph[1];
          return inflate(body, chunk.codec, h[2]).then(function(page) {
            var p = 0, rl = null, dl = null;
            if (leaf.maxRep) { var len = page[p] | page[p + 1] << 8 | page[p + 2] << 16 | page[p + 3] << 24; rl = hybrid(page, p + 4, p + 4 + len, bits(leaf.maxRep), n).values; p += 4 + len; }
            if (leaf.maxDef) {
              if (ph[3] === 4) { var bw = bits(leaf.maxDef); dl = bitPacked(page, p, bw, n); p += Math.ceil(n * bw / 8); }
              else { var len2 = page[p] | page[p + 1] << 8 | page[p + 2] << 16 | page[p + 3] << 24; dl = hybrid(page, p + 4, p + 4 + len2, bits(leaf.maxDef), n).values; p += 4 + len2; }
            }
            take(page, p, n, ph[2], rl, dl);
            return step();
          });
        }
        if (type === 3) {
          var v2 = h[8] || {}, n2 = v2[1], rlen = v2[6] || 0, dlen = v2[5] || 0;
          var rl2 = leaf.maxRep ? hybrid(body, 0, rlen, bits(leaf.maxRep), n2).values : null;
          var dl2 = leaf.maxDef ? hybrid(body, rlen, rlen + dlen, bits(leaf.maxDef), n2).values : null;
          var rest = body.subarray(rlen + dlen), compressed = v2[7] !== false;
          return (compressed ? inflate(rest, chunk.codec, h[2] - rlen - dlen) : Promise.resolve(rest)).then(function(page) {
            take(page, 0, n2, v2[4], rl2, dl2);
            return step();
          });
        }
        return step(); // index pages
      };
      function take(page, p, n, enc, rl, dl) {
        var present = n;
        if (dl) { present = 0; for (var i = 0; i < n; i++) if (dl[i] === leaf.maxDef) present++; }
        var vals = present ? decodeValues(enc, page, p, page.length, present, leaf, dict) : [];
        for (var j = 0; j < n; j++) { defs.push(dl ? dl[j] : leaf.maxDef); reps.push(rl ? rl[j] : 0); }
        for (var k = 0; k < vals.length; k++) values.push(vals[k]);
        seen += n;
      }
      return step().then(function() { return assemble(defs, reps, values, leaf, rows); });
    });
  }
  function bits(max) { var b = 0; while ((1 << b) <= max) b++; return b; }
  function bitPacked(u8, pos, bw, n) {
    // The old BIT_PACKED levels: most significant bit first
    var out = new Int32Array(n), bit = 0;
    for (var i = 0; i < n; i++) { var v = 0; for (var b = 0; b < bw; b++, bit++) v = (v << 1) | ((u8[pos + (bit >> 3)] >> (7 - (bit & 7))) & 1); out[i] = v; }
    return out;
  }
  // Rows from levels: a value, an empty cell, or a list as [a, b]
  function assemble(defs, reps, values, leaf, rows) {
    var out = [], vi = 0;
    if (!leaf.maxRep) {
      for (var i = 0; i < defs.length; i++) out.push(defs[i] === leaf.maxDef ? shown(values[vi++], leaf) : "");
      return out;
    }
    var cur = null, started = false;
    for (var j = 0; j < defs.length; j++) {
      if (reps[j] === 0) { if (started) out.push(cur); started = true; cur = defs[j] < leaf.listDef ? null : []; }
      if (defs[j] === leaf.maxDef) { var v = shown(values[vi++], leaf); if (cur) cur.push(v); }
      else if (cur && defs[j] === leaf.maxDef - 1 && leaf.el.repetition === 1 && defs[j] > leaf.listDef) cur.push(null);
    }
    if (started) out.push(cur);
    return out.map(function(l) {
      if (l === null) return "";
      return "[" + l.map(function(x) { return x === null ? "null" : typeof x === "string" ? x : String(x); }).join(", ") + "]";
    });
  }

  // The first `limit` rows: whole row groups until there are enough
  function read(pq, opts) {
    var limit = (opts && opts.limit) || 200000, rows = [], g = 0, problems = {};
    var leaves = pq.leaves, columns = [], keep = [];
    leaves.forEach(function(l, k) { if (!l.unsupported) { columns.push(l.name); keep.push(k); } else problems[l.name] = l.unsupported; });
    var next = function() {
      if (g >= pq.groups.length || rows.length >= limit) return Promise.resolve();
      var group = pq.groups[g++];
      return Promise.all(keep.map(function(k) {
        var leaf = leaves[k], chunk = group.columns[k];
        return readChunk(pq, chunk, leaf, group.rows).catch(function(e) {
          if (!e || !e.unsupported) throw e;
          problems[leaf.name] = e.message;
          var empty = new Array(group.rows);
          for (var i = 0; i < group.rows; i++) empty[i] = "";
          return empty;
        });
      })).then(function(cols) {
        for (var r = 0; r < group.rows && rows.length < limit; r++) {
          var row = new Array(cols.length);
          for (var c = 0; c < cols.length; c++) row[c] = cols[c][r];
          rows.push(row);
        }
        return next();
      });
    };
    return next().then(function() {
      return { columns: columns, rows: rows, more: rows.length < pq.rows, problems: problems, leaves: keep.map(function(k) { return leaves[k]; }) };
    });
  }

  // The file's figures from its footer alone
  function typeName(leaf) {
    var el = leaf.el, lg = el.logical;
    var t = TYPE[el.type] + (el.type === 7 ? "(" + el.typeLength + ")" : "");
    if (lg) t += " " + lg.kind.toLowerCase() + (lg.kind === "DECIMAL" ? "(" + lg.precision + "," + lg.scale + ")" : lg.unit ? "(" + lg.unit + ")" : "");
    return (leaf.listed ? "list of " : "") + t;
  }
  function summary(pq) {
    var codecs = {}, encodings = {}, bytes = 0, raw = 0, nulls = {};
    pq.groups.forEach(function(g) {
      g.columns.forEach(function(c, k) {
        codecs[CODEC[c.codec] || c.codec] = 1;
        c.encodings.forEach(function(e) { if (SHORT[e]) encodings[SHORT[e]] = 1; });
        bytes += c.compressed || 0; raw += c.uncompressed || 0;
        var name = pq.leaves[k] ? pq.leaves[k].name : k;
        if (c.stats && c.stats.nulls !== undefined) nulls[name] = (nulls[name] || 0) + c.stats.nulls;
        else nulls[name] = null;
      });
    });
    var n = function(v) { return Number(v).toLocaleString("en-US"); }, mb = function(v) { return v >= 1048576 ? (v / 1048576).toFixed(1) + " MB" : (v / 1024).toFixed(1) + " KB"; }, s = {};
    s["Rows (whole file)"] = n(pq.rows);
    s["Row groups"] = n(pq.groups.length);
    if (pq.createdBy) s["Written by"] = pq.createdBy.replace(/ \(build [0-9a-f]+\)$/, "");
    s["Compression"] = Object.keys(codecs).join(", ");
    s["Encodings"] = Object.keys(encodings).join(", ") || "plain";
    if (raw) s["Column data"] = mb(bytes) + " (" + mb(raw) + " uncompressed)";
    // Only when the writer recorded every column's count
    var names = Object.keys(nulls), withNulls = names.filter(function(k) { return nulls[k]; });
    if (names.length && names.every(function(k) { return nulls[k] !== null; })) s["Columns with empty cells"] = n(withNulls.length) + " of " + n(pq.leaves.length);
    return { stats: s, types: pq.leaves.map(typeName), nulls: nulls };
  }

  // A source over bytes in memory (tests and Node)
  function bytesSource(u8) { return { size: u8.length, read: function(at, len) { return Promise.resolve(u8.subarray(at, at + len)); } }; }

  var api = { isParquet: isParquet, open: open, read: read, summary: summary, bytesSource: bytesSource, snappy: snappy, hybrid: hybrid, deltaBinary: deltaBinary, shown: shown, CODEC: CODEC };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekParquet = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
