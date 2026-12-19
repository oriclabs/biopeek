// Excel workbooks (src/xlsx.js). Real workbooks are checked against
// openpyxl, every cell, in scripts/check-xlsx.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Xlsx = require("../../src/xlsx.js");
const { xlsx, zip } = require("../helpers/xlsx-build.js");

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

// A workbook of one sheet from XML given by hand
const NS = 'xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
function handMade(sheetXml, sst = "<sst/>") {
  return zip([
    ["[Content_Types].xml", "<Types/>"],
    ["xl/workbook.xml", `<x:workbook ${NS}><x:sheets><x:sheet name="s" sheetId="1" r:id="rId1"/></x:sheets></x:workbook>`],
    ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'],
    ["xl/worksheets/sheet1.xml", sheetXml],
    ["xl/sharedStrings.xml", sst]
  ]);
}
const sheet = (rows) => `<x:worksheet ${NS}><x:sheetData>${rows}</x:sheetData></x:worksheet>`;
const rowsOf = async (buf) => (await Xlsx.open(ab(buf))).sheet(0);

// The same ZIP with a ZIP64 central directory: sizes and places in the
// extra field 0x0001, and the ZIP64 end record and its locator
function asZip64(buf) {
  const cdAt = buf.readUInt32LE(buf.length - 22 + 16), central = [];
  for (const [name, e] of Xlsx.entries(ab(buf))) {
    const n = Buffer.from(name), c = Buffer.alloc(46), x = Buffer.alloc(28);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(45, 4); c.writeUInt16LE(45, 6); c.writeUInt16LE(e.method, 10);
    c.writeUInt32LE(0xffffffff, 20); c.writeUInt32LE(0xffffffff, 24); c.writeUInt16LE(n.length, 28); c.writeUInt16LE(28, 30); c.writeUInt32LE(0xffffffff, 42);
    x.writeUInt16LE(1, 0); x.writeUInt16LE(24, 2); x.writeBigUInt64LE(BigInt(e.usize), 4); x.writeBigUInt64LE(BigInt(e.csize), 12); x.writeBigUInt64LE(BigInt(e.local), 20);
    central.push(c, n, x);
  }
  const cd = Buffer.concat(central), e64 = Buffer.alloc(56), loc = Buffer.alloc(20), end = Buffer.alloc(22), count = Xlsx.entries(ab(buf)).size;
  e64.writeUInt32LE(0x06064b50, 0); e64.writeBigUInt64LE(44n, 4); e64.writeBigUInt64LE(BigInt(count), 24); e64.writeBigUInt64LE(BigInt(count), 32);
  e64.writeBigUInt64LE(BigInt(cd.length), 40); e64.writeBigUInt64LE(BigInt(cdAt), 48);
  loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(cdAt + cd.length), 8); loc.writeUInt32LE(1, 16);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0xffff, 8); end.writeUInt16LE(0xffff, 10); end.writeUInt32LE(0xffffffff, 12); end.writeUInt32LE(0xffffffff, 16);
  return Buffer.concat([buf.subarray(0, cdAt), cd, e64, loc, end]);
}
// The central directory's size once inflated for one entry, set to `usize`
function sayInflated(buf, name, usize) {
  const out = Buffer.from(buf);
  for (let at = out.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])); at >= 0; at = out.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), at + 4)) {
    if (out.toString("utf8", at + 46, at + 46 + out.readUInt16LE(at + 28)) === name) out.writeUInt32LE(usize, at + 24);
  }
  return out;
}

test("cells of each kind, over stored and deflated parts, and the sheets in order", async () => {
  const book = await Xlsx.open(ab(xlsx([
    { name: "genes", rows: [["gene", "log2fc", "date", "ok", "note"], ["TP53", 1.5, { date: 45000 }, { bool: true }, { inline: "a < b & c" }], ["MARCH1", "2.5", { date: 45000.5 }, { bool: false }, { error: "#N/A" }]] },
    { name: "empty", rows: [] }
  ])));
  assert.deepEqual(book.sheets.map((s) => s.name), ["genes", "empty"]);
  const rows = await book.sheet(0);
  assert.deepEqual(rows[1], ["TP53", 1.5, "2023-03-15", "TRUE", "a < b & c"]);
  // MARCH1 stays text: Excel's own dates are only cells with a date style
  assert.deepEqual(rows[2], ["MARCH1", "2.5", "2023-03-15 12:00:00", "FALSE", "#N/A"]);
  const t = Xlsx.table(rows);
  assert.deepEqual(t.columns, ["gene", "log2fc", "date", "ok", "note"]);
  assert.equal(t.headerRow, 1);
  assert.equal(t.rows.length, 2);
  assert.deepEqual(await book.sheet(1), []);
});

test("dates as openpyxl reads them: 1900 and 1904 systems, Lotus's 29 February, times alone, out of range", () => {
  assert.equal(Xlsx.dateOf(1, false), "1900-01-01");
  assert.equal(Xlsx.dateOf(59, false), "1900-02-28");
  assert.equal(Xlsx.dateOf(60, false), "1900-02-28");
  assert.equal(Xlsx.dateOf(61, false), "1900-03-01");
  assert.equal(Xlsx.dateOf(0, true), "1904-01-01");
  assert.equal(Xlsx.dateOf(0.5, false), "12:00:00");
  assert.equal(Xlsx.dateOf(1e20, false), "#VALUE!");
  assert.equal(Xlsx.isDateCode('yyyy\\-mm\\-dd'), true);
  assert.equal(Xlsx.isDateCode('0.00"days"'), false);
  assert.equal(Xlsx.isDateCode("[Red]0.00"), false);
});

test("a first row of values names the columns by letter; repeated names get a number", () => {
  assert.deepEqual(Xlsx.table([[1, 2], [3, 4]]).columns, ["A", "B"]);
  assert.deepEqual(Xlsx.table([["x", "x", undefined], ["1", "2", "3"]]).columns, ["x", "x_2", "C"]);
  assert.equal(Xlsx.colIndex("AA10"), 26);
});

test("namespaced elements (<x:row>), <v> with attributes, and comments left out", async () => {
  const rows = await rowsOf(handMade(
    sheet('<x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1"><x:v xml:space="preserve">2</x:v></x:c></x:row><!-- <x:row r="5"><x:c r="A5"><x:v>9</x:v></x:c></x:row> -->'),
    '<x:sst xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:si><x:t>gene</x:t></x:si></x:sst>'));
  assert.deepEqual(rows, [["gene", 2]]);
});

test("character references past Unicode and entities named after Object's own keys", async () => {
  const rows = await rowsOf(handMade(sheet('<x:row r="1"><x:c r="A1" t="inlineStr"><x:is><x:t>a&#x110000;b &constructor; &amp; &#65;</x:t></x:is></x:c></x:row>')));
  assert.deepEqual(rows, [["a\uFFFDb &constructor; & A"]]);
});

test("rows and columns past Excel's limits, and tables of too many cells, are refused", async () => {
  await assert.rejects(rowsOf(handMade(sheet('<x:row r="2000000"><x:c r="A2000000"><x:v>1</x:v></x:c></x:row>'))), /row numbered 2000000/);
  await assert.rejects(rowsOf(handMade(sheet('<x:row r="1"><x:c r="XFE1"><x:v>1</x:v></x:c></x:row>'))), /XFE1, past Excel's last column/);
  const wide = [];
  for (let i = 0; i < 4000; i++) wide.push([1]);
  wide[0][16383] = 2;
  assert.throws(() => Xlsx.table(wide), /16384 columns by 4000 rows, more cells/);
});

test("column names that are Object's own keys keep their names", () => {
  assert.deepEqual(Xlsx.table([["constructor", "__proto__", "toString"], ["1", "2", "3"]]).columns, ["constructor", "__proto__", "toString"]);
});

test("a ZIP64 workbook reads as the same workbook", async () => {
  const plain = xlsx([{ name: "genes", rows: [["gene", "n"], ["TP53", 1]] }]);
  const book = await Xlsx.open(ab(asZip64(plain)));
  assert.deepEqual(book.sheets.map((s) => s.name), ["genes"]);
  assert.deepEqual(await book.sheet(0), [["gene", "n"], ["TP53", 1]]);
});

test("a part that inflates past the size the ZIP gives, or says too much, is not read", async () => {
  // xl/workbook.xml is deflated in these workbooks
  const plain = xlsx([{ name: "genes", rows: [["gene"]] }]);
  await assert.rejects(Xlsx.open(ab(sayInflated(plain, "xl/workbook.xml", 10))), /inflates to more than the 10 bytes/);
  await assert.rejects(Xlsx.open(ab(sayInflated(plain, "xl/workbook.xml", 600 * 1048576))), /600 MB of XML, more than BioPeek reads/);
});
