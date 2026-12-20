// Zstandard decompression, written from RFC 8878 (no library). Frames of
// raw, RLE and compressed blocks: Huffman-coded literals (1 or 4 streams,
// FSE-compressed or direct weights), FSE-coded sequences (predefined, RLE,
// compressed and repeated tables) and repeat offsets. Skippable frames are
// skipped; dictionaries are not supported. The content checksum is not
// checked. Used by parquet.js for ZSTD column chunks.
// scripts/check-zstd.mjs compares it with the zstd reference library.
(function(root) {
  "use strict";

  // ── Bits read from the end of a stream backwards (RFC 8878 4.1) ──

  function Back(u8, start, end) {
    var last = u8[end - 1];
    if (end <= start || !last) throw new Error("Damaged Zstandard data (no end mark)");
    this.u8 = u8; this.start = start; this.end = end;
    this.pos = (end - 1 - start) * 8 + (31 - Math.clz32(last));
  }
  Back.prototype.at = function(p, n) {
    // n <= 24 bits from bit p of the stream (bit 0 = lowest bit of the first byte)
    var u8 = this.u8, b = this.start + (p >> 3);
    var x = (u8[b] | (u8[b + 1] << 8) | (u8[b + 2] << 16) | (u8[b + 3] << 24)) >>> (p & 7);
    return n === 32 ? x : x & ((1 << n) - 1);
  };
  Back.prototype.peek = function(n) {
    var p = this.pos - n;
    if (p >= 0) return n > 24 ? this.at(p + 24, n - 24) * 16777216 + this.at(p, 24) : this.at(p, n);
    // Past the start: the missing low bits are zeros
    var have = n + p;
    if (have <= 0) return 0;
    var v = have > 24 ? this.at(24, have - 24) * 16777216 + this.at(0, 24) : this.at(0, have);
    return v * Math.pow(2, -p);
  };
  Back.prototype.read = function(n) { if (!n) return 0; var v = this.peek(n); this.pos -= n; return v; };

  // ── FSE tables (RFC 8878 4.1.1) ──────────────────────────────────

  // A table description from u8 at pos: { norm, log, size (bytes read) }
  function readCounts(u8, pos, maxSymbol, maxLog) {
    var bit = 0;
    var bits = function(n) {
      var b = pos + (bit >> 3), x = (u8[b] | (u8[b + 1] << 8) | (u8[b + 2] << 16) | (u8[b + 3] << 24)) >>> (bit & 7);
      return x & ((1 << n) - 1);
    };
    var log = bits(4) + 5;
    bit += 4;
    if (log > maxLog) throw new Error("Damaged Zstandard data (table too precise)");
    var remaining = (1 << log) + 1, threshold = 1 << log, nb = log + 1, norm = [], s = 0;
    while (remaining > 1 && s <= maxSymbol) {
      var max = (2 * threshold - 1) - remaining, low = bits(nb - 1), count;
      if (low < max) { count = low; bit += nb - 1; }
      else { count = bits(nb) & (2 * threshold - 1); if (count >= threshold) count -= max; bit += nb; }
      count--;
      remaining -= count < 0 ? -count : count;
      norm[s++] = count;
      if (count === 0) {
        // Zero counts that follow: 2-bit repeat flags
        for (;;) {
          var rep = bits(2);
          bit += 2;
          for (var k = 0; k < rep; k++) norm[s++] = 0;
          if (rep !== 3) break;
        }
      }
      while (remaining < threshold) { nb--; threshold >>= 1; }
    }
    if (remaining !== 1) throw new Error("Damaged Zstandard data (counts)");
    return { norm: norm, log: log, size: (bit + 7) >> 3 };
  }

  function buildTable(norm, log) {
    var size = 1 << log, high = size - 1, symbol = new Uint8Array(size), bits = new Uint8Array(size), next = new Uint16Array(size), counts = [];
    for (var s = 0; s < norm.length; s++) {
      if (norm[s] === -1) { symbol[high--] = s; counts[s] = 1; }
      else counts[s] = norm[s];
    }
    var step = (size >> 1) + (size >> 3) + 3, mask = size - 1, p = 0;
    for (s = 0; s < norm.length; s++) {
      for (var i = 0; i < norm[s]; i++) {
        symbol[p] = s;
        do p = (p + step) & mask; while (p > high);
      }
    }
    for (var u = 0; u < size; u++) {
      var sym = symbol[u], n = counts[sym]++, b = log - (31 - Math.clz32(n));
      bits[u] = b;
      next[u] = (n << b) - size;
    }
    return { symbol: symbol, bits: bits, next: next, log: log };
  }
  function rleTable(s) { return { symbol: new Uint8Array([s]), bits: new Uint8Array(1), next: new Uint16Array(1), log: 0 }; }

  var LL_DEFAULT = buildTable([4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1], 6);
  var ML_DEFAULT = buildTable([1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1], 6);
  var OF_DEFAULT = buildTable([1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1], 5);

  var LL_BASE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 40, 48, 64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536];
  var LL_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
  var ML_BASE = [], ML_BITS = [];
  (function() {
    for (var i = 0; i < 32; i++) { ML_BASE[i] = i + 3; ML_BITS[i] = 0; }
    var more = [[35, 1], [37, 1], [39, 1], [41, 1], [43, 2], [47, 2], [51, 3], [59, 3], [67, 4], [83, 4], [99, 5], [131, 7], [259, 8], [515, 9], [1027, 10], [2051, 11], [4099, 12], [8195, 13], [16387, 14], [32771, 15], [65539, 16]];
    more.forEach(function(m, k) { ML_BASE[32 + k] = m[0]; ML_BITS[32 + k] = m[1]; });
  })();

  // ── Huffman literals (RFC 8878 4.2) ──────────────────────────────

  // The tree description at pos: { table, size }
  function readHuffman(u8, pos) {
    var head = u8[pos], weights = [], size;
    if (head >= 128) {
      var n = head - 127;
      for (var i = 0; i < n; i++) { var b = u8[pos + 1 + (i >> 1)]; weights.push(i % 2 ? b & 15 : b >> 4); }
      size = 1 + ((n + 1) >> 1);
    } else {
      // FSE-compressed weights: two states over one stream. The symbols
      // are weights, 0 to 11 (RFC 8878 4.2.1: codes are at most 11 bits)
      var start = pos + 1, end = start + head, c = readCounts(u8, start, 11, 6), t = buildTable(c.norm, c.log);
      var br = new Back(u8, start + c.size, end), s1 = br.read(t.log), s2 = br.read(t.log);
      var over = function() { return br.pos < 0; };
      for (;;) {
        weights.push(t.symbol[s1]); s1 = t.next[s1] + br.read(t.bits[s1]);
        if (over()) { weights.push(t.symbol[s2]); break; }
        weights.push(t.symbol[s2]); s2 = t.next[s2] + br.read(t.bits[s2]);
        if (over()) { weights.push(t.symbol[s1]); break; }
        if (weights.length > 255) throw new Error("Damaged Zstandard data (weights)");
      }
      size = 1 + head;
    }
    // At most 255 weights are given (the last of 256 symbols is implied),
    // each at most 11; the last weight makes the total a power of two
    if (weights.length > 255) throw new Error("Damaged Zstandard data (weights)");
    var total = 0;
    weights.forEach(function(w) {
      if (w > 11) throw new Error("Damaged Zstandard data (a Huffman weight over 11)");
      if (w) total += 1 << (w - 1);
    });
    if (!total) throw new Error("Damaged Zstandard data (weights)");
    var maxBits = 32 - Math.clz32(total), rest = (1 << maxBits) - total;
    if (rest & (rest - 1)) throw new Error("Damaged Zstandard data (weights)");
    weights.push(32 - Math.clz32(rest));
    if (maxBits > 11) throw new Error("Damaged Zstandard data (code too long)");
    var tsize = 1 << maxBits, symbol = new Uint8Array(tsize), bits = new Uint8Array(tsize), at = 0;
    for (var w = 1; w <= maxBits; w++) {
      for (var sym = 0; sym < weights.length; sym++) {
        if (weights[sym] !== w) continue;
        var len = 1 << (w - 1), nb = maxBits + 1 - w;
        for (var k = 0; k < len; k++) { symbol[at] = sym; bits[at++] = nb; }
      }
    }
    return { table: { symbol: symbol, bits: bits, maxBits: maxBits }, size: size };
  }
  function huffStream(u8, start, end, t, out, o, n) {
    var br = new Back(u8, start, end), mb = t.maxBits, sym = t.symbol, bits = t.bits;
    for (var i = 0; i < n; i++) {
      var k = br.peek(mb);
      out[o + i] = sym[k];
      br.pos -= bits[k];
    }
    if (br.pos !== 0) throw new Error("Damaged Zstandard data (literals)");
  }

  // ── Blocks and frames ────────────────────────────────────────────

  function literals(u8, pos, st) {
    var b0 = u8[pos], type = b0 & 3, sf = (b0 >> 2) & 3, regen, comp, head;
    if (type < 2) {
      if (sf === 0 || sf === 2) { regen = b0 >> 3; head = 1; }
      else if (sf === 1) { regen = (b0 >> 4) + (u8[pos + 1] << 4); head = 2; }
      else { regen = (b0 >> 4) + (u8[pos + 1] << 4) + (u8[pos + 2] << 12); head = 3; }
      var lit;
      if (type === 0) { lit = u8.subarray(pos + head, pos + head + regen); return { lit: lit, size: head + regen }; }
      lit = new Uint8Array(regen).fill(u8[pos + head]);
      return { lit: lit, size: head + 1 };
    }
    var bitsEach = sf < 2 ? 10 : sf === 2 ? 14 : 18, streams = sf === 0 ? 1 : 4;
    head = sf < 2 ? 3 : sf === 2 ? 4 : 5;
    var c = 0;
    for (var i = head - 1; i >= 0; i--) c = c * 256 + u8[pos + i];
    regen = Math.floor(c / 16) % Math.pow(2, bitsEach);
    comp = Math.floor(c / Math.pow(2, 4 + bitsEach)) % Math.pow(2, bitsEach);
    var p = pos + head, end = p + comp;
    if (type === 2) { var h = readHuffman(u8, p); st.huff = h.table; p += h.size; }
    else if (!st.huff) throw new Error("Damaged Zstandard data (no Huffman table to repeat)");
    var out = new Uint8Array(regen);
    if (streams === 1) huffStream(u8, p, end, st.huff, out, 0, regen);
    else {
      var s1 = u8[p] | (u8[p + 1] << 8), s2 = u8[p + 2] | (u8[p + 3] << 8), s3 = u8[p + 4] | (u8[p + 5] << 8), q = p + 6;
      var each = (regen + 3) >> 2, ends = [q + s1, q + s1 + s2, q + s1 + s2 + s3, end], starts = [q, q + s1, q + s1 + s2, q + s1 + s2 + s3];
      for (var k = 0; k < 4; k++) huffStream(u8, starts[k], ends[k], st.huff, out, k * each, k < 3 ? each : regen - 3 * each);
    }
    return { lit: out, size: head + comp };
  }

  function tableFor(mode, u8, pos, deflt, maxSymbol, maxLog, prev) {
    if (mode === 0) return { t: deflt, size: 0 };
    if (mode === 1) {
      if (!(u8[pos] <= maxSymbol)) throw new Error("Damaged Zstandard data (sequence code)");
      return { t: rleTable(u8[pos]), size: 1 };
    }
    if (mode === 2) { var c = readCounts(u8, pos, maxSymbol, maxLog); return { t: buildTable(c.norm, c.log), size: c.size }; }
    if (!prev) throw new Error("Damaged Zstandard data (no table to repeat)");
    return { t: prev, size: 0 };
  }

  function block(u8, pos, end, out, o, st) {
    var L = literals(u8, pos, st), lit = L.lit, p = pos + L.size, n = u8[p++];
    if (n >= 128) { if (n < 255) n = ((n - 128) << 8) + u8[p++]; else { n = u8[p] + (u8[p + 1] << 8) + 0x7f00; p += 2; } }
    var room = function(need) { if (o + need > out.length) throw new Error("Damaged Zstandard data (longer than said)"); };
    if (!n) {
      room(lit.length);
      out.set(lit, o);
      return o + lit.length;
    }
    var modes = u8[p++];
    var ll = tableFor(modes >> 6, u8, p, LL_DEFAULT, 35, 9, st.ll); p += ll.size; st.ll = ll.t;
    var of = tableFor((modes >> 4) & 3, u8, p, OF_DEFAULT, 31, 8, st.of); p += of.size; st.of = of.t;
    var ml = tableFor((modes >> 2) & 3, u8, p, ML_DEFAULT, 52, 9, st.ml); p += ml.size; st.ml = ml.t;
    var br = new Back(u8, p, end), L_ = st.ll, O_ = st.of, M_ = st.ml, rep = st.rep;
    var sl = br.read(L_.log), so = br.read(O_.log), sm = br.read(M_.log), li = 0;
    for (var i = 0; i < n; i++) {
      var ofCode = O_.symbol[so], mlCode = M_.symbol[sm], llCode = L_.symbol[sl];
      var ov = Math.pow(2, ofCode) + br.read(ofCode);
      var mlen = ML_BASE[mlCode] + br.read(ML_BITS[mlCode]);
      var llen = LL_BASE[llCode] + br.read(LL_BITS[llCode]);
      var off;
      if (ov > 3) { off = ov - 3; rep[2] = rep[1]; rep[1] = rep[0]; rep[0] = off; }
      else {
        var idx = ov - 1 + (llen === 0 ? 1 : 0);
        if (idx === 0) off = rep[0];
        else {
          off = idx === 3 ? rep[0] - 1 : rep[idx];
          // An offset of 0 is not valid (zstd itself reports the data damaged)
          if (!off) throw new Error("Damaged Zstandard data (offset 0)");
          if (idx !== 1) rep[2] = rep[1];
          rep[1] = rep[0]; rep[0] = off;
        }
      }
      if (i < n - 1) {
        sl = L_.next[sl] + br.read(L_.bits[sl]);
        sm = M_.next[sm] + br.read(M_.bits[sm]);
        so = O_.next[so] + br.read(O_.bits[so]);
      }
      if (li + llen > lit.length) throw new Error("Damaged Zstandard data (literal lengths)");
      room(llen);
      out.set(lit.subarray(li, li + llen), o); o += llen; li += llen;
      if (off > o) throw new Error("Damaged Zstandard data (offset before the start)");
      room(mlen);
      if (off >= mlen) out.copyWithin(o, o - off, o - off + mlen);
      else for (var k = 0; k < mlen; k++) out[o + k] = out[o + k - off];
      o += mlen;
    }
    if (br.pos !== 0) throw new Error("Damaged Zstandard data (sequences)");
    room(lit.length - li);
    out.set(lit.subarray(li), o);
    return o + lit.length - li;
  }

  // Frames in u8; size: the decompressed size when known (else from the
  // frame headers); most: a limit on the output
  function decompress(u8, size, most) {
    var tooBig = function() { throw new Error("More than " + Math.round(most / 1048576) + " MB once decompressed"); };
    var pos = 0, parts = [], total = 0;
    while (pos + 4 <= u8.length) {
      var magic = (u8[pos] | (u8[pos + 1] << 8) | (u8[pos + 2] << 16) | (u8[pos + 3] << 24)) >>> 0;
      if ((magic & 0xfffffff0) === 0x184d2a50) {
        pos += 8 + ((u8[pos + 4] | (u8[pos + 5] << 8) | (u8[pos + 6] << 16) | (u8[pos + 7] << 24)) >>> 0);
        continue;
      }
      if (magic !== 0xfd2fb528) throw new Error("Not Zstandard data");
      pos += 4;
      var d = u8[pos++], fcsFlag = d >> 6, single = (d >> 5) & 1, checksum = (d >> 2) & 1, dictFlag = d & 3;
      if (!single) pos++; // the window size: the whole output is kept anyway
      var dictBytes = [0, 1, 2, 4][dictFlag], dictId = 0;
      for (var k = 0; k < dictBytes; k++) dictId += u8[pos + k] * Math.pow(256, k);
      pos += dictBytes;
      if (dictId) throw new Error("This Zstandard data needs a dictionary");
      var fcsBytes = fcsFlag === 0 ? (single ? 1 : 0) : [0, 2, 4, 8][fcsFlag], fcs = -1;
      if (fcsBytes) { fcs = 0; for (k = 0; k < fcsBytes; k++) fcs += u8[pos + k] * Math.pow(256, k); if (fcsBytes === 2) fcs += 256; }
      pos += fcsBytes;
      // A frame that says it holds more than the caller expects is not read
      // (its size is taken before a byte of it is decompressed)
      if (fcs >= 0 && size !== undefined && fcs > size - total) throw new Error("Damaged Zstandard data (a frame of " + fcs + " bytes where " + (size - total) + " were expected)");
      var cap = fcs >= 0 ? fcs : size !== undefined ? size - total : null;
      if (most && cap !== null && total + cap > most) tooBig();
      var out = cap !== null ? new Uint8Array(cap) : null, o = 0, st = { rep: [1, 4, 8] }, last = 0;
      var grow = function(need) {
        // A size given: the frame must fit it (the blocks say if not)
        if (cap !== null || (out && o + need <= out.length)) return;
        if (most && total + o + need > most) tooBig();
        var bigger = new Uint8Array(Math.max(o + need, out ? out.length * 2 : 1 << 16));
        if (out) bigger.set(out.subarray(0, o));
        out = bigger;
      };
      var cut = function() { throw new Error("Damaged Zstandard data (cut short)"); };
      var room = function(need) { if (o + need > out.length) throw new Error("Damaged Zstandard data (longer than said)"); };
      while (!last) {
        // Each block: a 3-byte header, then at most 128 KB (RFC 8878 3.1.1.2)
        if (pos + 3 > u8.length) cut();
        var h = u8[pos] | (u8[pos + 1] << 8) | (u8[pos + 2] << 16);
        pos += 3;
        last = h & 1;
        var type = (h >> 1) & 3, bsize = h >>> 3;
        if (bsize > 131072) throw new Error("Damaged Zstandard data (a block over 128 KB)");
        if (type === 0) { if (pos + bsize > u8.length) cut(); grow(bsize); room(bsize); out.set(u8.subarray(pos, pos + bsize), o); o += bsize; pos += bsize; }
        else if (type === 1) { if (pos + 1 > u8.length) cut(); grow(bsize); room(bsize); out.fill(u8[pos], o, o + bsize); o += bsize; pos += 1; }
        else if (type === 2) { if (pos + bsize > u8.length) cut(); grow(131072); o = block(u8, pos, pos + bsize, out, o, st); pos += bsize; }
        else throw new Error("Damaged Zstandard data (block type)");
      }
      if (checksum) pos += 4;
      parts.push(out.subarray(0, o));
      total += o;
    }
    if (parts.length === 1) return parts[0];
    var all = new Uint8Array(total), at = 0;
    parts.forEach(function(p) { all.set(p, at); at += p.length; });
    return all;
  }

  function isZstd(u8) { return u8[0] === 0x28 && u8[1] === 0xb5 && u8[2] === 0x2f && u8[3] === 0xfd; }

  var api = { decompress: decompress, isZstd: isZstd };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekZstd = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
