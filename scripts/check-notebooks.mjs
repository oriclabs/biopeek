// Runs the cells of the notebooks BioPeek wrote (tests/e2e/notebook.spec.js
// with BIOPEEK_NOTEBOOKS=<dir>) in BioLang's full WASM build, beside the
// fixtures they read:
//   node scripts/check-notebooks.mjs <notebooks dir> <wasm dir> [fixtures dir]
// Each cell must run without an error; the records cell must give the
// number of records the notebook says the table showed (when it says the
// cell gives the same ones); a summary's count and mean must agree with the
// same column worked out here from BioLang's own records, and with BioPeek's
// "<column> (mean)" figure when the notebook lists one and shows every
// record. BioLang 1.9.1 or later (read_tsv reads registered files from 1.9.1).
import fs from "node:fs";
import path from "node:path";

const [nbDir, wasmDir, fixDir = path.resolve("tests/fixtures")] = process.argv.slice(2);
if (!nbDir || !wasmDir) { console.error("usage: node scripts/check-notebooks.mjs <notebooks dir> <wasm dir> [fixtures dir]"); process.exit(2); }

globalThis.window = globalThis;
globalThis.__blFetch = { sync: (u) => { const p = path.join(fixDir, u); return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "ERROR:File not found (" + u + ")"; } };
const mod = await import("file:///" + path.resolve(wasmDir).replace(/\\/g, "/") + "/bl_wasm.js");
await mod.default({ module_or_path: fs.readFileSync(path.join(wasmDir, "bl_wasm_bg.wasm")) });
mod.init();

let checks = 0, failed = 0;
const ok = (cond, what) => { checks++; if (!cond) { failed++; console.log("FAIL", what); } };

for (const nb of fs.readdirSync(nbDir).filter((n) => n.endsWith(".bln")).sort()) {
  const text = fs.readFileSync(path.join(nbDir, nb), "utf8");
  const name = /^# (.+)$/m.exec(text)[1];
  mod.reset(); mod.init();
  mod.register_file(name, new Uint8Array(fs.readFileSync(path.join(fixDir, name))));
  // Each cell's first line says what it is
  const kind = (code) => /^# The records BioPeek shows/.test(code) ? ["records"] : (/^# (Summary of|Histogram of|Records by|number) ?(.*)$/m.exec(code) || []).slice(1);
  const cells = [...text.matchAll(/^```bl\n([\s\S]*?)\n```$/gm)].map((m) => { const k = kind(m[1]); return { id: (k[0] || "other").toLowerCase(), caption: k[1], code: m[1] }; });
  ok(cells.length >= 2, nb + ": has cells");
  const shown = /The table showed (?:all )?([\d,]+)(?: of [\d,]+)? records/.exec(text);
  const same = !/cannot give/.test(text) && !/BioPeek read the first/.test(text);
  const whole = !/not only those shown/.test(text) && !/BioPeek read the first/.test(text);
  const warned = /BioPeek warned about this file/.test(text);
  const figures = Object.fromEntries([...text.matchAll(/^\| (.+?) \| (.+?) \| .*\|$/gm)].map((m) => [m[1], m[2]]));
  for (const c of cells) {
    const r = JSON.parse(mod.evaluate(c.code));
    // A file BioPeek warned about may be one BioLang refuses: that agrees
    if (!r.ok && c.id === "records" && warned) {
      ok(true, "");
      console.log(`  ${nb}: BioPeek warned, and BioLang refuses it: ${r.error}`);
      break;
    }
    ok(r.ok, `${nb} ${c.id}: ${r.error || ""}`);
    if (!r.ok) continue;
    if (c.id === "records" && same && shown) {
      const n = /^(\d+) records/.exec(r.output || "");
      ok(n && Number(n[1]) === Number(shown[1].replace(/,/g, "")), `${nb} records: ${r.output.trim()} against ${shown[1]} shown`);
    }
    if (c.id === "summary of") {
      const s = r.structured && r.structured.value;
      ok(s && s.count > 0, `${nb} ${c.id}: a count`);
      // The same column again, from the records, by plain JavaScript
      const expr = /map\(\|r\| (.+?)\) \|> filter/.exec(c.code)[1];
      // (the structured list of a result is cut short, so the sum is BioLang's)
      const again = JSON.parse(mod.evaluate(`let __v = data |> map(|r| ${expr}) |> filter(|v| is_num(v))\n{n: len(__v), sum: __v |> reduce(|a, b| a + b)}`));
      const { n, sum } = again.structured.value, mean = sum / n;
      ok(s.count === n && Math.abs(s.mean - mean) <= 1e-9 * Math.max(1, Math.abs(mean)), `${nb} ${c.id}: count ${s.count} and mean ${s.mean} against ${n} and ${mean}`);
      const caption = c.caption;
      // BioPeek's figures are for every record read; a filtered notebook's cells are not
      const fig = whole ? figures[caption + " (mean)"] : null;
      if (fig) ok(Math.abs(Number(fig.replace(/,/g, "")) - s.mean) <= 0.005 + 1e-6 * Math.abs(s.mean), `${nb} ${c.id}: BioPeek's ${fig} against ${s.mean}`);
      if (fig) console.log(`  ${nb} ${caption}: BioPeek ${fig}, BioLang ${s.mean}`);
    }
    if (c.id === "histogram of" || c.id === "records by") ok(/^"?<svg/.test(r.value || ""), `${nb} ${c.id}: an SVG`);
  }
  console.log(`${nb}: ${cells.length} cells`);
}
console.log(`${checks - failed}/${checks} checks passed`);
process.exit(failed ? 1 : 0);
