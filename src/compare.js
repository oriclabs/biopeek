// BioPeek: comparing open files side by side.
//
// fastqProfile() works out, for one set of reads, what FastQC's report has:
// mean quality at each base, the GC content of each read, read lengths,
// duplication levels, overrepresented sequences and adapter content. These
// follow FastQC's own help pages (its manual, not its program):
//
// - Duplication and overrepresented sequences: the first 100,000 distinct
//   sequences are tracked, through to the end; reads over 50 bases are cut
//   to 50 before they are compared; a sequence is overrepresented above
//   0.1% of all reads.
// - Duplication levels go in the bins 1 to 9, >10, >50, >100, >500, >1k,
//   >5k and >10k (each from the number after the one before it: >50 is 51
//   to 100, as FastQC's figures show), as a share of all reads, with the
//   deduplicated share. When the file has more distinct sequences than are
//   tracked, a sequence seen c times in the file is among the tracked ones
//   only if one of its c copies came before tracking stopped; each tracked
//   sequence then stands for 1 / P(seen) of its kind (P from the
//   hypergeometric chance of none of the c in the first M reads). With
//   this, BioPeek's figures are FastQC's to its printed decimals.
// - Adapter content is cumulative: once an adapter's first 12 bases are seen
//   in a read, the read counts at that position and every one after it.
//
// lineChart() draws several files' curves on common axes, in colours that
// colour-blind readers tell apart.
(function(root) {
  "use strict";

  var TRACKED_READS = 100000, CUT_LENGTH = 50, OVER_SHARE = 0.001;
  // Illumina's published adapter starts, and polyA/polyG, as FastQC lists them
  var ADAPTERS = [
    { name: "Illumina Universal Adapter", kmer: "AGATCGGAAGAG" },
    { name: "Illumina Small RNA 3' Adapter", kmer: "TGGAATTCTCGG" },
    { name: "Illumina Small RNA 5' Adapter", kmer: "GATCGTCGGACT" },
    { name: "Nextera Transposase Sequence", kmer: "CTGTCTCTTATA" },
    { name: "PolyA", kmer: "AAAAAAAAAAAA" },
    { name: "PolyG", kmer: "GGGGGGGGGGGG" }
  ];
  var LEVELS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ">10", ">50", ">100", ">500", ">1k", ">5k", ">10k"];
  var LEVEL_FROM = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 51, 101, 501, 1001, 5001, 10001];

  function levelOf(count) {
    for (var i = LEVEL_FROM.length - 1; i >= 0; i--) if (count >= LEVEL_FROM[i]) return i;
    return 0;
  }

  // The chance that a sequence found `count` times in `n` reads has a copy
  // among the first `m`: 1 - C(n - count, m) / C(n, m).
  function seenChance(count, n, m) {
    if (m >= n) return 1;
    var none = 1;
    for (var i = 0; i < count; i++) {
      none *= (n - m - i) / (n - i);
      if (none < 1e-300) return 1;
    }
    return 1 - none;
  }

  // One read at a time: add(sequence, quality) then result(). quality may be "".
  // A read's GC share, g of n bases, is known only to within half a base:
  // (g - 0.5) / n to (g + 0.5) / n. The read is spread over the whole
  // percentages that range covers, in proportion, so it counts once in all.
  // Rounding it to one percentage instead leaves some percentages with two
  // GC counts and others with none (a 101-base read's 50 and 51 GC both
  // round to 50%), which moves the curve's peak. A read of only N, with no
  // base of either kind, counts at 0%, as in FastQC.
  function spreadGc(gc, g, n) {
    if (!n) { gc[0] += 1; return; }
    var lo = Math.max(0, (g - 0.5) / n * 100), hi = Math.min(100, (g + 0.5) / n * 100), width = hi - lo;
    for (var b = Math.max(0, Math.floor(lo + 0.5)); b <= 100 && b - 0.5 < hi; b++) {
      var part = Math.min(hi, b + 0.5) - Math.max(lo, b - 0.5);
      if (part > 0) gc[b] += part / width;
    }
  }

  function profiler() {
    var n = 0, maxLen = 0, qSum = [], qCount = [], gc = new Float64Array(101), gcReads = 0, lengths = new Map(), seen = new Map();
    var firstAt = ADAPTERS.map(function() { return []; }), bases = 0, gcBases = 0, trackedUntil = -1;
    function addGc(g, n) { spreadGc(gc, g, n); }
    function add(sequence, quality) {
      var seq = String(sequence).toUpperCase(), qual = String(quality || ""), len = seq.length, p;
      if (len > maxLen) maxLen = len;
      for (p = qSum.length; p < qual.length; p++) { qSum.push(0); qCount.push(0); }
      for (p = 0; p < qual.length; p++) { qSum[p] += qual.charCodeAt(p) - 33; qCount[p]++; }
      var g = 0, known = 0;
      for (p = 0; p < len; p++) {
        var c = seq.charCodeAt(p);
        if (c === 71 || c === 67) { g++; known++; } else if (c === 65 || c === 84) known++;
      }
      bases += known; gcBases += g;
      addGc(g, known); gcReads++;
      lengths.set(len, (lengths.get(len) || 0) + 1);
      var key = len > CUT_LENGTH ? seq.substring(0, CUT_LENGTH) : seq;
      var had = seen.get(key);
      if (had !== undefined) seen.set(key, had + 1);
      else if (seen.size < TRACKED_READS) seen.set(key, 1);
      else if (trackedUntil < 0) trackedUntil = n;
      for (var a = 0; a < ADAPTERS.length; a++) {
        var at = seq.indexOf(ADAPTERS[a].kmer);
        if (at !== -1) firstAt[a][at] = (firstAt[a][at] || 0) + 1;
      }
      n++;
    }
    function result() {
      var p, tracked = 0, byLevel = new Float64Array(LEVELS.length), distinctByLevel = new Float64Array(LEVELS.length), over = [];
      var m = trackedUntil < 0 ? n : trackedUntil, ofCount = new Map();
      seen.forEach(function(count, s) {
        tracked += count;
        ofCount.set(count, (ofCount.get(count) || 0) + 1);
        if (count > n * OVER_SHARE) over.push({ sequence: s, count: count, percent: count / n * 100 });
      });
      // Duplication: each tracked sequence weighted by 1 / P(it was seen in the first m reads)
      var estDistinct = 0, estReads = 0;
      ofCount.forEach(function(kinds, count) {
        var w = kinds / seenChance(count, n, m), lv = levelOf(count);
        estDistinct += w; estReads += w * count;
        byLevel[lv] += w * count;
        distinctByLevel[lv] += w;
      });
      over.sort(function(x, y) { return y.count - x.count || (x.sequence < y.sequence ? -1 : 1); });
      var meanQuality = [];
      for (p = 0; p < qSum.length; p++) if (qCount[p]) meanQuality.push([p + 1, qSum[p] / qCount[p]]);
      var adapters = ADAPTERS.map(function(ad, a) {
        var cum = 0, curve = [], last = maxLen - ad.kmer.length + 1, top = 0;
        for (p = 0; p < last; p++) {
          cum += firstAt[a][p] || 0;
          var pct = n ? cum / n * 100 : 0;
          curve.push([p + 1, pct]);
          if (pct > top) top = pct;
        }
        return { name: ad.name, kmer: ad.kmer, curve: curve, max: top };
      });
      return {
        reads: n, maxLength: maxLen, gcPercent: bases ? gcBases / bases * 100 : 0,
        meanQuality: meanQuality,
        // every read, one of only N at 0%
        gc: Array.prototype.map.call(gc, function(v, k) { return [k, gcReads ? v / gcReads * 100 : 0]; }),
        gcCounts: Array.from(gc),
        lengths: Array.from(lengths.entries()).sort(function(x, y) { return x[0] - y[0]; }),
        duplication: {
          tracked: tracked, distinct: seen.size, trackedUntil: m, estimated: m < n,
          deduplicatedPercent: estReads ? estDistinct / estReads * 100 : 100,
          levels: LEVELS.map(function(label, k) {
            return { level: label, ofTotal: estReads ? byLevel[k] / estReads * 100 : 0, ofDeduplicated: estDistinct ? distinctByLevel[k] / estDistinct * 100 : 0 };
          })
        },
        overrepresented: over,
        adapters: adapters
      };
    }
    return { add: add, result: result };
  }

  // reads: a list of [sequence, quality]
  function fastqProfile(reads) {
    var pr = profiler();
    for (var i = 0; i < reads.length; i++) pr.add(reads[i][0], reads[i][1]);
    return pr.result();
  }

  // Values of several files on common bins: [{ name, values }] → series of
  // [bin middle, % of that file's values]
  function sharedHistogram(sets, bins) {
    var lo = Infinity, hi = -Infinity;
    sets.forEach(function(s) { for (var i = 0; i < s.values.length; i++) { var v = s.values[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } } });
    if (lo === Infinity) return { lo: 0, hi: 0, series: [] };
    var whole = lo === Math.floor(lo) && hi === Math.floor(hi) && hi - lo < (bins || 40);
    var k = whole ? hi - lo + 1 : bins || 40, width = whole ? 1 : (hi - lo) / k || 1;
    return {
      lo: lo, hi: hi,
      series: sets.map(function(s) {
        var counts = new Float64Array(k), total = 0;
        for (var i = 0; i < s.values.length; i++) {
          var v = s.values[i];
          if (!isFinite(v)) continue;
          counts[Math.min(k - 1, Math.floor((v - lo) / width))]++;
          total++;
        }
        var points = [];
        for (var b = 0; b < k; b++) points.push([whole ? lo + b : lo + (b + 0.5) * width, total ? counts[b] / total * 100 : 0]);
        return { name: s.name, points: points };
      })
    };
  }

  // Counted values ([[value, count]]) of several files on common bins, with
  // zeros where a file has none: one bin per whole number when they span
  // 400 or fewer, else `bins` bins.
  function sharedCounts(sets, bins) {
    var lo = Infinity, hi = -Infinity;
    sets.forEach(function(s) { s.counts.forEach(function(e) { if (e[0] < lo) lo = e[0]; if (e[0] > hi) hi = e[0]; }); });
    if (lo === Infinity) return { series: [] };
    var whole = hi - lo < 400, k = whole ? hi - lo + 1 : bins || 40, width = whole ? 1 : (hi - lo) / k || 1;
    return {
      series: sets.map(function(s) {
        var counts = new Float64Array(k), total = 0, points = [];
        s.counts.forEach(function(e) { counts[Math.min(k - 1, Math.floor((e[0] - lo) / width))] += e[1]; total += e[1]; });
        for (var b = 0; b < k; b++) points.push([whole ? lo + b : lo + (b + 0.5) * width, total ? counts[b] / total * 100 : 0]);
        return { name: s.name, points: points };
      })
    };
  }

  // ── Drawing ────────────────────────────────────────────────────
  var COLOURS = ["#0072b2", "#d55e00", "#009e73", "#cc79a7", "#e69f00", "#56b4e9", "#7a7a00", "#000000"];
  var SVGNS = "http://www.w3.org/2000/svg";

  function niceTicks(lo, hi, want) {
    if (!(hi > lo)) return [lo];
    var raw = (hi - lo) / (want || 5), mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    var step = (f >= 5 ? 5 : f >= 2 ? 2 : 1) * mag, out = [];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
      out.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
      // a step too small to move v (a range far below v's precision) would never end
      if (v + step === v || out.length > 1000) break;
    }
    return out;
  }

  function el(name, attrs, text) {
    var e = document.createElementNS(SVGNS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  // series: [{ name, points: [[x, y]], colour? }]; opts: { x, y, yMax, yMin,
  // xLabels (for categories), width, height, steps }
  function lineChart(series, opts) {
    opts = opts || {};
    var w = opts.width || 560, h = opts.height || 220, pad = { top: 12, right: 14, bottom: 40, left: 46 };
    var xs = [], ylo = opts.yMin !== undefined ? opts.yMin : Infinity, yhi = opts.yMax !== undefined ? opts.yMax : -Infinity;
    var xlo = Infinity, xhi = -Infinity;
    series.forEach(function(s) {
      s.points.forEach(function(pt) {
        if (pt[0] < xlo) xlo = pt[0]; if (pt[0] > xhi) xhi = pt[0];
        if (opts.yMin === undefined && pt[1] < ylo) ylo = pt[1];
        if (opts.yMax === undefined && pt[1] > yhi) yhi = pt[1];
      });
    });
    if (xlo === Infinity) { xlo = 0; xhi = 1; }
    if (ylo === Infinity) { ylo = 0; yhi = 1; }
    if (opts.yMin === undefined && ylo > 0) ylo = 0;
    if (!(yhi > ylo)) yhi = ylo + 1;
    if (!(xhi > xlo)) { xhi = xlo + 1; }
    var px = function(x) { return pad.left + (x - xlo) / (xhi - xlo) * (w - pad.left - pad.right); };
    var py = function(y) { return h - pad.bottom - (y - ylo) / (yhi - ylo) * (h - pad.top - pad.bottom); };
    var svg = el("svg", { viewBox: "0 0 " + w + " " + h, width: w, height: h, role: "img", "aria-label": opts.title || "Line chart", "class": "vw-compare-chart" });
    var axis = el("g", { "class": "vw-compare-axis", "font-size": "10", fill: "currentColor" });
    niceTicks(ylo, yhi, 4).forEach(function(t) {
      axis.appendChild(el("line", { x1: pad.left, x2: w - pad.right, y1: py(t), y2: py(t), stroke: "currentColor", "stroke-opacity": "0.15" }));
      axis.appendChild(el("text", { x: pad.left - 5, y: py(t) + 3, "text-anchor": "end" }, String(t)));
    });
    if (opts.xLabels) {
      var every = Math.ceil(opts.xLabels.length / 16);
      opts.xLabels.forEach(function(label, k) {
        if (k % every) return;
        axis.appendChild(el("text", { x: px(k), y: h - pad.bottom + 13, "text-anchor": "middle" }, label));
      });
    } else {
      niceTicks(xlo, xhi, 6).forEach(function(t) {
        axis.appendChild(el("text", { x: px(t), y: h - pad.bottom + 13, "text-anchor": "middle" }, String(t)));
      });
    }
    axis.appendChild(el("text", { x: (pad.left + w - pad.right) / 2, y: h - 6, "text-anchor": "middle" }, opts.x || ""));
    axis.appendChild(el("text", { x: 11, y: (pad.top + h - pad.bottom) / 2, "text-anchor": "middle", transform: "rotate(-90 11 " + (pad.top + h - pad.bottom) / 2 + ")" }, opts.y || ""));
    svg.appendChild(axis);
    series.forEach(function(s, k) {
      var colour = s.colour || COLOURS[k % COLOURS.length];
      var d = s.points.map(function(pt, j) { return (j ? "L" : "M") + px(pt[0]).toFixed(1) + " " + py(Math.max(ylo, Math.min(yhi, pt[1]))).toFixed(1); }).join("");
      var line = el("path", { d: d, fill: "none", stroke: colour, "stroke-width": "1.6", "stroke-dasharray": k >= COLOURS.length ? "4 2" : "none" });
      line.appendChild(el("title", {}, s.name));
      svg.appendChild(line);
      if (s.points.length === 1) svg.appendChild(el("circle", { cx: px(s.points[0][0]), cy: py(s.points[0][1]), r: 3, fill: colour }));
    });
    return svg;
  }

  var api = {
    ADAPTERS: ADAPTERS, LEVELS: LEVELS, COLOURS: COLOURS, TRACKED_READS: TRACKED_READS,
    fastqProfile: fastqProfile, profiler: profiler, sharedHistogram: sharedHistogram, sharedCounts: sharedCounts, lineChart: lineChart, levelOf: levelOf, seenChance: seenChance, niceTicks: niceTicks
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekCompare = api;
})(typeof window !== "undefined" ? window : this);
