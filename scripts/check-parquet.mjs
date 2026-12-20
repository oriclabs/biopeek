// BioPeek's Parquet reader against pyarrow: every value of every column.
// node scripts/check-parquet.mjs <folder> ...   (after parquet-reference.py)
import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const Pq = require("../src/parquet.js");

function fileSource(path) {
  const fd = openSync(path, "r"), size = statSync(path).size;
  return { size, fd, read: (at, len) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, at); return Promise.resolve(new Uint8Array(b.buffer, b.byteOffset, len)); } };
}
const same = (a, b) => a === b || (typeof a === "number" && typeof b === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b)));

let pass = 0, fail = 0;
const files = [];
for (const root of process.argv.slice(2)) (function walk(d) { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith(".parquet")) files.push(p); } })(root);
for (const p of files) {
  const ref = JSON.parse(readFileSync(p + ".ref.json", "utf8")), notes = [];
  const check = (ok, what) => { if (ok) pass++; else { fail++; notes.push(what); } };
  const src = fileSource(p), t0 = Date.now();
  try {
    const pq = await Pq.open(src);
    if (ref.error) { notes.push("pyarrow: " + ref.error); }
    check(pq.rows === ref.rows, `rows ${pq.rows} vs ${ref.rows}`);
    check(pq.groups.length === ref.row_groups, `row groups ${pq.groups.length} vs ${ref.row_groups}`);
    const got = await Pq.read(pq, { limit: Infinity });
    const wanted = ref.columns || [];
    for (const name of Object.keys(ref.skipped || {})) check(got.problems[name] !== undefined || !got.columns.includes(name), `${name}: shown, pyarrow's is ${ref.skipped[name]}`);
    let unread = [];
    wanted.forEach((name, k) => {
      const c = got.columns.indexOf(name);
      if (c < 0) { check(false, `no column ${name}`); return; }
      if (got.problems[name]) { unread.push(name + " (" + got.problems[name] + ")"); return; }
      const col = ref.cells[k];
      let bad = -1;
      if (got.rows.length !== col.length) bad = Math.min(got.rows.length, col.length);
      else for (let r = 0; r < col.length; r++) if (!same(got.rows[r][c], col[r])) { bad = r; break; }
      check(bad < 0, bad < 0 ? "" : `${name} row ${bad}: ${JSON.stringify(got.rows[bad] && got.rows[bad][c])} vs ${JSON.stringify(col[bad])}`);
    });
    if (unread.length) notes.push("not read: " + unread.join(", "));
  } catch (e) { check(false, "error: " + (e && e.message || e)); }
  closeSync(src.fd);
  console.log((notes.some((n) => !n.startsWith("not read") && !n.startsWith("pyarrow")) ? "FAIL " : "ok   ") + p.split(/[\\/]/).pop() + " (" + (Date.now() - t0) + " ms)" + (notes.length ? "\n       " + notes.join("\n       ") : ""));
}
console.log(`\n${pass}/${pass + fail} checks agree with pyarrow`);
process.exit(fail ? 1 : 0);
