// BioPeek: what two files share.
//
// - Intervals (BED and its peak kinds, GFF): each record of A that overlaps
//   a record of B by at least one base, and each that does not, as
//   `bedtools intersect -u` and `-v` give them; the same from B's side; and
//   the Jaccard index of the two as `bedtools jaccard` gives it (the bases
//   covered by both over the bases covered by either, each file's
//   intervals merged first).
// - Variants (VCF): records with the same CHROM, POS, REF and ALT alleles
//   (in any order, either case), as `bcftools isec` gives them by default:
//   A only, B only, and shared.
// - Tables: rows whose key column's value is also in the other file.
//
// Coordinates are 0-based and half-open, as BED's are; GFF and VCF
// positions are turned into them by the caller. A 0-length interval (an
// insertion point, start = end) covers the base on each side of it, as
// bedtools takes it: [p - 1, p + 1).
(function(root) {
  "use strict";

  // [{ chrom, start, end }] → Map chrom → { starts, ends, maxEnd } sorted by start
  function indexIntervals(list) {
    var by = new Map();
    list.forEach(function(iv, i) {
      var arr = by.get(iv.chrom);
      if (!arr) by.set(iv.chrom, arr = []);
      arr.push(i);
    });
    var out = new Map();
    by.forEach(function(ids, chrom) {
      ids.sort(function(x, y) { return list[x].start - list[y].start || list[x].end - list[y].end; });
      var n = ids.length, starts = new Float64Array(n), ends = new Float64Array(n), maxEnd = new Float64Array(n), m = -Infinity;
      for (var k = 0; k < n; k++) {
        var iv = list[ids[k]];
        starts[k] = iv.start; ends[k] = iv.end;
        if (iv.end > m) m = iv.end;
        maxEnd[k] = m;
      }
      out.set(chrom, { starts: starts, ends: ends, maxEnd: maxEnd });
    });
    return out;
  }

  // Whether [start, end) overlaps any interval [s, e) of the index: s < end
  // and e > start
  function overlapsAny(index, chrom, start, end) {
    var t = index.get(chrom);
    if (!t) return false;
    var lo = 0, hi = t.starts.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (t.starts[mid] < end) lo = mid + 1; else hi = mid; }
    return lo > 0 && t.maxEnd[lo - 1] > start;
  }

  function widened(list) {
    return list.some(function(iv) { return iv.end === iv.start; }) ? list.map(function(iv) {
      return iv.end === iv.start ? { chrom: iv.chrom, start: iv.start - 1, end: iv.end + 1 } : iv;
    }) : list;
  }

  // A and B as lists of { chrom, start, end }: which of each overlap the other
  function intervals(a, b) {
    a = widened(a); b = widened(b);
    var ia = indexIntervals(a), ib = indexIntervals(b);
    var inA = new Uint8Array(a.length), inB = new Uint8Array(b.length);
    a.forEach(function(iv, i) { inA[i] = overlapsAny(ib, iv.chrom, iv.start, iv.end) ? 1 : 0; });
    b.forEach(function(iv, i) { inB[i] = overlapsAny(ia, iv.chrom, iv.start, iv.end) ? 1 : 0; });
    return { aShared: inA, bShared: inB, jaccard: jaccard(a, b) };
  }

  // Each chromosome's intervals merged where they overlap or touch
  function merged(list) {
    var by = new Map();
    list.forEach(function(iv) {
      var arr = by.get(iv.chrom);
      if (!arr) by.set(iv.chrom, arr = []);
      arr.push([iv.start, iv.end]);
    });
    by.forEach(function(arr, chrom) {
      arr.sort(function(x, y) { return x[0] - y[0] || x[1] - y[1]; });
      var out = [];
      arr.forEach(function(iv) {
        var last = out[out.length - 1];
        if (last && iv[0] <= last[1]) { if (iv[1] > last[1]) last[1] = iv[1]; }
        else out.push([iv[0], iv[1]]);
      });
      by.set(chrom, out);
    });
    return by;
  }

  function jaccard(a, b) {
    a = widened(a); b = widened(b);
    var ma = merged(a), mb = merged(b), inter = 0, pieces = 0, total = 0;
    ma.forEach(function(arr) { arr.forEach(function(iv) { total += iv[1] - iv[0]; }); });
    mb.forEach(function(arr) { arr.forEach(function(iv) { total += iv[1] - iv[0]; }); });
    ma.forEach(function(xs, chrom) {
      var ys = mb.get(chrom);
      if (!ys) return;
      var i = 0, j = 0;
      while (i < xs.length && j < ys.length) {
        var s = Math.max(xs[i][0], ys[j][0]), e = Math.min(xs[i][1], ys[j][1]);
        if (e > s) { inter += e - s; pieces++; }
        if (xs[i][1] < ys[j][1]) i++; else j++;
      }
    });
    var union = total - inter;
    return { intersection: inter, union: union, jaccard: union ? inter / union : 0, intersections: pieces };
  }

  // Keys of two lists of records: which of each are in the other
  function byKey(aKeys, bKeys) {
    var sa = new Set(aKeys), sb = new Set(bKeys);
    var inA = new Uint8Array(aKeys.length), inB = new Uint8Array(bKeys.length);
    aKeys.forEach(function(k, i) { inA[i] = sb.has(k) ? 1 : 0; });
    bKeys.forEach(function(k, i) { inB[i] = sa.has(k) ? 1 : 0; });
    return { aShared: inA, bShared: inB };
  }

  // The same alleles in any order and either case, as bcftools isec takes them
  function vcfKey(r) { return r[0] + "\t" + r[1] + "\t" + String(r[3]).toUpperCase() + "\t" + String(r[4]).toUpperCase().split(",").sort().join(","); }

  function variants(aRows, bRows) { return byKey(aRows.map(vcfKey), bRows.map(vcfKey)); }

  var api = { intervals: intervals, jaccard: jaccard, merged: merged, byKey: byKey, variants: variants, vcfKey: vcfKey, indexIntervals: indexIntervals, overlapsAny: overlapsAny };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekIntersect = api;
})(typeof window !== "undefined" ? window : this);
