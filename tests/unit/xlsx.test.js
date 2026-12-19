// Excel workbooks (src/xlsx.js). Real workbooks are checked against
// openpyxl, every cell, in scripts/check-xlsx.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const Xlsx = require("../../src/xlsx.js");
const { xlsx } = require("../helpers/xlsx-build.js");

const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);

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
