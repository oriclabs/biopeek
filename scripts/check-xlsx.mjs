// BioPeek's Excel reader (src/xlsx.js) against openpyxl, every cell of
// every sheet (scripts/xlsx-reference.py).
//
//   node scripts/check-xlsx.mjs ref.json DIR
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Xlsx = require("../src/xlsx.js");

const refs = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const dir = process.argv[3];
let pass = 0, fail = 0;
function check(name, what, ok, got, want) {
  if (ok) pass++; else { fail++; console.log(`FAIL ${name}: ${what}: got ${got}, want ${want}`); }
}
// As json.dumps writes them: a float always with a point
const py = (v) => typeof v === "number" ? (Number.isInteger(v) && Math.abs(v) < 1e16 ? v.toFixed(1) : JSON.stringify(v).replace(/e\+?/, "e+").replace("e+-", "e-")) : JSON.stringify(v);
const dump = (cells) => "[" + cells.map((c) => "[" + c[0] + ", " + c[1] + ", " + py(c[2]) + "]").join(", ") + "]";

for (const ref of refs) {
  const buf = fs.readFileSync(path.join(dir, ref.file));
  const book = await Xlsx.open(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (ref.error) { console.log(`${ref.file}: openpyxl could not read it (${ref.error}); BioPeek read ${book.sheets.length} sheets`); continue; }
  const visible = book.sheets;
  check(ref.file, "sheets", visible.length === ref.sheets.length, visible.map((s) => s.name).join("|"), ref.sheets.map((s) => s.name).join("|"));
  for (let k = 0; k < ref.sheets.length; k++) {
    const r = ref.sheets[k], n = `${ref.file} [${r.name}]`;
    if (!visible[k]) continue;
    check(n, "name", visible[k].name === r.name, visible[k].name, r.name);
    const rows = await book.sheet(k), cells = [];
    rows.forEach((row, i) => row && row.forEach((v, j) => { if (v !== undefined && v !== "") cells.push([i, j, v]); }));
    check(n, "cells", cells.length === r.cells, cells.length, r.cells);
    const sha = crypto.createHash("sha256").update(dump(cells)).digest("hex");
    const same = sha === r.sha256;
    if (!same && r.list) {
      const want = r.list, at = want.findIndex((w, i) => !cells[i] || cells[i][0] !== w[0] || cells[i][1] !== w[1] || (typeof w[2] === "number" ? Math.abs(cells[i][2] - w[2]) > 1e-12 * Math.max(1, Math.abs(w[2])) : cells[i][2] !== w[2]));
      check(n, "every cell", at === -1 && cells.length === want.length, at === -1 ? "lengths differ" : JSON.stringify(cells[at]), JSON.stringify(want[at]));
    } else check(n, "every cell", same, "differ", "");
  }
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
