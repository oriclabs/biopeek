// PDB and mmCIF against gemmi, an independent reader:
// tests/fixtures/make-structures.py wrote down what it finds in each file.
// Run with: node --test tests/unit/structure.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const structure = require("../../src/structure.js");
const core = require("../../src/viewer-core.js");

const DIR = path.join(__dirname, "..", "fixtures", "structures");
const text = (name) => fs.readFileSync(path.join(DIR, name), "utf8").replace(/\r/g, "");
const truth = JSON.parse(text("gemmi.json"));
const table = (p) => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));

for (const [name, want] of Object.entries(truth.files)) {
  test(`${name}: every residue is as gemmi reads it`, () => {
    const p = structure.parse(name, text(name)), rows = table(p);
    assert.equal(p.structure.atoms, want.atoms);
    assert.equal(p.structure.resolution, want.resolution);
    assert.equal(rows.length, want.residues.length);
    rows.forEach((r, i) => {
      const [model, chain, num, ins, residue, atoms, b, occ, x, y, z] = want.residues[i];
      assert.deepEqual([r.model ?? 1, r.chain, r.number, r.insertion ?? "", r.residue, r.atoms], [model, chain, num, ins, residue, atoms], `row ${i}`);
      const near = (a, v, by) => assert.ok(Math.abs(a - v) <= by, `row ${i}: ${a} is not ${v}`);
      near(r[p.structure.predicted || "B-factor"], b, 0.0101); // rounded from a half either way
      near(r.occupancy, occ, 1e-9);
      near(r.x, x, 0.0011); near(r.y, y, 0.0011); near(r.z, z, 0.0011);
      const ss = want.ss.find((s) => s[1] === chain && num >= s[2] && num <= s[3]);
      assert.equal(r.structure, ss && r.type === "protein" ? ss[0] : "", `row ${i}`);
    });
  });
}

test("models, insertion codes, alternate places, modified residues and waters", () => {
  const atom = (kind, serial, name, alt, res, chain, num, ins, x, occ, b) =>
    `${kind.padEnd(6)}${String(serial).padStart(5)} ${name.padEnd(4)}${alt}${res.padStart(3)} ${chain}${String(num).padStart(4)}${ins}   ` +
    `${x.toFixed(3).padStart(8)}${"0.000".padStart(8)}${"0.000".padStart(8)}${occ.toFixed(2).padStart(6)}${b.toFixed(2).padStart(6)}`;
  const one = [
    atom("ATOM", 1, " N", " ", "GLY", "A", -1, " ", 1, 1, 10), atom("ATOM", 2, " CA", "A", "GLY", "A", -1, " ", 2, 0.6, 20), atom("ATOM", 3, " CA", "B", "GLY", "A", -1, " ", 9, 0.4, 30),
    atom("ATOM", 4, " CA", " ", "SER", "A", 52, " ", 3, 1, 5), atom("ATOM", 5, " CA", " ", "SER", "A", 52, "A", 4, 1, 5),
    atom("HETATM", 6, " N", " ", "MSE", "A", 53, " ", 5, 1, 5), atom("HETATM", 7, " CA", " ", "MSE", "A", 53, " ", 6, 1, 5), atom("HETATM", 8, " C", " ", "MSE", "A", 53, " ", 7, 1, 5),
    atom("HETATM", 9, "ZN", " ", " ZN", "A", 99, " ", 8, 1, 5), atom("HETATM", 10, " O", " ", "HOH", "A", 100, " ", 8, 1, 5), atom("HETATM", 11, " C1", " ", "LIG", "B", 1, " ", 8, 1, 5), atom("HETATM", 12, " C2", " ", "LIG", "B", 1, " ", 10, 1, 5),
  ];
  const p = structure.parse("x.pdb", ["MODEL        1", ...one, "ENDMDL", "MODEL        2", ...one, "ENDMDL", "END"].join("\n"));
  const rows = table(p);
  assert.equal(rows.length, 14);
  assert.deepEqual(rows.slice(0, 7).map((r) => [r.model, r.chain, r.number, r.insertion, r.residue, r.type, r.atoms, r.x]), [
    [1, "A", -1, "", "GLY", "protein", 3, 2], [1, "A", 52, "", "SER", "protein", 1, 3], [1, "A", 52, "A", "SER", "protein", 1, 4], [1, "A", 53, "", "MSE", "protein", 3, 6],
    [1, "A", 99, "", "ZN", "ion", 1, 8], [1, "A", 100, "", "HOH", "water", 1, 8], [1, "B", 1, "", "LIG", "ligand", 2, 9],
  ]);
  assert.equal(rows[0].occupancy, 0.4);
  assert.equal(p.stats.Models, 2);
  assert.equal(p.stats["Amino acids"], 4); // in one model
});

test("mmCIF: quotes, text over lines, unknown values and other blocks", () => {
  const p = structure.parse("x.cif", `# a comment
data_TEST
_struct.title
;A title over
two lines
;
_exptl.method 'SOLUTION NMR'
loop_
_citation.title
"loop_ in a 'quoted' title"
loop_
_atom_site.group_PDB
_atom_site.label_atom_id
_atom_site.auth_comp_id
_atom_site.auth_asym_id
_atom_site.auth_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
_atom_site.occupancy
_atom_site.B_iso_or_equiv
ATOM "C1'" DA A 1 1.0 2.0 3.0 1.00 ?
ATOM N9 DA A 1 2.0 2.0 3.0 1.00 12.5
HETATM C1 ATP . 7 2.0 bad 3.0 1.00 1
#
data_SECOND
_struct.title no
`);
  assert.equal(p.structure.title, "A title over two lines");
  assert.equal(p.stats.Method, "Solution NMR");
  assert.deepEqual(table(p), [{ chain: "A", number: 1, residue: "DA", type: "DNA", structure: "", atoms: 2, "B-factor": 12.5, occupancy: 1, x: 1, y: 2, z: 3 }]);
  assert.equal(p.structure.skipped, 1);
});

test("a predicted model says pLDDT in place of B-factor", () => {
  const line = "ATOM      1  CA  MET A   1      27.340  24.430   2.614  1.00 93.20           C";
  const p = structure.parse("AF.pdb", "TITLE     ALPHAFOLD MONOMER V2.0 PREDICTION FOR X\n" + line + "\n");
  assert.ok(p.columns.includes("pLDDT") && !p.columns.includes("B-factor"));
  assert.ok(structure.parse("y.pdb", line).columns.includes("B-factor"));
  assert.deepEqual([95, 90, 70.1, 70, 50, 12].map(structure.plddtColour), ["#0053d6", "#65cbf3", "#65cbf3", "#ffdb13", "#ff7d45", "#ff7d45"]);
});

test("files cut short or with no atoms still open", () => {
  const whole = text("1CRN.pdb");
  assert.ok(structure.parse("1CRN.pdb", whole.slice(0, 30000)).rows.length > 5);
  assert.equal(structure.parse("e.pdb", "HEADER    NOTHING\n").rows.length, 0);
  assert.equal(structure.parse("e.cif", "data_X\nloop_\n_atom_site.id\n").rows.length, 0);
  assert.ok(structure.parse("1CRN.cif", text("1CRN.cif").slice(0, 55000)).rows.length > 5);
});

test("structures are known by their content", () => {
  assert.equal(core.detectFormat("download", text("1CRN.pdb")), "structure");
  assert.equal(core.detectFormat("download", text("1CRN.cif")), "structure");
  assert.equal(core.detectFormat("x.txt", "data_set one\n1,2,3\n"), "txt");
  assert.equal(core.detectFormat("x.csv", "ATOM,b,c\n1,2,3\n"), "csv");
});

test("an atom list whose rows are missing a value says so, and has no 3D", () => {
  const p = structure.parse("short.cif", `data_X
loop_
_atom_site.group_PDB
_atom_site.id
_atom_site.type_symbol
_atom_site.label_atom_id
_atom_site.label_alt_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
ATOM 1 N N ALA A 1 10.0 20.0 30.0
ATOM 2 C CA ALA A 1 11.4 20.0 30.0
ATOM 3 C C ALA A 1 11.8 21.4 30.0
`);
  assert.equal(p.structure.misaligned, true);
  assert.equal(p.warnings.length, 1);
  assert.match(p.warnings[0], /_atom_site has 30 values for its 11 columns, which do not fill whole rows/);
});

test("a well-formed file has no such warning", () => {
  const p = structure.parse("ok.cif", `data_X
loop_
_atom_site.group_PDB
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
ATOM N ALA A 1 10.0 20.0 30.0
`);
  assert.equal(p.structure.misaligned, undefined);
  assert.deepEqual(p.warnings, []);
});

test("rows short by a whole row in all are out of place, and say so", () => {
  // 8 columns; 8 rows each lacking z give 56 values, exactly 7 rows, so
  // the count alone does not show the shift.
  const head = `data_X
loop_
_atom_site.group_PDB
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
`;
  const rows = [];
  for (let k = 1; k <= 8; k++) rows.push(`ATOM CA ALA A ${k} ${10 + k}.0 20.0`); // z missing
  const p = structure.parse("short-by-rows.cif", head + rows.join("\n") + "\n");
  assert.equal(p.structure.misaligned, true);
  assert.match(p.warnings.join(" "), /rows whose values are out of place/);
});

test("CIF values such as loop_1 and global_fold are values, not reserved words", () => {
  // (data_ and save_ do start a name: an unquoted data_set opens a block)
  const p = structure.parse("names.cif", `data_X
_struct.title loop_1
_exptl.method global_fold
loop_
_atom_site.group_PDB
_atom_site.label_atom_id
_atom_site.label_comp_id
_atom_site.label_asym_id
_atom_site.label_seq_id
_atom_site.Cartn_x
_atom_site.Cartn_y
_atom_site.Cartn_z
ATOM N ALA A 1 10.0 20.0 30.0
`);
  assert.equal(p.structure.misaligned, undefined);
  assert.equal(p.structure.title, "loop_1");
  assert.equal(p.structure.method, "global_fold");
});

test("PDB lines whose values sit outside their columns say so, and have no 3D", () => {
  // Coordinates two columns to the right of 31-54 (as in a hand-made file)
  const moved = "ATOM      1  N   ALA A   1       10.000  20.000  30.000  1.00 20.00           N\n" +
    "ATOM      2  CA  ALA A   1       11.400  20.000  30.000  1.00 20.00           C\n";
  const p = structure.parse("moved.pdb", moved);
  assert.equal(p.structure.misaligned, true);
  assert.match(p.warnings.join(" "), /2 ATOM\/HETATM lines have values outside their columns/);
  const ok = "ATOM      1  N   ALA A   1      10.000  20.000  30.000  1.00 20.00           N\n";
  const q = structure.parse("ok.pdb", ok);
  assert.equal(q.structure.misaligned, undefined);
});

test("one model of an mmCIF NMR entry, for the 3D view", () => {
  const cif = [
    "data_X", "#", "_entry.id X", "loop_",
    "_atom_site.group_PDB", "_atom_site.id", "_atom_site.label_atom_id", "_atom_site.label_comp_id", "_atom_site.auth_asym_id",
    "_atom_site.auth_seq_id", "_atom_site.Cartn_x", "_atom_site.Cartn_y", "_atom_site.Cartn_z", "_atom_site.type_symbol", "_atom_site.pdbx_PDB_model_num",
    "ATOM 1 N MET A 1 1.0 2.0 3.0 N 1",
    "ATOM 2 \"O5'\" DA A 2 1.5 2.5 3.5 O 1",
    "ATOM 3 N MET A 1 9.0 9.0 9.0 N 2",
    "ATOM 4 \"O5'\" DA A 2 9.5 9.5 9.5 O 2",
    "#", "_struct.title 'two models'", "",
  ].join("\n");
  const one = structure.parseCif(structure.cifModel(cif, 1)).structure, two = structure.parseCif(structure.cifModel(cif, 2)).structure;
  assert.deepEqual([one.atoms, one.models], [2, [1]]);
  assert.deepEqual([two.atoms, two.models], [2, [2]]);
  assert.match(structure.cifModel(cif, 2), /ATOM 4 "O5'" DA A 2 9\.5/);
  assert.match(structure.cifModel(cif, 2), /_struct\.title 'two models'/);
  // the whole file has both
  assert.deepEqual(structure.parseCif(cif).structure.models, [1, 2]);
  // a file with one model keeps all its atoms
  assert.equal(structure.parseCif(structure.cifModel(text("1CRN.cif"), 1)).structure.atoms, structure.parseCif(text("1CRN.cif")).structure.atoms);
});

test("backbone angles, contacts and pockets: 1CRN as Biopython gives them", () => {
  // Biopython 1.87: PPBuilder phi/psi, CA pairs under 8 Å (whole files are
  // compared in scripts/check-structure-geometry.mjs)
  const info = structure.parse("1CRN.pdb", fs.readFileSync(path.join(__dirname, "..", "fixtures", "structures", "1CRN.pdb"), "utf8")).structure;
  const angles = structure.phiPsi(info);
  assert.equal(angles.length, 46);
  assert.equal(angles[0].phi, null);
  assert.ok(Math.abs(angles[0].psi - 147.66003) < 0.01);
  assert.ok(Math.abs(angles[20].phi - -52.67475) < 0.01 && Math.abs(angles[20].psi - 136.34422) < 0.01);
  assert.equal(angles[45].psi, null);
  assert.equal(structure.contacts(info, 8).pairs.length / 2, 203);
  assert.equal(structure.letterOf(info.residues[0]), "T");
  // A ligand put 3 Å from THR 21's CA has that residue in its pocket
  const ca = info.residues[20].ax.slice(3, 6);
  const lig = (n, dx) => "HETATM" + String(400 + n).padStart(5) + "  C" + n + "  LIG A 101    " + [ca[0] + dx, ca[1], ca[2]].map((v) => v.toFixed(3).padStart(8)).join("") + "  1.00 10.00           C";
  const text = fs.readFileSync(path.join(__dirname, "..", "fixtures", "structures", "1CRN.pdb"), "utf8").replace(/^END\s*$/m, lig(1, 3) + "\n" + lig(2, 4.4) + "\nEND");
  const withLig = structure.parse("x.pdb", text).structure, at = withLig.residues.findIndex((r) => r.name === "LIG");
  const near = structure.pocket(withLig, at, 5).map((i) => withLig.residues[i].num);
  assert.ok(near.includes(21), near.join(","));
  assert.ok(!near.includes(1));
});
