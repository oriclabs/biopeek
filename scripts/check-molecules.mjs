// BioPeek's molecule table against RDKit (every molecule: formula, weight,
// heavy atoms, atoms, bonds, charge, N+O, NH+OH) and against PubChem's own
// figures in its SDF data fields (formula, weight, heavy atoms, charge).
// node scripts/check-molecules.mjs <folder>   (after molecules-reference.py)
import { readFileSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { createRequire } from "node:module";
const M = createRequire(import.meta.url)("../src/molecules.js");
const dir = process.argv[2];
let pass = 0, fail = 0;
const tally = {};
const check = (file, what, ok, note) => {
  const t = (tally[file] = tally[file] || { pass: 0, fail: 0, notes: [] });
  if (ok) { pass++; t.pass++; } else { fail++; t.fail++; if (t.notes.length < 6) t.notes.push(what + ": " + note); }
};
for (const n of readdirSync(dir).filter((n) => /\.(sdf|sd|mol|mol2)(\.gz)?$/.test(n)).sort()) {
  let buf = readFileSync(join(dir, n));
  if (n.endsWith(".gz")) buf = gunzipSync(buf);
  const text = buf.toString("utf8"), t0 = Date.now();
  const parsed = M.parse(n.replace(/\.gz$/, ""), text), ms = Date.now() - t0;
  const ref = JSON.parse(readFileSync(join(dir, n + ".rdkit.json"), "utf8"));
  const c = (name) => parsed.columns.indexOf(name);
  const mol2 = /mol2/.test(n);
  check(n, "molecules", parsed.rows.length === ref.length, `${parsed.rows.length} vs RDKit ${ref.length}`);
  parsed.rows.forEach((r, k) => {
    const x = ref[k];
    if (!x) return;
    const id = `#${k + 1} ${r[c("name")]}`;
    // MOL2: RDKit gives atoms formal charges from their types; the table has no charges, so formulas are compared without them
    const rf = mol2 ? x.formula.replace(/[+-]\d*$/, "") : x.formula;
    check(n, "formula", r[c("formula")] === rf, `${id} ${r[c("formula")]} vs RDKit ${rf}`);
    check(n, "weight", Math.abs(r[c("weight")] - x.weight) < 0.0015 || (mol2 && r[c("formula")] === rf), `${id} ${r[c("weight")]} vs RDKit ${x.weight}`);
    check(n, "heavy atoms", r[c("heavy_atoms")] === x.heavy, `${id} ${r[c("heavy_atoms")]} vs RDKit ${x.heavy}`);
    check(n, "atoms", r[c("atoms")] === x.atoms, `${id} ${r[c("atoms")]} vs RDKit ${x.atoms}`);
    check(n, "bonds", r[c("bonds")] === x.bonds, `${id} ${r[c("bonds")]} vs RDKit ${x.bonds}`);
    if (!mol2) {
      check(n, "charge", r[c("charge")] === x.charge, `${id} ${r[c("charge")]} vs RDKit ${x.charge}`);
      check(n, "N+O", r[c("n_plus_o")] === x.no, `${id} ${r[c("n_plus_o")]} vs RDKit ${x.no}`);
      check(n, "NH+OH", r[c("nh_plus_oh")] === x.nhoh, `${id} ${r[c("nh_plus_oh")]} vs RDKit ${x.nhoh}`);
    }
    // PubChem's own figures, where the file has them
    if (c("PUBCHEM_MOLECULAR_FORMULA") !== -1) {
      check(n, "PubChem formula", r[c("formula")] === String(r[c("PUBCHEM_MOLECULAR_FORMULA")]), `${id} ${r[c("formula")]} vs PubChem ${r[c("PUBCHEM_MOLECULAR_FORMULA")]}`);
      // PubChem gives the weight to the precision of its least precise atomic weight (Cl 35.45: two places)
      const pw = String(r[c("PUBCHEM_MOLECULAR_WEIGHT")]), places = (pw.split(".")[1] || "").length;
      check(n, "PubChem weight", Math.abs(r[c("weight")] - Number(pw)) <= 0.5 * Math.pow(10, -places) + 0.01, `${id} ${r[c("weight")]} vs PubChem ${pw}`);
      check(n, "PubChem heavy atoms", r[c("heavy_atoms")] === Number(r[c("PUBCHEM_HEAVY_ATOM_COUNT")]), `${id} ${r[c("heavy_atoms")]} vs PubChem ${r[c("PUBCHEM_HEAVY_ATOM_COUNT")]}`);
      check(n, "PubChem charge", r[c("charge")] === Number(r[c("PUBCHEM_TOTAL_CHARGE")]), `${id} ${r[c("charge")]} vs PubChem ${r[c("PUBCHEM_TOTAL_CHARGE")]}`);
    }
  });
  const t = tally[n];
  console.log((t.fail ? "FAIL " : "ok   ") + n + ` (${parsed.rows.length} molecules, ${ms} ms) ${t.pass}/${t.pass + t.fail}` + (t.notes.length ? "\n       " + t.notes.join("\n       ") : ""));
}
console.log(`\n${pass}/${pass + fail} figures agree`);
process.exit(fail ? 1 : 0);
