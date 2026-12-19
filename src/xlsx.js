// Excel workbooks (.xlsx): a ZIP of XML parts, read without a library.
// The ZIP's central directory gives each part; deflated parts are inflated
// with the browser's DecompressionStream ("deflate-raw"). A sheet's cells
// come from its XML: shared strings (t="s"), inline strings, numbers,
// booleans, errors (#N/A ...) and formulas' cached values. A number whose
// style is a date format becomes a date, as openpyxl reads it (1900 or
// 1904 date system, with Lotus 1-2-3's 29 February 1900 allowed for).
// scripts/check-xlsx.mjs compares every cell with openpyxl.
(function(root) {
  "use strict";

  function isZip(bytes) { return bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04; }

  // ── ZIP ─────────────────────────────────────────────────────────

  function entries(buf) {
    var u8 = new Uint8Array(buf), dv = new DataView(buf), end = -1;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error("Not a ZIP file: no central directory");
    var count = dv.getUint16(end + 10, true), at = dv.getUint32(end + 16, true), out = new Map();
    for (var k = 0; k < count; k++) {
      if (dv.getUint32(at, true) !== 0x02014b50) throw new Error("A damaged ZIP central directory");
      var method = dv.getUint16(at + 10, true), csize = dv.getUint32(at + 20, true), usize = dv.getUint32(at + 24, true);
      var nlen = dv.getUint16(at + 28, true), xlen = dv.getUint16(at + 30, true), clen = dv.getUint16(at + 32, true), local = dv.getUint32(at + 42, true);
      var name = new TextDecoder().decode(u8.subarray(at + 46, at + 46 + nlen));
      if (csize === 0xFFFFFFFF || local === 0xFFFFFFFF) throw new Error("A ZIP64 workbook (over 4 GB) is not read; save it as CSV");
      out.set(name, { method: method, csize: csize, usize: usize, local: local });
      at += 46 + nlen + xlen + clen;
    }
    out.buf = buf;
    return out;
  }

  function read(zip, name) {
    var e = zip.get(name);
    if (!e) return Promise.resolve(null);
    var dv = new DataView(zip.buf), at = e.local;
    if (dv.getUint32(at, true) !== 0x04034b50) return Promise.reject(new Error("A damaged ZIP entry: " + name));
    var start = at + 30 + dv.getUint16(at + 26, true) + dv.getUint16(at + 28, true);
    var data = new Uint8Array(zip.buf, start, e.csize);
    if (e.method === 0) return Promise.resolve(new TextDecoder().decode(data));
    if (e.method !== 8) return Promise.reject(new Error("A ZIP entry compressed with method " + e.method + ": " + name));
    var stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).arrayBuffer().then(function(b) { return new TextDecoder().decode(b); });
  }

  // ── XML, as far as these parts need ─────────────────────────────

  var ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  function unescape(s) {
    return s.indexOf("&") === -1 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, function(m, e) {
      if (e.charAt(0) === "#") return String.fromCodePoint(e.charAt(1) === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return ENT[e] !== undefined ? ENT[e] : m;
    });
  }
  function attrs(tag) {
    var out = {}, re = /([\w:]+)\s*=\s*("([^"]*)"|'([^']*)')/g, m;
    while ((m = re.exec(tag))) out[m[1].replace(/^\w+:/, function(p) { return p === "r:" ? "r:" : ""; })] = unescape(m[3] !== undefined ? m[3] : m[4]);
    return out;
  }
  // The text of a string item: its <t> elements, not phonetic runs (<rPh>)
  function textOf(xml) {
    var plain = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ""), out = "", re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g, m;
    while ((m = re.exec(plain))) out += m[1] ? unescape(m[1]) : "";
    // Excel writes characters XML cannot hold as _xHHHH_
    return out.replace(/_x([0-9A-Fa-f]{4})_/g, function(_, h) { return String.fromCharCode(parseInt(h, 16)); });
  }

  // ── Dates ───────────────────────────────────────────────────────

  var DATE_IDS = { 14: 1, 15: 1, 16: 1, 17: 1, 18: 1, 19: 1, 20: 1, 21: 1, 22: 1, 45: 1, 46: 1, 47: 1, 27: 1, 30: 1, 36: 1, 50: 1, 57: 1 };
  function isDateCode(code) {
    var plain = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "").replace(/_./g, "");
    return /[dmyhs]/i.test(plain) && !/^General$/i.test(plain);
  }
  function pad(n, w) { n = String(n); while (n.length < (w || 2)) n = "0" + n; return n; }
  // An Excel serial to ISO text: a date, or a date and time
  function dateOf(serial, d1904) {
    if (!isFinite(serial)) return serial;
    var days = Math.floor(serial), ms = Math.round((serial - days) * 86400000);
    var base = d1904 ? Date.UTC(1904, 0, 1) : serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
    // openpyxl reads serial 60 (Excel's 29 February 1900) as 28 February
    if (!d1904 && days === 60) days = 59, base = Date.UTC(1899, 11, 31);
    var t = new Date(base + days * 86400000 + ms);
    // Out of Excel's range: openpyxl and Excel take it for an error
    if (isNaN(t.getTime()) || t.getUTCFullYear() > 9999 || serial < 0) return "#VALUE!";
    // Under one day: a time of day alone
    if (Math.floor(serial) === 0 && ms) return pad(t.getUTCHours()) + ":" + pad(t.getUTCMinutes()) + ":" + pad(t.getUTCSeconds());
    var day = t.getUTCFullYear() + "-" + pad(t.getUTCMonth() + 1) + "-" + pad(t.getUTCDate());
    if (!ms) return day;
    var s = day + " " + pad(t.getUTCHours()) + ":" + pad(t.getUTCMinutes()) + ":" + pad(t.getUTCSeconds());
    var frac = t.getUTCMilliseconds();
    return frac ? s + "." + pad(frac, 3) : s;
  }

  // ── The workbook ────────────────────────────────────────────────

  function colIndex(ref) {
    var m = /^([A-Z]+)/.exec(ref), n = 0;
    if (!m) return -1;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }

  function sheetRows(xml, shared, dateStyle, d1904) {
    var rows = [], rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g, m, next = 0;
    var cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    while ((m = rowRe.exec(xml))) {
      var ra = attrs(m[1]), r = ra.r ? Number(ra.r) - 1 : next;
      next = r + 1;
      if (!m[2]) continue;
      var row = rows[r] = [], c, col = 0;
      cellRe.lastIndex = 0;
      while ((c = cellRe.exec(m[2]))) {
        var a = attrs(c[1]), body = c[2] || "", idx = a.r ? colIndex(a.r) : col;
        col = idx + 1;
        var v = /<v>([\s\S]*?)<\/v>/.exec(body), raw = v ? unescape(v[1]) : null, val;
        var t = a.t || "n";
        if (t === "s") val = raw === null ? "" : shared[Number(raw)];
        else if (t === "inlineStr") val = textOf((/<is>([\s\S]*?)<\/is>/.exec(body) || [, ""])[1]);
        else if (t === "str") val = raw === null ? "" : raw;
        else if (t === "b") val = raw === "1" ? "TRUE" : raw === null ? "" : "FALSE";
        else if (t === "e") val = raw === null ? "" : raw;
        else if (t === "d") val = raw === null ? "" : raw;
        else if (raw === null) continue;
        else {
          val = Number(raw);
          if (a.s && dateStyle[Number(a.s)]) val = dateOf(val, d1904);
        }
        if (val === undefined || val === "") continue;
        row[idx] = val;
      }
    }
    return rows;
  }

  function open(buf) {
    var zip = entries(buf);
    return Promise.all([read(zip, "xl/workbook.xml"), read(zip, "xl/_rels/workbook.xml.rels"), read(zip, "xl/sharedStrings.xml"), read(zip, "xl/styles.xml")]).then(function(p) {
      if (!p[0]) throw new Error("No xl/workbook.xml: not an Excel workbook (.xlsx)");
      var rels = {}, m, re = /<Relationship\b([^>]*)\/?>/g;
      while ((m = re.exec(p[1] || ""))) { var ra = attrs(m[1]); rels[ra.Id] = ra.Target; }
      var sheets = [];
      re = /<sheet\b([^>]*)\/?>/g;
      while ((m = re.exec(p[0]))) {
        var a = attrs(m[1]), target = rels[a["r:id"]] || "";
        target = target.charAt(0) === "/" ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
        sheets.push({ name: a.name, part: target, hidden: a.state === "hidden" || a.state === "veryHidden" });
      }
      var d1904 = /<workbookPr\b[^>]*\bdate1904\s*=\s*"(1|true)"/i.test(p[0]);
      var shared = [];
      re = /<si>([\s\S]*?)<\/si>|<si\/>/g;
      while ((m = re.exec(p[2] || ""))) shared.push(m[1] ? textOf(m[1]) : "");
      var custom = {};
      re = /<numFmt\b([^>]*)\/?>/g;
      while ((m = re.exec(p[3] || ""))) { var na = attrs(m[1]); custom[na.numFmtId] = na.formatCode || ""; }
      var dateStyle = [], xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(p[3] || "");
      if (xfs) {
        re = /<xf\b([^>]*?)(?:\/>|>)/g;
        while ((m = re.exec(xfs[1]))) {
          var id = Number(attrs(m[1]).numFmtId || 0);
          dateStyle.push(!!(DATE_IDS[id] || (custom[id] !== undefined && isDateCode(custom[id]))));
        }
      }
      return {
        sheets: sheets, date1904: d1904,
        sheet: function(k) {
          var s = sheets[k];
          if (!s) return Promise.reject(new Error("No sheet " + k));
          return read(zip, s.part).then(function(xml) {
            if (xml === null) throw new Error("The workbook names a sheet part that is not in it: " + s.part);
            return sheetRows(xml, shared, dateStyle, d1904);
          });
        }
      };
    });
  }

  // A sheet's rows as a table: the first row that is not empty names the
  // columns when every cell in it is text; columns without a name are
  // named by their letter, and repeated names get a number.
  function letters(i) { var s = ""; i++; while (i > 0) { var r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; }
  function table(rows) {
    var width = 0, first = -1;
    for (var i = 0; i < rows.length; i++) { var r = rows[i]; if (!r) continue; if (first === -1 && r.some(function(v) { return v !== undefined; })) first = i; width = Math.max(width, r.length); }
    if (first === -1) return { columns: [], rows: [], headerRow: null };
    var head = rows[first], named = head.length > 0 && head.every(function(v) { return v === undefined || typeof v === "string"; }) && head.filter(function(v) { return v !== undefined; }).length >= Math.min(2, width);
    var seen = {}, columns = [];
    for (var c = 0; c < width; c++) {
      var name = named && head[c] !== undefined ? String(head[c]).trim() || letters(c) : letters(c);
      var base = name, k = 2;
      while (seen[name]) name = base + "_" + k++;
      seen[name] = 1;
      columns.push(name);
    }
    var out = [];
    for (var j = named ? first + 1 : first; j < rows.length; j++) {
      var row = rows[j];
      if (!row || !row.some(function(v) { return v !== undefined; })) continue;
      var o = new Array(width);
      for (var c2 = 0; c2 < width; c2++) o[c2] = row[c2] === undefined ? "" : row[c2];
      out.push(o);
    }
    return { columns: columns, rows: out, headerRow: named ? first + 1 : null };
  }

  var api = { isZip: isZip, entries: entries, open: open, table: table, dateOf: dateOf, isDateCode: isDateCode, colIndex: colIndex, textOf: textOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekXlsx = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
