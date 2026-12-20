// Small molecules: SDF and MOL files (V2000 and V3000) and Tripos MOL2, as
// a table with a row per molecule: its formula, molecular weight, heavy
// atoms, bonds, net charge, Lipinski's N+O and NH+OH counts, and an SDF's
// data fields. Hydrogens a file leaves out are counted by the valence rule
// RDKit uses (the element's usual valences, shifted by its charge), so the
// formula and weight are the whole molecule's. The 3D view is structure.js's.
// scripts/check-molecules.mjs compares every row with RDKit and with
// PubChem's own figures.
(function(root) {
  "use strict";

  // Element: [atomic number, standard atomic weight, usual valences] (the
  // weights and valences RDKit uses; null: no rule, so no hydrogens added)
  var ELEMENTS = { H: [1, 1.008, [1]], He: [2, 4.003, [0]], Li: [3, 6.941, [1, -1]], Be: [4, 9.012, [2]], B: [5, 10.812, [3]], C: [6, 12.011, [4]], N: [7, 14.007, [3]], O: [8, 15.999, [2]],
    F: [9, 18.998, [1]], Ne: [10, 20.18, [0]], Na: [11, 22.99, [1, -1]], Mg: [12, 24.305, [2, -1]], Al: [13, 26.982, [3]], Si: [14, 28.086, [4]], P: [15, 30.974, [3, 5]], S: [16, 32.067, [2, 4, 6]],
    Cl: [17, 35.453, [1]], Ar: [18, 39.948, [0]], K: [19, 39.098, [1, -1]], Ca: [20, 40.078, [2, -1]], Sc: [21, 44.956, null], Ti: [22, 47.867, null], V: [23, 50.944, null], Cr: [24, 51.996, null],
    Mn: [25, 54.938, null], Fe: [26, 55.845, null], Co: [27, 58.933, null], Ni: [28, 58.693, null], Cu: [29, 63.546, null], Zn: [30, 65.39, null], Ga: [31, 69.723, [3]], Ge: [32, 72.61, [4]],
    As: [33, 74.922, [3, 5]], Se: [34, 78.96, [2, 4, 6]], Br: [35, 79.904, [1]], Kr: [36, 83.8, [0]], Rb: [37, 85.468, [1, -1]], Sr: [38, 87.62, [2, -1]], Y: [39, 88.906, null], Zr: [40, 91.224, null],
    Nb: [41, 92.906, null], Mo: [42, 95.94, null], Tc: [43, 98, null], Ru: [44, 101.07, null], Rh: [45, 102.906, null], Pd: [46, 106.42, null], Ag: [47, 107.868, null], Cd: [48, 112.412, null],
    In: [49, 114.818, [3]], Sn: [50, 118.711, [2, 4]], Sb: [51, 121.76, [3, 5]], Te: [52, 127.6, [2, 4, 6]], I: [53, 126.904, [1, 3, 5]], Xe: [54, 131.29, [0, 2, 4, 6]], Cs: [55, 132.905, [1]],
    Ba: [56, 137.328, [2, -1]], La: [57, 138.906, null], Ce: [58, 140.116, null], Pr: [59, 140.908, null], Nd: [60, 144.24, null], Pm: [61, 145, null], Sm: [62, 150.36, null], Eu: [63, 151.964, null],
    Gd: [64, 157.25, null], Tb: [65, 158.925, null], Dy: [66, 162.5, null], Ho: [67, 164.93, null], Er: [68, 167.26, null], Tm: [69, 168.934, null], Yb: [70, 173.04, null], Lu: [71, 174.967, null],
    Hf: [72, 178.49, null], Ta: [73, 180.948, null], W: [74, 183.84, null], Re: [75, 186.207, null], Os: [76, 190.23, null], Ir: [77, 192.217, null], Pt: [78, 195.078, null], Au: [79, 196.967, null],
    Hg: [80, 200.59, null], Tl: [81, 204.383, null], Pb: [82, 207.2, [2, 4]], Bi: [83, 208.98, [3, 5]], Po: [84, 209, [2, 4, 6]], At: [85, 210, [1, 3, 5]], Rn: [86, 222, [0]] };
  // Left of carbon: a charge there takes hydrogens away instead of adding them
  var EARLY = { Li: 1, Be: 1, B: 1, Na: 1, Mg: 1, Al: 1, K: 1, Ca: 1, Ga: 1, Rb: 1, Sr: 1, In: 1, Cs: 1, Ba: 1, Tl: 1 };
  var HYDROGEN_ISOTOPES = { D: 2, T: 3 };
  // Masses of the isotopes files mark most (else the mass number is used)
  var ISOTOPE_MASS = { "H2": 2.0141, "H3": 3.016, "C13": 13.0034, "C14": 14.0032, "N15": 15.0001, "O18": 17.9992, "F18": 18.0009, "S35": 34.969, "I125": 124.9046, "I131": 130.9061 };

  // ── One molecule ────────────────────────────────────────────────

  // atoms: [{ el, charge, rad, iso, val }]; bonds: [[a, b, order]] (0-based);
  // allH: every hydrogen is an atom of the file (MOL2), none to add
  function figures(atoms, bonds, allH) {
    var valence = new Float64Array(atoms.length), hOn = new Int32Array(atoms.length);
    bonds.forEach(function(b) {
      var o = b[2] === 4 ? 1.5 : b[2] >= 1 && b[2] <= 3 ? b[2] : 0;
      valence[b[0]] += o; valence[b[1]] += o;
      if (atoms[b[0]].el === "H") hOn[b[1]]++;
      if (atoms[b[1]].el === "H") hOn[b[0]]++;
    });
    var count = {}, weight = 0, heavy = 0, charge = 0, no = 0, nhoh = 0, unknown = [];
    atoms.forEach(function(a, i) {
      var e = ELEMENTS[a.el];
      if (!e) { if (unknown.indexOf(a.el) === -1) unknown.push(a.el); return; }
      var implicitH = allH ? 0 : implicitHydrogens(a, Math.round(valence[i]));
      count[a.el] = (count[a.el] || 0) + 1;
      if (implicitH) count.H = (count.H || 0) + implicitH;
      weight += (a.iso ? ISOTOPE_MASS[a.el + a.iso] || a.iso : e[1]) + implicitH * ELEMENTS.H[1];
      if (a.el !== "H") heavy++;
      charge += a.charge;
      if (a.el === "N" || a.el === "O") { no++; nhoh += implicitH + hOn[i]; }
    });
    return { formula: hill(count, charge), counts: count, weight: weight, heavy: heavy, charge: charge, no: no, nhoh: nhoh, unknown: unknown };
  }
  function implicitHydrogens(a, explicit) {
    if (a.val) return a.val === 15 ? 0 : Math.max(0, a.val - explicit);
    var e = ELEMENTS[a.el];
    if (!e || !e[2]) return 0;
    var chg = a.charge;
    if (a.el === "C" && chg > 0) chg = -chg;
    if (EARLY[a.el]) chg = -chg;
    var used = explicit + (a.rad || 0);
    for (var k = 0; k < e[2].length; k++) {
      if (e[2][k] < 0) continue;
      var total = e[2][k] + chg;
      if (used <= total) return total - used;
    }
    return 0;
  }
  // Hill order: carbon, hydrogen, then the rest alphabetically (all
  // alphabetically without carbon), and the net charge after, as RDKit and
  // PubChem write it
  function hill(count, charge) {
    var keys = Object.keys(count).sort(), order = count.C ? ["C", "H"].concat(keys.filter(function(k) { return k !== "C" && k !== "H"; })) : keys;
    var s = order.filter(function(k) { return count[k]; }).map(function(k) { return k + (count[k] > 1 ? count[k] : ""); }).join("");
    return s + (charge ? (charge > 0 ? "+" : "-") + (Math.abs(charge) > 1 ? Math.abs(charge) : "") : "");
  }
  function elementOf(sym) {
    sym = String(sym || "").trim();
    if (HYDROGEN_ISOTOPES[sym]) return { el: "H", iso: HYDROGEN_ISOTOPES[sym] };
    var e = sym.charAt(0).toUpperCase() + sym.slice(1).toLowerCase();
    return { el: e, iso: 0 };
  }

  // ── SDF and MOL ─────────────────────────────────────────────────

  var V2000_CHARGE = { 1: 3, 2: 2, 3: 1, 5: -1, 6: -2, 7: -3 }, RADICAL = { 1: 2, 2: 1, 3: 2 };

  function readCtab(lines, at) {
    // at: the counts line. Returns { atoms, bonds, next (line after M  END), v3000 }
    var counts = lines[at] || "", atoms = [], bonds = [], i;
    if (/V3000/.test(counts)) {
      var joined = [];
      for (i = at + 1; i < lines.length && !/^M  END/.test(lines[i]); i++) {
        var l = lines[i];
        if (!/^M  V30 /.test(l)) continue;
        l = l.slice(7);
        while (/-\s*$/.test(l) && /^M  V30 /.test(lines[i + 1] || "")) l = l.replace(/-\s*$/, "") + lines[++i].slice(7);
        joined.push(l.trim());
      }
      var block = "";
      joined.forEach(function(l) {
        var b = /^(BEGIN|END) (\w+)/.exec(l);
        if (b) { block = b[1] === "BEGIN" ? b[2] : ""; return; }
        var w = l.match(/"[^"]*"|\S+/g) || [];
        if (block === "ATOM" && w.length >= 5) {
          var a = elementOf(w[1]), x = { el: a.el, iso: a.iso, charge: 0, rad: 0, val: 0, xyz: [+w[2], +w[3], +w[4]] };
          w.slice(6).forEach(function(kv) {
            var m = /^(\w+)=(.*)$/.exec(kv);
            if (!m) return;
            if (m[1] === "CHG") x.charge = +m[2];
            else if (m[1] === "RAD") x.rad = RADICAL[m[2]] || 0;
            else if (m[1] === "MASS") x.iso = +m[2];
            else if (m[1] === "VAL") x.val = +m[2] === -1 ? 15 : +m[2];
          });
          atoms.push(x);
        } else if (block === "BOND" && w.length >= 4) bonds.push([+w[2] - 1, +w[3] - 1, +w[1]]);
      });
      return { atoms: atoms, bonds: bonds, next: i + 1, v3000: true };
    }
    var na = parseInt(counts.substring(0, 3), 10), nb = parseInt(counts.substring(3, 6), 10);
    if (!(na >= 0) || !(nb >= 0)) return null;
    for (i = 0; i < na; i++) {
      var al = lines[at + 1 + i] || "", e = elementOf(al.substring(31, 34)), code = parseInt(al.substring(36, 39), 10), val = parseInt(al.substring(48, 51), 10);
      atoms.push({ el: e.el, iso: e.iso, charge: V2000_CHARGE[code] || 0, rad: code === 4 ? 1 : 0, val: val > 0 ? val : 0, xyz: [parseFloat(al.substring(0, 10)), parseFloat(al.substring(10, 20)), parseFloat(al.substring(20, 30))] });
    }
    for (i = 0; i < nb; i++) {
      var bl = lines[at + 1 + na + i] || "";
      bonds.push([parseInt(bl.substring(0, 3), 10) - 1, parseInt(bl.substring(3, 6), 10) - 1, parseInt(bl.substring(6, 9), 10)]);
    }
    // Properties: M  CHG, RAD and ISO replace the atom lines' own values
    var seenChg = false, seenRad = false;
    for (i = at + 1 + na + nb; i < lines.length; i++) {
      var p = lines[i];
      if (/^M  END/.test(p) || p === "$$$$") { i += /^M  END/.test(p) ? 1 : 0; break; }
      var m = /^M  (CHG|RAD|ISO)\s*(\d+)(.*)$/.exec(p);
      if (!m) continue;
      if (m[1] === "CHG" && !seenChg) { seenChg = true; atoms.forEach(function(a) { a.charge = 0; }); }
      if (m[1] === "RAD" && !seenRad) { seenRad = true; atoms.forEach(function(a) { a.rad = 0; }); }
      var nums = m[3].trim().split(/\s+/).map(Number);
      for (var k = 0; k + 1 < nums.length; k += 2) {
        var atom = atoms[nums[k] - 1];
        if (!atom) continue;
        if (m[1] === "CHG") atom.charge = nums[k + 1];
        else if (m[1] === "RAD") atom.rad = RADICAL[nums[k + 1]] || 0;
        else atom.iso = nums[k + 1];
      }
    }
    return { atoms: atoms, bonds: bonds, next: i, v3000: false };
  }

  function parseSdf(text) {
    var lines = text.split(/\r?\n/), molecules = [], fields = [], fieldSeen = {}, problems = [], i = 0, offset = 0, starts = [0];
    // Where each line starts in the text, to give 3Dmol one molecule at a
    // time: after its line break, of one character or two (\r\n)
    for (var k = 0; k < lines.length; k++) {
      offset += lines[k].length;
      offset += text.charCodeAt(offset) === 13 && text.charCodeAt(offset + 1) === 10 ? 2 : 1;
      starts.push(offset);
    }
    while (i < lines.length) {
      while (i < lines.length && !lines[i].trim() && !lines[i + 3]) i++;
      if (i >= lines.length) break;
      var first = i, ct = readCtab(lines, i + 3);
      if (!ct) { problems.push("A record at line " + (i + 1) + " has no counts line (atoms and bonds), so it was skipped."); while (i < lines.length && lines[i] !== "$$$$") i++; i++; continue; }
      var mol = { name: lines[i].trim(), atoms: ct.atoms, bonds: ct.bonds, data: {}, v3000: ct.v3000 };
      i = ct.next;
      // Data items: > <NAME>, then lines up to a blank one
      while (i < lines.length && lines[i] !== "$$$$") {
        var d = /^>.*<([^>]+)>/.exec(lines[i]);
        if (d) {
          var name = d[1], value = [];
          i++;
          while (i < lines.length && lines[i] !== "" && lines[i] !== "$$$$") value.push(lines[i++]);
          mol.data[name] = value.join(" ");
          if (!fieldSeen[name]) { fieldSeen[name] = 1; fields.push(name); }
        } else i++;
      }
      mol.span = [starts[first], starts[Math.min(i + 1, lines.length)]];
      i++;
      molecules.push(mol);
    }
    return finish(molecules, fields, problems, "sdf");
  }

  // ── MOL2 ────────────────────────────────────────────────────────

  function parseMol2(text) {
    var molecules = [], problems = [], re = /@<TRIPOS>MOLECULE/g, at = [], m;
    while ((m = re.exec(text))) at.push(m.index);
    at.forEach(function(start, k) {
      var end = k + 1 < at.length ? at[k + 1] : text.length, part = text.slice(start, end), sections = {};
      var parts = part.split(/^@<TRIPOS>/m);
      parts.forEach(function(p) { var nl = p.indexOf("\n"); if (nl > 0) sections[p.slice(0, nl).trim().toUpperCase()] = p.slice(nl + 1).split(/\r?\n/); });
      var head = sections.MOLECULE || [], atoms = [], bonds = [], partial = 0, anyCharge = false;
      (sections.ATOM || []).forEach(function(l) {
        var w = l.trim().split(/\s+/);
        if (w.length < 6) return;
        var type = w[5], sym = type.split(".")[0];
        if (/^(LP|Du|Any|Hal|Het|Hev)$/i.test(sym)) return;
        var e = elementOf(sym);
        if (w.length >= 9 && isFinite(+w[8])) { partial += +w[8]; anyCharge = true; }
        atoms.push({ el: e.el, iso: e.iso, charge: 0, rad: 0, val: 0, xyz: [+w[2], +w[3], +w[4]], id: w[0], name: w[1], type: type, subst: w[7] || "" });
      });
      var index = {};
      atoms.forEach(function(a, i) { index[a.id] = i; });
      (sections.BOND || []).forEach(function(l) {
        var w = l.trim().split(/\s+/);
        if (w.length < 4 || index[w[1]] === undefined || index[w[2]] === undefined) return;
        bonds.push([index[w[1]], index[w[2]], w[3] === "ar" || w[3] === "am" ? (w[3] === "ar" ? 4 : 1) : parseInt(w[3], 10) || 1]);
      });
      molecules.push({ name: (head[0] || "").trim(), atoms: atoms, bonds: bonds, data: {}, molType: (head[2] || "").trim(), chargeType: (head[3] || "").trim(),
        partial: anyCharge ? partial : null, span: [start, end], mol2: true });
    });
    if (!molecules.length) problems.push("No @<TRIPOS>MOLECULE record.");
    return finish(molecules, [], problems, "mol2");
  }

  // ── The table ───────────────────────────────────────────────────

  function finish(molecules, fields, problems, format) {
    var round = function(v, d) { return Number(v.toFixed(d)); };
    var shown = fields.slice(0, 40), rows = [], weights = [], heavySum = 0, threeD = 0, charged = 0, unknown = {};
    var mol2 = format === "mol2";
    molecules.forEach(function(mol, k) {
      // Hydrogens are in a MOL2 file as atoms (its types say how many)
      var f = figures(mol.atoms, mol.bonds, mol2);
      f.unknown.forEach(function(u) { unknown[u] = 1; });
      var flat = mol.atoms.every(function(a) { return !a.xyz[2]; });
      if (!flat) threeD++;
      var netCharge = mol2 ? (mol.partial === null ? "" : Math.round(mol.partial)) : f.charge;
      if (netCharge) charged++;
      weights.push(f.weight);
      heavySum += f.heavy;
      var row = [k + 1, mol.name, mol2 ? f.formula.replace(/[+-]\d*$/, "") : f.formula, round(f.weight, 3), f.heavy, mol.atoms.length, mol.bonds.length, netCharge, f.no, f.nhoh, flat ? "2D" : "3D"];
      if (mol2) row.push(mol.molType, mol.partial === null ? "" : round(mol.partial, 3));
      shown.forEach(function(name) { row.push(mol.data[name] === undefined ? "" : mol.data[name]); });
      rows.push(row);
    });
    var columns = ["molecule", "name", "formula", "weight", "heavy_atoms", "atoms", "bonds", mol2 ? "charge_from_partials" : "charge", "n_plus_o", "nh_plus_oh", "coordinates"];
    var types = ["num", "str", "str", "num", "num", "num", "num", "num", "num", "num", "str"];
    if (mol2) { columns.push("molecule_type", "partial_charge_sum"); types.push("str", "num"); }
    shown.forEach(function(name) {
      columns.push(name);
      var nums = molecules.filter(function(m) { return m.data[name] !== undefined && m.data[name] !== ""; });
      types.push(nums.length && nums.every(function(m) { return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(m.data[name].trim()); }) ? "num" : "str");
    });
    rows.forEach(function(r) { for (var c = 11 + (mol2 ? 2 : 0); c < r.length; c++) if (types[c] === "num" && r[c] !== "") r[c] = Number(r[c]); });
    var stats = {};
    stats["Molecules"] = molecules.length;
    if (molecules.length) {
      var sorted = weights.slice().sort(function(a, b) { return a - b; });
      stats["Mean molecular weight"] = round(weights.reduce(function(a, b) { return a + b; }, 0) / weights.length, 2);
      stats["Median molecular weight"] = round(sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2, 2);
      stats["Mean heavy atoms"] = round(heavySum / molecules.length, 1);
      stats["With 3D coordinates"] = threeD;
      stats["With a net charge"] = charged;
    }
    if (fields.length) stats["Data fields"] = fields.length;
    if (fields.length > shown.length) problems.push("The file has " + fields.length + " data fields; the table shows the first " + shown.length + ".");
    var odd = Object.keys(unknown);
    if (odd.length) problems.push("Atoms of unknown elements (" + odd.join(", ") + ") are left out of the formulas and weights.");
    var info = { kind: "molecules", format: format, molecules: molecules.map(function(m) { return { name: m.name, span: m.span, atoms: m.atoms.length }; }), atoms: molecules.reduce(function(a, m) { return a + m.atoms.length; }, 0),
      models: [1], counts: { protein: 0, DNA: 0, RNA: 0, ligand: molecules.length, ion: 0, water: 0 }, chains: [] };
    return { columns: columns, colTypes: types, rows: rows, label: format === "mol2" ? "MOL2" : "SDF", stats: stats, structure: info, warnings: problems };
  }

  function kindOf(name, text) {
    var head = text.slice(0, 4000);
    if (/^@<TRIPOS>MOLECULE/m.test(head)) return "mol2";
    var l = head.split(/\r?\n/);
    if (l.length > 3 && /^[ \d]{6}.*V[23]000\s*$/.test(l[3])) return "sdf";
    if (/\.(sdf|sd|mol)$/i.test(name) && /^M  END/m.test(text.slice(0, 200000))) return "sdf";
    return null;
  }
  function parse(name, text) { return kindOf(name, text) === "mol2" ? parseMol2(text) : parseSdf(text); }

  var api = { kindOf: kindOf, parse: parse, parseSdf: parseSdf, parseMol2: parseMol2, figures: figures, hill: hill, ELEMENTS: ELEMENTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekMolecules = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
