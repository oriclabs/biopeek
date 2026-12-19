// BioPeek table charts: the numbers behind box and violin plots, the
// correlation matrix and the clustered heatmap. Drawing is in viewer.js.
//
// Each follows a tool people check against, and scripts/check-tablecharts.mjs
// compares them:
// - box plots: quartiles by linear interpolation (R's type 7, numpy's
//   default), whiskers at the furthest values within 1.5 IQR (Tukey), as
//   matplotlib's boxplot_stats and ggplot2 give them
// - violins: Gaussian kernel density with R's bw.nrd0 bandwidth, as
//   ggplot2's geom_violin draws them
// - correlation: Pearson, or Spearman on average ranks, over the rows where
//   both columns have a value, as pandas' DataFrame.corr
// - clustering: Euclidean distance, complete or average linkage, merged as
//   SciPy's linkage does and drawn in its dendrogram's leaf order, as
//   seaborn's clustermap shows it
(function(root) {
  "use strict";

  function finite(v) { return typeof v === "number" && isFinite(v); }

  // R's quantile type 7 of sorted numbers
  function quantile(sorted, p) {
    var n = sorted.length;
    if (!n) return NaN;
    var h = (n - 1) * p, lo = Math.floor(h), hi = Math.ceil(h);
    return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
  }

  function meanSd(values) {
    var n = values.length, m = 0, s = 0;
    for (var i = 0; i < n; i++) m += values[i];
    m /= n;
    for (var j = 0; j < n; j++) s += (values[j] - m) * (values[j] - m);
    return { mean: m, sd: n > 1 ? Math.sqrt(s / (n - 1)) : 0 };
  }

  // Box plot figures of some numbers (not-numbers left out)
  function boxStats(values) {
    var v = values.filter(finite).sort(function(a, b) { return a - b; });
    if (!v.length) return null;
    var q1 = quantile(v, 0.25), med = quantile(v, 0.5), q3 = quantile(v, 0.75), iqr = q3 - q1;
    var loFence = q1 - 1.5 * iqr, hiFence = q3 + 1.5 * iqr;
    var lo = q1, hi = q3, outliers = [];
    for (var i = 0; i < v.length; i++) {
      if (v[i] < loFence || v[i] > hiFence) outliers.push(v[i]);
    }
    // The furthest values inside the fences (matplotlib: the quartile itself
    // when none is)
    for (var a = 0; a < v.length; a++) if (v[a] >= loFence) { lo = Math.min(v[a], q1); break; }
    for (var b = v.length - 1; b >= 0; b--) if (v[b] <= hiFence) { hi = Math.max(v[b], q3); break; }
    var ms = meanSd(v);
    return { n: v.length, min: v[0], max: v[v.length - 1], q1: q1, median: med, q3: q3, iqr: iqr, whiskerLow: lo, whiskerHigh: hi, outliers: outliers, mean: ms.mean, sd: ms.sd, sorted: v };
  }

  // R's bw.nrd0: 0.9 times the smaller of the standard deviation and
  // IQR / 1.34, times n to the -1/5
  function bandwidth(sorted) {
    var n = sorted.length, sd = meanSd(sorted).sd, lo = Math.min(sd, (quantile(sorted, 0.75) - quantile(sorted, 0.25)) / 1.34);
    if (!(lo > 0)) lo = sd || Math.abs(sorted[0]) || 1;
    return 0.9 * lo * Math.pow(n, -0.2);
  }

  // Gaussian kernel density of sorted numbers at each point of `at`
  function density(sorted, h, at) {
    var n = sorted.length, out = new Float64Array(at.length), c = 1 / (n * h * Math.sqrt(2 * Math.PI)), reach = 8 * h;
    for (var k = 0; k < at.length; k++) {
      var x = at[k], s = 0;
      // Only points within 8 bandwidths count (e^-32 is below 1e-13)
      var i = lowerBound(sorted, x - reach);
      for (; i < n && sorted[i] <= x + reach; i++) { var z = (x - sorted[i]) / h; s += Math.exp(-0.5 * z * z); }
      out[k] = s * c;
    }
    return out;
  }
  function lowerBound(a, x) { var lo = 0, hi = a.length; while (lo < hi) { var m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }

  // A violin's outline: density at `points` heights from 3 bandwidths below
  // the lowest value to 3 above (ggplot2 trims at the data; so does this)
  function violin(sorted, points) {
    points = points || 64;
    if (sorted.length < 2 || sorted[0] === sorted[sorted.length - 1]) return null;
    var h = bandwidth(sorted), lo = sorted[0], hi = sorted[sorted.length - 1], at = new Float64Array(points);
    for (var i = 0; i < points; i++) at[i] = lo + (hi - lo) * i / (points - 1);
    return { at: at, density: density(sorted, h, at), bandwidth: h };
  }

  // Average ranks (ties share the mean of their places), 1-based
  function ranks(values) {
    var idx = values.map(function(v, i) { return i; }).sort(function(a, b) { return values[a] - values[b]; });
    var out = new Float64Array(values.length);
    for (var i = 0; i < idx.length;) {
      var j = i;
      while (j + 1 < idx.length && values[idx[j + 1]] === values[idx[i]]) j++;
      var r = (i + j) / 2 + 1;
      for (var k = i; k <= j; k++) out[idx[k]] = r;
      i = j + 1;
    }
    return out;
  }

  function pearsonOf(x, y) {
    var n = x.length, mx = 0, my = 0;
    for (var i = 0; i < n; i++) { mx += x[i]; my += y[i]; }
    mx /= n; my /= n;
    var sxy = 0, sxx = 0, syy = 0;
    for (var j = 0; j < n; j++) { var a = x[j] - mx, b = y[j] - my; sxy += a * b; sxx += a * a; syy += b * b; }
    if (!(sxx > 0) || !(syy > 0)) return NaN;
    return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  }

  // Correlation of columns of numbers (arrays of the same length; a value
  // that is not a finite number is missing). pandas' corr: each pair over the
  // rows where both have a value, NaN below 2 such rows (or no spread).
  function correlation(columns, method) {
    var m = columns.length, r = [], counts = [];
    for (var a = 0; a < m; a++) { r.push(new Float64Array(m)); counts.push(new Int32Array(m)); }
    for (var i = 0; i < m; i++) {
      for (var j = i; j < m; j++) {
        var x = [], y = [], ci = columns[i], cj = columns[j];
        for (var k = 0; k < ci.length; k++) if (finite(ci[k]) && finite(cj[k])) { x.push(ci[k]); y.push(cj[k]); }
        var v = x.length < 2 ? NaN : method === "spearman" ? pearsonOf(ranks(x), ranks(y)) : pearsonOf(x, y);
        if (i === j && x.length >= 2 && !isNaN(v)) v = 1;
        r[i][j] = r[j][i] = v;
        counts[i][j] = counts[j][i] = x.length;
      }
    }
    return { r: r, n: counts };
  }

  // Hierarchical clustering of points (arrays of numbers of the same length)
  // by Euclidean distance. SciPy's linkage: nearest-neighbour chains, then
  // the merges sorted by height and numbered, the smaller cluster first.
  // Returns [[a, b, height, size], ...]: n - 1 merges, clusters n and up
  // being the merges in order.
  function linkage(points, method) {
    var n = points.length;
    if (n < 2) return [];
    var cond = function(i, j) { if (i > j) { var t = i; i = j; j = t; } return n * i - (i * (i + 1)) / 2 + (j - i - 1); };
    var D = new Float64Array(n * (n - 1) / 2), d = points[0].length;
    for (var i = 0; i < n; i++) {
      var p = points[i];
      for (var j = i + 1; j < n; j++) {
        var q = points[j], s = 0;
        for (var k = 0; k < d; k++) { var e = p[k] - q[k]; s += e * e; }
        D[cond(i, j)] = Math.sqrt(s);
      }
    }
    var size = new Float64Array(n).fill(1), chain = [], Z = [];
    var average = method === "average";
    while (Z.length < n - 1) {
      if (!chain.length) { for (var f = 0; f < n; f++) if (size[f] > 0) { chain.push(f); break; } }
      var x, y, best;
      for (;;) {
        x = chain[chain.length - 1];
        if (chain.length > 1) { y = chain[chain.length - 2]; best = D[cond(x, y)]; }
        else { y = -1; best = Infinity; }
        for (var c = 0; c < n; c++) {
          if (size[c] === 0 || c === x) continue;
          var dist = D[cond(x, c)];
          if (dist < best) { best = dist; y = c; }
        }
        if (chain.length > 1 && y === chain[chain.length - 2]) break;
        chain.push(y);
      }
      chain.length -= 2;
      if (x > y) { var t = x; x = y; y = t; }
      var nx = size[x], ny = size[y];
      Z.push([x, y, best, nx + ny]);
      size[x] = 0;
      size[y] = nx + ny;
      for (var o = 0; o < n; o++) {
        if (size[o] === 0 || o === y) continue;
        var dx = D[cond(o, x)], dy = D[cond(o, y)];
        D[cond(o, y)] = average ? (nx * dx + ny * dy) / (nx + ny) : Math.max(dx, dy);
      }
    }
    // Sort by height (stable), then name each merge as SciPy's label() does
    var order = Z.map(function(z, i) { return i; }).sort(function(a, b) { return Z[a][2] - Z[b][2] || a - b; });
    Z = order.map(function(i) { return Z[i].slice(); });
    var parent = new Int32Array(2 * n - 1), next = n;
    for (var u = 0; u < parent.length; u++) parent[u] = u;
    var find = function(v) { while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v]; } return v; };
    Z.forEach(function(z) {
      var a = find(z[0]), b = find(z[1]);
      if (a < b) { z[0] = a; z[1] = b; } else { z[0] = b; z[1] = a; }
      parent[a] = next; parent[b] = next;
      next++;
    });
    return Z;
  }

  // The leaves left to right, as SciPy's dendrogram and leaves_list draw them
  function leaves(Z, n) {
    if (n === 1) return [0];
    var out = [], stack = [2 * n - 2];
    while (stack.length) {
      var c = stack.pop();
      if (c < n) { out.push(c); continue; }
      var z = Z[c - n];
      stack.push(z[1], z[0]);
    }
    return out;
  }

  // Scale a matrix (rows of numbers) to z-scores by row or by column, with
  // the sample standard deviation (pheatmap's scale and seaborn's z_score
  // use it too). A row or column with no spread becomes 0s.
  function scale(rows, by) {
    if (by !== "row" && by !== "column") return rows.map(function(r) { return Array.from(r); });
    var m = rows.length, k = m ? rows[0].length : 0;
    if (by === "row") return rows.map(function(r) { var s = meanSd(Array.from(r)); return Array.from(r, function(v) { return s.sd > 0 ? (v - s.mean) / s.sd : 0; }); });
    var stats = [];
    for (var j = 0; j < k; j++) { var col = new Array(m); for (var i = 0; i < m; i++) col[i] = rows[i][j]; stats.push(meanSd(col)); }
    return rows.map(function(r) { return Array.from(r, function(v, j) { return stats[j].sd > 0 ? (v - stats[j].mean) / stats[j].sd : 0; }); });
  }

  // A clustered heatmap's numbers: rows with a value in every chosen column
  // (with `log`, log2(x + 1) of each first; values below 0 then count as
  // missing), the `most` with the largest variance when there are more, scaled, with
  // rows and columns clustered. { rows (indices into the table), order,
  // colOrder, values (scaled, in table order), rowZ, colZ, dropped, kept }
  function heatmap(table, colIdx, opts) {
    opts = opts || {};
    var most = opts.most || 1000, keep = [], dropped = 0;
    var get = opts.log ? function(r, c) { var v = table[r][c]; return finite(v) && v >= 0 ? Math.log2(v + 1) : NaN; } : function(r, c) { return table[r][c]; };
    for (var i = 0; i < table.length; i++) {
      var ok = true;
      for (var c = 0; c < colIdx.length; c++) if (!finite(get(i, colIdx[c]))) { ok = false; break; }
      if (ok) keep.push(i); else dropped++;
    }
    var total = keep.length;
    if (keep.length > most) {
      var vars = keep.map(function(ri) { var s = meanSd(colIdx.map(function(c) { return get(ri, c); })); return s.sd * s.sd; });
      var byVar = keep.map(function(ri, k) { return k; }).sort(function(a, b) { return vars[b] - vars[a] || a - b; }).slice(0, most).sort(function(a, b) { return a - b; });
      keep = byVar.map(function(k) { return keep[k]; });
    }
    var raw = keep.map(function(ri) { return colIdx.map(function(c) { return get(ri, c); }); });
    var values = scale(raw, opts.scale);
    var method = opts.method || "complete";
    var rowZ = values.length > 1 ? linkage(values, method) : [];
    var cols = colIdx.map(function(c, j) { return values.map(function(r) { return r[j]; }); });
    var colZ = cols.length > 1 ? linkage(cols, method) : [];
    return {
      rows: keep, values: values, rowZ: rowZ, colZ: colZ,
      order: values.length > 1 ? leaves(rowZ, values.length) : values.map(function(v, i) { return i; }),
      colOrder: cols.length > 1 ? leaves(colZ, cols.length) : [0],
      dropped: dropped, kept: total
    };
  }

  var api = { quantile: quantile, boxStats: boxStats, bandwidth: bandwidth, density: density, violin: violin, ranks: ranks,
    correlation: correlation, linkage: linkage, leaves: leaves, scale: scale, heatmap: heatmap };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekTableCharts = api;
})(typeof window !== "undefined" ? window : this);
