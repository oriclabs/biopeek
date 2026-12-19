// A small .xlsx for tests: a ZIP (some parts stored, some deflated) of the
// XML parts Excel writes. sheets: [{ name, rows: [[cell]] }] where a cell
// is a number, text (shared), { inline }, { bool }, { error }, { date }
// (a serial with a date style) or undefined.
const zlib = require("node:zlib");

function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  files.forEach(([name, text], k) => {
    const data = Buffer.from(text, "utf8"), deflate = k % 2 === 1;
    const body = deflate ? zlib.deflateRawSync(data) : data, nameBuf = Buffer.from(name);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, body);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  });
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const col = (i) => { let s = ""; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };

function xlsx(sheets, opts = {}) {
  const shared = [], at = new Map();
  const sst = (s) => { if (!at.has(s)) { at.set(s, shared.length); shared.push(s); } return at.get(s); };
  const sheetXml = sheets.map((sh) => '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
    sh.rows.map((row, r) => `<row r="${r + 1}">` + row.map((v, c) => {
      const ref = col(c) + (r + 1);
      if (v === undefined) return "";
      if (typeof v === "number") return `<c r="${ref}"><v>${v}</v></c>`;
      if (typeof v === "string") return `<c r="${ref}" t="s"><v>${sst(v)}</v></c>`;
      if (v.inline !== undefined) return `<c r="${ref}" t="inlineStr"><is><t>${esc(v.inline)}</t></is></c>`;
      if (v.bool !== undefined) return `<c r="${ref}" t="b"><v>${v.bool ? 1 : 0}</v></c>`;
      if (v.error !== undefined) return `<c r="${ref}" t="e"><v>${esc(v.error)}</v></c>`;
      if (v.date !== undefined) return `<c r="${ref}" s="1"><v>${v.date}</v></c>`;
      return "";
    }).join("") + "</row>").join("") + "</sheetData></worksheet>");
  const files = [
    ["[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ["xl/workbook.xml", '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      (opts.date1904 ? '<workbookPr date1904="1"/>' : "") + "<sheets>" + sheets.map((s, k) => `<sheet name="${esc(s.name)}" sheetId="${k + 1}" r:id="rId${k + 1}"/>`).join("") + "</sheets></workbook>"],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((s, k) => `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${k + 1}.xml"/>`).join("") + "</Relationships>"],
    ["xl/styles.xml", '<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'],
    ...sheetXml.map((x, k) => [`xl/worksheets/sheet${k + 1}.xml`, x])
  ];
  files.push(["xl/sharedStrings.xml", '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' + shared.map((s) => `<si><t>${esc(s)}</t></si>`).join("") + "</sst>"]);
  return zip(files);
}

module.exports = { xlsx, zip };
