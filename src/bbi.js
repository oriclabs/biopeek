// BioPeek: bigWig and bigBed files (UCSC's BBI format, as described by
// Kent et al., Bioinformatics 2010, and UCSC's file format pages): the
// header, the chromosome B+ tree, the R-tree of data blocks, the data, and
// the zoom levels (summaries of the data in bins of a fixed size), read a
// part at a time from a source with read(start, end) → Uint8Array, as the
// BAM and tabix readers do. Blocks are zlib-compressed when the header's
// uncompressBufSize is above 0.
(function(root) {
  "use strict";

  var BIGWIG = 0x888FFC26, BIGBED = 0x8789F2EB, CHROM_TREE = 0x78CA8C91, R_TREE = 0x2468ACE0;

  // A block is never bigger than this, whatever the header says (UCSC's
  // blocks are tens of kilobytes); tree nodes are never deeper than this
  var MOST_BLOCK = 256 * 1048576, MOST_DEPTH = 64;
  var too = function() { throw new Error("A data block of this file unpacks to more than its header allows: the file is damaged."); };

  // zlib data → bytes, `most` bytes at most: DecompressionStream in the
  // page, zlib in Node
  async function inflate(bytes, most) {
    most = most || MOST_BLOCK;
    if (typeof DecompressionStream !== "undefined") {
      var rd = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader(), parts = [], n = 0, part;
      while (!(part = await rd.read()).done) {
        n += part.value.length;
        if (n > most) { rd.cancel(); too(); }
        parts.push(part.value);
      }
      var out = new Uint8Array(n), at = 0;
      parts.forEach(function(p) { out.set(p, at); at += p.length; });
      return out;
    }
    try { return new Uint8Array(require("zlib").inflateSync(bytes, { maxOutputLength: most })); }
    catch (e) { if (e && (e.code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError)) too(); throw e; }
  }

  // Bytes read from the file, with `n` of them there, else the file is cut short
  function need(bytes, n, what) {
    if (bytes.length < n) throw new Error("This file ends inside " + what + ": it is cut short or damaged.");
    return bytes;
  }

  function view(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
  // 64-bit offsets as numbers (exact below 2^53)
  function u64(dv, at, le) {
    var lo = dv.getUint32(at + (le ? 0 : 4), le), hi = dv.getUint32(at + (le ? 4 : 0), le);
    return hi * 4294967296 + lo;
  }

  async function open(source, opts) {
    opts = opts || {};
    var head = await source.read(0, Math.min(source.size, 64 + 24 * 16 + 40));
    if (head.length < 64) throw new Error("This file is too short to be a bigWig or bigBed file.");
    var dv = view(head), le = true, magic = dv.getUint32(0, true);
    if (magic !== BIGWIG && magic !== BIGBED) {
      magic = dv.getUint32(0, false);
      le = false;
      if (magic !== BIGWIG && magic !== BIGBED) throw new Error("This is not a bigWig or bigBed file: it does not start with either's mark.");
    }
    var h = {
      kind: magic === BIGWIG ? "bigwig" : "bigbed",
      version: dv.getUint16(4, le), zoomLevels: dv.getUint16(6, le),
      chromTreeOffset: u64(dv, 8, le), fullDataOffset: u64(dv, 16, le), fullIndexOffset: u64(dv, 24, le),
      fieldCount: dv.getUint16(32, le), definedFieldCount: dv.getUint16(34, le),
      autoSqlOffset: u64(dv, 36, le), totalSummaryOffset: u64(dv, 44, le), uncompressBufSize: dv.getUint32(52, le)
    };
    var r = { kind: h.kind, header: h, le: le, source: source, inflate: opts.inflate || inflate, zooms: [], chroms: [], byName: new Map() };
    if (head.length < 64 + 24 * h.zoomLevels) head = need(await source.read(0, 64 + 24 * h.zoomLevels), 64 + 24 * h.zoomLevels, "its list of zoom levels");
    dv = view(head);
    for (var z = 0; z < h.zoomLevels; z++) {
      var at = 64 + 24 * z;
      r.zooms.push({ level: z + 1, reduction: dv.getUint32(at, le), dataOffset: u64(dv, at + 8, le), indexOffset: u64(dv, at + 16, le) });
    }
    if (h.totalSummaryOffset) {
      var s = view(need(await source.read(h.totalSummaryOffset, h.totalSummaryOffset + 40), 40, "its summary"));
      r.summary = { basesCovered: u64(s, 0, le), min: s.getFloat64(8, le), max: s.getFloat64(16, le), sum: s.getFloat64(24, le), sumSquares: s.getFloat64(32, le) };
    }
    if (h.autoSqlOffset) {
      var as = await source.read(h.autoSqlOffset, Math.min(source.size, h.autoSqlOffset + 65536)), end = as.indexOf(0);
      r.autoSql = new TextDecoder().decode(as.subarray(0, end === -1 ? as.length : end));
    }
    var count = view(need(await source.read(h.fullDataOffset, h.fullDataOffset + 8), h.kind === "bigbed" ? 8 : 4, "its data"));
    r.itemCount = h.kind === "bigbed" ? u64(count, 0, le) : count.getUint32(0, le); // bigWig: sections
    await readChromTree(r);
    return r;
  }

  async function readChromTree(r) {
    var at = r.header.chromTreeOffset, src = r.source, le = r.le;
    var damaged = function() { throw new Error("The chromosome list of this file is damaged."); };
    var th = view(need(await src.read(at, at + 32), 32, "its chromosome list"));
    if (th.getUint32(0, le) !== CHROM_TREE) damaged();
    var keySize = th.getUint32(8, le), valSize = th.getUint32(12, le), dec = new TextDecoder(), visited = new Set();
    // a name and its id and size: UCSC's names are below 256 bytes
    if (keySize > 65536 || valSize < 8 || valSize > 65536) damaged();
    async function node(offset, depth) {
      // a node seen before, or past any real depth: the tree loops
      if (visited.has(offset) || depth > MOST_DEPTH) damaged();
      visited.add(offset);
      var nh = view(need(await src.read(offset, offset + 4), 4, "its chromosome list")), leaf = nh.getUint8(0), n = nh.getUint16(2, le);
      var item = keySize + (leaf ? valSize : 8);
      if (offset + 4 + n * item > src.size) damaged();
      var body = need(await src.read(offset + 4, offset + 4 + n * item), n * item, "its chromosome list"), bv = view(body);
      for (var i = 0; i < n; i++) {
        var k = i * item, key = body.subarray(k, k + keySize), zero = key.indexOf(0);
        if (leaf) {
          var c = { name: dec.decode(zero === -1 ? key : key.subarray(0, zero)), id: bv.getUint32(k + keySize, le), size: bv.getUint32(k + keySize + 4, le) };
          r.chroms.push(c);
          r.byName.set(c.name, c);
        } else await node(u64(bv, k + keySize, le), depth + 1);
      }
    }
    await node(at + 32, 0);
    r.chroms.sort(function(a, b) { return a.id - b.id; });
  }

  // The R-tree's leaf blocks that overlap [start, end) of chromosome id
  // (every block when chromId is null), in file order
  async function blocks(r, indexOffset, chromId, start, end) {
    var src = r.source, le = r.le;
    var damaged = function() { throw new Error("The index of this file is damaged."); };
    var ih = view(need(await src.read(indexOffset, indexOffset + 48), 48, "its index"));
    if (ih.getUint32(0, le) !== R_TREE) damaged();
    var out = [], visited = new Set();
    var before = function(c1, b1, c2, b2) { return c1 < c2 || (c1 === c2 && b1 < b2); };
    var overlaps = function(sc, sb, ec, eb) {
      if (chromId === null) return true;
      // the block runs from (sc, sb) to (ec, eb); the query from (chromId, start) to (chromId, end)
      return before(sc, sb, chromId, end) && before(chromId, start, ec, eb);
    };
    async function node(offset, depth) {
      // a node seen before, or past any real depth: the tree loops
      if (visited.has(offset) || depth > MOST_DEPTH) damaged();
      visited.add(offset);
      var nh = view(need(await src.read(offset, offset + 4), 4, "its index")), leaf = nh.getUint8(0), n = nh.getUint16(2, le);
      var item = leaf ? 32 : 24, body = need(await src.read(offset + 4, offset + 4 + n * item), n * item, "its index"), bv = view(body);
      for (var i = 0; i < n; i++) {
        var k = i * item, sc = bv.getUint32(k, le), sb = bv.getUint32(k + 4, le), ec = bv.getUint32(k + 8, le), eb = bv.getUint32(k + 12, le);
        if (!overlaps(sc, sb, ec, eb)) continue;
        if (leaf) {
          var b = { offset: u64(bv, k + 16, le), size: u64(bv, k + 24, le) };
          if (b.size > MOST_BLOCK || (src.size !== undefined && b.offset + b.size > src.size)) damaged();
          out.push(b);
        } else await node(u64(bv, k + 16, le), depth + 1);
      }
    }
    await node(indexOffset + 48, 0);
    return out;
  }

  async function blockData(r, b) {
    var raw = need(await r.source.read(b.offset, b.offset + b.size), b.size, "a data block");
    if (!(r.header.uncompressBufSize > 0)) return raw;
    // UCSC's readers unpack each block into a buffer of uncompressBufSize
    // bytes, so no block is bigger
    var most = Math.min(MOST_BLOCK, Math.max(r.header.uncompressBufSize, 65536)), data = await r.inflate(raw, most);
    if (data.length > most) too();
    return data;
  }

  function chromName(r, id) { var c = r.chroms[id]; return c && c.id === id ? c.name : (r.chroms.find(function(x) { return x.id === id; }) || { name: String(id) }).name; }

  // The records of one block that overlap the query (every one when chromId is null)
  function decode(r, data, chromId, start, end, out) {
    var dv = view(data), le = r.le, i, n, s, e;
    var keep = function(c, s, e) { return chromId === null || (c === chromId && e > start && s < end); };
    if (r.kind === "bigwig") {
      need(data, 24, "a data block");
      var c = dv.getUint32(0, le), cs = dv.getUint32(4, le), step = dv.getUint32(12, le), span = dv.getUint32(16, le), type = dv.getUint8(20);
      n = dv.getUint16(22, le);
      need(data, 24 + n * (type === 1 ? 12 : type === 2 ? 8 : 4), "a data block");
      var name = chromName(r, c);
      for (i = 0; i < n; i++) {
        var v;
        if (type === 1) { s = dv.getUint32(24 + i * 12, le); e = dv.getUint32(28 + i * 12, le); v = dv.getFloat32(32 + i * 12, le); }
        else if (type === 2) { s = dv.getUint32(24 + i * 8, le); e = s + span; v = dv.getFloat32(28 + i * 8, le); }
        else { s = cs + i * step; e = s + span; v = dv.getFloat32(24 + i * 4, le); }
        if (keep(c, s, e)) out.push({ chrom: name, start: s, end: e, value: v });
      }
      return;
    }
    var at = 0, dec = new TextDecoder();
    while (at + 12 <= data.length) {
      var ci = dv.getUint32(at, le);
      s = dv.getUint32(at + 4, le); e = dv.getUint32(at + 8, le);
      var z = data.indexOf(0, at + 12);
      if (z === -1) z = data.length;
      if (keep(ci, s, e)) out.push({ chrom: chromName(r, ci), start: s, end: e, rest: dec.decode(data.subarray(at + 12, z)) });
      at = z + 1;
    }
  }

  function chromId(r, name) {
    var c = r.byName.get(name);
    return c ? c.id : -1;
  }

  // Full-resolution records overlapping chrom:[start, end); `limit` stops early (more: true)
  async function records(r, name, start, end, opts) {
    opts = opts || {};
    var id = name === null ? null : chromId(r, name), out = [];
    if (id === -1) return { records: out, more: false };
    var list = await blocks(r, r.header.fullIndexOffset, id, start, end);
    for (var k = 0; k < list.length; k++) {
      decode(r, await blockData(r, list[k]), id, start, end, out);
      if (opts.limit && out.length >= opts.limit) return { records: out.slice(0, opts.limit), more: out.length > opts.limit || k < list.length - 1 };
    }
    return { records: out, more: false };
  }

  // A zoom level's summaries overlapping chrom:[start, end)
  async function zoomRecords(r, zoom, name, start, end) {
    var id = chromId(r, name), out = [];
    if (id === -1) return out;
    var list = await blocks(r, zoom.indexOffset, id, start, end), le = r.le;
    for (var k = 0; k < list.length; k++) {
      var data = await blockData(r, list[k]), dv = view(data);
      for (var at = 0; at + 32 <= data.length; at += 32) {
        var c = dv.getUint32(at, le), s = dv.getUint32(at + 4, le), e = dv.getUint32(at + 8, le);
        if (c !== id || e <= start || s >= end) continue;
        out.push({ chrom: name, start: s, end: e, validCount: dv.getUint32(at + 12, le), min: dv.getFloat32(at + 16, le), max: dv.getFloat32(at + 20, le),
          sum: dv.getFloat32(at + 24, le), sumSquares: dv.getFloat32(at + 28, le) });
      }
    }
    return out;
  }

  // The zoom level for drawing `bases` in `bins`: the coarsest whose bins
  // are at most half a drawn bin, so every drawn bin has two or more; null
  // when the full data is finer than that is needed
  function zoomFor(r, bases, bins) {
    var want = bases / Math.max(1, bins) / 2, best = null;
    r.zooms.forEach(function(z) { if (z.reduction <= want && (!best || z.reduction > best.reduction)) best = z; });
    return best;
  }

  // Mean, min, max, coverage per bin of chrom:[start, end) from records
  // (full: value; zoom: sum/validCount), each weighted by its bases in the bin
  function binStats(items, start, end, bins, zoomed) {
    var size = (end - start) / bins, out = [];
    for (var b = 0; b < bins; b++) out.push({ start: start + b * size, end: start + (b + 1) * size, covered: 0, sum: 0, min: Infinity, max: -Infinity });
    items.forEach(function(it) {
      // the last bin that starts before the item's end (bins can be under a base wide)
      var first = Math.max(0, Math.floor((it.start - start) / size)), last = Math.min(bins - 1, Math.ceil((it.end - start) / size) - 1);
      for (var b = first; b <= last; b++) {
        var o = Math.min(it.end, out[b].end) - Math.max(it.start, out[b].start);
        if (o <= 0) continue;
        var frac = o / (it.end - it.start);
        if (zoomed) { out[b].covered += it.validCount * frac; out[b].sum += it.sum * frac; }
        else { out[b].covered += o; out[b].sum += it.value * o; }
        var lo = zoomed ? it.min : it.value, hi = zoomed ? it.max : it.value;
        if (lo < out[b].min) out[b].min = lo;
        if (hi > out[b].max) out[b].max = hi;
      }
    });
    out.forEach(function(o) { o.mean = o.covered ? o.sum / o.covered : NaN; });
    return out;
  }

  // The whole file's figures, as bigWigInfo and bigBedInfo give them
  function info(r) {
    var s = r.summary, out = { kind: r.kind, version: r.header.version, chromosomes: r.chroms.length, zoomLevels: r.zooms.length };
    if (r.kind === "bigbed") out.items = r.itemCount;
    if (s) {
      out.basesCovered = s.basesCovered;
      out.mean = s.basesCovered ? s.sum / s.basesCovered : 0;
      out.min = s.min; out.max = s.max;
      out.std = s.basesCovered > 1 ? Math.sqrt(Math.max(0, (s.sumSquares - s.sum * s.sum / s.basesCovered) / (s.basesCovered - 1))) : 0;
    }
    return out;
  }

  // A bigBed's column names, from its autoSql ("table name ( type name; ... )")
  function fieldNames(r) {
    if (!r.autoSql) return null;
    var names = [], re = /^\s*[\w\[\]]+(?:\s*\[\s*\w+\s*\])?\s+(\w+)\s*;/gm, m;
    var body = r.autoSql.substring(r.autoSql.indexOf("(") + 1);
    while ((m = re.exec(body))) names.push(m[1]);
    return names.length ? names : null;
  }

  var api = { open: open, records: records, zoomRecords: zoomRecords, zoomFor: zoomFor, binStats: binStats, info: info, fieldNames: fieldNames, BIGWIG: BIGWIG, BIGBED: BIGBED };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekBbi = api;
})(typeof window !== "undefined" ? window : this);
