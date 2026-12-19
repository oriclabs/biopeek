// Plots for tables BioPeek recognises: volcano and MA plots for
// differential expression results (DESeq2, edgeR, limma), Manhattan and QQ
// plots for GWAS results. recognise() says which columns led to the guess,
// so the page can show it and the person can change it. The figures (counts
// up and down, the genomic inflation factor) are computed here, without a
// page, so tests/unit/plots.test.js checks them in Node; draw() is the
// canvas.
(function(root) {
  "use strict";

  // ── Recognising a table ─────────────────────────────────────────

  var NAMES = {
    lfc: /^(log2_?fold_?change|log2fc|logfc|log2\.?fc|lfc|log2_fc|avg_log2fc)$/i,
    padj: /^(padj|p\.?adj|p_adj|p_val_adj|fdr|adj\.?p\.?val|q\.?val(ue)?|qval|bh)$/i,
    pvalue: /^(pvalue|p\.?value|p_?val|pval|p)$/i,
    mean: /^(basemean|aveexpr|logcpm|mean_?expr(ession)?|avg_?expr)$/i,
    gene: /^(gene|genes|symbol|gene_?symbol|gene_?name|gene_?id|feature|id|name|row\.?names?|x|)$/i,
    chrom: /^(#?chr|#?chrom|chromosome|chr_?name)$/i,
    pos: /^(bp|pos|position|base_pair_location|bp_?hg\d+|location)$/i,
    gwasP: /^(p|pval|p_?value|p-value|p_wald|p_lrt|p_bolt_lmm(_inf)?|frequentist_add_pvalue)$/i,
    variant: /^(snp|rsid|variant_?id|marker|id|snpid|rs)$/i
  };

  function find(columns, re, used) {
    for (var i = 0; i < columns.length; i++) if (!used[i] && re.test(String(columns[i]).trim())) return i;
    return -1;
  }

  // { kind: "de" | "gwas", cols: {...}, why: "..." } or null. types are the
  // table's column types ("num", "str").
  function recognise(columns, types) {
    var num = function(i) { return i >= 0 && types[i] === "num"; };
    var used = {};
    var lfc = find(columns, NAMES.lfc, used);
    var padj = find(columns, NAMES.padj, used), pv = find(columns, NAMES.pvalue, used);
    if (num(lfc) && (num(padj) || num(pv))) {
      var cols = { lfc: lfc, p: num(padj) ? padj : pv, adjusted: num(padj), mean: find(columns, NAMES.mean, used), gene: -1 };
      if (!num(cols.mean)) cols.mean = -1;
      cols.meanLog = cols.mean >= 0 && !/^basemean$/i.test(String(columns[cols.mean]).trim());
      cols.gene = find(columns, NAMES.gene, used);
      if (cols.gene < 0 || types[cols.gene] === "num") cols.gene = types.indexOf("str");
      var names = [columns[lfc], columns[cols.p]].concat(cols.mean >= 0 ? [columns[cols.mean]] : []);
      return { kind: "de", cols: cols, why: "the columns " + names.join(", ") };
    }
    var chrom = find(columns, NAMES.chrom, used), pos = find(columns, NAMES.pos, used), gp = find(columns, NAMES.gwasP, used);
    if (chrom >= 0 && num(pos) && num(gp)) {
      var variant = find(columns, NAMES.variant, used);
      return { kind: "gwas", cols: { chrom: chrom, pos: pos, p: gp, variant: variant }, why: "the columns " + [columns[chrom], columns[pos], columns[gp]].join(", ") };
    }
    return null;
  }

  function finite(v) { return typeof v === "number" && isFinite(v); }
  function num(v) { return typeof v === "number" ? v : v === undefined || v === null || v === "" ? NaN : Number(v); }

  // ── Where the numbers come from ─────────────────────────────────
  // A source: { n, lfc(i), p(i), mean(i), chrom(i), pos(i), name(i), row(i) }:
  // the table's loaded rows, or the columns a whole-file pass collected.
  function fromRows(rows, cols) {
    var at = function(c) { return c >= 0 ? function(i) { return num(rows[i][c]); } : function() { return NaN; }; };
    var name = cols.gene >= 0 ? cols.gene : cols.variant !== undefined ? cols.variant : -1;
    return { n: rows.length, lfc: at(cols.lfc), p: at(cols.p), mean: at(cols.mean), pos: at(cols.pos),
      chrom: function(i) { var c = rows[i][cols.chrom]; return c === undefined || c === null || c === "NA" || c !== c ? "" : String(c); },
      name: function(i) { return name >= 0 ? String(rows[i][name]) : "row " + (i + 1); }, row: function(i) { return i; } };
  }

  // The plot's columns from every line of a file, kept as typed arrays (a
  // row costs about 20 bytes, so a 10-million-variant GWAS stays small).
  // fields are a line's cells as text.
  function collector(known) {
    var cols = known.cols, gwas = known.kind === "gwas", size = 1 << 16, n = 0;
    var a = new Float64Array(size), b = new Float64Array(size), c = new Float64Array(size), code = gwas ? new Uint32Array(size) : null;
    var codes = {}, chromNames = [], names = [];
    var nameCol = gwas ? cols.variant : cols.gene;
    function grow() {
      size *= 2;
      var g = function(old) { var x = new old.constructor(size); x.set(old); return x; };
      a = g(a); b = g(b); c = g(c); if (code) code = g(code);
    }
    return {
      row: function(fields) {
        if (n === size) grow();
        if (gwas) {
          var ch = fields[cols.chrom] === undefined ? "" : fields[cols.chrom];
          if (ch === "NA") ch = "";
          if (codes[ch] === undefined) { codes[ch] = chromNames.length; chromNames.push(ch); }
          code[n] = codes[ch];
          a[n] = num(fields[cols.pos]); b[n] = num(fields[cols.p]);
        } else {
          a[n] = num(fields[cols.lfc]); b[n] = num(fields[cols.p]); c[n] = cols.mean >= 0 ? num(fields[cols.mean]) : NaN;
          names.push(nameCol >= 0 && fields[nameCol] !== undefined ? fields[nameCol] : "");
        }
        n++;
      },
      result: function() {
        return { n: n, lfc: function(i) { return a[i]; }, pos: function(i) { return a[i]; }, p: function(i) { return b[i]; }, mean: function(i) { return c[i]; },
          chrom: function(i) { return chromNames[code[i]]; },
          name: function(i) { return gwas ? (nameCol >= 0 ? "" : "variant " + (i + 1)) : names[i] || "row " + (i + 1); },
          row: function() { return -1; }, whole: true };
      }
    };
  }

  // A plot keeps every point that stands out and an even share of the
  // rest, so a million points draw quickly; the counts cover them all.
  var MAX_POINTS = 200000;

  // ── Differential expression ─────────────────────────────────────

  // Each row's place and group: "up", "down" or "ns" (not significant),
  // as DESeq2's and EnhancedVolcano's defaults have it: significant when
  // p < alpha and |log2 fold change| >= lfc. Rows without both numbers are
  // counted as left out (DESeq2 writes NA for padj of filtered genes).
  function volcano(src, opts) {
    var alpha = opts && opts.alpha !== undefined ? opts.alpha : 0.05, cut = opts && opts.lfc !== undefined ? opts.lfc : 1;
    var points = [], counts = { up: 0, down: 0, ns: 0, missing: 0 }, step = Math.max(1, Math.ceil(src.n / MAX_POINTS));
    for (var i = 0; i < src.n; i++) {
      var x = src.lfc(i), p = src.p(i);
      if (!finite(x) || !finite(p) || p < 0 || p > 1) { counts.missing++; continue; }
      var group = p < alpha && x >= cut ? "up" : p < alpha && x <= -cut ? "down" : "ns";
      counts[group]++;
      if (group === "ns" && i % step) continue;
      // p of 0 (below the smallest double) is drawn at the top
      points.push({ i: i, row: src.row(i), x: x, y: p > 0 ? -Math.log10(p) : Infinity, p: p, group: group });
    }
    var top = finiteMax(points.map(function(d) { return d.y; }));
    points.forEach(function(d) { if (d.y === Infinity) { d.y = top * 1.05 || 300; d.capped = true; } });
    return { points: points, counts: counts, alpha: alpha, lfc: cut };
  }

  // MA: the mean (log10 of DESeq2's baseMean; limma's AveExpr and edgeR's
  // logCPM are log scales already) against the log2 fold change.
  function ma(src, meanLog, opts) {
    var alpha = opts && opts.alpha !== undefined ? opts.alpha : 0.05;
    var points = [], counts = { up: 0, down: 0, ns: 0, missing: 0 }, step = Math.max(1, Math.ceil(src.n / MAX_POINTS));
    for (var i = 0; i < src.n; i++) {
      var m = src.mean(i), y = src.lfc(i), p = src.p(i);
      if (!finite(m) || !finite(y) || (!meanLog && m <= 0)) { counts.missing++; continue; }
      var sig = finite(p) && p < alpha;
      var group = sig && y > 0 ? "up" : sig && y < 0 ? "down" : "ns";
      counts[group]++;
      if (group === "ns" && i % step) continue;
      points.push({ i: i, row: src.row(i), x: meanLog ? m : Math.log10(m), y: y, group: group });
    }
    return { points: points, counts: counts, alpha: alpha };
  }

  // The most significant rows, for labels: smallest p, then largest |x|
  function topRows(points, n) {
    return points.filter(function(d) { return d.group !== "ns"; })
      .sort(function(a, b) { return a.p - b.p || Math.abs(b.x) - Math.abs(a.x); }).slice(0, n);
  }

  // ── GWAS ────────────────────────────────────────────────────────

  // Chromosomes in the order a genome has them: 1-22, X, Y, M, then the rest
  function chromKey(c) {
    var s = String(c).replace(/^chr/i, "");
    if (/^\d+$/.test(s)) return [0, Number(s), ""];
    var named = { X: 23, Y: 24, XY: 25, M: 26, MT: 26 }[s.toUpperCase()];
    return named ? [0, named, ""] : [1, 0, s];
  }
  function chromOrder(a, b) {
    var x = chromKey(a), y = chromKey(b);
    return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0);
  }

  // Each variant along one axis: chromosomes end to end, in genome order,
  // each as long as its last variant's position. Every variant below 1e-3
  // is drawn, and an even share of the rest.
  function manhattan(src) {
    var ends = {}, missing = 0, genomeWide = 0, suggestive = 0, good = 0;
    for (var i = 0; i < src.n; i++) {
      var c = src.chrom(i), pos = src.pos(i), p = src.p(i);
      if (!c || !finite(pos) || !finite(p) || p <= 0 || p > 1) { missing++; continue; }
      good++;
      if (!(pos <= ends[c])) ends[c] = pos;
      if (p < 5e-8) genomeWide++;
      if (p < 1e-5) suggestive++;
    }
    var names = Object.keys(ends).sort(chromOrder), offset = 0, chroms = [], start = {}, index = {};
    names.forEach(function(name, ci) { start[name] = offset; index[name] = ci; chroms.push({ name: name, start: offset, end: offset + ends[name] }); offset += ends[name]; });
    var step = Math.max(1, Math.ceil(good / MAX_POINTS)), points = [];
    for (var j = 0; j < src.n; j++) {
      var cj = src.chrom(j), pj = src.p(j), sj = src.pos(j);
      if (!cj || !finite(sj) || !finite(pj) || pj <= 0 || pj > 1) continue;
      if (pj >= 1e-3 && j % step) continue;
      points.push({ i: j, row: src.row(j), x: start[cj] + sj, y: -Math.log10(pj), p: pj, group: index[cj] % 2 ? "b" : "a", chrom: cj });
    }
    return { points: points, chroms: chroms, missing: missing, genomeWide: genomeWide, suggestive: suggestive };
  }

  // The inverse of the standard normal distribution: Acklam's algorithm,
  // with a relative error under 1.2e-9, well within what lambda needs.
  function qnorm(p) {
    if (p <= 0) return -Infinity;
    if (p >= 1) return Infinity;
    var a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    var b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    var c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    var d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    var lo = 0.02425, q, r;
    if (p < lo) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
    if (p <= 1 - lo) { q = p - 0.5; r = q * q; return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1); }
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  // A p-value's chi-square with one degree of freedom
  function chi1(p) { var z = qnorm(p / 2); return z * z; }

  // QQ: observed against expected -log10 p, and the genomic inflation
  // factor lambda = median(chi-square of each p, 1 df) / 0.4549364 (the
  // chi-square median), as GenABEL and qqman compute it. The chi-square
  // falls as p rises, so its median is that of the median p. The 5,000
  // smallest p-values are drawn, and an even share of the rest.
  function qq(src) {
    var good = new Float64Array(src.n), n = 0;
    for (var i = 0; i < src.n; i++) { var p = src.p(i); if (finite(p) && p > 0 && p <= 1) good[n++] = p; }
    good = good.subarray(0, n).sort();
    var median = !n ? NaN : n % 2 ? chi1(good[(n - 1) / 2]) : (chi1(good[n / 2 - 1]) + chi1(good[n / 2])) / 2;
    var points = [], step = Math.max(1, Math.ceil(n / 50000));
    for (var k = 0; k < n; k++) if (k < 5000 || k % step === 0 || k === n - 1) points.push({ x: -Math.log10((k + 0.5) / n), y: -Math.log10(good[k]) });
    return { points: points, n: n, lambda: median / 0.454936423119572 };
  }

  function finiteMax(list) { var m = -Infinity; for (var i = 0; i < list.length; i++) if (isFinite(list[i]) && list[i] > m) m = list[i]; return m === -Infinity ? 0 : m; }

  // ── Drawing ─────────────────────────────────────────────────────

  // Okabe-Ito colours, which colour-blind readers tell apart
  var COLOURS = { up: "#d55e00", down: "#0072b2", ns: "#9a9a9a", a: "#0072b2", b: "#56b4e9", one: "#0072b2" };

  function niceTicks(lo, hi, want) {
    if (!(hi > lo)) return [lo];
    var raw = (hi - lo) / (want || 5), mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    var step = (f >= 5 ? 5 : f >= 2 ? 2 : 1) * mag, out = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
      out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
      // a step too small to move v (a range far below v's precision) would never end
      if (v + step === v || out.length > 1000) break;
    }
    return out;
  }
  function tickText(v) {
    var a = Math.abs(v);
    if (a >= 1e6) return (v / 1e6).toLocaleString("en-US", { maximumFractionDigits: 1 }) + "M";
    return Number(v.toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 4 });
  }

  // A plot on a canvas: spec { points: [{x, y, group, row}], xLabel, yLabel,
  // hlines: [[y, text]], vlines: [[x, text]], diagonal, labels: [{x, y, text}],
  // xTicks: [[x, text]] (in place of numbers), name(point) -> text for the
  // hover, pick(point) for a click }. Returns the canvas.
  function draw(spec, width, height) {
    var doc = root.document, canvas = doc.createElement("canvas"), dpr = spec.dpr || root.devicePixelRatio || 1;
    var w = width || 560, h = height || 320, pad = { left: 56, right: 14, top: 14, bottom: 42 };
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = "100%";
    canvas.style.maxWidth = w + "px";
    canvas.style.display = "block";
    canvas.style.margin = "0 auto";
    var g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    var css = root.getComputedStyle ? root.getComputedStyle(doc.documentElement) : null;
    var ink = (css && css.getPropertyValue("--vw-text-dim").trim()) || "#666", line = (css && css.getPropertyValue("--vw-border").trim()) || "#ccc";
    // ranges by loop: spreading 200,000 points into Math.min overflows the stack
    var pts = spec.points, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (var pi = 0; pi < pts.length; pi++) {
      var px0 = pts[pi].x, py0 = pts[pi].y;
      if (px0 < x0) x0 = px0; if (px0 > x1) x1 = px0; if (py0 < y0) y0 = py0; if (py0 > y1) y1 = py0;
    }
    if (spec.xMin !== undefined && spec.xMin < x0) x0 = spec.xMin;
    (spec.hlines || []).forEach(function(l) { if (l[0] > y1) y1 = l[0]; });
    if (spec.yFromZero) y0 = 0;
    if (!pts.length) { x0 = 0; x1 = 1; y0 = 0; y1 = 1; }
    var xp = (x1 - x0) * 0.03 || 1, yp = (y1 - y0) * 0.05 || 1;
    if (!spec.xTicks) { x0 -= xp; x1 += xp; }
    if (!spec.yFromZero) y0 -= yp;
    y1 += yp;
    var cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    var X = function(v) { return pad.left + (v - x0) / (x1 - x0) * cw; }, Y = function(v) { return pad.top + ch - (v - y0) / (y1 - y0) * ch; };
    g.font = "10px system-ui, sans-serif";
    g.fillStyle = ink;
    g.strokeStyle = line;
    g.lineWidth = 1;
    // axes and ticks
    g.beginPath(); g.moveTo(pad.left, pad.top); g.lineTo(pad.left, pad.top + ch); g.lineTo(pad.left + cw, pad.top + ch); g.stroke();
    g.textAlign = "right"; g.textBaseline = "middle";
    niceTicks(y0, y1, 5).forEach(function(v) { var y = Y(v); g.fillText(tickText(v), pad.left - 5, y); g.beginPath(); g.moveTo(pad.left - 3, y); g.lineTo(pad.left, y); g.stroke(); });
    g.textAlign = "center"; g.textBaseline = "top";
    var lastRight = -Infinity;
    (spec.xTicks || niceTicks(x0, x1, 6).map(function(v) { return [v, tickText(v)]; })).forEach(function(t) {
      var x = X(t[0]), tw = g.measureText(t[1]).width;
      if (x - tw / 2 < lastRight + 4) return; // no overlapping names
      g.fillText(t[1], x, pad.top + ch + 5);
      lastRight = x + tw / 2;
    });
    g.font = "11px system-ui, sans-serif";
    g.fillText(spec.xLabel || "", pad.left + cw / 2, h - 16);
    g.save(); g.translate(13, pad.top + ch / 2); g.rotate(-Math.PI / 2); g.textBaseline = "middle"; g.fillText(spec.yLabel || "", 0, 0); g.restore();
    // reference lines
    g.save();
    g.setLineDash([4, 3]);
    g.strokeStyle = ink;
    g.font = "10px system-ui, sans-serif";
    (spec.hlines || []).forEach(function(l) { var y = Y(l[0]); g.beginPath(); g.moveTo(pad.left, y); g.lineTo(pad.left + cw, y); g.stroke(); if (l[1]) { g.textAlign = "right"; g.textBaseline = "bottom"; g.fillText(l[1], pad.left + cw, y - 2); } });
    (spec.vlines || []).forEach(function(l) { var x = X(l[0]); g.beginPath(); g.moveTo(x, pad.top); g.lineTo(x, pad.top + ch); g.stroke(); });
    if (spec.diagonal) { var m = Math.min(x1, y1); g.beginPath(); g.moveTo(X(Math.max(x0, y0)), Y(Math.max(x0, y0))); g.lineTo(X(m), Y(m)); g.stroke(); }
    g.restore();
    // points: the not significant first, so the rest are on top
    var r = pts.length > 50000 ? 1.4 : 2.2;
    ["ns", "a", "b", "one", "down", "up"].forEach(function(group) {
      g.fillStyle = COLOURS[group];
      g.globalAlpha = group === "ns" ? 0.55 : 0.85;
      g.beginPath();
      for (var i = 0; i < pts.length; i++) {
        var d = pts[i];
        if ((d.group || "one") !== group) continue;
        var px = X(d.x), py = Y(d.y);
        g.moveTo(px + r, py); g.arc(px, py, r, 0, Math.PI * 2);
      }
      g.fill();
    });
    g.globalAlpha = 1;
    // labels of the top rows
    g.font = "10px system-ui, sans-serif";
    g.fillStyle = (css && css.getPropertyValue("--vw-text").trim()) || "#222";
    g.textAlign = "left"; g.textBaseline = "bottom";
    // a label whose place is taken is left out (the point's hover still names it)
    var taken = [];
    (spec.labels || []).forEach(function(l) {
      if (!l.text) return;
      var tw = g.measureText(l.text).width, lx = X(l.x) + 3, ly = Y(l.y) - 2;
      if (lx + tw > pad.left + cw) lx = X(l.x) - 3 - tw;
      var box = [lx - 2, ly - 11, lx + tw + 2, ly + 1];
      if (taken.some(function(b) { return box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3]; })) return;
      taken.push(box);
      g.fillText(l.text, lx, ly);
    });
    // hover and click: the nearest point within 6 pixels, from a grid
    var cell = 8, grid = {};
    pts.forEach(function(d, i) { var k = Math.floor(X(d.x) / cell) + "," + Math.floor(Y(d.y) / cell); (grid[k] = grid[k] || []).push(i); });
    var near = function(e) {
      var rect = canvas.getBoundingClientRect(), mx = (e.clientX - rect.left) * w / rect.width, my = (e.clientY - rect.top) * h / rect.height;
      var best = null, bd = 36, cx = Math.floor(mx / cell), cy = Math.floor(my / cell);
      for (var a = -1; a <= 1; a++) for (var b = -1; b <= 1; b++) (grid[(cx + a) + "," + (cy + b)] || []).forEach(function(i) {
        var dx = X(pts[i].x) - mx, dy = Y(pts[i].y) - my, dd = dx * dx + dy * dy;
        if (dd < bd) { bd = dd; best = pts[i]; }
      });
      return best;
    };
    canvas.addEventListener("mousemove", function(e) { var d = near(e); canvas.title = d && spec.name ? spec.name(d) : ""; canvas.style.cursor = d && spec.pick ? "pointer" : ""; });
    if (spec.pick) canvas.addEventListener("click", function(e) { var d = near(e); if (d) spec.pick(d); });
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", spec.summary || spec.yLabel || "plot");
    return canvas;
  }

  var api = { recognise: recognise, fromRows: fromRows, collector: collector, volcano: volcano, ma: ma, topRows: topRows, manhattan: manhattan, qq: qq, qnorm: qnorm, chromOrder: chromOrder, draw: draw, niceTicks: niceTicks };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekPlots = api;
})(typeof window !== "undefined" ? window : this);
