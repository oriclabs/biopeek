// Small molecules (src/molecules.js). Whole files are checked against RDKit
// and PubChem's own figures in scripts/check-molecules.mjs.
const { test } = require("node:test");
const assert = require("node:assert");
const M = require("../../src/molecules.js");

// Molfiles without hydrogens: they are added by valence, as RDKit adds them
const ETHANOL = `ethanol
  hand

  3  2  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    1.5200    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.0300    1.4200    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  1  2  1  0
  2  3  1  0
M  END
> <source>
made by hand

$$$$
`;
// Ammonium acetate: N+ takes four hydrogens, O- none (charges from M  CHG)
const SALT = `
  hand

  5  3  0  0  0  0  0  0  0  0999 V2000
    0.0000    0.0000    0.0000 N   0  0  0  0  0  0  0  0  0  0  0  0
    3.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    4.5000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    5.2000    1.2000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    5.2000   -1.2000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
  2  3  1  0
  3  4  2  0
  3  5  1  0
M  CHG  2   1   1   5  -1
M  END
$$$$
`;
const V3000 = `benzene
  hand

  0  0  0     0  0            999 V3000
M  V30 BEGIN CTAB
M  V30 COUNTS 6 6 0 0 0
M  V30 BEGIN ATOM
M  V30 1 C 1.39 0 0 0
M  V30 2 C 0.695 1.204 0 0
M  V30 3 C -0.695 1.204 0 0
M  V30 4 C -1.39 0 0 0
M  V30 5 C -0.695 -1.204 0 0
M  V30 6 C 0.695 -1.204 0 0
M  V30 END ATOM
M  V30 BEGIN BOND
M  V30 1 2 1 2
M  V30 2 1 2 3
M  V30 3 2 3 4
M  V30 4 1 4 5
M  V30 5 2 5 6
M  V30 6 1 6 1
M  V30 END BOND
M  V30 END CTAB
M  END
$$$$
`;

test("SDF: hydrogens by valence, charges, data fields, V3000", () => {
  const p = M.parse("set.sdf", ETHANOL + SALT + V3000);
  const c = (n) => p.columns.indexOf(n);
  assert.equal(p.rows.length, 3);
  assert.deepEqual([p.rows[0][c("name")], p.rows[0][c("formula")], p.rows[0][c("weight")], p.rows[0][c("heavy_atoms")], p.rows[0][c("nh_plus_oh")], p.rows[0][c("source")]],
    ["ethanol", "C2H6O", 46.069, 3, 1, "made by hand"]);
  assert.deepEqual([p.rows[1][c("formula")], p.rows[1][c("charge")], p.rows[1][c("n_plus_o")], p.rows[1][c("nh_plus_oh")]], ["C2H7NO2", 0, 3, 4]);
  assert.deepEqual([p.rows[2][c("name")], p.rows[2][c("formula")], p.rows[2][c("weight")], p.rows[2][c("coordinates")]], ["benzene", "C6H6", 78.114, "2D"]);
  assert.equal(p.stats["Molecules"], 3);
  assert.equal(p.structure.kind, "molecules");
  // Each molecule's own text, for the 3D view
  const one = (ETHANOL + SALT + V3000).slice(...p.structure.molecules[1].span);
  assert.match(one, /M  CHG/);
  assert.doesNotMatch(one, /ethanol|benzene/);
});

test("SDF with Windows line ends: each molecule's own text is the whole of it", () => {
  const lf = ETHANOL + SALT + V3000, crlf = lf.replace(/\n/g, "\r\n");
  const a = M.parseSdf(lf).structure.molecules, b = M.parseSdf(crlf).structure.molecules;
  assert.equal(b.length, a.length);
  a.forEach((m, k) => assert.equal(crlf.slice(...b[k].span).replace(/\r\n/g, "\n"), lf.slice(...m.span)));
});

test("MOL2: atoms from Tripos types, hydrogens as listed, charge from partial charges", () => {
  const text = `@<TRIPOS>MOLECULE
water
 3 2 1 0 0
SMALL
USER_CHARGES

@<TRIPOS>ATOM
      1 O1          0.0000    0.0000    0.1173 O.3       1 HOH1       -0.8340
      2 H1          0.0000    0.7572   -0.4692 H         1 HOH1        0.4170
      3 H2          0.0000   -0.7572   -0.4692 H         1 HOH1        0.4170
@<TRIPOS>BOND
     1     1     2    1
     2     1     3    1
`;
  const p = M.parse("w.mol2", text), c = (n) => p.columns.indexOf(n);
  assert.equal(p.label, "MOL2");
  assert.deepEqual([p.rows[0][c("formula")], p.rows[0][c("weight")], p.rows[0][c("atoms")], p.rows[0][c("charge_from_partials")], p.rows[0][c("coordinates")]], ["H2O", 18.015, 3, 0, "3D"]);
});

test("Hill order and kinds of files", () => {
  assert.equal(M.hill({ C: 2, H: 6, O: 1 }, 0), "C2H6O");
  assert.equal(M.hill({ Cl: 1, Na: 1 }, 0), "ClNa");
  assert.equal(M.hill({ H: 4, N: 1 }, 1), "H4N+");
  assert.equal(M.hill({ C: 34, H: 32, Fe: 1, N: 4, O: 4 }, -2), "C34H32FeN4O4-2");
  assert.equal(M.kindOf("x.txt", ETHANOL), "sdf");
  assert.equal(M.kindOf("x.txt", "@<TRIPOS>MOLECULE\nm\n"), "mol2");
  assert.equal(M.kindOf("x.txt", "gene\tscore\n"), null);
});
