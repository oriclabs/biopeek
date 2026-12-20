// Tabix and CSI indexes of bgzipped text files (.vcf.gz, .bed.gz, .gff.gz
// and others): which lines overlap a region, read from the parts of the
// file the index points to, as `tabix file.gz chr1:100-200` gives them.
//
// Written from the tabix and CSI specifications (samtools.github.io/
// hts-specs: tabix.pdf and CSIv1.pdf). The BGZF blocks are read by bam.js.
// No page access, so tests/unit/tabix.test.js runs this file in Node.
(function(root) {
  "use strict";

  var Bam = typeof module !== "undefined" && module.exports ? require("./bam.js") : root.BioPeekBam;

  function u32(b, p) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0; }
  function i32(b, p) { return b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24); }
  function u64(b, p) {
    var v = u32(b, p + 4) * 4294967296 + u32(b, p);
    if (v > Number.MAX_SAFE_INTEGER) throw new Error("The index points past 137 GB, which BioPeek cannot use.");
    return v;
  }

  // An index, from its bytes (already decompressed: both are BGZF files).
  // { kind: "tbi"|"csi", names, refs: [{ bins: Map(bin -> [[beg, end]]),
  // linear }], minShift, depth, format: { preset, seq, beg, end, meta, skip,
  // zeroBased } }
  function parseIndex(b) {
    var magic = u32(b, 0), short = function() { throw new Error("The index is cut short."); };
    if (magic === 0x01494254) return parseTbi(b, short);
    if (magic === 0x01495343) return parseCsi(b, short);
    throw new Error("This is not a tabix (.tbi) or CSI (.csi) index.");
  }

  // A count or length read from the index: below 0 it is damaged (and would
  // send the reader backwards), past the bytes left it is cut short
  function count(v, each, b, p, short) {
    if (v < 0) throw new Error("The index is damaged: it gives a count below zero.");
    if (p + v * each > b.length) short();
    return v;
  }

  function header(b, p, short) {
    if (p + 28 > b.length) short();
    var preset = i32(b, p), f = { preset: preset & 0xffff, zeroBased: !!(preset & 0x10000),
      seq: i32(b, p + 4), beg: i32(b, p + 8), end: i32(b, p + 12), meta: String.fromCharCode(i32(b, p + 16)), skip: i32(b, p + 20) };
    var len = count(i32(b, p + 24), 1, b, p + 28, short), names = [], at = p + 28, end = at + len, s = at, dec = new TextDecoder();
    for (var k = at; k < end; k++) if (b[k] === 0) { names.push(dec.decode(b.subarray(s, k))); s = k + 1; }
    return { format: f, names: names, next: end };
  }

  function parseTbi(b, short) {
    if (b.length < 36) short();
    var nRef = count(i32(b, 4), 0, b, 4, short), h = header(b, 8, short), p = h.next, refs = [];
    for (var r = 0; r < nRef; r++) {
      if (p + 4 > b.length) short();
      // each bin takes 8 bytes or more
      var nBin = count(i32(b, p), 8, b, p + 4, short), ref = { bins: new Map(), linear: [] };
      p += 4;
      for (var i = 0; i < nBin; i++) {
        if (p + 8 > b.length) short();
        var bin = u32(b, p), n = count(i32(b, p + 4), 16, b, p + 8, short), chunks = new Array(n);
        p += 8;
        for (var k = 0; k < n; k++) chunks[k] = [u64(b, p + k * 16), u64(b, p + k * 16 + 8)];
        if (bin !== 37450) ref.bins.set(bin, chunks); // the pseudo-bin holds counts
        p += n * 16;
      }
      if (p + 4 > b.length) short();
      var nIntv = count(i32(b, p), 8, b, p + 4, short);
      p += 4;
      for (var j = 0; j < nIntv; j++) ref.linear.push(u64(b, p + j * 8));
      p += nIntv * 8;
      refs.push(ref);
    }
    return { kind: "tbi", names: h.names, refs: refs, minShift: 14, depth: 5, format: h.format };
  }

  function parseCsi(b, short) {
    if (b.length < 16) short();
    var minShift = i32(b, 4), depth = i32(b, 8), lAux = count(i32(b, 12), 1, b, 16, short), p = 16;
    // positions up to 2^63, as CSI allows
    if (minShift < 0 || depth < 0 || minShift + 3 * depth > 63) throw new Error("The index is damaged: its bin scheme (min_shift " + minShift + ", depth " + depth + ") is not one CSI allows.");
    var info = lAux >= 28 ? header(b, p, short) : { format: null, names: [] };
    p += lAux;
    if (p + 4 > b.length) short();
    var nRef = count(i32(b, p), 0, b, p, short), refs = [];
    p += 4;
    var pseudo = binLimit(minShift, depth) + 1;
    for (var r = 0; r < nRef; r++) {
      if (p + 4 > b.length) short();
      var nBin = count(i32(b, p), 16, b, p + 4, short), ref = { bins: new Map(), loffset: new Map() };
      p += 4;
      for (var i = 0; i < nBin; i++) {
        if (p + 16 > b.length) short();
        var bin = u32(b, p), loff = u64(b, p + 4), n = count(i32(b, p + 12), 16, b, p + 16, short), chunks = new Array(n);
        p += 16;
        for (var k = 0; k < n; k++) chunks[k] = [u64(b, p + k * 16), u64(b, p + k * 16 + 8)];
        if (bin !== pseudo) { ref.bins.set(bin, chunks); ref.loffset.set(bin, loff); }
        p += n * 16;
      }
      refs.push(ref);
    }
    return { kind: "csi", names: info.names, refs: refs, minShift: minShift, depth: depth, format: info.format };
  }

  // The number of bins of a CSI index's scheme, less one: the last bin.
  // (not a 32-bit shift: depths of 10 and more pass 2^32)
  function binLimit(minShift, depth) { return (Math.pow(2, (depth + 1) * 3) - 1) / 7; }

  // Whether a bin holds positions in [beg, end): the bins binsFor lists
  function binOverlaps(bin, beg, end, minShift, depth) {
    for (var l = 0, t = 0; l <= depth; l++) {
      var n = Math.pow(8, l);
      if (bin < t + n) { var w = Math.pow(2, minShift + (depth - l) * 3), s = (bin - t) * w; return s < end && s + w > beg; }
      t += n;
    }
    return false;
  }

  // The bins that can hold a line overlapping [beg, end) (reg2bins, for any
  // min_shift and depth; tabix's is 14 and 5).
  function binsFor(beg, end, minShift, depth) {
    var list = [], s = minShift + depth * 3, t = 0;
    end--;
    for (var l = 0; l <= depth; l++, s -= 3) {
      var b = t + Math.floor(beg / Math.pow(2, s)), e = t + Math.floor(end / Math.pow(2, s));
      for (var k = b; k <= e; k++) list.push(k);
      t += Math.pow(2, l * 3);
    }
    return list;
  }

  // The parts of the file to read for [beg, end) of reference `tid`, merged.
  function chunksFor(index, tid, beg, end) {
    var ref = index.refs[tid];
    if (!ref || beg >= end) return [];
    var max = Math.pow(2, index.minShift + index.depth * 3);
    end = Math.min(end, max);
    var min = 0;
    if (ref.linear && ref.linear.length) min = ref.linear[Math.min(Math.floor(beg / 16384), ref.linear.length - 1)];
    var chunks = [], add = function(c) { for (var k = 0; k < c.length; k++) chunks.push(c[k]); };
    // The region's bins, or when they outnumber the bins the index has (a
    // long region and a small min_shift), the index's bins that overlap it
    var w = Math.pow(2, index.minShift), wanted = Math.floor((end - 1) / w) - Math.floor(beg / w) + 1;
    if (wanted > ref.bins.size) ref.bins.forEach(function(c, bin) { if (binOverlaps(bin, beg, end, index.minShift, index.depth)) add(c); });
    else binsFor(beg, end, index.minShift, index.depth).forEach(function(bin) {
      var c = ref.bins.get(bin);
      if (c) add(c);
    });
    chunks = chunks.filter(function(c) { return c[1] > min; }).sort(function(a, b) { return a[0] - b[0]; });
    var out = [];
    chunks.forEach(function(c) {
      var last = out[out.length - 1];
      if (last && c[0] <= last[1]) { if (c[1] > last[1]) last[1] = c[1]; } else out.push([c[0], c[1]]);
    });
    return out;
  }

  // Where a line starts and ends on its reference, 0-based and end not
  // included, as tabix reads it: the begin column (1-based unless the index
  // says 0-based), and the end column, or for VCF the length of REF.
  function lineSpan(fields, f) {
    var beg = Number(fields[f.beg - 1]);
    if (!isFinite(beg)) return null;
    if (!f.zeroBased) beg -= 1;
    var end = beg + 1;
    if (f.preset === 2) { // VCF: END= in INFO wins, else POS + len(REF)
      var ref = fields[3] || "";
      end = beg + Math.max(1, ref.length);
      var m = /(?:^|;)END=(\d+)/.exec(fields[7] || "");
      if (m && Number(m[1]) > beg) end = Number(m[1]);
    } else if (f.end && f.end !== f.beg) {
      var e = Number(fields[f.end - 1]);
      if (isFinite(e)) end = e;
    } else if (f.preset === 1) { // SAM (no end column): the CIGAR's M, D and N, as htslib's tbx.c counts them
      var re = /(\d+)([A-Za-z=])/g, m2, l = 0, cigar = fields[5] || "";
      while ((m2 = re.exec(cigar))) if ("MDN".indexOf(m2[2].toUpperCase()) !== -1) l += Number(m2[1]);
      end = beg + (l || 1);
    }
    return [beg, end];
  }

  // The header lines of the file (meta character, or the first `skip`
  // lines), as text: what a parser needs before the region's lines.
  async function headerText(source, index) {
    var rd = Bam.blockReader(source, 0), dec = new TextDecoder(), text = "", part;
    var f = index.format, skip = f ? f.skip : 0, meta = f ? f.meta : "#";
    while ((part = await rd.next())) {
      text += dec.decode(part.data, { stream: true });
      var lines = text.split("\n"), kept = [], n = 0;
      for (var i = 0; i < lines.length - 1; i++) {
        if (n < skip || lines[i].charAt(0) === meta) { kept.push(lines[i]); n++; continue; }
        return kept.join("\n") + (kept.length ? "\n" : "");
      }
      if (text.length > 64 * 1048576) break;
    }
    return text;
  }

  // The lines of a region, as `tabix file.gz name:start-end` gives them:
  // start and end are 1-based and both included. { lines, problem, more }:
  // `limit` lines at most (more is then true).
  async function region(source, index, name, start, end, opts) {
    opts = opts || {};
    var tid = index.names.indexOf(name);
    if (tid < 0) return { lines: [], unknown: true };
    var beg = Math.max(0, start - 1), stop = end, f = index.format, limit = opts.limit || Infinity;
    // a CSI index without tabix's column layout (as for BAM) says nothing of the lines
    if (!f) return { lines: [], problem: "This CSI index does not say which columns hold the sequence and positions, so BioPeek cannot read regions with it.", more: false };
    // CSI has no linear index: its chunks start at the bins' beginnings,
    // and lines before the region are passed over below
    var chunks = chunksFor(index, tid, beg, stop), lines = [], more = false, problem = null;
    for (var i = 0; i < chunks.length && !more; i++) {
      var c0 = Math.floor(chunks[i][0] / 65536), skip = chunks[i][0] - c0 * 65536;
      var endC = Math.floor(chunks[i][1] / 65536), endU = chunks[i][1] - endC * 65536;
      // a decoder per chunk: one left mid-character by a chunk that stops early must not run on into the next
      var rd = Bam.blockReader(source, c0), carry = "", past = false, part, dec = new TextDecoder();
      while (!past && (part = await rd.next())) {
        var data = part.data;
        for (var bi = 0; bi < part.blocks.length; bi++) {
          var bl = part.blocks[bi];
          if (bl.c > endC || (bl.c === endC && endU === 0)) { data = data.subarray(0, bl.at); past = true; break; }
          if (bl.c === endC) { data = data.subarray(0, bl.at + Math.min(endU, bl.size)); past = true; break; }
        }
        if (skip) { data = data.subarray(skip); skip = 0; }
        var text = carry + dec.decode(data, { stream: !past });
        var parts = text.split("\n");
        carry = past ? "" : parts.pop();
        if (past && parts[parts.length - 1] === "") parts.pop();
        for (var k = 0; k < parts.length; k++) {
          var line = parts[k].replace(/\r$/, "");
          if (!line || line.charAt(0) === f.meta) continue;
          var fields = line.split("\t");
          if (fields[f.seq - 1] !== name) continue;
          var span = lineSpan(fields, f);
          if (!span) continue;
          if (span[0] >= stop) { past = true; break; }
          if (span[1] <= beg) continue;
          if (lines.length >= limit) { more = true; break; }
          lines.push(line);
        }
      }
      if (rd.problem) { problem = rd.problem; break; }
    }
    return { lines: lines, problem: problem, more: more };
  }

  // How many compressed bytes a region would read
  function regionBytes(index, tid, beg, end) {
    return chunksFor(index, tid, beg, end).reduce(function(n, c) { return n + Math.floor(c[1] / 65536) - Math.floor(c[0] / 65536); }, 0);
  }

  // A region typed by a person: "chr1:1,000-2,000", "chr1" (all of it), or
  // "chr1:1000", which tabix reads as from there to the end. Names may hold
  // ":" (HLA-A*01:01:01:01): with the index's `names`, a whole text that is
  // one of them is that sequence; else the positions follow the last ":".
  // An open end is the largest exact number, not 2^31: CSI sequences can be longer.
  function parseRegion(text, names) {
    var t = String(text || "").trim();
    if (!t || /\s/.test(t)) return null;
    if (names && names.indexOf(t) !== -1) return { name: t, start: 1, end: Number.MAX_SAFE_INTEGER };
    var m = /^(.+):([\d,]+)(?:-([\d,]+))?$/.exec(t);
    if (!m) return /^[^:]+$/.test(t) ? { name: t, start: 1, end: Number.MAX_SAFE_INTEGER } : null;
    var s = Number(m[2].replace(/,/g, "")), e = m[3] ? Number(m[3].replace(/,/g, "")) : Number.MAX_SAFE_INTEGER;
    if (!(s >= 1) || !(e >= s)) return null;
    return { name: m[1], start: s, end: e };
  }

  var api = { parseIndex: parseIndex, binsFor: binsFor, chunksFor: chunksFor, lineSpan: lineSpan, region: region, headerText: headerText,
    regionBytes: regionBytes, parseRegion: parseRegion };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekTabix = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
