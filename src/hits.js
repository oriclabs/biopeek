// Alignment hits as tables: PAF (minimap2's pairwise mapping format) and
// BLAST's tabular output (-outfmt 6, and 7 with its comment lines).
//
// PAF: 12 columns, then SAM-like tags (tp:A:P, NM:i:, cg:Z: ...), one
// column per tag. Its figures follow paftools.js stat (minimap2, MIT):
// primary alignments are those with an s2 tag, as minimap2 writes them;
// mapped bases are the query bases the primary alignments cover;
// substitutions are NM less the gap bases and ambiguous bases (nn).
//
// BLAST: the 12 standard columns of -outfmt 6, or the columns that a
// "# Fields:" line of -outfmt 7 names, under BLAST's short names (qseqid,
// pident, evalue ...). -outfmt 7 also says how many queries were searched
// and how many hits each had. scripts/check-hits.mjs compares the figures
// with paftools.js stat, with pandas, and with BLAST's own hit counts.
(function(root) {
  "use strict";

  var PAF_COLUMNS = ["qname", "qlen", "qstart", "qend", "strand", "tname", "tlen", "tstart", "tend", "matches", "block_len", "mapq"];
  var BLAST_STD = ["qseqid", "sseqid", "pident", "length", "mismatch", "gapopen", "qstart", "qend", "sstart", "send", "evalue", "bitscore"];
  // -outfmt 7's field names, as BLAST+ writes them, to their short names
  var FIELD = {
    "query id": "qseqid", "query gi": "qgi", "query acc.": "qacc", "query acc.ver": "qaccver", "query length": "qlen",
    "subject id": "sseqid", "subject ids": "sallseqid", "subject gi": "sgi", "subject gis": "sallgi", "subject acc.": "sacc",
    "subject acc.ver": "saccver", "subject accs.": "sallacc", "subject length": "slen", "q. start": "qstart", "q. end": "qend",
    "s. start": "sstart", "s. end": "send", "query seq": "qseq", "subject seq": "sseq", "evalue": "evalue", "bit score": "bitscore",
    "score": "score", "alignment length": "length", "% identity": "pident", "identical": "nident", "mismatches": "mismatch",
    "positives": "positive", "gap opens": "gapopen", "gaps": "gaps", "% positives": "ppos", "query/sbjct frames": "frames",
    "query frame": "qframe", "sbjct frame": "sframe", "BTOP": "btop", "subject tax id": "staxid", "subject sci name": "ssciname",
    "subject com names": "scomname", "subject blast name": "sblastname", "subject super kingdom": "sskingdom",
    "subject tax ids": "staxids", "subject sci names": "sscinames", "subject com names ": "scomnames", "subject title": "stitle",
    "subject titles": "salltitles", "subject strand": "sstrand", "% query coverage per subject": "qcovs",
    "% query coverage per hsp": "qcovhsp", "% query coverage per uniq subject": "qcovus"
  };
  var NUMERIC = { qlen: 1, slen: 1, qstart: 1, qend: 1, sstart: 1, send: 1, evalue: 1, bitscore: 1, score: 1, length: 1, pident: 1,
    nident: 1, mismatch: 1, positive: 1, gapopen: 1, gaps: 1, ppos: 1, qframe: 1, sframe: 1, qcovs: 1, qcovhsp: 1, qcovus: 1, staxid: 1 };

  function isCount(v) { return /^\d+$/.test(v); }
  function isNumber(v) { return /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v); }

  // ── Telling them apart ──────────────────────────────────────────

  function isPafLine(line) {
    var p = line.replace(/\r$/, "").split("\t");
    if (p.length < 12) return false;
    if (p[4] !== "+" && p[4] !== "-") return false;
    return [1, 2, 3, 6, 7, 8, 9, 10, 11].every(function(i) { return isCount(p[i]); }) && Number(p[2]) <= Number(p[3]) && Number(p[3]) <= Number(p[1]) &&
      Number(p[7]) <= Number(p[8]) && Number(p[8]) <= Number(p[6]) && Number(p[11]) <= 255;
  }
  function isBlastLine(line) {
    var p = line.replace(/\r$/, "").split("\t");
    if (p.length < 12) return false;
    return isNumber(p[2]) && Number(p[2]) <= 100 && [3, 4, 5, 6, 7, 8, 9].every(function(i) { return isCount(p[i]); }) && isNumber(p[10]) && isNumber(p[11]);
  }
  // "paf", "blast" or null, from the first lines that are not comments
  function kindOf(text) {
    if (/^# (T?BLAST[NPX]?|BLAST[NPX]|PSIBLAST|RPSBLAST|DELTABLAST)\S* \d/.test(text) || /^# Fields: /m.test(text.slice(0, 4000))) return "blast";
    var lines = text.slice(0, 20000).split("\n").filter(function(l) { return l && l.charAt(0) !== "#"; }).slice(0, 5);
    if (!lines.length) return null;
    if (lines.every(isPafLine)) return "paf";
    if (lines.every(isBlastLine)) return "blast";
    return null;
  }

  // ── PAF ─────────────────────────────────────────────────────────

  function parsePaf(text) {
    var lines = text.split("\n"), rows = [], tags = [], seen = {}, cg = [], warnings = [], bad = 0;
    lines.forEach(function(line) {
      if (!line || line.charAt(0) === "#") return;
      var p = line.replace(/\r$/, "").split("\t");
      if (p.length < 12) { bad++; return; }
      var row = p.slice(0, 12).map(function(v, i) { return i === 0 || i === 4 || i === 5 ? v : Number(v); }), t = {};
      for (var k = 12; k < p.length; k++) {
        var m = /^([A-Za-z][A-Za-z0-9]):([AifZHB]):(.*)$/.exec(p[k]);
        if (!m) continue;
        t[m[1]] = m[2] === "i" || m[2] === "f" ? Number(m[3]) : m[3];
        if (!seen[m[1]]) { seen[m[1]] = m[2]; tags.push(m[1]); }
      }
      row.tags = t;
      rows.push(row);
    });
    if (bad) warnings.push(bad + (bad === 1 ? " line has" : " lines have") + " fewer than PAF's 12 columns; left out.");
    var out = rows.map(function(r) { return r.slice(0, 12).concat(tags.map(function(k) { return r.tags[k] === undefined ? "" : r.tags[k]; })); });
    return {
      columns: PAF_COLUMNS.concat(tags), colTypes: PAF_COLUMNS.map(function(c, i) { return i === 0 || i === 4 || i === 5 ? "str" : "num"; }).concat(tags.map(function(k) { return seen[k] === "i" || seen[k] === "f" ? "num" : "str"; })),
      rows: out, stats: pafStats(rows), warnings: warnings, paf: { rows: rows }
    };
  }

  // Bases covered by intervals [start, end), as paftools.js stat counts them
  function covered(regs) {
    if (!regs.length) return 0;
    regs.sort(function(a, b) { return a[0] - b[0]; });
    var st = regs[0][0], en = regs[0][1], l = 0;
    for (var i = 1; i < regs.length; i++) {
      if (regs[i][0] < en) en = Math.max(en, regs[i][1]);
      else { l += en - st; st = regs[i][0]; en = regs[i][1]; }
    }
    return l + en - st;
  }

  var GAP_BINS = [[0, 50], [50, 100], [100, 300], [300, 400], [400, 1000], [1000, Infinity]];
  function binOf(l) { for (var i = 0; i < GAP_BINS.length; i++) if (l < GAP_BINS[i][1]) return i; return GAP_BINS.length - 1; }

  function pafFigures(rows) {
    var f = { alignments: rows.length, primary: 0, secondary: 0, queries: 0, queryBases: 0, mapped: 0, targets: 0, matches: 0, block: 0,
      mapq60: 0, withCigar: 0, subs: 0, ins: [0, 0, 0, 0, 0, 0], del: [0, 0, 0, 0, 0, 0], hasS2: false, forward: 0, reverse: 0 };
    var byQuery = new Map(), targets = new Set(), re = /(\d+)([MIDSHNX=])/g, m;
    rows.forEach(function(r) {
      f.matches += r[9]; f.block += r[10];
      if (r[11] >= 60) f.mapq60++;
      if (r[4] === "+") f.forward++; else f.reverse++;
      targets.add(r[5]);
      if (r.tags.s2 !== undefined) f.hasS2 = true;
    });
    rows.forEach(function(r) {
      // minimap2 writes s2 on primary alignments only; a file without any
      // s2 (another aligner) counts tp:A:P, or every line
      var primary = f.hasS2 ? r.tags.s2 !== undefined : r.tags.tp !== undefined ? r.tags.tp === "P" : true;
      if (!primary) { f.secondary++; return; }
      f.primary++;
      var q = byQuery.get(r[0]);
      if (!q) byQuery.set(r[0], (q = { len: r[1], regs: [] }));
      q.regs.push([r[2], r[3]]);
      var cg = r.tags.cg;
      if (typeof cg !== "string") return;
      f.withCigar++;
      var gapBases = 0;
      re.lastIndex = 0;
      while ((m = re.exec(cg))) {
        var l = Number(m[1]);
        if (m[2] === "I") { f.ins[binOf(l)]++; gapBases += l; }
        else if (m[2] === "D") { f.del[binOf(l)]++; gapBases += l; }
      }
      if (typeof r.tags.NM === "number") f.subs += Math.max(0, r.tags.NM - gapBases - (r.tags.nn || 0));
    });
    byQuery.forEach(function(q) { f.queries++; f.queryBases += q.len; f.mapped += covered(q.regs); });
    f.targets = targets.size;
    return f;
  }

  function pafStats(rows) {
    var f = pafFigures(rows), n = function(v) { return v.toLocaleString("en-US"); }, s = {};
    s["Alignments"] = n(f.alignments);
    s["Primary alignments"] = n(f.primary);
    s["Secondary alignments"] = n(f.secondary);
    s["Query sequences aligned"] = n(f.queries);
    s["Bases in those queries"] = n(f.queryBases);
    s["Query bases covered by primary alignments"] = n(f.mapped) + (f.queryBases ? " (" + (f.mapped / f.queryBases * 100).toFixed(2) + "%)" : "");
    s["Target sequences"] = n(f.targets);
    s["Matching bases"] = n(f.matches);
    s["Alignment block bases"] = n(f.block);
    if (f.block) s["Identity (matching / block)"] = (f.matches / f.block * 100).toFixed(2) + "%";
    s["Forward / reverse strand"] = n(f.forward) + " / " + n(f.reverse);
    s["MAPQ 60 or more"] = n(f.mapq60) + (f.alignments ? " (" + (f.mapq60 / f.alignments * 100).toFixed(1) + "%)" : "");
    if (f.withCigar) {
      s["Substitutions (primary, from NM)"] = n(f.subs);
      var sum = function(a, i, j) { var x = 0; for (var k = i; k < j; k++) x += a[k]; return x; };
      s["Insertions under 50 bp (primary)"] = n(f.ins[0]);
      s["Insertions of 50 bp or more"] = n(sum(f.ins, 1, 6)) + " (" + n(f.ins[5]) + " of 1 kb or more)";
      s["Deletions under 50 bp (primary)"] = n(f.del[0]);
      s["Deletions of 50 bp or more"] = n(sum(f.del, 1, 6)) + " (" + n(f.del[5]) + " of 1 kb or more)";
    }
    return s;
  }

  // A dot plot of the alignments: targets along x, queries along y, each in
  // the order first seen; forward and reverse in two colours. At most
  // `most` alignments are drawn (the longest).
  function dotPlot(rows, opts) {
    opts = opts || {};
    var most = opts.most || 50000, W = opts.width || 720, H = opts.height || 560, pad = 54;
    var tOff = new Map(), qOff = new Map(), tLen = 0, qLen = 0;
    rows.forEach(function(r) {
      if (!tOff.has(r[5])) { tOff.set(r[5], tLen); tLen += r[6]; }
      if (!qOff.has(r[0])) { qOff.set(r[0], qLen); qLen += r[1]; }
    });
    var drawn = rows.length > most ? rows.slice().sort(function(a, b) { return b[10] - a[10]; }).slice(0, most) : rows;
    var sx = (W - pad - 12) / Math.max(1, tLen), sy = (H - pad - 12) / Math.max(1, qLen);
    var fwd = [], rev = [];
    drawn.forEach(function(r) {
      var x0 = pad + (tOff.get(r[5]) + r[7]) * sx, x1 = pad + (tOff.get(r[5]) + r[8]) * sx;
      var ya = H - pad - (qOff.get(r[0]) + r[2]) * sy, yb = H - pad - (qOff.get(r[0]) + r[3]) * sy;
      if (r[4] === "+") fwd.push("M" + x0.toFixed(1) + " " + ya.toFixed(1) + "L" + x1.toFixed(1) + " " + yb.toFixed(1));
      else rev.push("M" + x0.toFixed(1) + " " + yb.toFixed(1) + "L" + x1.toFixed(1) + " " + ya.toFixed(1));
    });
    var esc = function(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
    var svg = ['<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" font-family="system-ui, sans-serif" font-size="10">'];
    svg.push('<rect x="' + pad + '" y="12" width="' + (W - pad - 12) + '" height="' + (H - pad - 12) + '" fill="none" stroke="currentColor" stroke-opacity="0.35"/>');
    // Sequence edges, when there are few enough to tell apart
    if (tOff.size <= 60) tOff.forEach(function(o, name) { var x = pad + o * sx; if (o) svg.push('<line x1="' + x.toFixed(1) + '" y1="12" x2="' + x.toFixed(1) + '" y2="' + (H - pad) + '" stroke="currentColor" stroke-opacity="0.2"/>'); });
    if (qOff.size <= 60) qOff.forEach(function(o) { var y = H - pad - o * sy; if (o) svg.push('<line x1="' + pad + '" y1="' + y.toFixed(1) + '" x2="' + (W - 12) + '" y2="' + y.toFixed(1) + '" stroke="currentColor" stroke-opacity="0.2"/>'); });
    svg.push('<path d="' + fwd.join("") + '" stroke="#0072b2" stroke-width="1.4" fill="none"/>');
    svg.push('<path d="' + rev.join("") + '" stroke="#d55e00" stroke-width="1.4" fill="none"/>');
    var tName = tOff.size === 1 ? tOff.keys().next().value : tOff.size.toLocaleString("en-US") + " targets";
    var qName = qOff.size === 1 ? qOff.keys().next().value : qOff.size.toLocaleString("en-US") + " queries";
    svg.push('<text x="' + ((W + pad) / 2) + '" y="' + (H - 14) + '" text-anchor="middle" fill="currentColor">' + esc(tName) + " (" + Math.round(tLen).toLocaleString("en-US") + " bp)</text>");
    svg.push('<text transform="translate(14,' + ((H - pad) / 2 + 6) + ') rotate(-90)" text-anchor="middle" fill="currentColor">' + esc(qName) + " (" + Math.round(qLen).toLocaleString("en-US") + " bp)</text>");
    // The key: a stroke of each colour, its words in the page's ink
    var ky = H - pad + 14;
    svg.push('<line x1="' + pad + '" y1="' + (ky - 4) + '" x2="' + (pad + 16) + '" y2="' + (ky - 4) + '" stroke="#0072b2" stroke-width="3"/><text x="' + (pad + 20) + '" y="' + ky + '" fill="currentColor">forward ' + fwd.length.toLocaleString("en-US") + "</text>");
    svg.push('<line x1="' + (pad + 120) + '" y1="' + (ky - 4) + '" x2="' + (pad + 136) + '" y2="' + (ky - 4) + '" stroke="#d55e00" stroke-width="3"/><text x="' + (pad + 140) + '" y="' + ky + '" fill="currentColor">reverse ' + rev.length.toLocaleString("en-US") + "</text>");
    if (drawn.length < rows.length) svg.push('<text x="' + (W - 12) + '" y="' + (H - pad + 14) + '" text-anchor="end" fill="currentColor">the ' + most.toLocaleString("en-US") + " longest of " + rows.length.toLocaleString("en-US") + "</text>");
    svg.push("</svg>");
    return svg.join("");
  }

  // ── BLAST tabular ───────────────────────────────────────────────

  function parseBlast(text) {
    var lines = text.split("\n"), columns = null, rows = [], warnings = [], queries = 0, zero = 0, said = [], program = "", database = "";
    var current = null;
    lines.forEach(function(line) {
      line = line.replace(/\r$/, "");
      if (!line) return;
      var m;
      if (line.charAt(0) === "#") {
        if ((m = /^# Fields: (.*)$/.exec(line))) {
          var named = m[1].split(", ").map(function(f) { var k = f.trim(); return FIELD[k] || k.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""); });
          if (!columns) columns = named;
        } else if ((m = /^# Query: (.*)$/.exec(line))) { queries++; current = { query: m[1].split(/\s/)[0], said: null, rows: 0 }; said.push(current); }
        else if ((m = /^# (\d+) hits found$/.exec(line))) { if (current) current.said = Number(m[1]); if (m[1] === "0") zero++; }
        else if ((m = /^# (\S*BLAST\S*) (.*)$/.exec(line)) && !program) program = m[1] + " " + m[2];
        else if ((m = /^# Database: (.*)$/.exec(line)) && !database) database = m[1];
        return;
      }
      var p = line.split("\t");
      if (current) current.rows++;
      rows.push(p);
    });
    columns = columns || BLAST_STD.slice();
    var width = columns.length;
    var odd = rows.filter(function(r) { return r.length !== width; }).length;
    if (odd) warnings.push(odd + (odd === 1 ? " line has" : " lines have") + " another number of columns than the " + width + " named.");
    rows = rows.map(function(r) { return columns.map(function(c, i) { var v = r[i] === undefined ? "" : r[i]; return NUMERIC[c] && isNumber(v) ? Number(v) : v; }); });
    var blast = { columns: columns, rows: rows, queries: queries, zero: zero, said: said, program: program, database: database };
    return {
      columns: columns, colTypes: columns.map(function(c) { return NUMERIC[c] ? "num" : "str"; }),
      rows: rows, stats: blastStats(blast), warnings: warnings, blast: blast
    };
  }

  function blastFigures(b) {
    var c = function(n) { return b.columns.indexOf(n); };
    var q = c("qseqid") !== -1 ? c("qseqid") : c("qaccver") !== -1 ? c("qaccver") : c("qacc");
    var s = c("sseqid") !== -1 ? c("sseqid") : c("saccver") !== -1 ? c("saccver") : c("sacc");
    var pid = c("pident"), ev = c("evalue"), bit = c("bitscore"), len = c("length");
    var f = { hits: b.rows.length, queriesWithHits: 0, subjects: 0, pairs: 0, meanPident: null, strong: 0, bestPident: null, length: 0, lengthMean: null };
    var queries = new Map(), subjects = new Set(), pairs = new Set(), sum = 0, n = 0;
    b.rows.forEach(function(r) {
      if (q !== -1) {
        var best = queries.get(r[q]);
        if (!best || (bit !== -1 && r[bit] > best[bit])) queries.set(r[q], r);
      }
      if (s !== -1) { subjects.add(r[s]); if (q !== -1) pairs.add(r[q] + "\u0000" + r[s]); }
      if (pid !== -1 && typeof r[pid] === "number") { sum += r[pid]; n++; }
      if (ev !== -1 && typeof r[ev] === "number" && r[ev] <= 1e-5) f.strong++;
      if (len !== -1 && typeof r[len] === "number") f.length += r[len];
    });
    f.queriesWithHits = queries.size; f.subjects = subjects.size; f.pairs = pairs.size;
    if (n) f.meanPident = sum / n;
    if (len !== -1 && b.rows.length) f.lengthMean = f.length / b.rows.length;
    if (pid !== -1 && queries.size) { var bs = 0; queries.forEach(function(r) { bs += r[pid]; }); f.bestPident = bs / queries.size; }
    f.hasEvalue = ev !== -1; f.hasBits = bit !== -1;
    return f;
  }

  function blastStats(b) {
    var f = blastFigures(b), n = function(v) { return v.toLocaleString("en-US"); }, s = {};
    if (b.program) s["Program"] = b.program;
    if (b.database) s["Database"] = b.database;
    if (b.queries) s["Queries searched"] = n(b.queries) + " (" + n(b.zero) + " with no hits)";
    s["Hits (HSPs)"] = n(f.hits);
    s["Queries with hits"] = n(f.queriesWithHits);
    s["Subjects hit"] = n(f.subjects);
    s["Query-subject pairs"] = n(f.pairs);
    if (f.meanPident !== null) s["Mean % identity"] = f.meanPident.toFixed(2);
    if (f.bestPident !== null && f.hasBits) s["Mean % identity of each query's best hit (by bit score)"] = f.bestPident.toFixed(2);
    if (f.lengthMean !== null) s["Mean alignment length"] = f.lengthMean.toFixed(1);
    if (f.hasEvalue) s["E-value 1e-5 or less"] = n(f.strong) + (f.hits ? " (" + (f.strong / f.hits * 100).toFixed(1) + "%)" : "");
    var told = b.said.filter(function(x) { return x.said !== null; });
    if (told.length) {
      var differ = told.filter(function(x) { return x.said !== x.rows; }).length;
      s["Hits per query against BLAST's own counts"] = differ ? differ + " queries differ" : "Agree for all " + n(told.length) + " queries";
    }
    return s;
  }

  var api = {
    kindOf: kindOf, isPafLine: isPafLine, isBlastLine: isBlastLine, parsePaf: parsePaf, pafFigures: pafFigures, covered: covered,
    dotPlot: dotPlot, parseBlast: parseBlast, blastFigures: blastFigures, PAF_COLUMNS: PAF_COLUMNS, BLAST_STD: BLAST_STD
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekHits = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
