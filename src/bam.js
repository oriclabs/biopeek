// BAM in the browser: BGZF blocks, BAM records as SAM fields, and the .bai
// index. No page access, so the unit tests run this same file in Node.
// The viewer loads it before viewer.js (window.BioPeekBam).
//
// Written from the SAM/BAM specification (samtools.github.io/hts-specs,
// SAMv1.pdf sections 4 and 5) and checked field by field against samtools.
//
// A "source" is { size, read(start, end) -> Promise<Uint8Array> }, so a file
// is read in pieces and a large one never has to be held whole.
(function(root) {
  "use strict";

  var EOF_MARKER = [0x1f, 0x8b, 8, 4, 0, 0, 0, 0, 0, 0xff, 6, 0, 0x42, 0x43, 2, 0, 0x1b, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  var READ_BYTES = 1 << 20;        // compressed bytes asked for at a time
  var MAX_RECORD = 256 * 1048576;  // a longer record means a damaged file
  var latin1 = new TextDecoder("latin1");

  function fileSource(file) {
    return {
      size: file.size,
      read: function(start, end) {
        return file.slice(start, end).arrayBuffer().then(function(b) { return new Uint8Array(b); });
      }
    };
  }

  // ── BGZF ────────────────────────────────────────────────────────

  // The whole length of the BGZF block at p, or 0 when its header is not all
  // here, or -1 when this is not a BGZF block. BSIZE is in the "BC" part of
  // the gzip header's extra field.
  function blockLength(b, p) {
    if (b.length - p < 18) return 0;
    if (b[p] !== 0x1f || b[p + 1] !== 0x8b || b[p + 2] !== 8 || !(b[p + 3] & 4)) return -1;
    var xlen = b[p + 10] | (b[p + 11] << 8);
    var x = p + 12, end = x + xlen;
    if (end > b.length) return 0;
    while (x + 4 <= end) {
      var len = b[x + 2] | (b[x + 3] << 8);
      if (b[x] === 0x42 && b[x + 1] === 0x43 && len === 2) return (b[x + 4] | (b[x + 5] << 8)) + 1;
      x += 4 + len;
    }
    return -1;
  }

  function isBgzf(bytes) { return blockLength(bytes, 0) > 0; }

  var CRC = (function() {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(b) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function u32(b, p) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0; }
  function i32(b, p) { return b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24); }
  function u16(b, p) { return b[p] | (b[p + 1] << 8); }

  // One block's contents, or null when its data is damaged (the block's own
  // length and checksum are checked).
  async function inflateBlock(b, p, len) {
    var xlen = u16(b, p + 10);
    var size = u32(b, p + len - 4), crc = u32(b, p + len - 8);
    if (size === 0) return new Uint8Array(0);
    if (size > 65536) return null;
    try {
      var ds = new DecompressionStream("deflate-raw");
      var w = ds.writable.getWriter();
      w.write(b.subarray(p + 12 + xlen, p + len - 8)).catch(function() {});
      w.close().catch(function() {});
      var out = new Uint8Array(size), at = 0, r = ds.readable.getReader();
      for (;;) {
        var part = await r.read();
        if (part.done) break;
        if (at + part.value.length > size) return null;
        out.set(part.value, at);
        at += part.value.length;
      }
      return at === size && crc32(out) === crc ? out : null;
    } catch (e) { return null; }
  }

  // Reads blocks from compressed offset `pos`: the next READ_BYTES' worth
  // each time. next() gives { data, blocks: [{ c, at, size }], pos } (c: the
  // block's place in the file, at: where its contents start in data), and
  // null at the end. After the end, or a problem, .problem says what was
  // wrong, or is null.
  function blockReader(source, pos) {
    var rd = {
      pos: pos, problem: null, done: false,
      next: async function() {
        if (rd.done) return null;
        if (rd.pos >= source.size) { rd.done = true; return null; }
        var b = await source.read(rd.pos, Math.min(source.size, rd.pos + READ_BYTES));
        var atEnd = rd.pos + b.length >= source.size;
        var jobs = [], found = [], p = 0;
        while (p < b.length) {
          var len = blockLength(b, p);
          if (len === 0 || (len > 0 && p + len > b.length)) {
            if (atEnd) {
              rd.problem = "the file stops in the middle of a compressed block, at byte " + (rd.pos + p).toLocaleString("en-US") + " of " + source.size.toLocaleString("en-US");
              rd.done = true;
            }
            break;
          }
          if (len < 0 || len < 26) {
            rd.problem = "there is no compressed block at byte " + (rd.pos + p).toLocaleString("en-US") + ", where one should start";
            rd.done = true;
            break;
          }
          found.push(rd.pos + p);
          jobs.push(inflateBlock(b, p, len));
          p += len;
        }
        var parts = await Promise.all(jobs);
        var total = 0, blocks = [], good = [];
        for (var i = 0; i < parts.length; i++) {
          if (!parts[i]) {
            rd.problem = "the compressed block at byte " + found[i].toLocaleString("en-US") + " is damaged (its checksum does not match)";
            rd.done = true;
            break;
          }
          blocks.push({ c: found[i], at: total, size: parts[i].length });
          total += parts[i].length;
          good.push(parts[i]);
        }
        rd.pos += p;
        if (rd.pos >= source.size) rd.done = true;
        var data = new Uint8Array(total), at = 0;
        good.forEach(function(g) { data.set(g, at); at += g.length; });
        return { data: data, blocks: blocks, pos: rd.pos };
      }
    };
    return rd;
  }

  async function hasEofMarker(source) {
    if (source.size < 28) return false;
    var tail = await source.read(source.size - 28, source.size);
    return EOF_MARKER.every(function(v, i) { return tail[i] === v; });
  }

  // A bgzip-compressed text file (.vcf.gz and the like) as text. The
  // browser's own gzip reader stops with an error after the first block.
  async function bgzfText(source, onProgress) {
    var rd = blockReader(source, 0), dec = new TextDecoder(), out = [], part;
    while ((part = await rd.next())) {
      out.push(dec.decode(part.data, { stream: true }));
      if (onProgress) onProgress(part.pos / source.size);
    }
    if (rd.problem) throw new Error(rd.problem);
    out.push(dec.decode());
    return out.join("");
  }

  // ── Records ─────────────────────────────────────────────────────

  // Records in order from a virtual offset (the compressed block's place
  // times 65536, plus the place inside its contents). `each(bytes, p, size)`
  // gets each record's bytes (p: after the length field) and returns false to
  // stop. `end`, when given, is the virtual offset to stop before.
  // Answers { stopped, problem, pos }: pos is how far into the file it read.
  async function eachRecord(source, start, end, each, opts) {
    opts = opts || {};
    var c0 = Math.floor(start / 65536), skip = start - c0 * 65536;
    var endC = end === null || end === undefined ? Infinity : Math.floor(end / 65536);
    var endU = endC === Infinity ? 0 : end - endC * 65536;
    var rd = blockReader(source, c0), carry = null, part;
    while ((part = await rd.next())) {
      var data = part.data, last = false;
      for (var bi = 0; bi < part.blocks.length; bi++) {
        var bl = part.blocks[bi];
        if (bl.c >= endC) {
          data = data.subarray(0, bl.at + (bl.c === endC ? Math.min(endU, bl.size) : 0));
          last = true;
          break;
        }
      }
      if (skip) { data = data.subarray(skip); skip = 0; }
      if (carry && carry.length) {
        var joined = new Uint8Array(carry.length + data.length);
        joined.set(carry);
        joined.set(data, carry.length);
        data = joined;
      }
      var p = 0;
      while (p + 4 <= data.length) {
        var size = u32(data, p);
        if (size < 32 || size > MAX_RECORD) return { stopped: false, problem: "a read has an impossible length, so the file is damaged", pos: part.pos };
        if (p + 4 + size > data.length) break;
        if (each(data, p + 4, size) === false) return { stopped: true, problem: null, pos: part.pos };
        p += 4 + size;
      }
      carry = data.slice(p);
      if (opts.onProgress) opts.onProgress(part.pos);
      if (opts.cancelled && opts.cancelled()) return { stopped: true, cancelled: true, problem: null, pos: part.pos };
      if (last) return { stopped: false, problem: null, pos: part.pos };
    }
    var problem = rd.problem;
    if (!problem && carry && carry.length) problem = "the file stops in the middle of a read";
    return { stopped: false, problem: problem, pos: rd.pos };
  }

  // The header: its text, the reference sequences, and where the reads start.
  async function isBam(source) {
    try {
      var head = await source.read(0, Math.min(source.size, 65536));
      var len = blockLength(head, 0);
      if (!len || len > head.length) return false;
      var b = await inflateBlock(head, 0, len);
      return b[0] === 0x42 && b[1] === 0x41 && b[2] === 0x4D && b[3] === 1;
    } catch (e) { return false; }
  }

  async function openBam(source) {
    var rd = blockReader(source, 0), data = new Uint8Array(0), blocks = [];
    async function need(n) {
      while (data.length < n) {
        var part = await rd.next();
        if (!part) return false;
        var joined = new Uint8Array(data.length + part.data.length);
        joined.set(data);
        joined.set(part.data, data.length);
        part.blocks.forEach(function(b) { blocks.push({ c: b.c, at: b.at + data.length, size: b.size }); });
        data = joined;
      }
      return true;
    }
    var short = function() { return new Error("The BAM header is cut short" + (rd.problem ? ": " + rd.problem : "") + "."); };
    if (source.size === 0) throw new Error("The file is empty (0 bytes).");
    if (!(await need(12))) {
      if (rd.problem && !data.length) throw new Error("This is not a readable BAM file: " + rd.problem + ".");
      throw short();
    }
    if (u32(data, 0) !== 0x014d4142) throw new Error("This is not a BAM file: it does not start with BAM's own marker.");
    var textLen = u32(data, 4);
    if (!(await need(12 + textLen))) throw short();
    var text = new TextDecoder().decode(data.subarray(8, 8 + textLen)).replace(/\0+$/, "");
    var p = 8 + textLen, nRef = u32(data, p), refs = [];
    p += 4;
    for (var i = 0; i < nRef; i++) {
      if (!(await need(p + 4))) throw short();
      var l = u32(data, p);
      if (!(await need(p + 8 + l))) throw short();
      refs.push({ name: latin1.decode(data.subarray(p + 4, p + 4 + l - 1)), length: u32(data, p + 4 + l) });
      p += 8 + l;
    }
    // Where the first read is, as a virtual offset.
    var start = null;
    for (var k = blocks.length - 1; k >= 0; k--) {
      if (blocks[k].at <= p) {
        start = p - blocks[k].at >= blocks[k].size ? (k + 1 < blocks.length ? blocks[k + 1].c : rd.pos) * 65536 : blocks[k].c * 65536 + (p - blocks[k].at);
        break;
      }
    }
    return { text: text, refs: refs, start: start, complete: await hasEofMarker(source) };
  }

  // Two bases per byte, as text.
  var BASES = "=ACMGRSVTWYHKDBN";
  var PAIRS = (function() {
    var t = new Uint16Array(256);
    for (var i = 0; i < 256; i++) t[i] = BASES.charCodeAt(i >> 4) | (BASES.charCodeAt(i & 15) << 8);
    return t;
  })();
  var CIGAR_OPS = "MIDNSHP=X???????";

  var scratch = new Uint8Array(1024);
  function room(n) { if (scratch.length < n) scratch = new Uint8Array(n * 2); return scratch; }

  // A number as C's %g prints it: six digits, no trailing zeros.
  function formatG(x) {
    if (x !== x) return "nan";
    if (x === Infinity) return "inf";
    if (x === -Infinity) return "-inf";
    if (x === 0) return 1 / x < 0 ? "-0" : "0";
    var e = x.toExponential(5), exp = parseInt(e.slice(e.indexOf("e") + 1), 10);
    if (exp < -4 || exp >= 6) {
      var m = e.slice(0, e.indexOf("e"));
      if (m.indexOf(".") !== -1) m = m.replace(/\.?0+$/, "");
      var a = Math.abs(exp);
      return m + "e" + (exp < 0 ? "-" : "+") + (a < 10 ? "0" : "") + a;
    }
    var s = x.toFixed(5 - exp);
    return s.indexOf(".") !== -1 ? s.replace(/\.?0+$/, "") : s;
  }

  var ARRAY_SIZE = { c: 1, C: 1, s: 2, S: 2, i: 4, I: 4, f: 4 };

  // The read's optional tags as SAM text fields, "NM:i:2" and so on. Every
  // type in the specification: A c C s S i I f Z H B, and the d some
  // programs write. Integers are all "i" in SAM. `skipCG` leaves out the CG
  // tag, which holds a CIGAR too long for its usual place.
  function tagFields(b, p, end, skipCG) {
    var out = [];
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var num = function(t, q) {
      switch (t) {
        case "c": return String(dv.getInt8(q));
        case "C": return String(b[q]);
        case "s": return String(dv.getInt16(q, true));
        case "S": return String(dv.getUint16(q, true));
        case "i": return String(dv.getInt32(q, true));
        case "I": return String(dv.getUint32(q, true));
        case "f": return formatG(dv.getFloat32(q, true));
      }
      return "?";
    };
    while (p + 3 <= end) {
      var tag = String.fromCharCode(b[p], b[p + 1]), t = String.fromCharCode(b[p + 2]), skip = skipCG && tag === "CG";
      p += 3;
      if (t === "A") { out.push(tag + ":A:" + String.fromCharCode(b[p])); p += 1; }
      else if (t === "Z" || t === "H") {
        var q = p;
        while (q < end && b[q] !== 0) q++;
        out.push(tag + ":" + t + ":" + utf8(b, p, q));
        p = q + 1;
      } else if (t === "B") {
        var sub = String.fromCharCode(b[p]), n = u32(b, p + 1), w = ARRAY_SIZE[sub];
        if (!w || p + 5 + n * w > end) throw new Error("bad tag " + tag);
        if (!skip) {
          var vals = new Array(n + 1);
          vals[0] = tag + ":B:" + sub;
          for (var i = 0; i < n; i++) vals[i + 1] = num(sub, p + 5 + i * w);
          out.push(vals.join(","));
        }
        p += 5 + n * w;
      } else if (t === "d") { out.push(tag + ":d:" + formatG(dv.getFloat64(p, true))); p += 8; }
      else if (ARRAY_SIZE[t]) { out.push(tag + ":" + (t === "f" ? "f" : "i") + ":" + num(t, p)); p += ARRAY_SIZE[t]; }
      else throw new Error("unknown type " + t + " for tag " + tag);
    }
    return out;
  }
  function utf8(b, s, e) {
    for (var i = s; i < e; i++) if (b[i] > 127) return new TextDecoder().decode(b.subarray(s, e));
    return latin1.decode(b.subarray(s, e));
  }

  // Finds a tag without decoding the others: the place of its type letter.
  function findTag(b, p, end, t0, t1) {
    while (p + 3 <= end) {
      if (b[p] === t0 && b[p + 1] === t1) return p + 2;
      var t = String.fromCharCode(b[p + 2]);
      p += 3;
      if (t === "Z" || t === "H") { while (p < end && b[p] !== 0) p++; p++; }
      else if (t === "B") p += 5 + u32(b, p + 1) * (ARRAY_SIZE[String.fromCharCode(b[p])] || 1);
      else p += t === "A" ? 1 : t === "d" ? 8 : ARRAY_SIZE[t] || 1;
    }
    return -1;
  }

  // Where the CIGAR really is. One with more than 65,535 parts does not fit
  // its 16-bit count, so it is kept in a CG tag and the usual place says
  // "<length of the read>S <length on the reference>N".
  function cigarAt(b, p, size) {
    var nameLen = b[p + 8], n = u16(b, p + 12), seqLen = u32(b, p + 16);
    var at = p + 32 + nameLen;
    if (n === 2 && u32(b, at) === ((seqLen << 4) | 4) >>> 0 && (b[at + 4] & 15) === 3) {
      var cg = findTag(b, at + 8 + ((seqLen + 1) >> 1) + seqLen, p + size, 67, 71);
      if (cg !== -1 && b[cg] === 66 && (b[cg + 1] === 73 || b[cg + 1] === 105)) return { at: cg + 6, n: u32(b, cg + 2), real: true };
    }
    return { at: at, n: n, real: false };
  }

  // Bases on the reference the read covers (M, D, N, = and X).
  function referenceLength(b, cig) {
    var len = 0;
    for (var i = 0; i < cig.n; i++) {
      var v = u32(b, cig.at + i * 4), op = v & 15;
      if (op === 0 || op === 2 || op === 3 || op === 7 || op === 8) len += v >>> 4;
    }
    return len;
  }

  // Where the read ends (0-based, not included), as samtools works it out:
  // a read with no length on the reference counts as one base.
  function recordEnd(b, p, size) {
    var pos = i32(b, p + 4);
    if (u16(b, p + 14) & 4) return pos + 1;
    return pos + (referenceLength(b, cigarAt(b, p, size)) || 1);
  }

  // One read as the 11 SAM fields and a 12th with its tags, separated by
  // spaces. Where a tag itself has a space, `exact` gets the tab-separated
  // text, so the read can be written out as it was.
  function recordRow(b, p, size, refs, exact) {
    var tid = i32(b, p), pos = i32(b, p + 4), nameLen = b[p + 8], mapq = b[p + 9];
    var flag = u16(b, p + 14), seqLen = u32(b, p + 16);
    var mateTid = i32(b, p + 20), matePos = i32(b, p + 24), tlen = i32(b, p + 28);
    var end = p + size, q = p + 32 + nameLen + u16(b, p + 12) * 4;
    var tagsAt = q + ((seqLen + 1) >> 1) + seqLen;
    if (nameLen < 1 || tagsAt > end) throw new Error("a read's fields do not fit its length");
    var name = latin1.decode(b.subarray(p + 32, p + 32 + nameLen - 1));
    var cig = cigarAt(b, p, size), cigar = "";
    for (var i = 0; i < cig.n; i++) {
      var v = u32(b, cig.at + i * 4);
      cigar += (v >>> 4) + CIGAR_OPS.charAt(v & 15);
    }
    var seq = "*", qual = "*";
    if (seqLen) {
      var s = room(seqLen + 1);
      for (i = 0; i < seqLen; i += 2) {
        var two = PAIRS[b[q + (i >> 1)]];
        s[i] = two & 255;
        s[i + 1] = two >> 8;
      }
      seq = latin1.decode(s.subarray(0, seqLen));
      var qAt = q + ((seqLen + 1) >> 1);
      if (b[qAt] !== 255) {
        for (i = 0; i < seqLen; i++) s[i] = b[qAt + i] + 33;
        qual = latin1.decode(s.subarray(0, seqLen));
      }
    }
    var tags = tagsAt < end ? tagFields(b, tagsAt, end, cig.real) : [];
    var refName = function(id) { return id < 0 ? "*" : refs[id] ? refs[id].name : "?" + id; };
    var tagText = tags.join(" ");
    if (exact && tags.length && tagText.split(" ").length !== tags.length) exact(tags.join("\t"));
    return [name || "*", flag, refName(tid), pos + 1, mapq, cigar || "*",
      mateTid < 0 ? "*" : mateTid === tid ? "=" : refName(mateTid), matePos + 1, tlen, seq, qual, tagText];
  }

  // Reads in file order from the start, up to `limit`.
  // { rows, exactTags, complete, problem, pos }
  async function readRecords(source, bam, opts) {
    opts = opts || {};
    var rows = [], exact = {}, limit = opts.limit || Infinity, bad = null, more = false;
    var res = await eachRecord(source, bam.start, null, function(b, p, size) {
      if (rows.length >= limit) { more = true; return false; }
      try { rows.push(recordRow(b, p, size, bam.refs, function(t) { exact[rows.length] = t; })); }
      catch (e) { bad = "read " + (rows.length + 1).toLocaleString("en-US") + " is damaged (" + e.message + ")"; return false; }
    }, opts);
    return { rows: rows, exactTags: exact, complete: !more && !bad && !res.problem && !res.cancelled, problem: bad || res.problem, pos: res.pos };
  }

  // ── The index (.bai) ────────────────────────────────────────────

  var LAST_BIN = 37450; // holds counts, not reads

  function voffset(b, p) {
    var v = u32(b, p + 4) * 4294967296 + u32(b, p);
    if (v > Number.MAX_SAFE_INTEGER) throw new Error("The index points past 137 GB, which BioPeek cannot use.");
    return v;
  }

  function parseBai(b) {
    if (b.length < 8 || u32(b, 0) !== 0x01494142) throw new Error("This is not a .bai index: it does not start with BAI's own marker.");
    var short = function() { throw new Error("The .bai index is cut short."); };
    var p = 4, nRef = u32(b, p), refs = [];
    p += 4;
    for (var r = 0; r < nRef; r++) {
      if (p + 4 > b.length) short();
      var nBin = u32(b, p), ref = { bins: new Map(), linear: null, mapped: null, unmapped: null };
      p += 4;
      for (var i = 0; i < nBin; i++) {
        if (p + 8 > b.length) short();
        var bin = u32(b, p), n = u32(b, p + 4);
        p += 8;
        if (p + n * 16 > b.length) short();
        if (bin === LAST_BIN) {
          if (n === 2) { ref.mapped = voffset(b, p + 16); ref.unmapped = voffset(b, p + 24); }
        } else {
          var chunks = new Array(n);
          for (var k = 0; k < n; k++) chunks[k] = [voffset(b, p + k * 16), voffset(b, p + k * 16 + 8)];
          ref.bins.set(bin, chunks);
        }
        p += n * 16;
      }
      if (p + 4 > b.length) short();
      var nInt = u32(b, p);
      p += 4;
      if (p + nInt * 8 > b.length) short();
      ref.linear = new Array(nInt);
      for (var j = 0; j < nInt; j++) ref.linear[j] = voffset(b, p + j * 8);
      p += nInt * 8;
      refs.push(ref);
    }
    // `last`: the furthest place in the file the index points to
    var last = 0;
    refs.forEach(function(r) { r.bins.forEach(function(chunks) { chunks.forEach(function(c) { last = Math.max(last, Math.floor(c[1] / 65536)); }); }); });
    return { refs: refs, last: last, unplaced: p + 8 <= b.length ? voffset(b, p) : null };
  }

  // Reads in the whole file, from the index's own counts; null when it has none.
  function indexTotal(index) {
    if (index.unplaced === null) return null;
    var n = index.unplaced;
    index.refs.forEach(function(r) { if (r.mapped !== null) n += r.mapped + r.unmapped; });
    return n;
  }

  // The bins that can hold a read overlapping [beg, end) (the specification's reg2bins).
  function binsFor(beg, end) {
    var list = [0];
    end--;
    [[1, 26], [9, 23], [73, 20], [585, 17], [4681, 14]].forEach(function(l) {
      for (var k = l[0] + (beg >> l[1]); k <= l[0] + (end >> l[1]); k++) list.push(k);
    });
    return list;
  }

  function chunksFor(index, tid, beg, end) {
    var ref = index.refs[tid];
    if (!ref) return [];
    end = Math.min(end, 536870912); // what a .bai can describe
    if (beg >= end) return [];
    var w = beg >> 14;
    var min = ref.linear.length ? ref.linear[Math.min(w, ref.linear.length - 1)] : 0;
    var chunks = [];
    if (end - beg > 134217728) ref.bins.forEach(function(c) { chunks = chunks.concat(c); });
    else binsFor(beg, end).forEach(function(bin) { var c = ref.bins.get(bin); if (c) chunks = chunks.concat(c); });
    chunks = chunks.filter(function(c) { return c[1] > min; }).sort(function(a, b) { return a[0] - b[0]; });
    var out = [];
    chunks.forEach(function(c) {
      var last = out[out.length - 1];
      if (last && c[0] <= last[1]) { if (c[1] > last[1]) last[1] = c[1]; }
      else out.push([c[0], c[1]]);
    });
    return out;
  }

  // How much of the file would be read for a region.
  function regionBytes(index, tid, beg, end) {
    return chunksFor(index, tid, beg, end).reduce(function(n, c) {
      return n + Math.floor(c[1] / 65536) - Math.floor(c[0] / 65536);
    }, 0);
  }

  // Reads overlapping [beg, end) on reference tid (0-based, end not
  // included), as `samtools view file region` gives them. For drawing:
  // `skip` leaves out reads with any of those flags, `onBlock(start, end)`
  // gets each stretch aligned to the reference (M, = and X), and `keep` is
  // how many reads to make rows of (`kept` is then false if there were more).
  async function readRegion(source, bam, index, tid, beg, end, opts) {
    opts = opts || {};
    var rows = [], exact = {}, limit = opts.limit || Infinity, more = false, past = false, bad = null, problem = null, n = 0, kept = true;
    var chunks = chunksFor(index, tid, beg, end);
    for (var i = 0; i < chunks.length && !past && !more && !bad; i++) {
      var res = await eachRecord(source, chunks[i][0], chunks[i][1], function(b, p, size) {
        var t = i32(b, p), pos = i32(b, p + 4);
        if (t !== tid || pos >= end) { past = true; return false; }
        if (pos < beg && recordEnd(b, p, size) <= beg) return;
        if (n >= limit) { more = true; return false; }
        n++;
        if (opts.skip && (u16(b, p + 14) & opts.skip)) return;
        if (opts.onBlock) {
          var cig = cigarAt(b, p, size), at = pos;
          for (var k = 0; k < cig.n; k++) {
            var v = u32(b, cig.at + k * 4), op = v & 15, len = v >>> 4;
            if (op === 0 || op === 7 || op === 8) { opts.onBlock(at, at + len); at += len; }
            else if (op === 2 || op === 3) at += len;
          }
        }
        if (opts.keep !== undefined && rows.length >= opts.keep) { kept = false; return; }
        try { rows.push(recordRow(b, p, size, bam.refs, function(x) { exact[rows.length] = x; })); }
        catch (e) { bad = "a read is damaged (" + e.message + ")"; return false; }
      }, opts);
      if (res.cancelled) return { rows: rows, exactTags: exact, complete: false, cancelled: true, problem: null };
      if (res.problem) { problem = res.problem; break; }
    }
    return { rows: rows, exactTags: exact, complete: !more && !bad && !problem, problem: bad || problem, kept: kept };
  }

  // ── Counts over the whole file ──────────────────────────────────

  // The numbers of `samtools flagstat`, as [QC passed, QC failed] pairs.
  async function flagstat(source, bam, opts) {
    var keys = ["total", "primary", "secondary", "supplementary", "duplicates", "primaryDuplicates", "mapped", "primaryMapped",
      "paired", "read1", "read2", "properlyPaired", "withMateMapped", "singletons", "mateOtherChrom", "mateOtherChromMapq5"];
    var s = {};
    keys.forEach(function(k) { s[k] = [0, 0]; });
    var res = await eachRecord(source, bam.start, null, function(b, p) {
      var flag = u16(b, p + 14), w = flag & 512 ? 1 : 0;
      s.total[w]++;
      if (!(flag & 4)) s.mapped[w]++;
      if (flag & 1024) s.duplicates[w]++;
      if (flag & 256) { s.secondary[w]++; return; }
      if (flag & 2048) { s.supplementary[w]++; return; }
      s.primary[w]++;
      if (!(flag & 4)) s.primaryMapped[w]++;
      if (flag & 1024) s.primaryDuplicates[w]++;
      if (!(flag & 1)) return;
      s.paired[w]++;
      if ((flag & 2) && !(flag & 4)) s.properlyPaired[w]++;
      if (flag & 64) s.read1[w]++;
      if (flag & 128) s.read2[w]++;
      if ((flag & 8) && !(flag & 4)) s.singletons[w]++;
      if (!(flag & 4) && !(flag & 8)) {
        s.withMateMapped[w]++;
        if (i32(b, p + 20) !== i32(b, p)) {
          s.mateOtherChrom[w]++;
          if (b[p + 9] >= 5) s.mateOtherChromMapq5[w]++;
        }
      }
    }, opts);
    return { counts: s, problem: res.problem, cancelled: !!res.cancelled };
  }

  // ── Regions ─────────────────────────────────────────────────────

  // Reads as SAM lines, with the tags exactly as they were.
  function samLine(row, exactTags) {
    var fixed = row.slice(0, 11).join("\t");
    var tags = exactTags !== undefined ? exactTags : row[11] ? String(row[11]).replace(/ /g, "\t") : "";
    return tags ? fixed + "\t" + tags : fixed;
  }

  var api = {
    fileSource: fileSource, isBgzf: isBgzf, isBam: isBam, bgzfText: bgzfText, blockReader: blockReader, openBam: openBam, readRecords: readRecords,
    parseBai: parseBai, indexTotal: indexTotal, readRegion: readRegion, regionBytes: regionBytes, flagstat: flagstat,
    samLine: samLine, formatG: formatG
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekBam = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
