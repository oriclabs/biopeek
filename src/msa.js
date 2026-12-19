// Multiple sequence alignments: Clustal (.aln, also MUSCLE's and Kalign's
// Clustal output), Stockholm (.sto, Pfam and Rfam) and aligned FASTA. The
// reader keeps each sequence with its gaps, Stockholm's #=GF, #=GS, #=GR
// and #=GC lines, and the conservation line a Clustal file carries.
//
// Figures for each column: residue counts, the consensus (the commonest
// residue), Clustal's conservation mark (* the same residue in every
// sequence, : all in one of Clustal's strong groups, . all in one of its
// weak groups, as Clustal's documentation lists them; a gap gives none),
// and the information content a sequence logo draws (Schneider et al.
// 1986, with their small-sample correction; gaps left out).
// scripts/check-msa.mjs compares these with Biopython and with the
// conservation lines Clustal wrote.
(function(root) {
  "use strict";

  var GAP = /[-.~]/;
  var STRONG = ["STA", "NEQK", "NHQK", "NDEQ", "QHRK", "MILV", "MILF", "HY", "FYW"];
  var WEAK = ["CSA", "ATV", "SAG", "STNK", "STPA", "SGND", "SNDEQK", "NDEQHK", "NEQHRK", "FVLIM", "HFY"];

  function isGap(c) { return c === "-" || c === "." || c === "~" || c === " "; }

  // ── Reading ─────────────────────────────────────────────────────

  function kindOf(text) {
    var first = (text.replace(/^\uFEFF/, "").match(/^\s*(\S[^\n]*)/) || [, ""])[1];
    if (/^# STOCKHOLM/.test(first)) return "stockholm";
    if (/^(CLUSTAL|MUSCLE \(|PROBCONS|Kalign \(.*Clustal)/i.test(first)) return "clustal";
    return null;
  }

  function parse(text) {
    text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
    var k = kindOf(text);
    if (k === "stockholm") return parseStockholm(text);
    if (k === "clustal") return parseClustal(text);
    throw new Error("Not a Clustal or Stockholm alignment");
  }

  // Blocks of "name  residues [count]" lines; a line that starts with a space
  // is the block's conservation line, its marks under the residues above.
  function parseClustal(text) {
    var lines = text.split("\n"), names = [], seqs = new Map(), marks = "", header = lines[0].trim();
    var block = null; // { offset, width }
    for (var i = 1; i < lines.length; i++) {
      var line = lines[i];
      if (!line.trim()) {
        if (block) { marks += pad(block.marks, block.width); block = null; }
        continue;
      }
      if (/^\s/.test(line)) {
        if (block) block.marks = line.substr(block.offset, block.width);
        continue;
      }
      var m = /^(\S+)(\s+)(\S+)(\s+\d+)?\s*$/.exec(line);
      if (!m) continue;
      if (!block) block = { offset: m[1].length + m[2].length, width: m[3].length, marks: "" };
      if (!seqs.has(m[1])) { names.push(m[1]); seqs.set(m[1], []); }
      seqs.get(m[1]).push(m[3]);
    }
    if (block) marks += pad(block.marks, block.width);
    var out = { kind: "clustal", header: header, names: names, seqs: names.map(function(n) { return seqs.get(n).join(""); }), marks: marks, gf: {}, gs: {}, gr: {}, gc: {} };
    return check(out);
  }
  function pad(s, n) { s = s || ""; return s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length); }

  // Stockholm 1.0: the first alignment, up to "//"
  function parseStockholm(text) {
    // keyed by the file's tags and names, so none may be a built-in (constructor, __proto__)
    var dict = function() { return Object.create(null); };
    var lines = text.split("\n"), names = [], seqs = new Map(), out = { kind: "stockholm", names: names, gf: dict(), gs: dict(), gr: dict(), gc: dict(), marks: "" };
    for (var i = 1; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, "");
      if (line === "//") break;
      if (!line.trim()) continue;
      var m;
      if ((m = /^#=GF\s+(\S+)\s*(.*)$/.exec(line))) { (out.gf[m[1]] = out.gf[m[1]] || []).push(m[2]); continue; }
      if ((m = /^#=GS\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line))) { var g = (out.gs[m[1]] = out.gs[m[1]] || dict()); (g[m[2]] = g[m[2]] || []).push(m[3]); continue; }
      if ((m = /^#=GR\s+(\S+)\s+(\S+)\s+(\S+)$/.exec(line))) { var r = (out.gr[m[1]] = out.gr[m[1]] || dict()); r[m[2]] = (r[m[2]] || "") + m[3]; continue; }
      if ((m = /^#=GC\s+(\S+)\s+(\S+)$/.exec(line))) { out.gc[m[1]] = (out.gc[m[1]] || "") + m[2]; continue; }
      if (line.charAt(0) === "#") continue;
      if ((m = /^(\S+)\s+(\S+)$/.exec(line))) {
        if (!seqs.has(m[1])) { names.push(m[1]); seqs.set(m[1], []); }
        seqs.get(m[1]).push(m[2]);
      }
    }
    out.seqs = names.map(function(n) { return seqs.get(n).join(""); });
    check(out);
    var sq = out.gf.SQ && Number(out.gf.SQ[0]);
    if (sq && sq !== names.length) out.warnings.push("The file says (#=GF SQ) it has " + sq + " sequences; it has " + names.length + ".");
    return out;
  }

  // From a FASTA file's rows: aligned when there are two or more sequences
  // of one length.
  function fromFasta(names, seqs) {
    return check({ kind: "fasta", names: names.slice(), seqs: seqs.map(String), marks: "", gf: {}, gs: {}, gr: {}, gc: {} });
  }
  function looksAligned(seqs) {
    if (seqs.length < 2) return false;
    var n = String(seqs[0]).length, gaps = false;
    for (var i = 0; i < seqs.length; i++) {
      var s = String(seqs[i]);
      if (s.length !== n) return false;
      if (!gaps && GAP.test(s)) gaps = true;
    }
    return n > 0 && gaps;
  }

  function check(a) {
    a.width = a.seqs.length ? a.seqs[0].length : 0;
    a.warnings = [];
    var bad = a.seqs.filter(function(s) { return s.length !== a.width; }).length;
    if (bad) {
      a.warnings.push(bad + (bad === 1 ? " sequence has" : " sequences have") + " another length than the first; they are padded with gaps.");
      // the longest, by a loop: Math.max.apply runs out of stack past about 100,000 sequences
      for (var i = 0; i < a.seqs.length; i++) if (a.seqs[i].length > a.width) a.width = a.seqs[i].length;
      a.seqs = a.seqs.map(function(s) { return s + "-".repeat(a.width - s.length); });
    }
    a.alphabet = alphabetOf(a.seqs);
    return a;
  }

  function alphabetOf(seqs) {
    var nt = 0, all = 0;
    for (var i = 0; i < seqs.length && all < 200000; i++) {
      var s = seqs[i];
      for (var j = 0; j < s.length; j++) {
        var c = s.charCodeAt(j) | 32;
        if (c === 45 || c === 46 || c === 126 || c === 32) continue;
        all++;
        if (c === 97 || c === 99 || c === 103 || c === 116 || c === 117 || c === 110) nt++;
      }
    }
    return all && nt / all >= 0.9 ? "nucleotide" : "protein";
  }

  // ── Figures ─────────────────────────────────────────────────────

  function groupOf(set, groups) {
    return groups.some(function(g) { for (var k in set) if (g.indexOf(k) === -1) return false; return true; });
  }

  // Per column: counts (upper case), gaps, the consensus and its share of all
  // sequences, Clustal's mark and the information content in bits.
  function columns(a) {
    var n = a.seqs.length, s = a.alphabet === "nucleotide" ? 4 : 20, out = new Array(a.width);
    for (var c = 0; c < a.width; c++) {
      var counts = {}, gaps = 0;
      for (var r = 0; r < n; r++) {
        var ch = a.seqs[r].charAt(c);
        if (isGap(ch)) { gaps++; continue; }
        ch = ch.toUpperCase();
        if (a.alphabet === "nucleotide" && ch === "U") ch = "T";
        counts[ch] = (counts[ch] || 0) + 1;
      }
      var best = "-", most = 0, kinds = 0, k;
      for (k in counts) { kinds++; if (counts[k] > most || (counts[k] === most && k < best)) { best = k; most = counts[k]; } }
      var mark = " ";
      if (!gaps && kinds === 1) mark = "*";
      else if (!gaps && a.alphabet === "protein" && kinds > 1) mark = groupOf(counts, STRONG) ? ":" : groupOf(counts, WEAK) ? "." : " ";
      out[c] = { counts: counts, gaps: gaps, consensus: best, share: n ? most / n : 0, mark: mark, bits: bits(counts, n - gaps, s) };
    }
    return out;
  }

  function bits(counts, m, s) {
    if (!m) return 0;
    var h = 0;
    for (var k in counts) { var p = counts[k] / m; h -= p * Math.log2(p); }
    var e = (s - 1) / (2 * Math.LN2 * m);
    return Math.max(0, Math.log2(s) - (h + e));
  }

  // Identity of two aligned sequences: matching residues over the columns
  // where both have a residue (case and U/T aside).
  function pairIdentity(x, y, nt) {
    var same = 0, both = 0;
    for (var i = 0; i < x.length; i++) {
      var a = x.charAt(i), b = y.charAt(i);
      if (isGap(a) || isGap(b)) continue;
      both++;
      a = a.toUpperCase(); b = b.toUpperCase();
      if (nt) { if (a === "U") a = "T"; if (b === "U") b = "T"; }
      if (a === b) same++;
    }
    return both ? same / both : null;
  }

  var PAIRS_MOST = 300; // sequences; the mean over all pairs of the first ones

  function summary(a, cols) {
    cols = cols || columns(a);
    var n = a.seqs.length, cells = n * a.width, gaps = 0, star = 0, strong = 0, weak = 0, gapFree = 0;
    cols.forEach(function(c) { gaps += c.gaps; if (c.mark === "*") star++; else if (c.mark === ":") strong++; else if (c.mark === ".") weak++; if (!c.gaps) gapFree++; });
    var upto = Math.min(n, PAIRS_MOST), sum = 0, pairs = 0, nt = a.alphabet === "nucleotide";
    for (var i = 0; i < upto; i++) for (var j = i + 1; j < upto; j++) { var p = pairIdentity(a.seqs[i], a.seqs[j], nt); if (p !== null) { sum += p; pairs++; } }
    return {
      sequences: n, columns: a.width, alphabet: a.alphabet, gapPct: cells ? gaps / cells * 100 : 0,
      identical: star, strong: strong, weak: weak, gapFree: gapFree,
      meanIdentity: pairs ? sum / pairs * 100 : null, pairsOf: upto,
      consensus: cols.map(function(c) { return c.consensus; }).join(""),
      marks: cols.map(function(c) { return c.mark; }).join("")
    };
  }

  function ungapped(s) { return s.replace(/[-.~ ]/g, ""); }

  // The table BioPeek shows for an alignment: one row per sequence.
  function table(a) {
    var cols = columns(a), sm = summary(a, cols), cons = sm.consensus, nt = a.alphabet === "nucleotide";
    var rows = a.seqs.map(function(s, i) {
      var id = pairIdentity(s, cons, nt), plain = ungapped(s);
      var row = [a.names[i], plain.length, s.length - plain.length, id === null ? "" : Math.round(id * 1000) / 10, s];
      return row;
    });
    var stats = {
      "Sequences": sm.sequences.toLocaleString("en-US"),
      "Alignment columns": sm.columns.toLocaleString("en-US"),
      "Alphabet": sm.alphabet === "nucleotide" ? "DNA or RNA" : "Protein",
      "Identical columns (*)": sm.identical.toLocaleString("en-US") + pct(sm.identical, sm.columns)
    };
    if (sm.alphabet === "protein") {
      stats["Strongly similar columns (:)"] = sm.strong.toLocaleString("en-US") + pct(sm.strong, sm.columns);
      stats["Weakly similar columns (.)"] = sm.weak.toLocaleString("en-US") + pct(sm.weak, sm.columns);
    }
    stats["Columns without gaps"] = sm.gapFree.toLocaleString("en-US") + pct(sm.gapFree, sm.columns);
    stats["Gaps"] = sm.gapPct.toFixed(1) + "% of all cells";
    if (sm.meanIdentity !== null) stats["Mean pairwise identity"] = sm.meanIdentity.toFixed(1) + "%" + (sm.pairsOf < sm.sequences ? " (first " + sm.pairsOf + " sequences)" : "");
    ["ID", "AC", "DE", "TP"].forEach(function(t) { if (a.gf[t]) stats["Stockholm " + t] = a.gf[t].join(" "); });
    if (a.kind === "clustal" && a.marks.trim()) {
      var same = 0;
      for (var c = 0; c < a.width; c++) if ((a.marks.charAt(c) || " ") === sm.marks.charAt(c)) same++;
      stats["Conservation line in the file"] = same === a.width ? "Agrees with BioPeek's in every column" : "Differs from BioPeek's in " + (a.width - same) + " columns";
    }
    return {
      columns: ["id", "length", "gaps", "identity_to_consensus_pct", "sequence"],
      colTypes: ["str", "num", "num", "num", nt ? "seq" : "pseq"],
      rows: rows, stats: stats, msa: a, warnings: a.warnings.slice()
    };
  }
  function pct(x, n) { return n ? " (" + (x / n * 100).toFixed(1) + "%)" : ""; }

  // ── Colours ─────────────────────────────────────────────────────

  // Jalview's schemes, as its documentation lists them
  var ZAPPO = { I: "#ffafaf", L: "#ffafaf", V: "#ffafaf", A: "#ffafaf", M: "#ffafaf", F: "#ffc800", W: "#ffc800", Y: "#ffc800",
    K: "#6464ff", R: "#6464ff", H: "#6464ff", D: "#ff0000", E: "#ff0000", S: "#00ff00", T: "#00ff00", N: "#00ff00", Q: "#00ff00",
    P: "#ff00ff", G: "#ff00ff", C: "#ffff00" };
  var TAYLOR = { A: "#ccff00", R: "#0000ff", N: "#cc00ff", D: "#ff0000", C: "#ffff00", Q: "#ff00cc", E: "#ff0066", G: "#ff9900",
    H: "#0066ff", I: "#66ff00", L: "#33ff00", K: "#6600ff", M: "#00ff00", F: "#00ff66", P: "#ffcc00", S: "#ff3300", T: "#ff6600",
    W: "#00ccff", Y: "#00ffcc", V: "#99ff00" };
  var NUCLEOTIDE = { A: "#64f73f", C: "#ffb340", G: "#eb413c", T: "#3c88ee", U: "#3c88ee" };
  // Sequence logos as WebLogo colours them
  var LOGO_NT = { A: "#109648", C: "#255c99", G: "#f7b32b", T: "#d62839", U: "#d62839" };
  var LOGO_AA = {};
  "GSTYC".split("").forEach(function(c) { LOGO_AA[c] = "#109648"; });
  "QN".split("").forEach(function(c) { LOGO_AA[c] = "#8e44ad"; });
  "KRH".split("").forEach(function(c) { LOGO_AA[c] = "#255c99"; });
  "DE".split("").forEach(function(c) { LOGO_AA[c] = "#d62839"; });
  var SCHEMES = {
    nucleotide: { label: "Nucleotide", of: function(ch) { return NUCLEOTIDE[ch]; } },
    identity: { label: "Percent identity", of: function(ch, col) {
      if (ch !== col.consensus) return null;
      var n = col.share; return n > 0.8 ? "#6464ff" : n > 0.6 ? "#9999ff" : n > 0.4 ? "#ccccff" : null;
    } },
    zappo: { label: "Zappo", of: function(ch) { return ZAPPO[ch]; } },
    taylor: { label: "Taylor", of: function(ch) { return TAYLOR[ch]; } },
    none: { label: "No colour", of: function() { return null; } }
  };
  function schemesFor(alphabet) { return alphabet === "nucleotide" ? ["nucleotide", "identity", "none"] : ["zappo", "taylor", "identity", "none"]; }

  // ── The view ────────────────────────────────────────────────────

  function mount(container, o) {
    var a = o.msa, S = o.state || {}, doc = container.ownerDocument, dead = false;
    var cols = a._cols || (a._cols = columns(a));
    var css = root.getComputedStyle(doc.documentElement), v = function(n, d) { return css.getPropertyValue("--vw-" + n).trim() || d; };
    var schemes = schemesFor(a.alphabet);
    if (schemes.indexOf(S.scheme) === -1) S.scheme = schemes[0];
    S.cw = S.cw || 12;

    var wrap = el("div", "vw-msa");
    var bar = el("div", "vw-msa-bar");
    wrap.appendChild(bar);
    var btn = function(text, title, fn) { var b = el("button", "vw-tbtn", text); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.addEventListener("click", fn); bar.appendChild(b); return b; };
    var sel = el("select", "vw-msa-scheme");
    sel.setAttribute("aria-label", "Colour scheme");
    schemes.forEach(function(k) { var op = el("option", "", SCHEMES[k].label); op.value = k; sel.appendChild(op); });
    sel.value = S.scheme;
    sel.addEventListener("change", function() { S.scheme = sel.value; draw(); });
    bar.appendChild(sel);
    btn("\u2212", "Zoom out", function() { zoom(S.cw / 1.4); });
    btn("+", "Zoom in", function() { zoom(S.cw * 1.4); });
    var goBox = el("input", "vw-msa-go");
    goBox.type = "text"; goBox.placeholder = "Column or sequence name"; goBox.setAttribute("aria-label", "Go to a column or a sequence");
    goBox.addEventListener("keydown", function(e) { if (e.key === "Enter") goTo(goBox.value); });
    bar.appendChild(goBox);
    var saveBtn = btn("Save \u25be", "Save what is in view as a picture", function() {});
    if (root.BioPeekCore) root.BioPeekCore.saveMenu(saveBtn, root.BioPeekCore.pngChoices(savePng));
    btn("Logo SVG", "Save the sequence logo of the columns in view as SVG", saveLogo);
    var status = el("div", "vw-msa-status");
    status.setAttribute("aria-live", "polite");
    wrap.appendChild(status);
    var scroller = el("div", "vw-msa-scroll");
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "img");
    scroller.setAttribute("aria-label", "Alignment of " + a.seqs.length + " sequences over " + a.width + " columns. Arrow keys move; hover for each residue.");
    var sizer = el("div", "vw-msa-sizer"), canvas = el("canvas", "vw-msa-canvas");
    sizer.appendChild(canvas);
    scroller.appendChild(sizer);
    wrap.appendChild(scroller);
    container.appendChild(wrap);

    // Rows at the top, which stay while the sequences scroll
    var tracks = [{ key: "ruler", h: 18 }];
    Object.keys(a.gc).forEach(function(k) { tracks.push({ key: "gc", tag: k, h: 14, label: "#=GC " + k }); });
    tracks.push({ key: "consensus", h: 14, label: "Consensus" }, { key: "conservation", h: 24, label: "Conservation" }, { key: "logo", h: 46, label: "Logo (bits)" });
    var topH = tracks.reduce(function(s, t) { return s + t.h; }, 0) + 4;
    var nameW = 0, dpr = 1, W = 0, H = 0;

    function rowH() { return Math.max(10, Math.min(18, Math.round(S.cw * 1.15))); }
    function layout() {
      var g = canvas.getContext("2d");
      g.font = "12px " + v("mono", "monospace");
      var widest = 0;
      for (var i = 0; i < a.names.length && i < 5000; i++) widest = Math.max(widest, g.measureText(a.names[i]).width);
      nameW = Math.min(260, Math.max(90, Math.ceil(widest) + 16));
      sizer.style.width = (nameW + a.width * S.cw + 10) + "px";
      sizer.style.height = (topH + a.seqs.length * rowH() + 10) + "px";
    }
    function zoom(cw) {
      var mid = (scroller.scrollLeft + (scroller.clientWidth - nameW) / 2) / S.cw;
      S.cw = Math.max(1, Math.min(28, cw));
      layout();
      scroller.scrollLeft = mid * S.cw - (scroller.clientWidth - nameW) / 2;
      draw();
    }
    function goTo(text) {
      text = String(text).trim();
      if (!text) return;
      var c = Number(text.replace(/,/g, ""));
      if (c >= 1 && c <= a.width && Math.floor(c) === c) {
        scroller.scrollLeft = (c - 1) * S.cw - (scroller.clientWidth - nameW) / 2;
        S.mark = c - 1; draw();
        say("Column " + c.toLocaleString("en-US") + ": " + describeColumn(c - 1));
        return;
      }
      var low = text.toLowerCase(), k = a.names.findIndex(function(n) { return n.toLowerCase() === low; });
      if (k === -1) k = a.names.findIndex(function(n) { return n.toLowerCase().indexOf(low) !== -1; });
      if (k === -1) { say("No column or sequence called " + text); return; }
      scroller.scrollTop = k * rowH();
      S.row = k; draw();
      say(a.names[k]);
    }
    function say(t) { status.textContent = t; }

    function view() {
      var w = scroller.clientWidth, h = scroller.clientHeight, cw = S.cw, rh = rowH();
      var c0 = Math.max(0, Math.floor(scroller.scrollLeft / cw)), c1 = Math.min(a.width, Math.ceil((scroller.scrollLeft + w - nameW) / cw) + 1);
      var r0 = Math.max(0, Math.floor(scroller.scrollTop / rh)), r1 = Math.min(a.seqs.length, Math.ceil((scroller.scrollTop + h - topH) / rh) + 1);
      return { w: w, h: h, cw: cw, rh: rh, c0: c0, c1: c1, r0: r0, r1: r1, x: function(c) { return nameW + c * cw - scroller.scrollLeft; }, y: function(r) { return topH + r * rh - scroller.scrollTop; } };
    }

    var raf = 0;
    function draw() { if (!raf) raf = root.requestAnimationFrame(function() { raf = 0; if (!dead) paint(canvas, view()); }); }

    function paint(cv, V, forFile, scale) {
      // a picture to save may be drawn larger than the screen's
      var px = forFile && scale ? scale : (dpr = root.devicePixelRatio || 1);
      if (!forFile) { canvas.style.left = scroller.scrollLeft + "px"; canvas.style.top = scroller.scrollTop + "px"; canvas.style.width = V.w + "px"; canvas.style.height = V.h + "px"; }
      cv.width = Math.round(V.w * px); cv.height = Math.round(V.h * px);
      var g = cv.getContext("2d"), bg = v("bg", "#fff"), ink = v("text", "#222"), dim = v("text-dim", "#777"), line = v("border", "#ccc"), mono = v("mono", "monospace");
      var dark = doc.documentElement.classList.contains("dark");
      g.setTransform(px, 0, 0, px, 0, 0);
      g.fillStyle = bg; g.fillRect(0, 0, V.w, V.h);
      var letters = V.cw >= 8, scheme = SCHEMES[S.scheme];
      // Sequences
      g.save();
      g.beginPath(); g.rect(nameW, topH, V.w - nameW, V.h - topH); g.clip();
      g.font = Math.min(13, Math.round(V.cw * 0.95)) + "px " + mono;
      g.textAlign = "center"; g.textBaseline = "middle";
      for (var r = V.r0; r < V.r1; r++) {
        var s = a.seqs[r], y = V.y(r);
        if (r === S.row) { g.fillStyle = v("accent", "#38f"); g.globalAlpha = 0.12; g.fillRect(nameW, y, V.w, V.rh); g.globalAlpha = 1; }
        for (var c = V.c0; c < V.c1; c++) {
          var ch = s.charAt(c), up = ch.toUpperCase(), x = V.x(c);
          if (isGap(ch)) { if (V.cw >= 4) { g.fillStyle = line; g.fillRect(x + 1, y + V.rh / 2, V.cw - 2, 1); } continue; }
          var colour = scheme.of(up, cols[c]);
          if (colour) { g.fillStyle = colour; g.fillRect(x, y, V.cw, V.rh); }
          if (letters) { g.fillStyle = colour ? "#111" : ink; g.fillText(ch, x + V.cw / 2, y + V.rh / 2 + 1); }
          else if (!colour) { g.fillStyle = dim; g.fillRect(x, y + 2, V.cw, V.rh - 4); }
        }
      }
      if (S.mark != null && S.mark >= V.c0 && S.mark < V.c1) { g.strokeStyle = v("accent", "#38f"); g.lineWidth = 1.5; g.strokeRect(V.x(S.mark) + 0.5, 0, V.cw - 1, V.h); }
      g.restore();
      // Tracks at the top
      g.save();
      g.beginPath(); g.rect(nameW, 0, V.w - nameW, topH); g.clip();
      var ty = 0;
      tracks.forEach(function(t) {
        if (t.key === "ruler") {
          g.fillStyle = dim; g.font = "10px " + mono; g.textAlign = "center"; g.textBaseline = "alphabetic";
          var step = V.cw >= 10 ? 10 : V.cw >= 4 ? 50 : V.cw >= 2 ? 100 : 500;
          for (var c = Math.ceil((V.c0 + 1) / step) * step; c <= V.c1; c += step) { var x = V.x(c - 1) + V.cw / 2; g.fillText(c.toLocaleString("en-US"), x, ty + 11); g.fillRect(x, ty + 13, 1, 4); }
        } else if (t.key === "gc" || t.key === "consensus") {
          var str = t.key === "gc" ? a.gc[t.tag] : null;
          g.font = Math.min(12, Math.round(V.cw * 0.95)) + "px " + mono; g.textAlign = "center"; g.textBaseline = "middle";
          for (var c2 = V.c0; c2 < V.c1; c2++) {
            var chr = str ? str.charAt(c2) : cols[c2].consensus;
            if (!letters) { if (!str && cols[c2].share > 0.5) { g.fillStyle = dim; g.fillRect(V.x(c2), ty + 3, V.cw, t.h - 6); } continue; }
            g.fillStyle = str ? dim : ink; g.fillText(chr, V.x(c2) + V.cw / 2, ty + t.h / 2 + 1);
          }
        } else if (t.key === "conservation") {
          for (var c3 = V.c0; c3 < V.c1; c3++) {
            var col = cols[c3], bh = Math.round(col.share * (t.h - (letters ? 12 : 4)));
            g.fillStyle = col.mark === "*" ? (dark ? "#e6b800" : "#a37f00") : col.mark === ":" ? (dark ? "#9a9a40" : "#7a7a2a") : col.mark === "." ? dim : line;
            g.fillRect(V.x(c3) + (V.cw > 3 ? 1 : 0), ty + t.h - 2 - bh, Math.max(1, V.cw - (V.cw > 3 ? 2 : 0)), bh);
            if (letters && col.mark !== " ") { g.fillStyle = ink; g.font = "10px " + mono; g.textAlign = "center"; g.textBaseline = "alphabetic"; g.fillText(col.mark, V.x(c3) + V.cw / 2, ty + 9); }
          }
        } else if (t.key === "logo") {
          logo(g, V, ty, t.h, dark ? ink : "#111");
        }
        ty += t.h;
      });
      g.restore();
      g.fillStyle = line; g.fillRect(0, topH - 2, V.w, 1);
      // Names
      g.fillStyle = bg; g.fillRect(0, 0, nameW, V.h);
      g.fillStyle = line; g.fillRect(nameW - 1, 0, 1, V.h);
      g.textAlign = "left"; g.textBaseline = "middle";
      ty = 0;
      g.font = "11px " + mono; g.fillStyle = dim;
      tracks.forEach(function(t) { if (t.label) g.fillText(t.label, 8, ty + t.h / 2); ty += t.h; });
      g.save(); g.beginPath(); g.rect(0, topH, nameW, V.h - topH); g.clip();
      g.font = Math.min(12, V.rh - 1) + "px " + mono;
      for (var r2 = V.r0; r2 < V.r1; r2++) {
        g.fillStyle = r2 === S.row ? v("accent", "#38f") : ink;
        g.fillText(fit(g, a.names[r2], nameW - 14), 8, V.y(r2) + V.rh / 2 + 1);
      }
      g.restore();
      return g;
    }

    var logoMax = a.alphabet === "nucleotide" ? 2 : Math.log2(20);
    function logo(g, V, ty, h, ink) {
      var pal = a.alphabet === "nucleotide" ? LOGO_NT : LOGO_AA, mono = v("mono", "monospace");
      for (var c = V.c0; c < V.c1; c++) {
        var col = cols[c], m = 0, k;
        for (k in col.counts) m += col.counts[k];
        if (!m || !col.bits) continue;
        var stack = Object.keys(col.counts).map(function(k) { return [k, col.counts[k] / m * col.bits]; }).sort(function(p, q) { return p[1] - q[1]; });
        var y = ty + h - 2, x = V.x(c);
        stack.forEach(function(p) {
          var ph = p[1] / logoMax * (h - 4);
          if (ph < 0.6) return;
          g.fillStyle = pal[p[0]] || ink;
          if (V.cw >= 6 && ph >= 3) letter(g, p[0], x, y - ph, V.cw, ph, mono);
          else g.fillRect(x, y - ph, Math.max(1, V.cw - (V.cw > 3 ? 1 : 0)), ph);
          y -= ph;
        });
      }
    }
    // A letter stretched to fill its box, as logos draw them
    function letter(g, ch, x, y, w, h, mono) {
      g.save();
      g.font = "bold 100px " + mono;
      var m = g.measureText(ch), lw = m.width || 60, asc = m.actualBoundingBoxAscent || 72, desc = m.actualBoundingBoxDescent || 0;
      g.translate(x, y);
      g.scale(w / lw, h / (asc + desc));
      g.textAlign = "left"; g.textBaseline = "alphabetic";
      g.fillText(ch, 0, asc);
      g.restore();
    }
    function fit(g, s, w) { if (g.measureText(s).width <= w) return s; while (s.length > 3 && g.measureText(s + "\u2026").width > w) s = s.slice(0, -1); return s + "\u2026"; }

    function describeColumn(c) {
      var col = cols[c], m = 0, k, parts = [];
      for (k in col.counts) m += col.counts[k];
      Object.keys(col.counts).sort(function(p, q) { return col.counts[q] - col.counts[p]; }).slice(0, 6).forEach(function(k) { parts.push(k + " " + col.counts[k]); });
      return parts.join(", ") + (col.gaps ? ", gaps " + col.gaps : "") + "; consensus " + col.consensus + " in " + (col.share * 100).toFixed(0) + "%" +
        (col.mark !== " " ? ", Clustal mark " + col.mark : "") + ", " + col.bits.toFixed(2) + " bits";
    }
    function at(e) {
      var b = scroller.getBoundingClientRect(), V = view(), px = e.clientX - b.left, py = e.clientY - b.top;
      var c = px < nameW ? -1 : Math.floor((px - nameW + scroller.scrollLeft) / V.cw), r = py < topH ? -1 : Math.floor((py - topH + scroller.scrollTop) / V.rh);
      return { c: c >= 0 && c < a.width ? c : -1, r: r >= 0 && r < a.seqs.length ? r : -1, top: py < topH };
    }
    scroller.addEventListener("mousemove", function(e) {
      var p = at(e);
      if (p.c < 0) { if (p.r >= 0) say(a.names[p.r]); return; }
      if (p.top || p.r < 0) { say("Column " + (p.c + 1).toLocaleString("en-US") + ": " + describeColumn(p.c)); return; }
      var s = a.seqs[p.r], ch = s.charAt(p.c);
      say(a.names[p.r] + ", column " + (p.c + 1).toLocaleString("en-US") + ": " + (isGap(ch) ? "gap" : ch + ", residue " + ungapped(s.slice(0, p.c + 1)).length.toLocaleString("en-US") + " of the sequence"));
    });
    scroller.addEventListener("click", function(e) { var p = at(e); S.mark = p.c >= 0 ? p.c : null; S.row = p.r >= 0 && !p.top ? p.r : S.row; draw(); if (p.c >= 0) say("Column " + (p.c + 1).toLocaleString("en-US") + ": " + describeColumn(p.c)); });
    scroller.addEventListener("scroll", draw);
    scroller.addEventListener("keydown", function(e) {
      var V = view(), d = { ArrowLeft: [-V.cw, 0], ArrowRight: [V.cw, 0], ArrowUp: [0, -V.rh], ArrowDown: [0, V.rh] }[e.key];
      if (e.key === "+" || e.key === "=") { zoom(S.cw * 1.4); e.preventDefault(); return; }
      if (e.key === "-") { zoom(S.cw / 1.4); e.preventDefault(); return; }
      if (!d) return;
      var k = e.shiftKey ? 10 : 1;
      scroller.scrollLeft += d[0] * k; scroller.scrollTop += d[1] * k;
      e.preventDefault();
    });

    function savePng(scale) {
      var cv = doc.createElement("canvas"), V = view();
      paint(cv, V, true, scale);
      cv.toBlob(function(b) { o.save(b, (o.name || "alignment").replace(/\.[^.]+$/, "") + "_" + (V.c0 + 1) + "-" + V.c1 + (scale > 2 ? "_large" : "") + ".png"); });
    }
    function saveLogo() {
      var V = view(), c0 = V.c0, c1 = V.c1, w = 16, h = 80, pal = a.alphabet === "nucleotide" ? LOGO_NT : LOGO_AA, out = [];
      out.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + ((c1 - c0) * w + 40) + '" height="' + (h + 30) + '" font-family="Helvetica, Arial, sans-serif">');
      out.push('<rect width="100%" height="100%" fill="#fff"/>');
      out.push('<text x="4" y="12" font-size="10">bits</text><line x1="34" y1="4" x2="34" y2="' + (h + 4) + '" stroke="#000"/>');
      for (var t = 0; t <= Math.floor(logoMax); t++) out.push('<text x="22" y="' + (h + 4 - t / logoMax * h + 3) + '" font-size="9">' + t + "</text>");
      for (var c = c0; c < c1; c++) {
        var col = cols[c], m = 0, k;
        for (k in col.counts) m += col.counts[k];
        var x = 40 + (c - c0) * w, y = h + 4;
        if (m && col.bits) Object.keys(col.counts).map(function(k) { return [k, col.counts[k] / m * col.bits]; }).sort(function(p, q) { return p[1] - q[1]; }).forEach(function(p) {
          var ph = p[1] / logoMax * h;
          if (ph < 0.5) return;
          // A cap height of about 0.72 em: scaled to the box
          out.push('<text x="0" y="0" font-size="' + (w * 1.35).toFixed(1) + '" font-weight="bold" fill="' + (pal[p[0]] || "#000") + '" text-anchor="middle" transform="translate(' + (x + w / 2) + "," + y.toFixed(2) + ") scale(1," + (ph / (w * 1.35 * 0.72)).toFixed(4) + ')">' + xmlText(p[0]) + "</text>");
          y -= ph;
        });
        if ((c + 1) % 5 === 0 || c === c0) out.push('<text x="' + (x + w / 2) + '" y="' + (h + 20) + '" font-size="9" text-anchor="middle">' + (c + 1) + "</text>");
      }
      out.push("</svg>");
      o.save(new Blob([out.join("\n")], { type: "image/svg+xml" }), (o.name || "alignment").replace(/\.[^.]+$/, "") + "_logo_" + (c0 + 1) + "-" + c1 + ".svg");
    }

    var sizes = new ResizeObserver(draw);
    sizes.observe(scroller);
    var theme = new MutationObserver(draw);
    theme.observe(doc.documentElement, { attributes: true, attributeFilter: ["class"] });
    layout();
    if (S.left) scroller.scrollLeft = S.left;
    if (S.top) scroller.scrollTop = S.top;
    say(a.seqs.length.toLocaleString("en-US") + " sequences, " + a.width.toLocaleString("en-US") + " columns. Hover for a residue; click a column for its make-up.");
    draw();
    return {
      destroy: function() { dead = true; S.left = scroller.scrollLeft; S.top = scroller.scrollTop; sizes.disconnect(); theme.disconnect(); wrap.remove(); },
      redraw: draw
    };

    function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  }

  // Text for an SVG file: a residue can be any character the file holds (& or <,
  // or a control character, which XML has no way to hold)
  function xmlText(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "\ufffd"); }

  var api = {
    kindOf: kindOf, parse: parse, fromFasta: fromFasta, looksAligned: looksAligned, columns: columns, summary: summary,
    pairIdentity: pairIdentity, table: table, bits: bits, schemesFor: schemesFor, mount: mount, xmlText: xmlText, STRONG: STRONG, WEAK: WEAK
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekMsa = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
