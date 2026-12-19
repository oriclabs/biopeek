// BioPeek's backbone angles, contacts and ligand pockets against Biopython.
// node scripts/check-structure-geometry.mjs <file.pdb|cif> ...   (after structure-geometry-reference.py)
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const S = createRequire(import.meta.url)("../src/structure.js");
let pass = 0, fail = 0;
const check = (what, ok, note) => { ok ? pass++ : fail++; if (!ok) console.log("   FAIL " + what + ": " + note); };
for (const path of process.argv.slice(2)) {
  const t0 = Date.now(), parsed = S.parse(path, readFileSync(path, "utf8")), info = parsed.structure;
  const ref = JSON.parse(readFileSync(path + ".geometry.json", "utf8"));
  const k = (r) => [r.chain, r.num, r.ins, r.name].join("|");
  const angles = S.phiPsi(info), byKey = new Map(angles.map((a) => [k(info.residues[a.i]), a]));
  let worst = 0, missing = 0, extra = angles.length - ref.phipsi.length, nulls = 0;
  for (const [c, n, ins, name, phi, psi] of ref.phipsi) {
    const a = byKey.get([c, n, ins, name].join("|"));
    if (!a) { missing++; continue; }
    for (const [x, y] of [[a.phi, phi], [a.psi, psi]]) {
      if ((x === null) !== (y === null)) nulls++;
      else if (x !== null) { let d = Math.abs(x - y); if (d > 180) d = 360 - d; worst = Math.max(worst, d); }
    }
  }
  check("phi/psi residues", missing === 0 && extra === 0, `${missing} missing, ${extra} more than Biopython`);
  check("phi/psi ends", nulls === 0, `${nulls} angles given where Biopython has none, or the reverse`);
  check("phi/psi values (Biopython keeps coordinates as 32-bit floats)", worst < 0.01, `largest difference ${worst.toFixed(4)}°`);
  const con = S.contacts(info, 8);
  check("contacts", con.pairs.length / 2 === ref.contacts, `${con.pairs.length / 2} vs ${ref.contacts}`);
  let pockets = 0;
  info.residues.forEach((r, i) => {
    if (r.model !== info.models[0] || r.type !== "ligand") return;
    const want = ref.pockets[k(r)];
    if (!want) { check("ligand " + k(r), false, "not a ligand for Biopython"); return; }
    pockets++;
    const got = S.pocket(info, i, 5).map((j) => k(info.residues[j])).sort(), w = want.map((x) => x.join("|")).sort();
    check("pocket of " + k(r), JSON.stringify(got) === JSON.stringify(w), `${got.length} residues vs ${w.length}: ${got.filter((x) => !w.includes(x)).concat(w.filter((x) => !got.includes(x)).map((x) => "-" + x)).slice(0, 6).join(", ")}`);
  });
  check("ligands", pockets === Object.keys(ref.pockets).length, `${pockets} vs ${Object.keys(ref.pockets).length}`);
  console.log(`${path.split(/[\\/]/).pop()}: ${angles.length} residues with angles, ${con.pairs.length / 2} contacts, ${pockets} pockets, ${Date.now() - t0} ms`);
}
console.log(`\n${pass}/${pass + fail} agree with Biopython`);
process.exit(fail ? 1 : 0);
