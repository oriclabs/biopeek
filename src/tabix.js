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

  function header(b, p) {
    var preset = i32(b, p), f = { preset: preset & 0xffff, zeroBased: !!(preset & 0x10000),
      seq: i32(b, p + 4), beg: i32(b, p + 8), end: i32(b, p + 12), meta: String.fromCharCode(i32(b, p + 16)), skip: i32(b, p + 20) };
    var len = i32(b, p + 24), names = [], at = p + 28, end = at + len, s = at;
    for (var k = at; k < end; k++) if (b[k] === 0) { names.push(new TextDecoder().decode(b.subarray(s, k))); s = k + 1; }
    return { format: f, names: names, next: end };
  }

  function parseTbi(b, short) {
    if (b.length < 36) short();
    var nRef = i32(b, 4), h = header(b, 8), p = h.next, refs = [];
    for (var r = 0; r < nRef; r++) {
      if (p + 4 > b.length) short();
      var nBin = i32(b, p), ref = { bins: new Map(), linear: [] };
      p += 4;
      for (var i = 0; i < nBin; i++) {
        if (p + 8 > b.length) short();
        var bin = u32(b, p), n = i32(b, p + 4), chunks = new Array(n);
        p += 8;
        if (p + n * 16 > b.length) short();
        for (var k = 0; k < n; k++) chunks[k] = [u64(b, p + k * 16), u64(b, p + k * 16 + 8)];
        if (bin !== 37450) ref.bins.set(bin, chunks); // the pseudo-bin holds counts
        p += n * 16;
      }
      if (p + 4 > b.length) short();
      var nIntv = i32(b, p);
      p += 4;
      if (p + nIntv * 8 > b.length) short();
      for (var j = 0; j < nIntv; j++) ref.linear.push(u64(b, p + j * 8));
      p += nIntv * 8;
      refs.push(ref);
    }
    return { kind: "tbi", names: h.names, refs: refs, minShift: 14, depth: 5, format: h.format };
  }

  function parseCsi(b, short) {
    if (b.length < 16) short();
    var minShift = i32(b, 4), depth = i32(b, 8), lAux = i32(b, 12), p = 16;
    var info = lAux >= 28 ? header(b, p) : { format: null, names: [] };
    p += lAux;
    var nRef = i32(b, p), refs = [];
    p += 4;
    var pseudo = binLimit(minShift, depth) + 1;
    for (var r = 0; r < nRef; r++) {
      if (p + 4 > b.length) short();
      var nBin = i32(b, p), ref = { bins: new Map(), loffset: new Map() };
      p += 4;
      for (var i = 0; i < nBin; i++) {
        if (p + 16 > b.length) short();
        var bin = u32(b, p), loff = u64(b, p + 4), n = i32(b, p + 12), chunks = new Array(n);
        p += 16;
        if (p + n * 16 > b.length) short();
        for (var k = 0; k < n; k++) chunks[k] = [u64(b, p + k * 16), u64(b, p + k * 16 + 8)];
        if (bin !== pseudo) { ref.bins.set(bin, chunks); ref.loffset.set(bin, loff); }
        p += n * 16;
      }
      refs.push(ref);
    }
    return { kind: "csi", names: info.names, refs: refs, minShift: minShift, depth: depth, format: info.format };
  }

  // The number of bins of a CSI index's scheme, less one: the last bin.
  function binLimit(minShift, depth) { return ((1 << ((depth + 1) * 3)) - 1) / 7; }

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
    var chunks = [];
    binsFor(beg, end, index.minShift, index.depth).forEach(function(bin) {
      var c = ref.bins.get(bin);
      if (c) chunks = chunks.concat(c);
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
    // CSI has no linear index: its chunks start at the bins' beginnings,
    // and lines before the region are passed over below
    var chunks = chunksFor(index, tid, beg, stop), lines = [], more = false, problem = null;
    var dec = new TextDecoder();
    for (var i = 0; i < chunks.length && !more; i++) {
      var c0 = Math.floor(chunks[i][0] / 65536), skip = chunks[i][0] - c0 * 65536;
      var endC = Math.floor(chunks[i][1] / 65536), endU = chunks[i][1] - endC * 65536;
      var rd = Bam.blockReader(source, c0), carry = "", past = false, part;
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
          if (!line || line.charAt(0) === (f ? f.meta : "#")) continue;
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
  // "chr1:1000", which tabix reads as from there to the end
  function parseRegion(text) {
    var m = /^\s*([^:\s]+)(?::([\d,]+)(?:-([\d,]+))?)?\s*$/.exec(String(text || ""));
    if (!m) return null;
    var s = m[2] ? Number(m[2].replace(/,/g, "")) : 1, e = m[3] ? Number(m[3].replace(/,/g, "")) : Infinity;
    if (!(s >= 1) || !(e >= s)) return null;
    return { name: m[1], start: s, end: e === Infinity ? 0x7fffffff : e };
  }

  var api = { parseIndex: parseIndex, binsFor: binsFor, chunksFor: chunksFor, lineSpan: lineSpan, region: region, headerText: headerText,
    regionBytes: regionBytes, parseRegion: parseRegion };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekTabix = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
