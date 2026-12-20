// Genome tracks: the open tabs that have positions, one under another on one
// coordinate axis. viewer.js calls mount(); the rest of the work (finding
// rows by place, gene models, read shapes, coverage) has no page in it, so
// tests/unit/tracks.test.js can run it in Node.
//
// Inside this file places are 0-based with the end not included, as in BED;
// everything shown to a person is 1-based with both ends included, as in
// VCF, GFF and samtools.
(function(root) {
  "use strict";
  var core = typeof module !== "undefined" && module.exports ? require("./viewer-core.js") : root.BioPeekCore;

  // ── What a file says about its reference ────────────────────────

  // The assembly a file names, if any, and the sequence lengths it gives.
  // Nothing is guessed: most BED files, for instance, do not say.
  function statedReference(format, header) {
    var lengths = new Map(), names = new Set(), m;
    var base = function(p) { return p.trim().replace(/^<?(?:file:\/*)?/, "").replace(/>$/, "").split(/[\\/]/).pop(); };
    String(header || "").split(/\r?\n/).forEach(function(line) {
      if (format === "sam") {
        if (line.slice(0, 3) !== "@SQ") return;
        var sn = line.match(/\tSN:([^\t]+)/), ln = line.match(/\tLN:(\d+)/), as = line.match(/\tAS:([^\t]+)/);
        if (sn && ln) lengths.set(sn[1], Number(ln[1]));
        if (as) names.add(as[1]);
      } else if (format === "vcf") {
        if ((m = line.match(/^##reference=(.+)/))) names.add(base(m[1]));
        else if (/^##contig=</.test(line)) {
          var id = line.match(/[<,]ID=([^,>]+)/), len = line.match(/[<,]length=(\d+)/), asm = line.match(/[<,]assembly="?([^,">]+)/);
          if (id && len) lengths.set(id[1], Number(len[1]));
          if (asm) names.add(asm[1]);
        }
      } else if (format === "gff") {
        if ((m = line.match(/^#[!#]genome-build\s+(.+)/))) names.add(m[1].trim());
        else if ((m = line.match(/^##sequence-region\s+(\S+)\s+\d+\s+(\d+)/))) lengths.set(m[1], Number(m[2]));
      } else if (format === "bed") {
        if (/^(track|browser)\b/.test(line) && (m = line.match(/\bdb="?([^\s"]+)/))) names.add(m[1]);
      }
    });
    return { assembly: Array.from(names).slice(0, 3).join(", "), lengths: lengths };
  }

  // ── Finding rows by place ───────────────────────────────────────

  // Items ({ start, end, ... }) in order, with the furthest end so far, so
  // those overlapping a window are found without looking at every one.
  function placeIndex(items) {
    items.sort(function(a, b) { return a.start - b.start || b.end - a.end; });
    var far = new Float64Array(items.length), max = -Infinity;
    for (var i = 0; i < items.length; i++) { if (items[i].end > max) max = items[i].end; far[i] = max; }
    return { items: items, far: far, end: items.length ? max : 0 };
  }
  function firstAt(n, test) {
    var lo = 0, hi = n;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (test(mid)) hi = mid; else lo = mid + 1; }
    return lo;
  }
  function overlapping(ix, start, end) {
    var out = [];
    if (!ix) return out;
    for (var i = firstAt(ix.items.length, function(k) { return ix.far[k] > start; }); i < ix.items.length && ix.items[i].start < end; i++) {
      if (ix.items[i].end > start) out.push(ix.items[i]);
    }
    return out;
  }

  function bySequence(items) {
    var per = new Map();
    items.forEach(function(it) { var a = per.get(it.seq); if (a) a.push(it); else per.set(it.seq, [it]); });
    per.forEach(function(list, name) { per.set(name, placeIndex(list)); });
    return per;
  }

  // ── Gene models (GFF3, GTF) ─────────────────────────────────────

  var PART = /^(CDS|exon|UTR|[53]UTR|(five|three)_prime_UTR)$/i;
  var NOT_DRAWN = /^(region|chromosome|supercontig|scaffold|contig|start_codon|stop_codon|Selenocysteine|five_prime_cis_splice_site|three_prime_cis_splice_site|intron)$/i;

  var attrRe = {};
  function attribute(text, key) {
    var re = attrRe[key] || (attrRe[key] = new RegExp("(?:^|;)\\s*" + key + '(?:=|\\s+)"?([^";]*)'));
    var m = re.exec(text);
    if (!m || !m[1]) return "";
    if (m[1].indexOf("%") === -1) return m[1].trim();
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  }

  // Genes and transcripts with their exons and coding parts. A part belongs
  // to its Parent (GFF3) or transcript_id (GTF); parts whose transcript has
  // no line of its own, as in some GTF files, make one.
  function geneModels(rows) {
    var items = [], byId = new Map(), parts = [], undrawn = 0;
    rows.forEach(function(r, i) {
      var type = r[2], attrs = r[8] || "", start = r[3] - 1, end = r[4];
      if (!(end > start)) return;
      var gtf = attrs.indexOf("=") === -1 || /^\s*\w+\s+"/.test(attrs);
      if (PART.test(type)) {
        var parents = gtf ? [attribute(attrs, "transcript_id")] : attribute(attrs, "Parent").split(",");
        parts.push({ row: i, seq: r[0], start: start, end: end, strand: r[6], cds: /^cds$/i.test(type), type: type, attrs: attrs, parents: parents, gtf: gtf });
        return;
      }
      if (NOT_DRAWN.test(type)) { undrawn++; return; }
      var isTranscript = gtf && /transcript|RNA/i.test(type) && attribute(attrs, "transcript_id");
      var id = gtf ? (isTranscript ? attribute(attrs, "transcript_id") : "gene " + attribute(attrs, "gene_id")) : attribute(attrs, "ID");
      var parent = gtf ? (isTranscript ? "gene " + attribute(attrs, "gene_id") : "") : attribute(attrs, "Parent").split(",")[0];
      var name = gtf
        ? (isTranscript ? attribute(attrs, "transcript_name") || attribute(attrs, "transcript_id") : attribute(attrs, "gene_name") || attribute(attrs, "gene_id"))
        : attribute(attrs, "Name") || attribute(attrs, "gene_name") || attribute(attrs, "gene") || attribute(attrs, "locus_tag") || attribute(attrs, "ID").replace(/^\w+:/, "");
      var it = { row: i, seq: r[0], start: start, end: end, strand: r[6], type: type, name: name, parts: [], parent: parent, children: 0 };
      items.push(it);
      if (id) byId.set(r[0] + "\t" + id, it);
    });
    parts.forEach(function(p) {
      var found = false;
      p.parents.forEach(function(id) {
        if (!id) return;
        var key = p.seq + "\t" + id, it = byId.get(key);
        if (!it && p.gtf) {
          it = { row: p.row, seq: p.seq, start: p.start, end: p.end, strand: p.strand, type: "transcript", name: attribute(p.attrs, "gene_name") || id, parts: [], parent: "gene " + attribute(p.attrs, "gene_id"), children: 0 };
          items.push(it);
          byId.set(key, it);
        }
        if (!it) return;
        it.start = Math.min(it.start, p.start);
        it.end = Math.max(it.end, p.end);
        it.parts.push(p);
        found = true;
      });
      if (!found) items.push({ row: p.row, seq: p.seq, start: p.start, end: p.end, strand: p.strand, type: p.type, name: attribute(p.attrs, "Name") || attribute(p.attrs, "gene") || attribute(p.attrs, "locus_tag") || attribute(p.attrs, "ID"), parts: [], parent: "", children: 0 });
    });
    items.forEach(function(it) {
      var up = it.parent && byId.get(it.seq + "\t" + it.parent);
      it.top = !up;
      if (up) up.children++;
    });
    return { items: items, undrawn: undrawn };
  }

  // A BED row with its blocks (columns 10 to 12) and its thick part.
  function bedItem(r, i) {
    var it = { row: i, seq: r[0], start: r[1], end: Math.max(r[2], r[1] + 1), strand: r[5] === "+" || r[5] === "-" ? r[5] : "", name: r[3] === "." ? "" : String(r[3] === undefined ? "" : r[3]), type: "", parts: [], top: true, children: 0 };
    var sizes = r.length >= 12 && String(r[10]).split(",").map(Number), starts = sizes && String(r[11]).split(",").map(Number);
    var n = sizes ? Number(r[9]) : 0;
    if (!(n > 0) || sizes.length < n || starts.length < n) return it;
    var thickStart = Number(r[6]), thickEnd = Number(r[7]);
    for (var b = 0; b < n; b++) {
      var s = r[1] + starts[b], e = s + sizes[b];
      if (!(e > s)) continue;
      it.parts.push({ start: s, end: e, cds: false });
      var ts = Math.max(s, thickStart), te = Math.min(e, thickEnd);
      if (te > ts) it.parts.push({ start: ts, end: te, cds: true });
    }
    return it;
  }

  // Lanes so that drawn items do not touch: for each item, its lane, or -1
  // past `most`. `width` gives an item's end with its label, in bases.
  function packLanes(items, gap, most, endOf) {
    var ends = [], lanes = [], left = 0;
    items.forEach(function(it, i) {
      for (var l = 0; l < ends.length; l++) if (ends[l] <= it.start) break;
      if (l >= most) { lanes[i] = -1; left++; return; }
      ends[l] = (endOf ? Math.max(endOf(it), it.end) : it.end) + gap;
      lanes[i] = l;
    });
    return { lanes: lanes, used: ends.length, left: left };
  }

  // ── Reads ───────────────────────────────────────────────────────

  // What samtools depth counts by default: not unmapped, secondary, failed
  // QC or duplicate.
  var NOT_COUNTED = 4 | 256 | 512 | 1024;

  // A read's aligned blocks, gaps, insertions and mismatches along the
  // reference. Mismatches come from X in the CIGAR or from the MD tag;
  // `known` is false when the read has neither.
  function readShape(pos, cigar, seq, md) {
    var re = /(\d+)([MIDNSHP=X])/g, m, at = pos, q = 0;
    var s = { start: pos, end: pos, blocks: [], deletions: [], skips: [], insertions: [], mismatches: [], known: !!md || /[=X]/.test(cigar) };
    var hasSeq = seq && seq !== "*", along = []; // along: reference bases MD speaks of, as [ref, read or -1, length]
    while ((m = re.exec(cigar))) {
      var n = Number(m[1]), op = m[2];
      if (op === "M" || op === "=" || op === "X") {
        var last = s.blocks[s.blocks.length - 1];
        if (last && last[1] === at) last[1] = at + n; else s.blocks.push([at, at + n]);
        if (op === "X" && !md) for (var i = 0; i < n; i++) s.mismatches.push([at + i, hasSeq ? seq.charAt(q + i) : "N"]);
        along.push([at, q, n]);
        at += n; q += n;
      } else if (op === "D") { s.deletions.push([at, at + n]); along.push([at, -1, n]); at += n; }
      else if (op === "N") { s.skips.push([at, at + n]); at += n; }
      else if (op === "I") { s.insertions.push([at, n]); q += n; }
      else if (op === "S") q += n;
    }
    s.end = Math.max(at, pos + 1);
    if (md) {
      var k = 0, off = 0; // in `along`
      var step = function(n, bad) {
        while (n > 0 && k < along.length) {
          var a = along[k], take = Math.min(n, a[2] - off);
          if (bad && a[1] >= 0) for (var j = 0; j < take; j++) s.mismatches.push([a[0] + off + j, hasSeq ? seq.charAt(a[1] + off + j) : "N"]);
          off += take; n -= take;
          if (off === a[2]) { k++; off = 0; }
        }
      };
      (md.match(/\d+|\^[A-Za-z]+|[A-Za-z]/g) || []).forEach(function(t) {
        if (/\d/.test(t)) step(Number(t)); else if (t.charAt(0) === "^") step(t.length - 1); else step(1, true);
      });
    }
    s.along = along;
    return s;
  }

  // A read's mismatches against a reference sequence, for reads with
  // neither an MD tag nor =/X in their CIGAR: each aligned base that differs
  // from the reference's (N on either side is no mismatch). refAt(pos) is
  // the reference's base at 0-based pos, or "" past its end.
  function refMismatches(s, seq, refAt) {
    var out = [];
    if (!seq || seq === "*") return out;
    s.along.forEach(function(a) {
      if (a[1] < 0) return;
      for (var j = 0; j < a[2]; j++) {
        var r = String(refAt(a[0] + j)).toUpperCase(), q = seq.charAt(a[1] + j).toUpperCase();
        if (r && q && r !== q && r !== "N" && q !== "N") out.push([a[0] + j, q]);
      }
    });
    return out;
  }

  // Mean depth in `bins` bins of `size` bases from `start`, from the aligned
  // blocks ([starts], [ends]) of the reads counted.
  function depthBins(starts, ends, count, start, size, bins) {
    var stop = start + size * bins, partial = new Float64Array(bins), full = new Float64Array(bins + 1);
    for (var i = 0; i < count; i++) {
      var s = Math.max(starts[i], start), e = Math.min(ends[i], stop);
      if (e <= s) continue;
      var b0 = Math.floor((s - start) / size), b1 = Math.floor((e - 1 - start) / size);
      if (b0 === b1) { partial[b0] += e - s; continue; }
      partial[b0] += start + (b0 + 1) * size - s;
      partial[b1] += e - (start + b1 * size);
      full[b0 + 1]++;
      full[b1]--;
    }
    var out = new Float64Array(bins), run = 0;
    for (var b = 0; b < bins; b++) { run += full[b]; out[b] = run + partial[b] / size; }
    return out;
  }

  function Blocks() { this.starts = new Int32Array(1024); this.ends = new Int32Array(1024); this.n = 0; }
  Blocks.prototype.add = function(s, e) {
    if (this.n === this.starts.length) {
      var a = new Int32Array(this.n * 2), b = new Int32Array(this.n * 2);
      a.set(this.starts); b.set(this.ends);
      this.starts = a; this.ends = b;
    }
    this.starts[this.n] = s;
    this.ends[this.n++] = e;
  };

  function readItem(r, i) {
    var flag = r[1], pos = r[3] - 1;
    if (flag & 4 || pos < 0 || r[2] === "*") return null;
    return { row: i, seq: r[2], start: pos, end: pos + Math.max(1, core.cigarSpan(r[5])), name: r[0], flag: flag, strand: flag & 16 ? "-" : "+", sam: r };
  }
  function shapeOf(it) {
    if (it.shape) return it.shape;
    var md = /(?:^| )MD:Z:(\S+)/.exec(it.sam[11] || "");
    return (it.shape = readShape(it.start, it.sam[5], it.sam[9], md && md[1]));
  }
  // The blocks to count, from every loaded read on one sequence.
  function countedBlocks(ix) {
    if (ix.blocks) return ix.blocks;
    var b = new Blocks(), re = /(\d+)([MDN=X])/g, m;
    ix.items.forEach(function(it) {
      if (it.flag & NOT_COUNTED) return;
      var at = it.start;
      re.lastIndex = 0;
      while ((m = re.exec(it.sam[5]))) {
        var n = Number(m[1]);
        if (m[2] !== "D" && m[2] !== "N") b.add(at, at + n);
        at += n;
      }
    });
    return (ix.blocks = b);
  }

  // ── A file made ready ───────────────────────────────────────────

  // `file`: { format, subtype, rows, header, refs } where refs, for a BAM,
  // are its header's sequences.
  function prepare(file) {
    var f = file.format, t = { kind: f === "vcf" ? "variants" : f === "sam" ? "reads" : file.subtype === "bedgraph" ? "signal" : "features" };
    var ref = statedReference(f, file.header), items = [];
    t.assembly = ref.assembly;
    t.lengths = ref.lengths;
    if (f === "sam") file.rows.forEach(function(r, i) { var it = readItem(r, i); if (it) items.push(it); });
    else if (f === "vcf") file.rows.forEach(function(r, i) {
      if (isFinite(r[1])) items.push({ row: i, seq: r[0], start: r[1] - 1, end: r[1] - 1 + Math.max(1, String(r[3]).length), name: r[2] === "." ? "" : r[2], ref: r[3], alt: r[4], filter: r[6] });
    });
    else if (f === "gff") { var g = geneModels(file.rows); items = g.items; t.undrawn = g.undrawn; }
    else file.rows.forEach(function(r, i) {
      if (!isFinite(r[1]) || !isFinite(r[2])) return;
      if (t.kind === "signal") items.push({ row: i, seq: r[0], start: r[1], end: r[2], value: r[3] });
      else {
        var it = bedItem(r, i);
        if (file.subtype === "narrowpeak" && r[9] >= 0) it.summit = r[1] + r[9];
        items.push(it);
      }
    });
    t.per = bySequence(items);
    t.names = Array.from(new Set((file.refs || []).map(function(r) { return r.name; }).concat(Array.from(t.per.keys()), f === "sam" ? Array.from(ref.lengths.keys()) : [])));
    t.match = core.sequenceMatcher(t.names);
    return t;
  }

  // Every sequence the files have, the first file's names first. Another
  // file's sequence is added only when no name already there is its match.
  function allSequences(tracks) {
    var names = [];
    tracks.forEach(function(t) {
      var match = core.sequenceMatcher(names);
      names = names.concat(t.names.filter(function(n) { var c = match(n); return c === null || t.match(c) !== n; }));
    });
    return Array.from(new Set(names));
  }

  // Features and variants by name: an exact match first (any case), then
  // names that begin with what was typed.
  function findNames(tracks, text, most) {
    var q = text.trim().toLowerCase(), exact = [], starts = [];
    if (!q) return [];
    tracks.forEach(function(t, ti) {
      if (t.kind === "reads" || t.kind === "signal") return;
      t.per.forEach(function(ix) {
        ix.items.forEach(function(it) {
          if (!it.name) return;
          var n = it.name.toLowerCase();
          if (n === q) exact.push({ track: ti, item: it });
          else if (starts.length < 200 && n.slice(0, q.length) === q) starts.push({ track: ti, item: it });
        });
      });
    });
    // A gene before its transcripts of the same name
    exact.sort(function(a, b) { return (b.item.top === true) - (a.item.top === true); });
    starts.sort(function(a, b) { return a.item.name.length - b.item.name.length || (a.item.name < b.item.name ? -1 : 1); });
    return exact.concat(starts).slice(0, most || 20);
  }

  // Before tracks are drawn together: the assemblies they state, when these
  // differ or only some say. "" when they agree or none says.
  function assemblyWarning(tracks) {
    var by = new Map(), unstated = [];
    tracks.forEach(function(t) {
      var a = String(t.assembly || "").trim();
      if (!a) { unstated.push(t.file.label); return; }
      var k = a.toLowerCase().replace(/^(grch|hg)(\d+).*$/, function(m, p, n) { return { "37": "hg19", "19": "hg19", "38": "hg38" }[n] || m; });
      if (!by.has(k)) by.set(k, { name: a, files: [] });
      by.get(k).files.push(t.file.label);
    });
    var list = Array.from(by.values());
    if (list.length > 1) return "These files state different assemblies: " + list.map(function(x) { return x.name + " (" + x.files.join(", ") + ")"; }).join("; ") + ". Positions on one are not positions on the other.";
    if (list.length === 1 && unstated.length) return list[0].name + " is stated by " + list[0].files.join(", ") + "; " + unstated.join(", ") + (unstated.length === 1 ? " does" : " do") + " not say. Check they are on the same assembly.";
    return "";
  }

  function placeText(name, start, end) {
    return name + ":" + (Math.floor(start) + 1).toLocaleString("en-US") + "-" + Math.max(Math.floor(start) + 1, Math.ceil(end)).toLocaleString("en-US");
  }

  // Round steps for the ruler: 1, 2 or 5 times a power of ten.
  function rulerStep(span, most) {
    var raw = span / most, p = Math.pow(10, Math.floor(Math.log10(raw)));
    var step = raw <= p ? p : raw <= 2 * p ? 2 * p : raw <= 5 * p ? 5 * p : 10 * p;
    return Math.max(1, step);
  }

  var api = {
    statedReference: statedReference, placeIndex: placeIndex, overlapping: overlapping, geneModels: geneModels,
    bedItem: bedItem, packLanes: packLanes, readShape: readShape, refMismatches: refMismatches, assemblyWarning: assemblyWarning, depthBins: depthBins, prepare: prepare,
    countedBlocks: countedBlocks, allSequences: allSequences, findNames: findNames, placeText: placeText, rulerStep: rulerStep, Blocks: Blocks
  };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekTracks = api;

  // ── The view ────────────────────────────────────────────────────

  var READ_LANES = 60, FEATURE_LANES = 10, SHOW_EACH = 2000;
  var READS_IN_VIEW = 4000, MOST_BYTES = 25 * 1024 * 1024, KEEP_READS = 20000;

  function colours() {
    var css = getComputedStyle(document.documentElement), dark = document.documentElement.classList.contains("dark");
    var v = function(n) { return css.getPropertyValue("--vw-" + n).trim(); };
    var cb = document.documentElement.classList.contains("vw-cb-bases");
    return {
      bg: v("bg"), panel: v("panel"), border: v("border"), text: v("text"), dim: v("text-dim"), accent: v("accent"), amber: v("amber"),
      // Okabe-Ito blue and orange, darker on white
      forward: dark ? "#56b4e9" : "#0072b2", reverse: dark ? "#e69f00" : "#a85600",
      A: cb ? (dark ? "#56b4e9" : "#005f96") : v("green"), C: cb ? (dark ? "#f0e442" : "#6b5500") : (dark ? "#60a5fa" : "#1d4ed8"),
      G: cb ? (dark ? "#e08bc0" : "#9a3d74") : v("amber"), T: cb ? (dark ? "#ff8c4a" : "#a63a00") : v("red"), N: v("text-dim"),
      mono: "12px " + v("mono"), small: "11px " + v("mono")
    };
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // o: { files: [{ id, label, format, subtype, rows, header, refs, index, note }], active,
  //      state, cache (WeakMap), bam, showRow(id, row), showRegion(id, place), toast }
  // state is kept by the caller, so every tab shows the same place.
  api.mount = function(container, o) {
    var S = o.state, dead = false, hover = null, frame = 0, raf = 0;
    var tracks = o.files.map(function(f) {
      var t = o.cache.get(f.rows);
      if (!t) { t = prepare(f); o.cache.set(f.rows, t); }
      t = Object.create(t);
      t.file = f;
      return t;
    });
    var first = tracks[o.active] || tracks[0];
    var sequences = allSequences([first].concat(tracks.filter(function(t) { return t !== first; })));
    // Kept between visits by file name: order, hidden tracks, colours, the
    // shared signal scale and named regions
    S.order = S.order || []; S.hidden = S.hidden || []; S.colours = S.colours || {}; S.named = S.named || [];
    var keyOf = function(t) { return t.file.label; };
    var rank = function(t) { var k = S.order.indexOf(keyOf(t)); return k === -1 ? 1e6 + tracks.indexOf(t) : k; };
    tracks = tracks.slice().sort(function(a, b) { return rank(a) - rank(b); });
    var signals = tracks.filter(function(t) { return t.kind === "signal"; }).length;
    var asmWarning = assemblyWarning(tracks);

    // ── Page parts ──
    var wrap = el("div", "vw-tk");
    var bar = el("div", "vw-tk-bar");
    var select = el("select", "vw-tk-seq");
    select.setAttribute("aria-label", "Sequence");
    sequences.slice(0, 3000).forEach(function(n) { var op = el("option", "", n); op.value = n; select.appendChild(op); });
    var box = el("input", "vw-tk-go");
    box.type = "text";
    box.placeholder = "Region or gene name";
    box.setAttribute("aria-label", "Go to a region or find a name");
    box.setAttribute("role", "combobox");
    box.setAttribute("aria-expanded", "false");
    box.setAttribute("aria-controls", "vw-tk-found");
    box.setAttribute("autocomplete", "off");
    var found = el("div", "vw-tk-found");
    found.id = "vw-tk-found";
    found.setAttribute("role", "listbox");
    found.hidden = true;
    var goWrap = el("div", "vw-tk-gowrap");
    goWrap.appendChild(box);
    goWrap.appendChild(found);
    var place = el("span", "vw-tk-place");
    place.setAttribute("aria-live", "polite");
    var button = function(text, label, run) {
      var b = el("button", "vw-tbtn", text);
      b.type = "button";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.addEventListener("click", run);
      bar.appendChild(b);
      return b;
    };
    bar.appendChild(select);
    bar.appendChild(goWrap);
    button("←", "Move left", function() { pan(-0.5); }).classList.add("vw-extra"); // a finger does this
    button("→", "Move right", function() { pan(0.5); }).classList.add("vw-extra");
    button("−", "Zoom out", function() { zoom(2); });
    button("+", "Zoom in", function() { zoom(0.5); });
    button("Whole sequence", "Show the whole sequence", function() { go(S.seq, 0, lengthOf(S.seq)); });
    bar.appendChild(place);
    if (o.addTrack) button("+ Add track", "Open more files to draw here", function() { o.addTrack(); });
    var sameScale = null;
    if (signals > 1) {
      sameScale = button("Same scale", "Draw every signal track on one value scale", function() {
        S.shared = !S.shared;
        sameScale.setAttribute("aria-pressed", S.shared ? "true" : "false");
        redraw();
      });
      sameScale.setAttribute("aria-pressed", S.shared ? "true" : "false");
      sameScale.classList.add("vw-tk-toggle");
    }
    button("Name region", "Give the region shown a name, to come back to and to see in pictures", function() {
      if (!o.ask) return;
      o.ask({ title: "Name this region", label: "Name of " + placeText(S.seq, S.start, S.end), ok: "Name it",
        check: function(v) { return v.trim() ? "" : "Give it a name."; } }, function(v) {
        S.named.push({ name: v.trim(), seq: S.seq, start: Math.floor(S.start), end: Math.ceil(S.end) });
        fillNamed();
        redraw();
      });
    });
    var named = el("select", "vw-tk-named");
    named.setAttribute("aria-label", "Named regions");
    named.addEventListener("change", function() {
      var n = S.named[Number(named.value)];
      if (n) go(n.seq, n.start, n.end);
    });
    bar.appendChild(named);
    var forget = button("Forget", "Forget the chosen region's name", function() {
      var k = Number(named.value);
      if (!(k >= 0)) return;
      S.named.splice(k, 1);
      fillNamed();
      redraw();
    });
    function fillNamed() {
      named.innerHTML = "";
      var head = el("option", "", S.named.length ? "Named regions (" + S.named.length + ")" : "");
      head.value = "";
      named.appendChild(head);
      S.named.forEach(function(n, k) { var op = el("option", "", n.name + " \u2013 " + placeText(n.seq, n.start, n.end)); op.value = k; named.appendChild(op); });
      named.hidden = forget.hidden = !S.named.length;
    }
    fillNamed();
    var showHidden = button("", "Show the hidden tracks again", function() { S.hidden = []; rows.forEach(function(r) { r.node.hidden = false; }); syncHidden(); redraw(); });
    function syncHidden() {
      var n = rows.filter(function(r) { return r.node.hidden; }).length;
      showHidden.textContent = "Show hidden (" + n + ")";
      showHidden.hidden = !n;
    }
    var saveBtn = button("Save \u25be", "Save the tracks as a picture", function() {});
    if (core && core.saveMenu) core.saveMenu(saveBtn, core.pngChoices(savePng));
    wrap.appendChild(bar);
    var notice = el("div", "vw-tk-notice");
    notice.setAttribute("role", "status");
    wrap.appendChild(notice);
    var asmNote = el("div", "vw-tk-asmnote", asmWarning);
    asmNote.hidden = !asmWarning;
    wrap.appendChild(asmNote);

    var area = el("div", "vw-tk-area");
    area.tabIndex = 0;
    area.setAttribute("role", "group");
    area.setAttribute("aria-label", "Genome tracks. Left and right arrows move, plus and minus zoom, Home shows the whole sequence.");
    var rows = tracks.map(function(t, i) { return makeRow(t, i); });
    var ruler = makeRow(null, -1);
    area.appendChild(ruler.node);
    // The reference's bases, from an open FASTA file, at base zoom
    var refRow = makeRow(null, -2);
    refRow.node.classList.add("vw-tk-refrow");
    refRow.node.firstChild.textContent = "Reference";
    area.appendChild(refRow.node);
    rows.forEach(function(r) { area.appendChild(r.node); r.node.hidden = S.hidden.indexOf(keyOf(r.track)) !== -1; });
    syncHidden();
    wrap.appendChild(area);
    var detail = el("div", "vw-tk-detail");
    detail.setAttribute("aria-live", "polite");
    wrap.insertBefore(detail, notice);
    showHelp();
    var tip = el("div", "vw-tk-tip");
    tip.hidden = true;
    wrap.appendChild(tip);
    container.appendChild(wrap);

    function makeRow(t, i) {
      var node = el("div", "vw-tk-row" + (t ? "" : " vw-tk-ruler"));
      var label = el("div", "vw-tk-label");
      var canvas = el("canvas", "vw-tk-canvas");
      canvas.setAttribute("aria-hidden", "true"); // the label says what is drawn
      var r = { track: t, index: i, node: node, canvas: canvas, hits: [], info: null };
      if (t) {
        var name = el("div", "vw-tk-name", t.file.label);
        name.title = t.file.label;
        label.appendChild(name);
        label.appendChild(el("div", "vw-tk-asm", t.assembly ? "Assembly: " + t.assembly : "Assembly not stated"));
        r.info = el("div", "vw-tk-info");
        label.appendChild(r.info);
        var ctl = el("div", "vw-tk-ctl"), name0 = t.file.label;
        var small = function(text, title, run) {
          var b = el("button", "vw-tk-mini", text);
          b.type = "button"; b.title = title; b.setAttribute("aria-label", title);
          b.addEventListener("click", run);
          ctl.appendChild(b);
          return b;
        };
        small("\u2191", "Move " + name0 + " up", function() { move(r, -1); });
        small("\u2193", "Move " + name0 + " down", function() { move(r, 1); });
        small("Hide", "Hide " + name0, function() {
          node.hidden = true;
          if (S.hidden.indexOf(name0) === -1) S.hidden.push(name0);
          syncHidden();
          redraw();
        });
        var pick = el("input", "vw-tk-colour");
        pick.type = "color";
        pick.title = pick.ariaLabel = "Colour of " + name0;
        pick.setAttribute("aria-label", "Colour of " + name0);
        var C1 = colours(), own0 = t.kind === "signal" || t.kind === "reads" ? C1.forward : C1.accent;
        pick.value = S.colours[name0] || (/^#[0-9a-f]{6}$/i.test(own0) ? own0 : "#0072b2");
        pick.addEventListener("input", function() { S.colours[name0] = pick.value; redraw(); });
        ctl.appendChild(pick);
        label.appendChild(ctl);
      }
      node.appendChild(label);
      node.appendChild(canvas);
      return r;
    }

    function move(r, by) {
      var k = rows.indexOf(r), to = k + by;
      if (to < 0 || to >= rows.length) return;
      rows.splice(k, 1);
      rows.splice(to, 0, r);
      rows.forEach(function(x) { area.appendChild(x.node); });
      S.order = rows.map(function(x) { return keyOf(x.track); });
      var again = r.node.querySelectorAll(".vw-tk-mini")[by < 0 ? 0 : 1];
      if (again) again.focus();
      redraw();
    }

    function showHelp() {
      detail.textContent = window.matchMedia("(pointer: coarse)").matches ? "Drag to move, + and \u2212 to zoom. Tap a read, gene or variant for its details."
        : "Drag to move, Ctrl and the mouse wheel to zoom, double-click to zoom in. Click a read, gene or variant for its details.";
    }

    // ── Where we are ──
    function lengthOf(seq) {
      var n = 0;
      tracks.forEach(function(t) {
        var own = t.match(seq);
        if (own === null) return;
        n = Math.max(n, t.lengths.get(own) || 0, t.per.has(own) ? t.per.get(own).end : 0);
      });
      return Math.max(n, 100);
    }
    function firstPlace() {
      var t = first, seq = null, start = 0, end = 0;
      if (t.file.region) { seq = t.file.region.name; start = t.file.region.start - 1; end = t.file.region.end; }
      else t.names.some(function(n) {
        var ix = t.per.get(n);
        if (!ix || !ix.items.length) return false;
        seq = n; start = ix.items[0].start; end = ix.end;
        // A read is tiny on a chromosome: begin close enough to see some
        if (t.kind === "reads") end = Math.min(end, start + 20000);
        return true;
      });
      if (seq === null) return { seq: sequences[0], start: 0, end: lengthOf(sequences[0]) };
      var room = (end - start) * 0.02;
      return { seq: seq, start: start - room, end: end + room };
    }
    function go(seq, start, end) {
      var len = lengthOf(seq), w = Math.max(20, Math.min(end - start, len));
      start = Math.max(0, Math.min(start, len - w));
      S.seq = seq; S.start = start; S.end = start + w;
      select.value = seq;
      redraw();
    }
    function pan(by) { var w = S.end - S.start; go(S.seq, S.start + w * by, S.end + w * by); }
    function zoom(by, at) {
      var w = S.end - S.start, c = at === undefined ? 0.5 : at, nw = Math.max(20, w * by), mid = S.start + w * c;
      go(S.seq, mid - nw * c, mid + nw * (1 - c));
    }

    // ── Reads through a BAM's index ──
    function fetchReads(t) {
      var f = t.file, own = t.match(S.seq), tid = f.refs.findIndex(function(r) { return r.name === own; });
      var c = t.file.fetched;
      if (c && c.seq === own && c.start <= S.start && c.end >= S.end && (!c.each || S.end - S.start >= c.each || c.kept)) return c;
      if (tid === -1) return null;
      clearTimeout(t.file.timer);
      var w = S.end - S.start, start = Math.max(0, Math.floor(S.start - w / 2)), end = Math.ceil(S.end + w / 2);
      var size = o.bam.regionBytes(f.index, tid, start, end);
      if (size > MOST_BYTES) { start = Math.max(0, Math.floor(S.start)); end = Math.ceil(S.end); size = o.bam.regionBytes(f.index, tid, start, end); }
      if (size > MOST_BYTES) return { seq: own, tooMuch: size };
      var job = (f.job = {});
      f.timer = setTimeout(async function() {
        var blocks = new Blocks(), got;
        try {
          got = await o.bam.readRegion(f.source, f.head, f.index, tid, start, end, {
            keep: KEEP_READS, skip: NOT_COUNTED, onBlock: function(s, e) { blocks.add(s, e); }, cancelled: function() { return f.job !== job; }
          });
        } catch (e) { got = { rows: [], problem: String(e && e.message || e) }; }
        if (f.job !== job) return;
        var items = [];
        got.rows.forEach(function(r, i) { var it = readItem(r, i); if (it) { it.row = -1; items.push(it); } });
        f.fetched = { seq: own, start: start, end: end, blocks: blocks, reads: placeIndex(items), kept: got.kept !== false, each: got.kept === false ? w : 0, problem: got.problem };
        f.job = null;
        if (!dead) redraw();
      }, 120);
      return { seq: own, loading: true, old: c && c.seq === own && c.blocks ? c : null };
    }

    // ── Drawing ──
    function redraw() { if (!raf && !dead) raf = requestAnimationFrame(function() { raf = 0; draw(); }); }

    var labelW = 170;
    function canvasWidth() { labelW = ruler.node.firstChild.offsetWidth; return Math.max(100, area.clientWidth - labelW - 2); }
    function sizeCanvas(r, h) {
      var w = canvasWidth(), dpr = saveScale || window.devicePixelRatio || 1;
      if (r.w !== w || r.h !== h || r.dpr !== dpr) {
        r.canvas.width = Math.round(w * dpr);
        r.canvas.height = Math.round(h * dpr);
        r.canvas.style.width = w + "px";
        r.canvas.style.height = h + "px";
        r.w = w; r.h = h; r.dpr = dpr;
      }
      var g = r.canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.textBaseline = "middle";
      return g;
    }

    function draw() {
      if (dead) return;
      var C0 = colours(), C = C0, w = canvasWidth(), span = S.end - S.start;
      var X = function(bp) { return (bp - S.start) / span * w; };
      frame++;
      place.textContent = placeText(S.seq, S.start, S.end) + " (" + formatSpan(span) + ")";
      drawRuler(C, X, w, span);
      var ref = o.reference ? o.reference(S.seq) : null;
      drawReference(ref, C, X, w, span);
      // One value scale for every signal track, when asked
      var scale = null;
      if (S.shared && signals > 1) {
        scale = { low: 0, top: 0 };
        rows.forEach(function(r) {
          var t = r.track, own = t.match(S.seq);
          if (r.node.hidden || t.kind !== "signal" || own === null) return;
          var m = signalBins(overlapping(t.per.get(own), S.start, S.end), X, w);
          if (m.top > scale.top) scale.top = m.top;
          if (m.low < scale.low) scale.low = m.low;
        });
      }
      var lengths = new Map();
      rows.forEach(function(r) {
        if (r.node.hidden) return;
        var t = r.track, own = t.match(S.seq), col = S.colours[keyOf(t)];
        var C = col ? Object.assign({}, C0, { accent: col, forward: col, depth: col }) : C0;
        r.hits = [];
        if (own === null) {
          sizeCanvas(r, 24);
          r.info.textContent = "No " + S.seq + " in this file";
          return;
        }
        var len = t.lengths.get(own);
        if (len) { var l = lengths.get(len) || []; l.push(t.file.label); lengths.set(len, l); }
        var said = t.kind === "reads" ? drawReads(r, t, own, C, X, w, span, ref)
          : t.kind === "signal" ? drawSignal(r, overlapping(t.per.get(own), S.start, S.end), C, X, w, scale)
          : t.kind === "variants" ? drawVariants(r, overlapping(t.per.get(own), S.start, S.end), C, X, w, span)
          : drawFeatures(r, overlapping(t.per.get(own), S.start, S.end), C, X, w, span);
        r.info.textContent = (own !== S.seq ? "Named " + own + " here. " : "") + said + (t.file.note ? ". " + t.file.note : "");
      });
      // The same name does not make it the same sequence
      var told = "";
      if (lengths.size > 1) {
        told = S.seq + " has a different length in these files, so they may be on different assemblies: " +
          Array.from(lengths).map(function(x) { return x[0].toLocaleString("en-US") + " in " + x[1].join(", "); }).join("; ") + ".";
      }
      if (ref === null && o.reference && o.reference.missing) told = (told ? told + " " : "") + o.reference.missing(S.seq);
      if (notice.textContent !== told) notice.textContent = told;
      notice.style.display = told ? "" : "none";
    }

    function formatSpan(n) {
      return n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + " Mb" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + " kb" : Math.round(n) + " bp";
    }

    function drawRuler(C, X, w, span) {
      var g = sizeCanvas(ruler, 26), step = rulerStep(span, Math.max(3, w / 110));
      g.strokeStyle = C.dim;
      g.fillStyle = C.dim;
      g.font = C.small;
      g.textAlign = "center";
      for (var p = Math.ceil((S.start + 1) / step) * step; p <= S.end; p += step) {
        var x = X(p - 0.5); // the middle of base p
        g.fillRect(Math.round(x), 19, 1, 7);
        var text = p.toLocaleString("en-US"), half = g.measureText(text).width / 2;
        if (x - half >= 0 && x + half <= w) g.fillText(text, x, 10);
      }
      g.fillRect(0, 25, w, 1);
      // Named regions in view: a band and the name
      ruler.named = [];
      S.named.forEach(function(n) {
        if (n.seq !== S.seq || n.end <= S.start || n.start >= S.end) return;
        var x0 = Math.max(0, X(n.start)), x1 = Math.min(w, X(n.end));
        g.globalAlpha = 0.18; g.fillStyle = C.amber; g.fillRect(x0, 0, Math.max(2, x1 - x0), 26); g.globalAlpha = 1;
        g.fillStyle = C.amber; g.textAlign = "left";
        g.fillText(n.name, Math.min(Math.max(2, x0 + 2), Math.max(2, w - g.measureText(n.name).width - 2)), 21);
        g.textAlign = "center";
        ruler.named.push(n.name);
      });
    }

    function drawReference(ref, C, X, w, span) {
      var letters = w / span >= 7;
      refRow.node.hidden = !ref || !letters;
      if (refRow.node.hidden) return;
      var g = sizeCanvas(refRow, 18), from = Math.max(0, Math.floor(S.start)), to = Math.min(ref.length, Math.ceil(S.end));
      g.font = C.small;
      g.textAlign = "center";
      for (var p = from; p < to; p++) {
        var base = ref.charAt(p).toUpperCase();
        g.fillStyle = C[base] || C.N;
        g.fillText(base, X(p + 0.5), 10);
      }
    }

    // Bars of how many items there are, when there are too many to draw one by one.
    function drawCounts(r, items, C, X, w, noun) {
      var H = 44, g = sizeCanvas(r, H), n = Math.floor(w / 4), counts = new Float64Array(n), top = 0;
      items.forEach(function(it) {
        var b = Math.max(0, Math.min(n - 1, Math.floor(X((it.start + it.end) / 2) / w * n)));
        if (++counts[b] > top) top = counts[b];
      });
      g.fillStyle = C.accent;
      for (var i = 0; i < n; i++) if (counts[i]) { var h = Math.max(1, counts[i] / top * (H - 4)); g.fillRect(i * w / n, H - h, w / n - 1, h); }
      return items.length.toLocaleString("en-US") + " " + noun + ". Zoom in to see each one";
    }

    function drawFeatures(r, items, C, X, w, span) {
      var t = r.track, perPx = span / w;
      // From far away genes alone; closer, their transcripts
      var genes = items.filter(function(it) { return it.top; });
      var detailLevel = items.length <= 400;
      var shown = detailLevel ? items.filter(function(it) { return !it.children; }) : genes;
      if (shown.length > SHOW_EACH) return drawCounts(r, shown, C, X, w, t.file.format === "gff" ? "features" : "records");
      var cw = 6.7, named = shown.length <= 300;
      var endOf = function(it) { return named && it.name ? Math.max(it.start, S.start) + (it.name.length * cw + 4) * perPx : it.end; };
      // Gene models and named records take the first lanes, the rest what is left
      var main = shown.filter(function(it) { return it.name || it.parts.length; }), rest = shown.filter(function(it) { return !it.name && !it.parts.length; });
      var LH = named ? 26 : 10, a = packLanes(main, 3 * perPx, FEATURE_LANES, endOf);
      var b = packLanes(rest, 3 * perPx, Math.max(FEATURE_LANES - a.used, a.left ? 0 : 1), endOf);
      var lanes = { lanes: a.lanes.concat(b.lanes.map(function(l) { return l < 0 ? -1 : l + a.used; })), used: a.used + b.used, left: a.left + b.left };
      shown = main.concat(rest);
      var g = sizeCanvas(r, Math.max(24, lanes.used * LH + 4));
      g.font = C.small;
      g.textAlign = "left";
      shown.forEach(function(it, i) {
        var lane = lanes.lanes[i];
        if (lane < 0) return;
        var y = 2 + lane * LH, x0 = Math.max(-2, X(it.start)), x1 = Math.min(w + 2, X(it.end)), bw = Math.max(1, x1 - x0);
        g.fillStyle = C.accent;
        if (it.parts.length) {
          g.fillRect(x0, y + 4, bw, 1);
          it.parts.forEach(function(p) {
            var px0 = Math.max(-2, X(p.start)), px1 = Math.min(w + 2, X(p.end));
            if (px1 < 0 || px0 > w) return;
            if (p.cds) g.fillRect(px0, y, Math.max(1, px1 - px0), 9); else g.fillRect(px0, y + 2, Math.max(1, px1 - px0), 5);
          });
        } else g.fillRect(x0, y + 1, bw, 7);
        if (it.summit !== undefined) { g.fillStyle = C.text; g.fillRect(X(it.summit + 0.5) - 1, y - 1, 2, 11); }
        if (it.strand === "+" || it.strand === "-") arrows(g, x0, x1, y + 4.5, it.strand, it.parts.length ? C.accent : C.bg);
        if (named && it.name) { g.fillStyle = C.text; g.fillText(it.name, Math.max(1, x0), y + 17); }
        r.hits.push({ x0: x0 - 2, x1: Math.max(x1, x0 + 1) + 2, y0: y - 1, y1: y + LH - 1, item: it });
      });
      return shown.length.toLocaleString("en-US") + (shown.length === 1 ? " record" : " records") + (lanes.left ? ", " + lanes.left + " not drawn for lack of room" : "") +
        (t.file.format === "gff" ? (detailLevel ? "" : ", genes only") : "");
    }

    function arrows(g, x0, x1, y, strand, colour) {
      var d = strand === "+" ? 2.5 : -2.5;
      g.strokeStyle = colour;
      g.lineWidth = 1;
      g.beginPath();
      for (var x = Math.max(x0, 0) + 12; x < Math.min(x1, g.canvas.width) - 4; x += 24) {
        g.moveTo(x - d, y - 2.5); g.lineTo(x, y); g.lineTo(x - d, y + 2.5);
      }
      g.stroke();
    }

    function variantKind(it) {
      var alts = String(it.alt).split(",");
      if (it.alt === "." || it.alt === "") return "no variant";
      if (alts.some(function(a) { return /[<\[\]*]/.test(a); })) return "other";
      if (it.ref.length === 1 && alts.every(function(a) { return a.length === 1; })) return "SNV";
      return alts.every(function(a) { return a.length > it.ref.length; }) ? "insertion" : alts.every(function(a) { return a.length < it.ref.length; }) ? "deletion" : "other";
    }

    function drawVariants(r, items, C, X, w, span) {
      if (items.length > SHOW_EACH) return drawCounts(r, items, C, X, w, "variants");
      var g = sizeCanvas(r, 44), letters = w / span >= 3, lastEnd = -1;
      g.font = C.small;
      g.textAlign = "center";
      items.forEach(function(it) {
        var kind = variantKind(it), x = X(it.start + 0.5);
        g.fillStyle = kind === "SNV" ? C.accent : kind === "no variant" ? C.dim : C.amber;
        g.fillRect(x - 0.5, 14, 1, 28);
        g.beginPath();
        // SNVs are round, the rest square, so shape tells them apart too
        if (kind === "SNV") { g.arc(x, 12, 4, 0, 7); g.fill(); } else g.fillRect(x - 4, 8, 8, 8);
        if (it.end - it.start > 1) g.fillRect(X(it.start), 38, Math.max(1, X(it.end) - X(it.start)), 4);
        if (letters) {
          var s = it.ref + ">" + it.alt;
          if (s.length > 14) s = s.slice(0, 13) + "…";
          var tw = g.measureText(s).width;
          if (x + 7 > lastEnd) { g.fillStyle = C.text; g.textAlign = "left"; g.fillText(s, x + 7, 24); lastEnd = x + 7 + tw; }
        }
        r.hits.push({ x0: x - 5, x1: x + 5, y0: 4, y1: 44, item: it, kind: kind });
      });
      return items.length.toLocaleString("en-US") + (items.length === 1 ? " variant" : " variants") + (items.length ? " (circle: SNV, square: other)" : "");
    }

    // The mean value of each pixel's bases, and the highest and lowest
    function signalBins(items, X, w) {
      var n = Math.ceil(w), sum = new Float64Array(n), bp = new Float64Array(n), per = (S.end - S.start) / w;
      items.forEach(function(it) {
        if (!isFinite(it.value)) return;
        var b0 = Math.max(0, Math.floor(X(it.start))), b1 = Math.min(n - 1, Math.floor(X(it.end) - 1e-9));
        for (var b = b0; b <= b1; b++) {
          var lo = Math.max(it.start, S.start + b * per), hi = Math.min(it.end, S.start + (b + 1) * per), l = Math.max(1e-9, hi - lo);
          sum[b] += it.value * l; bp[b] += l;
        }
      });
      var top = 0, low = 0;
      for (var i = 0; i < n; i++) if (bp[i]) { var v = sum[i] / bp[i]; if (v > top) top = v; if (v < low) low = v; }
      return { n: n, sum: sum, bp: bp, per: per, top: top, low: low };
    }

    function drawSignal(r, items, C, X, w, scale) {
      var H = 60, g = sizeCanvas(r, H), m = signalBins(items, X, w), n = m.n, sum = m.sum, bp = m.bp, per = m.per, i, v;
      var top = scale ? scale.top : m.top, low = scale ? scale.low : m.low;
      var range = top - low || 1, zero = 4 + (H - 8) * top / range;
      for (i = 0; i < n; i++) {
        if (!bp[i]) continue;
        v = sum[i] / bp[i];
        var h = v / range * (H - 8);
        g.fillStyle = v < 0 ? C.reverse : C.forward;
        if (h >= 0) g.fillRect(i, zero - h, 1, Math.max(h, 0.5)); else g.fillRect(i, zero, 1, -h);
      }
      g.fillStyle = C.dim;
      g.fillRect(0, Math.round(zero), w, 1);
      // A pixel can cover parts of several intervals (always at their ends):
      // name each one with its own value rather than give a blend as if it
      // were one base's value.
      r.hover = function(px) {
        var b = Math.floor(px);
        if (!bp[b]) return "No value";
        var lo = S.start + b * per, hi = S.start + (b + 1) * per, under = [];
        for (var k = 0; k < items.length; k++) { var it = items[k]; if (it.start < hi && it.end > lo && isFinite(it.value)) under.push(it); }
        if (under.length <= 1) return (per > 1 ? "Mean value " : "Value ") + number(sum[b] / bp[b]);
        return "Mean value " + number(sum[b] / bp[b]) + " of " + under.length + " intervals: " + under.slice(0, 3).map(function(it) {
          return number(it.value) + " (" + (it.start + 1).toLocaleString("en-US") + "\u2013" + it.end.toLocaleString("en-US") + ")";
        }).join(", ") + (under.length > 3 ? ", \u2026" : "");
      };
      return items.length.toLocaleString("en-US") + " intervals, " + number(m.low) + " to " + number(m.top) + (per > 1 ? " (mean per pixel)" : "") +
        (scale ? "; scale " + number(low) + " to " + number(top) + ", shared" : "");
    }
    function number(v) { return String(Number(Number(v).toPrecision(4))); }

    function drawReads(r, t, own, C, X, w, span, ref) {
      var f = t.file, blocks, reads, loading = false, limited = "";
      if (f.index) {
        var c = fetchReads(t);
        if (c && c.tooMuch) {
          sizeCanvas(r, 24);
          return "About " + Math.round(c.tooMuch / 1048576) + " MB of reads here. Zoom in to see them";
        }
        if (c && c.loading) { loading = true; c = c.old; }
        if (!c) { sizeCanvas(r, 24); return loading ? "Reading…" : "No reads"; }
        if (c.problem) limited = ". The file is damaged here: " + c.problem;
        blocks = c.blocks;
        reads = c.kept ? c.reads : null;
      } else {
        var ix = t.per.get(own);
        if (!ix) { sizeCanvas(r, 24); return "No reads"; }
        blocks = countedBlocks(ix);
        reads = ix;
      }
      // Depth, in whole bases or whole numbers of bases per pixel or so
      var size = Math.max(1, Math.floor(span / w)), from = Math.floor(S.start / size) * size, bins = Math.ceil((S.end - from) / size);
      var depth = depthBins(blocks.starts, blocks.ends, blocks.n, from, size, bins), top = 0, i;
      for (i = 0; i < bins; i++) if (depth[i] > top) top = depth[i];
      var each = null, note = "";
      if (reads && span <= w * 20) {
        each = overlapping(reads, S.start, S.end).filter(function(it) { return !(it.flag & NOT_COUNTED); });
        if (each.length > READS_IN_VIEW) each = null;
      }
      var CH = 50, letters = w / span >= 7, LH = each && each.length <= 400 ? 11 : 6, lanes = each ? packLanes(each, 2 * span / w, READ_LANES) : null;
      var g = sizeCanvas(r, CH + 6 + (lanes ? lanes.used * LH : 0));
      g.fillStyle = C.depth || C.dim;
      for (i = 0; i < bins; i++) {
        if (!depth[i]) continue;
        // Whole pixels, or a light seam shows between bars
        var x0 = Math.round(X(from + i * size)), x1 = Math.round(X(from + (i + 1) * size)), h = Math.max(0.5, depth[i] / top * (CH - 4));
        g.fillRect(x0, CH - h, Math.max(1, x1 - x0), h);
      }
      g.fillRect(0, CH, w, 1);
      r.hover = function(px, py) {
        if (py > CH) return "";
        var b = Math.floor((S.start + px / w * span - from) / size);
        return b >= 0 && b < bins ? (size > 1 ? "Mean depth " : "Depth ") + number(depth[b]) : "";
      };
      if (each) {
        var unknown = 0;
        g.font = "10px " + C.small.slice(5);
        g.textAlign = "center";
        each.forEach(function(it, k) {
          var s = shapeOf(it), lane = lanes.lanes[k], mism = s.mismatches;
          if (!s.known && ref) mism = s.refMis || (s.refMis = refMismatches(s, it.sam[9], function(p) { return ref.charAt(p); }));
          else if (!s.known) unknown++;
          if (lane < 0) return;
          var y = CH + 5 + lane * LH, bh = LH - 2;
          var colour = it.strand === "-" ? C.reverse : C.forward;
          g.fillStyle = colour;
          s.blocks.forEach(function(b) { var a = X(b[0]), z = X(b[1]); g.globalAlpha = letters ? 0.45 : 0.85; g.fillRect(a, y, Math.max(1, z - a), bh); });
          g.globalAlpha = 1;
          s.skips.forEach(function(b) { g.fillRect(X(b[0]), y + bh / 2 - 0.5, X(b[1]) - X(b[0]), 1); });
          g.fillStyle = C.text;
          s.deletions.forEach(function(b) { g.fillRect(X(b[0]), y + bh / 2 - 1, Math.max(1, X(b[1]) - X(b[0])), 2); });
          mism.forEach(function(b) {
            if (b[0] < S.start - 1 || b[0] > S.end) return;
            var base = String(b[1]).toUpperCase();
            g.fillStyle = C[base] || C.N;
            if (letters && LH > 8) { g.fillStyle = C.bg; g.fillRect(X(b[0]), y, X(b[0] + 1) - X(b[0]), bh); g.fillStyle = C[base] || C.N; g.fillText(base, X(b[0] + 0.5), y + bh / 2 + 0.5); }
            else g.fillRect(X(b[0]), y, Math.max(1.5, X(b[0] + 1) - X(b[0])), bh);
          });
          g.fillStyle = C.text;
          s.insertions.forEach(function(b) { var x = X(b[0]); g.fillRect(x - 0.75, y, 1.5, bh); if (span > w) return; g.fillRect(x - 2.5, y, 5, 1); g.fillRect(x - 2.5, y + bh - 1, 5, 1); });
          // Its direction, when there is room
          var tipX = it.strand === "-" ? X(it.start) : X(it.end);
          if (X(it.end) - X(it.start) > 12) { g.fillStyle = colour; g.beginPath(); var d = it.strand === "-" ? -3 : 3; g.moveTo(tipX, y); g.lineTo(tipX + d, y + bh / 2); g.lineTo(tipX, y + bh); g.fill(); }
          r.hits.push({ x0: X(it.start), x1: Math.max(X(it.end), X(it.start) + 2), y0: y - 1, y1: y + LH - 1, item: it });
        });
        note = ", " + each.length.toLocaleString("en-US") + (each.length === 1 ? " read" : " reads") + (lanes.left ? " (" + lanes.left + " not drawn for lack of room)" : "") +
          (unknown ? ". Mismatches are unknown for " + (unknown === each.length ? "these reads" : unknown + " reads") + ": no MD tag. Open the reference FASTA to see them" : "") +
          (ref && each.some(function(it) { return !shapeOf(it).known; }) ? ". Mismatches of reads without an MD tag are against the open reference" : "");
      } else if (blocks.n) note = ". Zoom in to see single reads";
      if (!top && !note.replace(/^, 0 reads/, "")) return (loading ? "Reading\u2026" : "No reads here") + limited;
      return "Depth up to " + number(top) + (size > 1 ? " (mean per pixel)" : "") + note + (loading ? ". Reading…" : "") + limited;
    }

    // ── Mouse ──
    function rowAt(e) { return rows.filter(function(r) { return r.canvas === e.target; })[0]; }
    function hitAt(r, e) {
      var b = r.canvas.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, best = null;
      r.hits.forEach(function(h) { if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1 && (!best || h.x1 - h.x0 < best.x1 - best.x0)) best = h; });
      return { x: x, y: y, hit: best };
    }
    function describe(r, hit) {
      var it = hit.item, t = r.track, at = placeText(t.match(S.seq), it.start, it.end);
      if (t.kind === "variants") return (it.name ? it.name + ", " : "") + t.match(S.seq) + ":" + (it.start + 1).toLocaleString("en-US") + " " + clip(it.ref) + ">" + clip(it.alt) + ", " + hit.kind + (it.filter && it.filter !== "." ? ", filter " + it.filter : "");
      if (t.kind === "reads") return it.name + ", " + at + ", " + (it.strand === "-" ? "reverse" : "forward") + " strand, MAPQ " + it.sam[4] + ", CIGAR " + clip(it.sam[5]);
      return (it.name || "No name") + (it.type ? " (" + it.type + ")" : "") + ", " + at + (it.strand === "-" ? ", reverse strand" : it.strand === "+" ? ", forward strand" : "");
    }
    function clip(s) { s = String(s); return s.length > 40 ? s.slice(0, 39) + "…" : s; }

    var drag = null;
    area.addEventListener("pointerdown", function(e) {
      if (e.button !== 0 || e.target.tagName !== "CANVAS") return;
      drag = { x: e.clientX, start: S.start, end: S.end, moved: false };
      e.target.setPointerCapture(e.pointerId);
    });
    area.addEventListener("pointermove", function(e) {
      if (drag) {
        var dx = e.clientX - drag.x;
        if (Math.abs(dx) > 3) drag.moved = true;
        if (drag.moved) {
          var by = -dx / (ruler.w || 1) * (drag.end - drag.start);
          tip.hidden = true;
          area.classList.add("vw-tk-drag");
          go(S.seq, drag.start + by, drag.end + by);
        }
        return;
      }
      var r = rowAt(e);
      if (!r) { tip.hidden = true; return; }
      var at = hitAt(r, e), text = at.hit ? describe(r, at.hit) : r.hover && r.track.match(S.seq) !== null ? r.hover(at.x, at.y) : "";
      if (text && !at.hit) text += " at " + (Math.floor(S.start + at.x / r.w * (S.end - S.start)) + 1).toLocaleString("en-US");
      tip.hidden = !text;
      tip.textContent = text;
      var box = wrap.getBoundingClientRect();
      tip.style.left = Math.max(4, Math.min(e.clientX - box.left + 12, box.width - tip.offsetWidth - 8)) + "px";
      tip.style.top = Math.min(e.clientY - box.top + 16, box.height - tip.offsetHeight - 4) + "px";
      r.canvas.style.cursor = at.hit ? "pointer" : "grab";
    });
    area.addEventListener("pointerup", function(e) {
      var d = drag;
      drag = null;
      area.classList.remove("vw-tk-drag");
      if (!d || d.moved) return;
      var r = rowAt(e), at = r && hitAt(r, e);
      if (at && at.hit) pick(r, at.hit); else showHelp();
    });
    area.addEventListener("pointercancel", function() { drag = null; area.classList.remove("vw-tk-drag"); });
    area.addEventListener("pointerleave", function() { tip.hidden = true; });
    area.addEventListener("dblclick", function(e) {
      if (e.target.tagName !== "CANVAS") return;
      zoom(0.25, (e.clientX - e.target.getBoundingClientRect().left) / ruler.w);
    });
    area.addEventListener("wheel", function(e) {
      var sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!e.ctrlKey && !e.metaKey && !sideways) return; // the page's own scrolling
      e.preventDefault();
      if (sideways && !e.ctrlKey) { var by = e.deltaX / (ruler.w || 1); pan(by); return; }
      var b = ruler.canvas.getBoundingClientRect();
      zoom(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * 0.004), Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)));
    }, { passive: false });
    area.addEventListener("keydown", function(e) {
      if (e.target !== area || e.ctrlKey || e.metaKey || e.altKey) return;
      var run = { ArrowLeft: function() { pan(-0.2); }, ArrowRight: function() { pan(0.2); }, "+": function() { zoom(0.5); }, "=": function() { zoom(0.5); },
        "-": function() { zoom(2); }, Home: function() { go(S.seq, 0, lengthOf(S.seq)); } }[e.key];
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    });

    function pick(r, hit) {
      detail.textContent = "";
      detail.appendChild(el("span", "", describe(r, hit)));
      var b = el("button", "vw-tbtn", "Show in table");
      b.type = "button";
      b.addEventListener("click", function() {
        var it = hit.item;
        if (it.row >= 0) o.showRow(r.track.file.id, it.row);
        else o.showRegion(r.track.file.id, { name: r.track.match(S.seq), start: it.start + 1, end: it.end }, it.name);
      });
      detail.appendChild(b);
    }

    // ── The box: a region, or a name ──
    var choices = [], chosen = -1, typing = 0;
    function closeFound() { found.hidden = true; choices = []; chosen = -1; box.setAttribute("aria-expanded", "false"); box.removeAttribute("aria-activedescendant"); }
    function goTo(c) {
      var it = c.item, t = tracks[c.track], seq = sequences.filter(function(n) { return t.match(n) === it.seq; })[0] || it.seq;
      var room = Math.max(50, (it.end - it.start) * 0.3);
      closeFound();
      go(seq, it.start - room, it.end + room);
      detail.textContent = it.name + (it.type ? " (" + it.type + ")" : "") + ", " + placeText(it.seq, it.start, it.end) + ", from " + t.file.label;
    }
    function list() {
      found.textContent = "";
      choices.forEach(function(c, i) {
        var op = el("div", "vw-tk-option" + (i === chosen ? " on" : ""), c.item.name + "  " + (c.item.type || "") + "  " + placeText(c.item.seq, c.item.start, c.item.end) + "  " + tracks[c.track].file.label);
        op.id = "vw-tk-o" + i;
        op.setAttribute("role", "option");
        op.setAttribute("aria-selected", i === chosen ? "true" : "false");
        op.addEventListener("pointerdown", function(e) { e.preventDefault(); goTo(c); });
        found.appendChild(op);
      });
      found.hidden = !choices.length;
      box.setAttribute("aria-expanded", choices.length ? "true" : "false");
      if (chosen >= 0) box.setAttribute("aria-activedescendant", "vw-tk-o" + chosen); else box.removeAttribute("aria-activedescendant");
    }
    function regionOf(text) {
      var p = core.parseRegion(text, sequences);
      return p && sequences.indexOf(p.name) !== -1 ? p : null;
    }
    box.addEventListener("input", function() {
      clearTimeout(typing);
      typing = setTimeout(function() {
        var text = box.value.trim();
        choices = text.length < 2 || regionOf(text) ? [] : findNames(tracks, text, 20);
        chosen = -1;
        list();
      }, 150);
    });
    box.addEventListener("keydown", function(e) {
      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && choices.length) {
        e.preventDefault();
        chosen = (chosen + (e.key === "ArrowDown" ? 1 : -1) + choices.length) % choices.length;
        list();
      } else if (e.key === "Escape" && !found.hidden) { e.stopPropagation(); closeFound(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(typing);
        if (chosen >= 0) { goTo(choices[chosen]); return; }
        var text = box.value.trim(), p = regionOf(text);
        if (!text) return;
        closeFound();
        if (p) {
          if (p.start === null) go(p.name, 0, lengthOf(p.name));
          else if (p.end === null) go(p.name, p.start - 51, p.start + 50);
          else go(p.name, p.start - 1, p.end);
          return;
        }
        var hits = findNames(tracks, text, 20);
        if (hits.length && (hits.length === 1 || hits[0].item.name.toLowerCase() === text.toLowerCase())) goTo(hits[0]);
        else if (hits.length) { choices = hits; list(); }
        else o.toast("No region, gene or record called " + text + " in the open files");
      }
    });
    box.addEventListener("blur", function() { setTimeout(closeFound, 150); });
    select.addEventListener("change", function() { go(select.value, 0, lengthOf(select.value)); });

    // ── Picture ──
    // Drawn again at the scale asked for, then back at the screen's
    var saveScale = 0;
    function savePng(scale) {
      saveScale = scale || 0;
      if (saveScale) draw();
      var all = [ruler].concat(refRow.node.hidden ? [] : [refRow], rows.filter(function(r) { return !r.node.hidden; })), dpr = ruler.dpr, h = 0, C = colours();
      all.forEach(function(r) { h += Math.max(r.h, r.track ? 50 : 0) + 8; });
      var out = document.createElement("canvas");
      out.width = Math.round((labelW + ruler.w + 16) * dpr);
      out.height = Math.round((h + 30) * dpr);
      var g = out.getContext("2d"), y = 30;
      g.scale(dpr, dpr);
      g.fillStyle = C.bg;
      g.fillRect(0, 0, out.width, out.height);
      g.fillStyle = C.text;
      g.font = "bold " + C.mono;
      g.fillText(place.textContent + (ruler.named && ruler.named.length ? "  \u2014 " + ruler.named.join(", ") : ""), 10, 18);
      all.forEach(function(r) {
        if (r === refRow) { g.font = "bold " + C.small; g.fillStyle = C.text; g.fillText("Reference", 10, y + 12); }
        if (r.track) {
          g.font = "bold " + C.small; g.fillStyle = C.text;
          g.fillText(fit(g, r.track.file.label), 10, y + 12);
          g.font = C.small; g.fillStyle = C.dim;
          g.fillText(fit(g, r.track.assembly || "Assembly not stated"), 10, y + 28);
        }
        g.drawImage(r.canvas, labelW, y, r.w, r.h);
        y += Math.max(r.h, r.track ? 50 : 0) + 8;
      });
      out.toBlob(function(b) { o.save(b, placeText(S.seq, S.start, S.end).replace(/[^\w.-]+/g, "_") + (scale > 2 ? "_large" : "") + ".png"); });
      if (saveScale) { saveScale = 0; draw(); }
    }
    function fit(g, s) { while (s.length > 3 && g.measureText(s).width > labelW - 20) s = s.slice(0, -2) + "…"; return s; }

    // ── Keeping up with the page ──
    var sizes = new ResizeObserver(redraw), theme = new MutationObserver(redraw);
    sizes.observe(area);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    if (!S.seq || sequences.indexOf(S.seq) === -1 || first.match(S.seq) === null) {
      var p = firstPlace();
      go(p.seq, p.start, p.end);
    } else go(S.seq, S.start, S.end);

    return {
      redraw: redraw,
      destroy: function() {
        dead = true;
        sizes.disconnect();
        theme.disconnect();
        cancelAnimationFrame(raf);
        tracks.forEach(function(t) { if (t.file.job) t.file.job = null; clearTimeout(t.file.timer); });
        wrap.remove();
      }
    };
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
