// Sanger trace files: Applied Biosystems' ABIF (.ab1, .abi, and .fsa for
// fragment analysis). The reader follows ABIF's published layout: "ABIF",
// a version, then a directory of tagged entries (a 4-letter name and a
// number: PBAS2 the base calls, PCON2 their qualities, PLOC2 the peak of
// each base in the traces, DATA9-12 the four analysed traces, FWO_1 which
// base each trace is). Everything is big-endian. Trimming follows
// Biopython's SeqIO "abi-trim" (Richard Mott's algorithm), so the two agree
// on the same file; tests/unit/abif.test.js and scripts/check-abif.mjs check
// that.
(function(root) {
  "use strict";

  function isAbif(bytes) {
    return bytes.length >= 4 && bytes[0] === 0x41 && bytes[1] === 0x42 && bytes[2] === 0x49 && bytes[3] === 0x46;
  }

  function text(bytes) {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { return new TextDecoder("latin1").decode(bytes); }
  }

  // Every entry of the directory: { "PBAS2": value, ... }. Numbers come as
  // arrays (or one number), characters and strings as text.
  function directory(buffer) {
    var bytes = new Uint8Array(buffer), view = new DataView(buffer);
    if (!isAbif(bytes)) throw new Error("This is not an ABIF trace file: it does not start with ABIF.");
    if (bytes.length < 34) throw new Error("The file ends inside its header.");
    var count = view.getInt32(18), at = view.getInt32(26), tags = {};
    if (count < 0 || at < 0 || at + count * 28 > bytes.length) throw new Error("The directory of entries is outside the file.");
    for (var i = 0; i < count; i++) {
      var e = at + i * 28;
      var name = String.fromCharCode(bytes[e], bytes[e + 1], bytes[e + 2], bytes[e + 3]) + view.getInt32(e + 4);
      var type = view.getInt16(e + 8), size = view.getInt16(e + 10), n = view.getInt32(e + 12), length = view.getInt32(e + 16);
      // four bytes or less are kept in the entry itself
      var start = length <= 4 ? e + 20 : view.getInt32(e + 20);
      // an entry whose values do not fit its length, or its length the file, is skipped
      // (a date, a time and a bool are read whole even when n says 0)
      if (start < 0 || length < 0 || n < 0 || start + length > bytes.length) continue;
      if (SIZES[type] && (type >= 10 ? Math.max(1, n) : n) * SIZES[type] > length) continue;
      tags[name] = value(view, bytes, type, size, n, start, length);
    }
    return tags;
  }

  // The bytes of each value, by type (a date and a time are 4)
  var SIZES = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 4, 7: 4, 8: 8, 10: 4, 11: 4, 13: 1 };

  function value(view, bytes, type, size, n, start, length) {
    var out, k;
    switch (type) {
      case 1: return bytes.slice(start, start + n); // bytes
      case 2: return text(bytes.subarray(start, start + n)); // chars
      case 3: out = new Array(n); for (k = 0; k < n; k++) out[k] = view.getUint16(start + 2 * k); return one(out);
      case 4: out = new Int16Array(n); for (k = 0; k < n; k++) out[k] = view.getInt16(start + 2 * k); return n === 1 ? out[0] : out;
      case 5: out = new Array(n); for (k = 0; k < n; k++) out[k] = view.getInt32(start + 4 * k); return one(out);
      case 7: out = new Array(n); for (k = 0; k < n; k++) out[k] = view.getFloat32(start + 4 * k); return one(out);
      case 8: out = new Array(n); for (k = 0; k < n; k++) out[k] = view.getFloat64(start + 8 * k); return one(out);
      case 10: return view.getInt16(start) + "-" + pad(bytes[start + 2]) + "-" + pad(bytes[start + 3]); // date
      case 11: return pad(bytes[start]) + ":" + pad(bytes[start + 1]) + ":" + pad(bytes[start + 2]); // time
      case 13: return bytes[start] !== 0; // bool
      case 18: return text(bytes.subarray(start + 1, start + 1 + Math.min(bytes[start], length - 1))); // pString
      case 19: var end = start; while (end < start + length && bytes[end]) end++; return text(bytes.subarray(start, end)); // cString
      default: return null; // thumbprints and user types are not needed
    }
  }
  function one(list) { return list.length === 1 ? list[0] : list; }
  function pad(v) { return (v < 10 ? "0" : "") + v; }
  function list(v) { return v === undefined || v === null ? [] : typeof v === "number" ? [v] : Array.from(v); }

  // Biopython's abi-trim: the stretch whose qualities, as error
  // probabilities, stay below 0.05 the longest. Reads of 20 bases or fewer
  // are kept whole. Returns [start, end) of the bases kept.
  function mottTrim(qualities) {
    var n = qualities.length, segment = 20, cutoff = 0.05;
    if (n <= segment) return [0, n];
    var start = false, trimStart = 0, sums = [0], best = 0, finish = 0;
    for (var i = 1; i < n; i++) {
      var s = sums[i - 1] + (cutoff - Math.pow(10, qualities[i] / -10));
      if (s < 0) sums.push(0);
      else { sums.push(s); if (!start) { trimStart = i; start = true; } }
    }
    for (var j = 0; j < sums.length; j++) if (sums[j] > best) { best = sums[j]; finish = j; }
    return [trimStart, Math.max(trimStart, finish)];
  }

  // The read: { sequence, qualities, peaks, traces: {A, C, G, T}, order,
  // trim: [start, end), details: [[label, value]], fragment (an .fsa with
  // no base calls: its raw dye channels instead) }
  function read(buffer) {
    var t = directory(buffer);
    var sequence = typeof t.PBAS2 === "string" ? t.PBAS2 : typeof t.PBAS1 === "string" ? t.PBAS1 : "";
    var conf = t.PCON2 !== undefined ? t.PCON2 : t.PCON1;
    var qualities = typeof conf === "string" ? Array.from(conf, function(c) { return c.charCodeAt(0); }) : list(conf);
    if (qualities.length !== sequence.length) qualities = sequence.length ? new Array(sequence.length).fill(0) : [];
    var peaks = list(t.PLOC2 !== undefined ? t.PLOC2 : t.PLOC1);
    var order = typeof t.FWO_1 === "string" ? t.FWO_1 : "GATC";
    var traces = {}, channels = [];
    if (sequence.length) {
      ["DATA9", "DATA10", "DATA11", "DATA12"].forEach(function(tag, k) {
        if (t[tag] && order.charAt(k)) { traces[order.charAt(k)] = list(t[tag]); channels.push({ name: order.charAt(k), data: traces[order.charAt(k)] }); }
      });
    } else {
      // fragment analysis: the raw channels, named by their dyes
      ["DATA1", "DATA2", "DATA3", "DATA4", "DATA105"].forEach(function(tag, k) {
        if (t[tag]) channels.push({ name: t["DyeN" + (k < 4 ? k + 1 : 5)] || "Dye " + (k + 1), data: list(t[tag]) });
      });
    }
    var details = [];
    var add = function(label, v) { if (v !== undefined && v !== null && v !== "") details.push([label, v]); };
    add("Sample", t.SMPL1);
    add("Well", t.TUBE1);
    add("Instrument", t.MCHN1);
    add("Model", t.MODL1);
    add("Dye set", t.DySN1);
    add("Polymer", t.PDMF1);
    add("Run", t.RunN1);
    add("Run started", t.RUND1 && t.RUNT1 ? t.RUND1 + " " + t.RUNT1 : undefined);
    add("Run finished", t.RUND2 && t.RUNT2 ? t.RUND2 + " " + t.RUNT2 : undefined);
    add("Base caller", t.SPAC2);
    return { sequence: sequence, qualities: qualities, peaks: peaks, traces: traces, channels: channels, order: order,
      trim: mottTrim(qualities), details: details, fragment: !sequence.length, tags: t };
  }

  // The figures of a read, for its Stats cards
  function stats(r) {
    var q = r.qualities, n = q.length, sum = 0, q20 = 0, q30 = 0;
    for (var i = 0; i < n; i++) { sum += q[i]; if (q[i] >= 20) q20++; if (q[i] >= 30) q30++; }
    var out = { "Bases": n };
    if (n) {
      out["Mean quality"] = (sum / n).toFixed(1);
      out["Q20 bases"] = q20;
      out["Q30 bases"] = q30;
      out["Trimmed length"] = r.trim[1] - r.trim[0];
      // nothing kept (every base below the cut): no range to give
      out["Trimmed from"] = r.trim[1] > r.trim[0] ? (r.trim[0] + 1) + "\u2013" + r.trim[1] : "none kept";
    }
    out["Trace points"] = r.channels.length ? r.channels[0].data.length : 0;
    out["Channels"] = r.channels.map(function(c) { return c.name; }).join(", ");
    return out;
  }

  // FASTQ of the read, whole or trimmed
  function fastq(r, name, trimmed) {
    var a = trimmed ? r.trim[0] : 0, b = trimmed ? r.trim[1] : r.sequence.length;
    return "@" + name + "\n" + r.sequence.substring(a, b) + "\n+\n" + r.qualities.slice(a, b).map(function(q) { return String.fromCharCode(Math.max(0, Math.min(q, 93)) + 33); }).join("") + "\n";
  }

  var api = { isAbif: isAbif, directory: directory, read: read, mottTrim: mottTrim, stats: stats, fastq: fastq };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekAbif = api;
})(typeof window !== "undefined" ? window : this);
