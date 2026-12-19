// 3D structures: PDB and mmCIF files as a table with a row per residue, and
// the 3D view of the web app; small molecules (SDF, MOL, MOL2) are read by
// molecules.js and drawn here too. The reading has no page in it, so
// tests/unit/structure.test.js runs it in Node. The drawing is 3Dmol.js's
// (BSD-3-Clause), which only the web app carries (3dmol.js beside this file)
// and fetches when the 3D view is first opened.
(function(root) {
  "use strict";

  var AMINO = "ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL SEC PYL MSE ASX GLX UNK".split(" ");
  var NUCLEIC = "A C G U I T DA DC DG DT DU DI N DN".split(" ");
  var WATER = "HOH WAT DOD H2O TIP".split(" ");
  var set = function(list) { var s = new Set(); list.forEach(function(x) { s.add(x); }); return s; };
  AMINO = set(AMINO); NUCLEIC = set(NUCLEIC); WATER = set(WATER);

  // ── Residues ────────────────────────────────────────────────────

  function Residues() { this.list = []; this.byKey = new Map(); this.atoms = 0; this.models = new Set(); this.last = null; }
  Residues.prototype.atom = function(model, chain, num, ins, name, het, atom, alt, x, y, z, occ, b) {
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) return false;
    var r = this.last;
    if (!r || r.model !== model || r.chain !== chain || r.num !== num || r.ins !== ins || r.name !== name) {
      var key = model + "|" + chain + "|" + num + "|" + ins + "|" + name;
      r = this.byKey.get(key);
      if (!r) {
        r = { model: model, chain: chain, num: num, ins: ins, name: name, het: het, atoms: 0, b: 0, bs: 0, occ: Infinity, sx: 0, sy: 0, sz: 0, at: null, names: 0, ss: "",
          an: [], ax: [], ao: [] };
        this.byKey.set(key, r);
        this.list.push(r);
      }
      this.last = r;
    }
    this.atoms++;
    this.models.add(model);
    r.atoms++;
    if (isFinite(b)) { r.b += b; r.bs++; }
    if (isFinite(occ) && occ < r.occ) r.occ = occ;
    r.sx += x; r.sy += y; r.sz += z;
    // Each atom once: of its alternate places, the one most occupied (the
    // first of equals), as Biopython chooses
    var k = r.an.indexOf(atom), o = isFinite(occ) ? occ : 1;
    if (k === -1) { r.an.push(atom); r.ax.push(x, y, z); r.ao.push(o); }
    else if (o > r.ao[k]) { r.ax[3 * k] = x; r.ax[3 * k + 1] = y; r.ax[3 * k + 2] = z; r.ao[k] = o; }
    // The residue's place: its alpha carbon, or C1' of a nucleotide
    if (atom === "CA") { r.names |= 1; if (!r.at) r.at = [x, y, z]; }
    else if (atom === "C1'" || atom === "C1*") { r.names |= 8; if (!r.at) r.at = [x, y, z]; }
    else if (atom === "N") r.names |= 2;
    else if (atom === "C") r.names |= 4;
    return true;
  };
  function typeOf(r) {
    if (WATER.has(r.name)) return "water";
    if (AMINO.has(r.name) || (r.names & 7) === 7) return "protein";
    if (NUCLEIC.has(r.name) || (r.names & 8 && !r.het)) return r.name.charAt(0) === "D" ? "DNA" : "RNA";
    return r.atoms === 1 ? "ion" : "ligand";
  }

  // ── PDB ─────────────────────────────────────────────────────────

  function parsePdb(text) {
    var res = new Residues(), info = { format: "pdb", id: "", title: "", method: "", resolution: null, predicted: "", skipped: 0 };
    var ranges = [], model = 1, seenModel = false, title = [], lines = text.split("\n"), num = function(l, a, b) { return parseFloat(l.substring(a, b)); };
    var badLines = 0;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i], rec = l.substring(0, 6);
      if (rec === "ATOM  " || rec === "HETATM") {
        // Fixed columns: coordinates in 31-38, 39-46 and 47-54 (and
        // occupancy and B-factor, when given, in 55-60 and 61-66) are each a
        // whole number. A value across two fields means the columns moved.
        if (!pdbFieldsInPlace(l)) badLines++;
        var ok = l.length >= 54 && res.atom(model, l.charAt(21).trim(), parseInt(l.substring(22, 26), 10), l.charAt(26).trim(), l.substring(17, 20).trim(), rec === "HETATM",
          l.substring(12, 16).trim(), l.charAt(16).trim(), num(l, 30, 38), num(l, 38, 46), num(l, 46, 54), num(l, 54, 60), num(l, 60, 66));
        if (!ok) info.skipped++;
      } else if (rec === "MODEL ") {
        // MODEL 0 is a model like any other; a number left out counts on
        var given = parseInt(l.substring(6), 10);
        model = isNaN(given) ? (seenModel ? model + 1 : 1) : given;
        seenModel = true;
      }
      else if (rec === "HEADER") info.id = l.substring(62, 66).trim();
      else if (rec === "TITLE ") title.push(l.substring(10, 80).trim());
      else if (rec === "EXPDTA") info.method = (info.method + " " + l.substring(10, 79).trim()).trim();
      else if (rec === "REMARK") {
        var m = /^REMARK   2 RESOLUTION\.\s+([\d.]+)/.exec(l);
        if (m) info.resolution = Number(m[1]);
        if (/ALPHAFOLD|pLDDT/i.test(l)) info.predicted = "pLDDT";
      } else if (rec === "HELIX ") ranges.push(["helix", l.charAt(19).trim(), parseInt(l.substring(21, 25), 10), parseInt(l.substring(33, 37), 10)]);
      else if (rec === "SHEET ") ranges.push(["strand", l.charAt(21).trim(), parseInt(l.substring(22, 26), 10), parseInt(l.substring(33, 37), 10)]);
    }
    info.title = title.join(" ").replace(/\s+/g, " ");
    if (/ALPHAFOLD/i.test(info.title)) info.predicted = "pLDDT";
    if (badLines) {
      (info.problems = info.problems || []).push(badLines.toLocaleString("en-US") + " ATOM/HETATM lines have values outside their columns (coordinates are read from columns 31-54): the file is not laid out as PDB says, so the positions read are wrong. Fix the file to see its atoms as they are.");
      info.misaligned = true;
    }
    return finish(res, info, ranges);
  }

  var PDB_NUMBER = /^ *[+-]?(\d+\.?\d*|\.\d+) *$/;
  function pdbFieldsInPlace(l) {
    if (l.length < 54) return false;
    for (var k = 0; k < 3; k++) if (!PDB_NUMBER.test(l.substring(30 + 8 * k, 38 + 8 * k))) return false;
    var occ = l.substring(54, 60), b = l.substring(60, 66);
    return (!occ.trim() || PDB_NUMBER.test(occ)) && (!b.trim() || PDB_NUMBER.test(b));
  }

  // ── mmCIF ───────────────────────────────────────────────────────

  // The file's words one at a time. `quoted` tells a quoted "loop_" or "?"
  // from the real thing.
  function cifWords(text) {
    // w.start and w.end: where in the text the word last read lies
    var at = 0, n = text.length, w = { quoted: false, next: next, start: 0, end: 0 };
    function next() {
      var word = read();
      w.end = at;
      return word;
    }
    function read() {
      w.quoted = false;
      for (;;) {
        var c = text.charCodeAt(at);
        if (at >= n) { w.start = n; return null; }
        if (c === 35) { at = text.indexOf("\n", at); if (at === -1) at = n; continue; } // # comment
        if (c > 32) break;
        at++;
      }
      var start = w.start = at;
      if (c === 59 && (at === 0 || text.charCodeAt(at - 1) === 10)) { // ; text over several lines
        var end = text.indexOf("\n;", at);
        if (end === -1) end = n;
        at = Math.min(n, end + 2);
        w.quoted = true;
        return text.substring(start + 1, end);
      }
      if (c === 39 || c === 34) { // a quote ends where a space follows it
        for (var i = at + 1; i < n; i++) {
          var d = text.charCodeAt(i);
          if (d === 10) break;
          if (d === c && (i + 1 >= n || text.charCodeAt(i + 1) <= 32)) { at = i + 1; w.quoted = true; return text.substring(start + 1, i); }
        }
      }
      while (at < n && text.charCodeAt(at) > 32) at++;
      return text.substring(start, at);
    }
    return w;
  }

  // An mmCIF file with only one model's atoms, for 3Dmol: its mmCIF reader
  // takes every model of an NMR entry as one, drawn over each other (its
  // PDB reader keeps them apart). The rows of the atom list whose
  // pdbx_PDB_model_num is another model are left out; the rest of the file
  // is as it was.
  function cifModel(text, model) {
    var w = cifWords(text), word = w.next(), out = [], from = 0, blocks = 0;
    var tag = function(x) { return x !== null && !w.quoted && x.charAt(0) === "_"; };
    var reserved = function(x) { return !w.quoted && /^(loop_|stop_|global_)$|^(data_|save_)/i.test(x); };
    while (word !== null) {
      if (!w.quoted && /^data_/i.test(word) && blocks++) break;
      if (w.quoted || !/^loop_$/i.test(word)) { word = w.next(); continue; }
      var cols = [];
      word = w.next();
      while (tag(word)) { cols.push(word.toLowerCase()); word = w.next(); }
      var mc = cols.indexOf("_atom_site.pdbx_pdb_model_num");
      if (mc === -1 || cols[0].indexOf("_atom_site.") !== 0 || word === null) continue;
      out.push(text.substring(from, w.start));
      var i = 0, keep = false, rowStart = w.start, rows = [];
      while (word !== null && !tag(word) && !reserved(word)) {
        if (i === mc) keep = Number(word) === model;
        if (++i === cols.length) {
          if (keep) rows.push(text.substring(rowStart, w.end));
          i = 0;
          word = w.next();
          rowStart = w.start;
        } else word = w.next();
      }
      out.push(rows.join("\n") + "\n");
      from = w.start;
    }
    out.push(text.substring(from));
    return out.join("");
  }

  function parseCif(text) {
    var res = new Residues(), info = { format: "cif", id: "", title: "", method: "", resolution: null, predicted: "", skipped: 0 };
    var one = {}, ranges = [], w = cifWords(text), word = w.next(), blocks = 0;
    var tag = function(x) { return x !== null && !w.quoted && x.charAt(0) === "_"; };
    // CIF's reserved words: loop_, stop_ and global_ alone; data_ and save_
    // start a name (loop_1 or data_set are values)
    var reserved = function(x) { return !w.quoted && /^(loop_|stop_|global_)$|^(data_|save_)/i.test(x); };
    var WANTED = /^_(struct_conf|struct_sheet_range|exptl|ma_qa_metric|struct|refine|em_3d_reconstruction|entry)\./i;
    while (word !== null) {
      if (!w.quoted && /^data_/i.test(word)) {
        if (blocks++) break; // one structure: the first block
        info.id = word.slice(5);
        word = w.next();
      } else if (!w.quoted && /^loop_$/i.test(word)) {
        var cols = [];
        word = w.next();
        while (tag(word)) { cols.push(word.toLowerCase()); word = w.next(); }
        var first = cols[0] || "", row = new Array(cols.length), i = 0, values = 0;
        var atoms = first.indexOf("_atom_site.") === 0;
        var use = atoms ? atomReader(cols, res, info) : WANTED.test(first) ? keep(cols) : null;
        while (word !== null && cols.length && !tag(word) && !reserved(word)) {
          row[i++] = !w.quoted && (word === "." || word === "?") ? "" : word;
          values++;
          if (i === cols.length) { if (use) use(row); i = 0; }
          word = w.next();
        }
        // Values that do not fill whole rows: a row is missing one (an empty
        // value is written . or ?), so every row after it is read shifted.
        if (i && (atoms || use)) {
          var table = first.replace(/\..*$/, "");
          (info.problems = info.problems || []).push("The " + (atoms ? "atom list" : "table") + " " + table + " has " + values.toLocaleString("en-US") +
            " values for its " + cols.length + " columns, which do not fill whole rows: some rows are missing a value (an empty one is written . or ?), so the columns after it are shifted." +
            (atoms ? " Fix the file to see its atoms as they are." : ""));
          if (atoms) info.misaligned = true;
        } else if (atoms && info.badAtomRows) {
          // Rows short by whole rows in all fill them exactly, but their
          // values are out of place: an atom row whose group is not ATOM or
          // HETATM, or whose coordinates are not numbers, says so.
          (info.problems = info.problems || []).push("The atom list has " + info.badAtomRows.toLocaleString("en-US") +
            " rows whose values are out of place (a group other than ATOM or HETATM, or coordinates that are not numbers): some rows are missing a value (an empty one is written . or ?). Fix the file to see its atoms as they are.");
          info.misaligned = true;
        }
      } else if (tag(word)) {
        var name = word.toLowerCase(), v = w.next();
        if (v !== null && !tag(v) && !reserved(v)) { one[name] = !w.quoted && (v === "." || v === "?") ? "" : v.trim(); word = w.next(); } else word = v;
      } else word = w.next();
    }
    function keep(cols) {
      return function(row) {
        var get = function(k) { var c = cols.indexOf(k); return c === -1 ? "" : row[c]; };
        if (cols[0].indexOf("_struct_conf.") === 0) addRange("helix", "_struct_conf.", get);
        else if (cols[0].indexOf("_struct_sheet_range.") === 0) addRange("strand", "_struct_sheet_range.", get);
        else cols.forEach(function(c, k) { one[c] = one[c] ? one[c] + "; " + row[k] : row[k]; });
      };
    }
    function addRange(kind, p, get) {
      if (kind === "helix" && get(p + "conf_type_id") && !/^HELX/i.test(get(p + "conf_type_id"))) return; // turns and bends
      ranges.push([kind, get(p + "beg_auth_asym_id") || get(p + "beg_label_asym_id"),
        parseInt(get(p + "beg_auth_seq_id") || get(p + "beg_label_seq_id"), 10), parseInt(get(p + "end_auth_seq_id") || get(p + "end_label_seq_id"), 10)]);
    }
    if (one["_struct_conf.id"] || one["_struct_conf.conf_type_id"]) addRange("helix", "_struct_conf.", function(k) { return one[k] || ""; });
    if (one["_struct_sheet_range.id"]) addRange("strand", "_struct_sheet_range.", function(k) { return one[k] || ""; });
    info.id = one["_entry.id"] || info.id;
    info.title = (one["_struct.title"] || "").replace(/\s+/g, " ");
    info.method = one["_exptl.method"] || "";
    var r = parseFloat(one["_refine.ls_d_res_high"] || one["_em_3d_reconstruction.resolution"]);
    info.resolution = isFinite(r) ? r : null;
    if (/pLDDT/i.test(one["_ma_qa_metric.name"] || "") || /alphafold/i.test(info.title)) info.predicted = "pLDDT";
    return finish(res, info, ranges);
  }

  function atomReader(cols, res, info) {
    var c = function() { for (var i = 0; i < arguments.length; i++) { var k = cols.indexOf("_atom_site." + arguments[i]); if (k !== -1) return k; } return -1; };
    var chain = c("auth_asym_id", "label_asym_id"), num = c("auth_seq_id", "label_seq_id"), ins = c("pdbx_pdb_ins_code"), name = c("auth_comp_id", "label_comp_id");
    var atom = c("label_atom_id", "auth_atom_id"), group = c("group_pdb"), alt = c("label_alt_id"), model = c("pdbx_pdb_model_num");
    var x = c("cartn_x"), y = c("cartn_y"), z = c("cartn_z"), occ = c("occupancy"), b = c("b_iso_or_equiv");
    var get = function(row, k) { return k === -1 ? "" : row[k]; };
    var number = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
    return function(row) {
      var g = get(row, group);
      if ((group !== -1 && g !== "ATOM" && g !== "HETATM") || [x, y, z].some(function(k) { return k !== -1 && !number.test(row[k]); })) {
        info.badAtomRows = (info.badAtomRows || 0) + 1;
      }
      var m = parseInt(get(row, model), 10);
      var ok = res.atom(isNaN(m) ? 1 : m, get(row, chain), parseInt(get(row, num), 10), get(row, ins), get(row, name), get(row, group) === "HETATM",
        get(row, atom), get(row, alt), parseFloat(get(row, x)), parseFloat(get(row, y)), parseFloat(get(row, z)), parseFloat(get(row, occ)), parseFloat(get(row, b)));
      if (!ok) info.skipped++;
    };
  }

  // ── The table ───────────────────────────────────────────────────

  function finish(res, info, ranges) {
    var list = res.list, manyModels = res.models.size > 1, anyIns = list.some(function(r) { return r.ins; });
    var byChain = new Map();
    ranges.forEach(function(g) { var a = byChain.get(g[1]); if (a) a.push(g); else byChain.set(g[1], [g]); });
    var round = function(v, d) { return isFinite(v) ? Number(v.toFixed(d)) : ""; };
    var counts = { protein: 0, DNA: 0, RNA: 0, ligand: 0, ion: 0, water: 0 }, chains = [], chainSet = new Map(), bMin = Infinity, bMax = -Infinity, bSum = 0, bAtoms = 0;
    var firstModel = list.length ? list[0].model : 1, modelAtoms = 0;
    var rows = list.map(function(r) {
      r.type = typeOf(r);
      if (r.type === "protein") (byChain.get(r.chain) || []).some(function(g) { if (r.num >= g[2] && r.num <= g[3]) { r.ss = g[0]; return true; } return false; });
      var b = r.bs ? r.b / r.bs : NaN;
      if (r.model === firstModel) {
        counts[r.type]++;
        modelAtoms += r.atoms;
        if (isFinite(b)) { bMin = Math.min(bMin, b); bMax = Math.max(bMax, b); bSum += r.b; bAtoms += r.bs; }
        var c = chainSet.get(r.chain);
        if (!c) { c = { id: r.chain, polymer: 0 }; chainSet.set(r.chain, c); chains.push(c); }
        if (r.type === "protein" || r.type === "DNA" || r.type === "RNA") c.polymer++;
      }
      var at = r.at || [r.sx / r.atoms, r.sy / r.atoms, r.sz / r.atoms];
      var row = [r.chain, isFinite(r.num) ? r.num : "", r.name, r.type, r.ss, r.atoms, round(b, 2), r.occ === Infinity ? "" : r.occ, round(at[0], 3), round(at[1], 3), round(at[2], 3)];
      if (anyIns) row.splice(2, 0, r.ins);
      if (manyModels) row.unshift(r.model);
      return row;
    });
    var columns = ["chain", "number", "residue", "type", "structure", "atoms", info.predicted || "B-factor", "occupancy", "x", "y", "z"];
    var types = ["str", "num", "str", "str", "str", "num", "num", "num", "num", "num", "num"];
    if (anyIns) { columns.splice(2, 0, "insertion"); types.splice(2, 0, "str"); }
    if (manyModels) { columns.unshift("model"); types.unshift("num"); }
    var stats = {};
    if (info.id) stats["Entry"] = info.id;
    if (manyModels) stats["Models"] = res.models.size;
    // Of one model, as the other counts here, RCSB and Biopython give it;
    // an NMR entry's records of every model besides
    stats["Atoms"] = manyModels ? modelAtoms : res.atoms;
    if (manyModels) stats["Atom records (all models)"] = res.atoms;
    stats["Chains"] = chains.length;
    if (counts.protein) stats["Amino acids"] = counts.protein;
    if (counts.DNA || counts.RNA) stats["Nucleotides"] = counts.DNA + counts.RNA;
    if (counts.ligand + counts.ion) stats["Ligands and ions"] = counts.ligand + counts.ion;
    if (counts.water) stats["Waters"] = counts.water;
    if (info.method) stats["Method"] = (info.method.charAt(0) + info.method.slice(1).toLowerCase()).replace(/\bnmr\b/, "NMR");
    if (info.resolution) stats["Resolution"] = info.resolution + " Å";
    if (bAtoms) stats["Mean " + (info.predicted || "B-factor")] = Number((bSum / bAtoms).toFixed(2));
    info.models = Array.from(res.models);
    info.atoms = res.atoms;
    info.chains = chains;
    info.counts = counts;
    info.bRange = bAtoms ? [bMin, bMax] : null;
    info.anyIns = anyIns;
    info.residues = list;
    return { columns: columns, colTypes: types, rows: rows, label: info.format === "pdb" ? "PDB" : "mmCIF", stats: stats, structure: info, warnings: (info.problems || []).slice() };
  }

  function parse(name, text) {
    var M = root.BioPeekMolecules || (typeof require === "function" ? require("./molecules.js") : null);
    if (M && M.kindOf(name, text)) return M.parse(name, text);
    var cif = /^\s*(#[^\n]*\n\s*)*data_/i.test(text.slice(0, 5000));
    return cif ? parseCif(text) : parsePdb(text);
  }

  // ── Colours ─────────────────────────────────────────────────────

  // Okabe-Ito, which stay apart for colour-blind readers; then lighter ones
  var CHAINS = ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#8c8c8c", "#88a0e0", "#b58a5a"];
  // AlphaFold's own bands
  var PLDDT = [[90, "#0053d6", "Very high (over 90)"], [70, "#65cbf3", "Confident (70 to 90)"], [50, "#ffdb13", "Low (50 to 70)"], [-Infinity, "#ff7d45", "Very low (under 50)"]];
  var KINDS = [["Hydrophobic", "#e69f00", "ALA VAL LEU ILE MET MSE PHE TRP PRO"], ["Polar", "#009e73", "SER THR ASN GLN TYR CYS GLY SEC"],
    ["Positive", "#0072b2", "LYS ARG HIS PYL"], ["Negative", "#d55e00", "ASP GLU"],
    ["Base A", "#56b4e9", "A DA"], ["Base C", "#f0e442", "C DC"], ["Base G", "#cc79a7", "G DG"], ["Base T or U", "#009e73", "T DT U DU"]];
  var KIND_OF = {};
  KINDS.forEach(function(k) { k[2].split(" ").forEach(function(n) { KIND_OF[n] = k; }); });
  // Blue, grey, orange: apart for colour-blind readers, and each clear of
  // both the dark and the light background
  var RAMP = [[47, 111, 187], [96, 141, 186], [140, 140, 140], [196, 130, 50], [217, 95, 2]];
  function ramp(t) {
    t = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
    var i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i;
    return "#" + [0, 1, 2].map(function(k) { return Math.round(RAMP[i][k] + (RAMP[i + 1][k] - RAMP[i][k]) * f).toString(16).padStart(2, "0"); }).join("");
  }
  function plddtColour(b) { return PLDDT.filter(function(p) { return b > p[0] || p[0] === -Infinity; })[0][1]; }

  // A function from an atom ({ chain, resn, b }) to its colour, and a legend.
  function colouring(info, by) {
    if (by === "residue") {
      var used = KINDS.filter(function(k, i) { return i < 4 ? info.counts.protein : info.counts.DNA + info.counts.RNA; });
      return { of: function(a) { return (KIND_OF[a.resn] || [0, "#8c8c8c"])[1]; }, legend: used.map(function(k) { return [k[1], k[0]]; }).concat([["#8c8c8c", "Other"]]) };
    }
    if (by === "plddt") return { of: function(a) { return plddtColour(a.b); }, legend: PLDDT.map(function(p) { return [p[1], p[2]]; }) };
    if (by === "bfactor") {
      var lo = info.bRange ? info.bRange[0] : 0, hi = info.bRange ? info.bRange[1] : 1, span = hi - lo || 1;
      return { of: function(a) { return ramp((a.b - lo) / span); }, legend: [0, 0.25, 0.5, 0.75, 1].map(function(t) { return [ramp(t), (lo + span * t).toFixed(1)]; }) };
    }
    var chains = {};
    info.chains.forEach(function(c, i) { chains[c.id] = CHAINS[i % CHAINS.length]; });
    return { of: function(a) { return chains[String(a.chain).trim()] || "#8c8c8c"; },
      legend: info.chains.slice(0, 20).map(function(c) { return [chains[c.id], "Chain " + (c.id || "(no name)")]; }).concat(info.chains.length > 20 ? [["", "and " + (info.chains.length - 20) + " more"]] : []) };
  }

  // One letter for a residue of the sequence strip
  var ONE = { ALA: "A", ARG: "R", ASN: "N", ASP: "D", CYS: "C", GLN: "Q", GLU: "E", GLY: "G", HIS: "H", ILE: "I", LEU: "L", LYS: "K", MET: "M", PHE: "F", PRO: "P", SER: "S", THR: "T", TRP: "W", TYR: "Y", VAL: "V",
    SEC: "U", PYL: "O", MSE: "M", ASX: "B", GLX: "Z", UNK: "X", A: "A", C: "C", G: "G", U: "U", T: "T", I: "I", DA: "A", DC: "C", DG: "G", DT: "T", DU: "U", DI: "I", N: "N", DN: "N" };
  function letterOf(r) { return ONE[r.name] || (r.type === "protein" ? "X" : r.type === "DNA" || r.type === "RNA" ? "N" : ""); }

  // ── Geometry: backbone angles, contacts, pockets ────────────────

  function atomOf(r, name) { var k = r.an.indexOf(name); return k === -1 ? null : [r.ax[3 * k], r.ax[3 * k + 1], r.ax[3 * k + 2]]; }
  function dist(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
  function dihedral(p0, p1, p2, p3) {
    var b0 = [p0[0] - p1[0], p0[1] - p1[1], p0[2] - p1[2]], b1 = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]], b2 = [p3[0] - p2[0], p3[1] - p2[1], p3[2] - p2[2]];
    var n1 = Math.hypot(b1[0], b1[1], b1[2]);
    b1 = [b1[0] / n1, b1[1] / n1, b1[2] / n1];
    var dot = function(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
    var v = [b0[0] - dot(b0, b1) * b1[0], b0[1] - dot(b0, b1) * b1[1], b0[2] - dot(b0, b1) * b1[2]];
    var w = [b2[0] - dot(b2, b1) * b1[0], b2[1] - dot(b2, b1) * b1[1], b2[2] - dot(b2, b1) * b1[2]];
    var x = dot(v, w), cr = [b1[1] * v[2] - b1[2] * v[1], b1[2] * v[0] - b1[0] * v[2], b1[0] * v[1] - b1[1] * v[0]];
    return Math.atan2(dot(cr, w), x) * 180 / Math.PI;
  }
  // phi and psi of each amino acid of a model, as Biopython's polypeptide
  // builder gives them: residues follow on when the C of one is within
  // 1.8 Å of the N of the next. [{ i (residue), phi, psi }] (null at ends)
  function phiPsi(info, model) {
    var list = info.residues, out = [], prev = null;
    model = model === undefined ? info.models[0] : model;
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (r.model !== model || r.type !== "protein") { prev = null; continue; }
      var n = atomOf(r, "N"), ca = atomOf(r, "CA"), c = atomOf(r, "C");
      if (!n || !ca || !c) { prev = null; continue; }
      var linked = prev && prev.r.chain === r.chain && dist(prev.c, n) <= 1.8;
      var cur = { i: i, phi: linked ? dihedral(prev.c, n, ca, c) : null, psi: null, n: n, ca: ca, c: c, r: r };
      if (linked) prev.psi = dihedral(prev.n, prev.ca, prev.c, n);
      out.push(cur);
      prev = cur;
    }
    // A residue joined to neither neighbour has no angles, and is no peptide
    return out.filter(function(x) { return x.phi !== null || x.psi !== null; }).map(function(x) { return { i: x.i, phi: x.phi, psi: x.psi }; });
  }
  // Pairs of polymer residues of a model whose alpha carbons (C1' for
  // nucleotides) are within `cutoff` Å: { order (residue indices), pairs }
  function contacts(info, cutoff, model) {
    model = model === undefined ? info.models[0] : model;
    var order = [], pts = [];
    info.residues.forEach(function(r, i) {
      if (r.model !== model || (r.type !== "protein" && r.type !== "DNA" && r.type !== "RNA")) return;
      var p = atomOf(r, "CA") || atomOf(r, "C1'") || atomOf(r, "C1*");
      if (p) { order.push(i); pts.push(p); }
    });
    var grid = new Map(), key = function(a, b, c) { return a + "," + b + "," + c; }, cell = function(v) { return Math.floor(v / cutoff); };
    pts.forEach(function(p, k) { var g = key(cell(p[0]), cell(p[1]), cell(p[2])); var a = grid.get(g); if (a) a.push(k); else grid.set(g, [k]); });
    var pairs = [];
    pts.forEach(function(p, k) {
      var cx = cell(p[0]), cy = cell(p[1]), cz = cell(p[2]);
      for (var dx = -1; dx <= 1; dx++) for (var dy = -1; dy <= 1; dy++) for (var dz = -1; dz <= 1; dz++) {
        var a = grid.get(key(cx + dx, cy + dy, cz + dz));
        if (a) for (var m = 0; m < a.length; m++) if (a[m] > k && dist(p, pts[a[m]]) < cutoff) pairs.push(k, a[m]);
      }
    });
    return { order: order, pairs: pairs };
  }
  // Residues of the same model with an atom within `cutoff` Å of an atom of
  // residue `at` (waters left out): their indices, in file order
  function pocket(info, at, cutoff) {
    var lig = info.residues[at], near = [];
    info.residues.forEach(function(r, i) {
      if (i === at || r.model !== lig.model || r.type === "water") return;
      for (var a = 0; a < r.an.length; a++) {
        var p = [r.ax[3 * a], r.ax[3 * a + 1], r.ax[3 * a + 2]];
        for (var b = 0; b < lig.an.length; b++) {
          if (dist(p, [lig.ax[3 * b], lig.ax[3 * b + 1], lig.ax[3 * b + 2]]) <= cutoff) { near.push(i); return; }
        }
      }
    });
    return near;
  }

  var api = { parse: parse, parsePdb: parsePdb, parseCif: parseCif, cifModel: cifModel, colouring: colouring, plddtColour: plddtColour, ramp: ramp,
    phiPsi: phiPsi, contacts: contacts, pocket: pocket, dihedral: dihedral, letterOf: letterOf };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekStructure = api;

  // ── The 3D view ─────────────────────────────────────────────────

  var loading = null;
  function load3Dmol() {
    if (root.$3Dmol) return Promise.resolve(root.$3Dmol);
    if (!loading) loading = new Promise(function(resolve, reject) {
      var s = document.createElement("script");
      s.src = "3dmol.js";
      s.onload = function() { if (root.$3Dmol) resolve(root.$3Dmol); else reject(new Error("the 3D part did not start")); };
      s.onerror = function() { loading = null; reject(new Error("the 3D part could not be loaded")); };
      document.head.appendChild(s);
    });
    return loading;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  // All 3Dmol viewers draw through one shared WebGL context. Arrays that one
  // leaves switched on make every later viewer's drawing fail (an empty view
  // after Sticks), so they are switched off here.
  function release(v) {
    try {
      v.setClickable({}, false);
      v.setViewChangeCallback(null);
      v.clear();
      var r = v.getRenderer(), g = r.getContext();
      for (var i = g.getParameter(g.MAX_VERTEX_ATTRIBS) - 1; i >= 0; i--) g.disableVertexAttribArray(i);
      r.dispose();
      // One of its own, where it could not be shared: the browser allows only a few
      if (g.canvas && g.canvas.isConnected) { var lose = g.getExtension("WEBGL_lose_context"); if (lose) lose.loseContext(); }
    } catch (e) { /* going away anyway */ }
  }
  // 3Dmol draws off the page whenever the browser has an OffscreenCanvas,
  // also where that has no WebGL 2 (some Safari versions). It is kept from
  // seeing it there, and then draws on the page's own canvas.
  function createViewer(lib, holder) {
    var off = root.OffscreenCanvas, works = false;
    try { works = !!new off(1, 1).getContext("webgl2"); } catch (e) { /* no, then */ }
    if (!works) root.OffscreenCanvas = undefined;
    try { return lib.createViewer(holder, { backgroundColor: background(), antialias: true }); } finally { if (!works && off) root.OffscreenCanvas = off; }
  }
  function dark() { return document.documentElement.classList.contains("dark"); }
  function background() { return getComputedStyle(document.documentElement).getPropertyValue("--vw-bg").trim(); }
  function pngBlob(uri) {
    var bytes = atob(uri.split(",")[1]), b = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) b[i] = bytes.charCodeAt(i);
    return new Blob([b], { type: "image/png" });
  }
  function inExtensionMessage(wrap) {
    var away = el("div", "vw-3d-message");
    away.appendChild(el("p", "", "The 3D view is in the BioPeek web app. It is left out of the extension to keep the extension small."));
    away.appendChild(el("p", "", "Open the web app and choose this file there. It opens in your browser, as it does here; nothing is uploaded."));
    var a = el("a", "vw-tbtn", "Open the web app");
    a.href = "https://peek.biolang.dev/";
    a.target = "_blank";
    a.rel = "noopener";
    away.appendChild(a);
    wrap.appendChild(away);
  }

  // ── Measuring: distances and angles between atoms clicked ───────
  // Two atoms give their distance, three the angle at the middle one; a
  // fourth click starts again. Each is drawn as a dashed line with its value.
  function distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
  function angle(a, b, c) {
    var u = [a.x - b.x, a.y - b.y, a.z - b.z], v = [c.x - b.x, c.y - b.y, c.z - b.z];
    var d = u[0] * v[0] + u[1] * v[1] + u[2] * v[2], n = Math.hypot(u[0], u[1], u[2]) * Math.hypot(v[0], v[1], v[2]);
    return n ? Math.acos(Math.max(-1, Math.min(1, d / n))) * 180 / Math.PI : NaN;
  }
  function measurer(getViewer, nameOf, tellText) {
    var picks = [], drawn = [];
    function clear() {
      var v = getViewer();
      drawn.forEach(function(d) { try { if (d.label) v.removeLabel(d.label); else v.removeShape(d.shape); } catch (e) { /* gone */ } });
      drawn = [];
      picks = [];
    }
    function mark(a, b, text) {
      var v = getViewer(), ink = dark() ? "#f5f5f5" : "#111111";
      drawn.push({ shape: v.addCylinder({ start: { x: a.x, y: a.y, z: a.z }, end: { x: b.x, y: b.y, z: b.z }, radius: 0.05, color: ink, dashed: true, fromCap: 1, toCap: 1 }) });
      if (text) drawn.push({ label: v.addLabel(text, { position: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }, fontSize: 13, fontColor: ink, backgroundColor: dark() ? "#1f2937" : "#ffffff", backgroundOpacity: 0.85, inFront: true }) });
    }
    return {
      pick: function(atom) {
        if (picks.length === 3) clear();
        picks.push(atom);
        var v = getViewer(), n = picks.length;
        if (n === 2) {
          var d = distance(picks[0], picks[1]);
          mark(picks[0], picks[1], d.toFixed(2) + " Å");
          tellText("Distance from " + nameOf(picks[0]) + " to " + nameOf(picks[1]) + ": " + d.toFixed(2) + " Å. Click a third atom for the angle.");
        } else if (n === 3) {
          var g = angle(picks[0], picks[1], picks[2]);
          mark(picks[1], picks[2], distance(picks[1], picks[2]).toFixed(2) + " Å");
          drawn.push({ label: v.addLabel(g.toFixed(1) + "°", { position: { x: picks[1].x, y: picks[1].y, z: picks[1].z }, fontSize: 13, fontColor: dark() ? "#f5f5f5" : "#111111", backgroundColor: dark() ? "#1f2937" : "#ffffff", backgroundOpacity: 0.85, inFront: true }) });
          tellText("Angle " + nameOf(picks[0]) + ", " + nameOf(picks[1]) + ", " + nameOf(picks[2]) + ": " + g.toFixed(1) + "° (at " + nameOf(picks[1]) + "). Click another atom to measure again.");
        } else tellText("Measuring from " + nameOf(atom) + ": click a second atom.");
        v.render();
      },
      clear: function() { clear(); getViewer().render(); }
    };
  }

  // ── Small molecules (SDF, MOL2) ─────────────────────────────────
  // One molecule at a time, as sticks coloured by element; a row of the
  // table is a molecule.
  function mountMolecules(container, o) {
    var info = o.parsed.structure, S = o.state, dead = false, viewer = null, sizes = null, theme = null;
    var wrap = el("div", "vw-3d");
    container.appendChild(wrap);
    var view = { destroy: function() { dead = true; if (sizes) sizes.disconnect(); if (theme) theme.disconnect(); if (viewer) release(viewer); wrap.remove(); } };
    wrap.biopeekView = view; // for tests: view.viewer once drawn
    if (o.inExtension) { inExtensionMessage(wrap); return view; }
    var count = info.molecules.length;
    if (!count) { wrap.appendChild(el("div", "vw-3d-message", "This file has no molecules to draw.")); return view; }
    S.mol = o.row !== null && o.row !== undefined ? o.row : S.mol || 0;
    S.shape = S.shape || "stick";
    if (S.hydrogens === undefined) S.hydrogens = true;
    var col = function(n) { return o.parsed.columns.indexOf(n); };
    var bar = el("div", "vw-tk-bar");
    function button(text, title, run) {
      var b = el("button", "vw-tbtn", text);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", run);
      bar.appendChild(b);
      return b;
    }
    var prev = button("\u25c0", "The molecule before", function() { go(S.mol - 1); });
    prev.setAttribute("aria-label", "Previous molecule");
    var which = el("label", "vw-3d-choice", "Molecule "), num = el("input", "vw-tk-go vw-3d-mol");
    num.type = "number"; num.min = 1; num.max = count;
    num.setAttribute("aria-label", "Molecule number");
    num.addEventListener("change", function() { go(Number(num.value) - 1); });
    which.appendChild(num);
    which.appendChild(document.createTextNode(" of " + count.toLocaleString()));
    bar.appendChild(which);
    var next = button("\u25b6", "The molecule after", function() { go(S.mol + 1); });
    next.setAttribute("aria-label", "Next molecule");
    var shape = el("label", "vw-3d-choice", "Show as "), pick = el("select", "vw-tk-seq");
    [["stick", "Sticks"], ["ballstick", "Ball and stick"], ["sphere", "Spheres"], ["line", "Lines"]].forEach(function(p) { var op = el("option", "", p[1]); op.value = p[0]; pick.appendChild(op); });
    pick.value = S.shape;
    pick.addEventListener("change", function() { S.shape = pick.value; style(); });
    shape.appendChild(pick);
    bar.appendChild(shape);
    var hLabel = el("label", "vw-3d-choice"), hTick = el("input");
    hTick.type = "checkbox";
    hTick.checked = S.hydrogens;
    hTick.addEventListener("change", function() { S.hydrogens = hTick.checked; style(); });
    hLabel.appendChild(hTick);
    hLabel.appendChild(document.createTextNode(" Hydrogens"));
    bar.appendChild(hLabel);
    var measureBtn = button("Measure", "Click two atoms for their distance, three for an angle", function() {
      S.measuring = !S.measuring;
      measureBtn.setAttribute("aria-pressed", S.measuring ? "true" : "false");
      if (!S.measuring && measure) measure.clear();
      tell(S.measuring ? "Click two atoms for their distance, or three for the angle at the middle one." : "");
    });
    measureBtn.classList.add("vw-tk-toggle");
    measureBtn.setAttribute("aria-pressed", S.measuring ? "true" : "false");
    if (count === 1) { prev.hidden = true; next.hidden = true; which.hidden = true; }
    button("Reset view", "Show the whole molecule again", function() { if (viewer) { viewer.zoomTo(); viewer.render(); } });
    button("Save PNG", "Save the 3D view as a picture", function() {
      if (viewer) o.save(pngBlob(viewer.pngURI()), o.name.replace(/\.(sdf|sd|mol|mol2)(\.gz)?$/i, "") + "-" + (S.mol + 1) + ".png");
    });
    button("Show in table", "Go to this molecule's row", function() { o.showRow(S.mol); });
    wrap.appendChild(bar);
    var detail = el("div", "vw-tk-detail");
    detail.setAttribute("aria-live", "polite");
    wrap.appendChild(detail);
    var stage = el("div", "vw-3d-stage");
    stage.tabIndex = 0;
    stage.setAttribute("role", "img");
    stage.setAttribute("aria-label", "3D view of a molecule of " + o.name + ". Arrow keys turn it, plus and minus zoom.");
    var message = el("div", "vw-3d-message", "Loading the 3D view…");
    stage.appendChild(message);
    wrap.appendChild(stage);
    var measure = null;
    function about() {
      var r = o.parsed.rows[S.mol];
      if (!r) return "";
      var name = r[col("name")];
      return (name ? name + ": " : "") + r[col("formula")] + ", " + r[col("weight")] + " g/mol, " + r[col("heavy_atoms")] + " heavy atoms" + (r[col("coordinates")] === "2D" ? " (flat: the file gives 2D coordinates)" : "");
    }
    function tell(extra) { detail.textContent = about() + (extra ? ". " + extra : ""); }
    function atomName(a) { return a.elem + (a.serial !== undefined ? a.serial : a.index + 1); }
    function go(k) {
      k = Math.max(0, Math.min(count - 1, k));
      S.mol = k;
      num.value = k + 1;
      prev.disabled = k === 0;
      next.disabled = k === count - 1;
      if (measure) measure.clear();
      tell(S.measuring ? "Click two atoms for their distance, or three for the angle at the middle one." : "");
      if (viewer) draw(false);
    }
    function draw(keep) {
      var m = info.molecules[S.mol];
      viewer.removeAllModels();
      viewer.removeAllLabels();
      viewer.removeAllShapes();
      viewer.addModel(info.text.slice(m.span[0], m.span[1]), info.format, { keepH: true });
      viewer.setClickable({}, true, function(atom) {
        if (S.measuring) { measure.pick(atom); return; }
        detail.textContent = about() + ". Atom " + atomName(atom) + (atom.atom && atom.atom !== atom.elem ? " (" + atom.atom + ")" : "") + (atom.properties && atom.properties.charge ? ", charge " + atom.properties.charge : "") +
          ", at " + [atom.x, atom.y, atom.z].map(function(v) { return v.toFixed(3); }).join(", ") + ".";
      });
      style();
      if (!keep) viewer.zoomTo();
      viewer.render();
    }
    function style() {
      if (!viewer) return;
      var scheme = { colorscheme: dark() ? "Jmol" : "default" };
      var s = S.shape === "ballstick" ? { stick: Object.assign({ radius: 0.12 }, scheme), sphere: Object.assign({ scale: 0.28 }, scheme) }
        : S.shape === "sphere" ? { sphere: Object.assign({}, scheme) } : S.shape === "line" ? { line: Object.assign({ linewidth: 2 }, scheme) } : { stick: Object.assign({ radius: 0.15 }, scheme) };
      viewer.setStyle({}, s);
      if (!S.hydrogens) viewer.setStyle({ elem: "H" }, {});
      viewer.render();
    }
    go(S.mol);
    load3Dmol().then(function(lib) {
      if (dead) return;
      var test = document.createElement("canvas");
      if (!(test.getContext("webgl2") || test.getContext("webgl"))) throw new Error("this browser has WebGL turned off, which 3D needs");
      var holder = el("div", "vw-3d-canvas");
      stage.insertBefore(holder, message);
      viewer = createViewer(lib, holder);
      if (!viewer) throw new Error("WebGL did not start");
      measure = measurer(function() { return viewer; }, atomName, function(t) { detail.textContent = about() + ". " + t; });
      message.hidden = true;
      draw(false);
      stage.dataset.ready = "true";
      view.viewer = viewer;
      sizes = new ResizeObserver(function() { if (!dead) { viewer.resize(); viewer.render(); } });
      sizes.observe(stage);
      theme = new MutationObserver(function() { viewer.setBackgroundColor(background()); style(); });
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }).catch(function(e) {
      if (dead) return;
      stage.dataset.ready = "failed";
      message.textContent = "The 3D view could not start: " + (e && e.message || e) + ". The table still shows every molecule.";
    });
    stage.addEventListener("keydown", function(e) {
      if (!viewer || e.target !== stage || e.ctrlKey || e.metaKey || e.altKey) return;
      var run = { ArrowLeft: function() { viewer.rotate(-10, "y"); }, ArrowRight: function() { viewer.rotate(10, "y"); }, ArrowUp: function() { viewer.rotate(-10, "x"); }, ArrowDown: function() { viewer.rotate(10, "x"); },
        "+": function() { viewer.zoom(1.2); }, "=": function() { viewer.zoom(1.2); }, "-": function() { viewer.zoom(0.83); }, PageDown: function() { go(S.mol + 1); }, PageUp: function() { go(S.mol - 1); } }[e.key];
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
      viewer.render();
    });
    return view;
  }

  // o: { parsed, text, state, row (to start at, or null), inExtension, showRow(row), save(blob, name), name }
  api.mount = function(container, o) {
    if (o.parsed.structure.kind === "molecules") return mountMolecules(container, o);
    var info = o.parsed.structure, S = o.state, dead = false, viewer = null, GL = null, surface = 0;
    var wrap = el("div", "vw-3d");
    container.appendChild(wrap);
    var view = { destroy: function() { dead = true; if (sizes) sizes.disconnect(); if (theme) theme.disconnect(); if (viewer) release(viewer); wrap.remove(); } };
    wrap.biopeekView = view; // for tests: view.viewer once drawn
    var sizes = null, theme = null;

    if (o.inExtension) {
      inExtensionMessage(wrap);
      return view;
    }
    if (!info.atoms) {
      wrap.appendChild(el("div", "vw-3d-message", "This file has no atoms to draw."));
      return view;
    }
    // 3Dmol reads the file itself and fails on shifted rows with a script
    // error; the reason is in the file, so say that.
    if (info.misaligned) {
      wrap.appendChild(el("div", "vw-3d-message", "The 3D view is off for this file: its atom list does not line up, as some rows are missing a value. The warning for this file says which list; the table shows what could be read."));
      return view;
    }

    // Residues by how 3Dmol names them, to go between the picture and the table
    var col = function(n) { return o.parsed.columns.indexOf(n); };
    var cModel = col("model"), cChain = col("chain"), cNum = col("number"), cIns = col("insertion"), cName = col("residue"), cType = col("type");
    var rowOf = new Map();
    o.parsed.rows.forEach(function(r, i) {
      var k = (cModel === -1 ? info.models[0] : r[cModel]) + "|" + r[cChain] + "|" + r[cNum] + "|" + r[cName];
      if (cIns !== -1 && r[cIns]) rowOf.set(k + "|" + r[cIns], i);
      if (!rowOf.has(k)) rowOf.set(k, i);
    });
    S.model = S.model || info.models[0];
    S.shape = S.shape || (info.counts.protein + info.counts.DNA + info.counts.RNA ? "cartoon" : "stick");
    S.colour = S.colour || (info.predicted ? "plddt" : "chain");

    // ── Controls ──
    var bar = el("div", "vw-tk-bar");
    function choice(label, options, value, run) {
      var l = el("label", "vw-3d-choice", label + " "), s = el("select", "vw-tk-seq");
      options.forEach(function(p) { var op = el("option", "", p[1]); op.value = p[0]; s.appendChild(op); });
      s.value = value;
      s.addEventListener("change", function() { run(s.value); });
      l.appendChild(s);
      bar.appendChild(l);
      return s;
    }
    function button(text, title, run) {
      var b = el("button", "vw-tbtn", text);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", run);
      bar.appendChild(b);
      return b;
    }
    if (info.models.length > 1) choice("Model", info.models.map(function(m) { return [String(m), m + " of " + info.models.length]; }), String(S.model), function(v) { S.model = Number(v); S.chosen = null; S.pocket = null; if (pocketPick) pocketPick.value = ""; buildStrip(); addModel(false); });
    choice("Show as", [["cartoon", "Cartoon"], ["stick", "Sticks"], ["sphere", "Spheres"], ["surface", "Surface"]], S.shape, function(v) { S.shape = v; style(); });
    choice("Colour by", [["chain", "Chain"], ["residue", "Residue kind"], ["bfactor", info.predicted ? "pLDDT, as a range" : "B-factor"], ["plddt", info.predicted ? "pLDDT bands" : "B-factor as pLDDT bands"]], S.colour, function(v) { S.colour = v; style(); });
    if (info.counts.water) {
      var water = el("label", "vw-3d-choice"), tick = el("input");
      tick.type = "checkbox";
      tick.checked = !!S.water;
      tick.addEventListener("change", function() { S.water = tick.checked; style(); });
      water.appendChild(tick);
      water.appendChild(document.createTextNode(" Water"));
      bar.appendChild(water);
    }
    // Ligands and ions, chains: shown or not
    S.hiddenChains = S.hiddenChains || {};
    if (S.ligands === undefined) S.ligands = true;
    if (info.counts.ligand + info.counts.ion) {
      var ligLabel = el("label", "vw-3d-choice"), ligTick = el("input");
      ligTick.type = "checkbox";
      ligTick.checked = S.ligands;
      ligTick.addEventListener("change", function() { S.ligands = ligTick.checked; style(); });
      ligLabel.appendChild(ligTick);
      ligLabel.appendChild(document.createTextNode(" Ligands"));
      bar.appendChild(ligLabel);
    }
    if (info.chains.length > 1) {
      var chainsBox = el("details", "vw-3d-chains"), sum = el("summary", "vw-tbtn", "Chains");
      chainsBox.appendChild(sum);
      var list = el("div", "vw-3d-chainlist");
      info.chains.forEach(function(c) {
        var l = el("label", "vw-3d-choice"), t = el("input");
        t.type = "checkbox";
        t.checked = !S.hiddenChains[c.id];
        t.addEventListener("change", function() { if (t.checked) delete S.hiddenChains[c.id]; else S.hiddenChains[c.id] = true; style(); });
        l.appendChild(t);
        l.appendChild(document.createTextNode(" " + (c.id || "(no name)")));
        list.appendChild(l);
      });
      chainsBox.appendChild(list);
      bar.appendChild(chainsBox);
      // A click elsewhere in the view, or Escape, closes the list
      wrap.addEventListener("pointerdown", function(e) { if (chainsBox.open && !chainsBox.contains(e.target)) chainsBox.open = false; });
      chainsBox.addEventListener("keydown", function(e) { if (e.key === "Escape" && chainsBox.open) { chainsBox.open = false; sum.focus(); e.stopPropagation(); } });
    }
    // The pocket around a ligand: residues within 5 Å
    var ligands = [];
    info.residues.forEach(function(r, i) { if (r.type === "ligand") ligands.push(i); });
    var pocketPick = null;
    if (ligands.length) {
      pocketPick = choice("Pocket", [["", "None"]].concat(ligands.filter(function(i) { return info.residues[i].model === S.model; }).slice(0, 500).map(function(i) {
        var r = info.residues[i];
        return [String(i), r.name + " " + r.num + (r.ins || "") + (r.chain ? " " + r.chain : "")];
      })), S.pocket === null || S.pocket === undefined ? "" : String(S.pocket), function(v) { showPocket(v === "" ? null : Number(v)); });
    }
    var measureBtn = button("Measure", "Click two atoms for their distance, three for an angle", function() {
      S.measuring = !S.measuring;
      measureBtn.setAttribute("aria-pressed", S.measuring ? "true" : "false");
      if (!S.measuring && measure) measure.clear();
      detail.textContent = S.measuring ? "Click two atoms for their distance, or three for the angle at the middle one." : "";
    });
    measureBtn.classList.add("vw-tk-toggle");
    measureBtn.setAttribute("aria-pressed", S.measuring ? "true" : "false");
    var find = el("input", "vw-tk-go vw-3d-find");
    find.type = "text";
    find.placeholder = "Residue, such as A:45";
    find.setAttribute("aria-label", "Go to a residue");
    find.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      e.preventDefault();
      var m = find.value.trim().match(/^(?:(\w+)\s*[:\s]\s*)?(?:[A-Za-z]{1,3}\s*)?(-?\d+)([A-Za-z]?)$/), hit = -1;
      if (m) hit = o.parsed.rows.findIndex(function(r) {
        return (cModel === -1 || r[cModel] === S.model) && (m[1] === undefined || String(r[cChain]).toLowerCase() === m[1].toLowerCase()) && r[cNum] === Number(m[2]) && (!m[3] || cIns !== -1 && r[cIns].toLowerCase() === m[3].toLowerCase());
      });
      if (hit === -1) detail.textContent = find.value.trim() ? "No residue " + find.value.trim() + ". Type a chain and a number, such as A:45." : "";
      else choose(hit, true);
    });
    bar.appendChild(find);
    button("Reset view", "Show the whole structure again", function() { S.chosen = null; S.view = null; if (viewer) { style(); viewer.zoomTo(); viewer.render(); } tell(); });
    button("Save PNG", "Save the 3D view as a picture", function() {
      if (!viewer) return;
      fetchPng(viewer.pngURI());
    });
    wrap.appendChild(bar);
    function fetchPng(uri) {
      o.save(pngBlob(uri), o.name.replace(/\.(pdb|ent|cif|mmcif)(\.gz)?$/i, "") + ".png");
    }
    var detail = el("div", "vw-tk-detail");
    detail.setAttribute("aria-live", "polite");
    wrap.appendChild(detail);
    // The sequence, a letter per residue; ligands by name
    var strip = el("div", "vw-3d-seq");
    strip.tabIndex = 0;
    strip.setAttribute("role", "listbox");
    strip.setAttribute("aria-label", "Sequence: click a residue, or use the arrow keys, to go to it");
    wrap.appendChild(strip);
    var stripAt = new Map(), stripOrder = [];
    function buildStrip() {
      strip.textContent = "";
      stripAt.clear();
      stripOrder = [];
      var chain = null, shown = 0;
      info.residues.forEach(function(r, i) {
        if (r.model !== S.model || r.type === "water" || r.type === "ion" || shown > 30000) return;
        var letter = letterOf(r);
        if (!letter && r.type !== "ligand") return;
        if (r.chain !== chain) { chain = r.chain; strip.appendChild(el("span", "vw-3d-seq-chain", (chain || "\u2013") + ":")); }
        var s = el("span", r.type === "ligand" ? "vw-3d-seq-lig" : "vw-3d-seq-res", r.type === "ligand" ? r.name : letter);
        s.dataset.row = i;
        s.title = r.name + " " + r.num + (r.ins || "") + (r.chain ? ", chain " + r.chain : "");
        s.setAttribute("role", "option");
        strip.appendChild(s);
        stripAt.set(i, s);
        stripOrder.push(i);
        shown++;
      });
      strip.hidden = !stripOrder.length;
    }
    function markStrip(i) {
      var was = strip.querySelector(".vw-3d-seq-on");
      if (was) { was.classList.remove("vw-3d-seq-on"); was.removeAttribute("aria-selected"); }
      var s = stripAt.get(i);
      if (!s) return;
      s.classList.add("vw-3d-seq-on");
      s.setAttribute("aria-selected", "true");
      strip.setAttribute("aria-activedescendant", "");
      var left = s.offsetLeft - strip.clientWidth / 2;
      strip.scrollLeft = Math.max(0, left);
    }
    strip.addEventListener("click", function(e) {
      var s = e.target.closest && e.target.closest("[data-row]");
      if (s) choose(Number(s.dataset.row), true);
    });
    strip.addEventListener("keydown", function(e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      var at = stripOrder.indexOf(S.chosen), k = e.key === "Home" ? 0 : e.key === "End" ? stripOrder.length - 1 : at === -1 ? 0 : at + (e.key === "ArrowRight" ? 1 : -1);
      k = Math.max(0, Math.min(stripOrder.length - 1, k));
      if (stripOrder.length) choose(stripOrder[k], true);
    });
    buildStrip();
    var stage = el("div", "vw-3d-stage");
    stage.tabIndex = 0;
    stage.setAttribute("role", "img");
    stage.setAttribute("aria-label", "3D view of " + o.name + ". Arrow keys turn it, plus and minus zoom.");
    var message = el("div", "vw-3d-message", "Loading the 3D view…");
    stage.appendChild(message);
    wrap.appendChild(stage);
    var legend = el("div", "vw-3d-legend");
    wrap.appendChild(legend);
    tell();

    function tell() {
      detail.textContent = (info.title ? info.title + ". " : "") + (window.matchMedia("(pointer: coarse)").matches ? "Drag to turn, pinch to zoom, and tap a residue to see what it is." : "Drag to turn, use the wheel to zoom, and click a residue to see what it is.");
    }
    function rowText(i) {
      var r = o.parsed.rows[i], b = r[col(info.predicted || "B-factor")];
      return r[cName] + " " + r[cNum] + (cIns !== -1 ? r[cIns] : "") + (r[cChain] ? ", chain " + r[cChain] : "") + ", " + r[cType] + (r[col("structure")] ? ", " + r[col("structure")] : "") +
        (b === "" ? "" : ", " + (info.predicted || "B-factor") + " " + b);
    }
    function choose(i, move) {
      S.chosen = i;
      markStrip(i);
      detail.textContent = "";
      detail.appendChild(el("span", "", rowText(i)));
      var b = el("button", "vw-tbtn", "Show in table");
      b.type = "button";
      b.addEventListener("click", function() { o.showRow(i); });
      detail.appendChild(b);
      if (!viewer) return;
      style();
      if (move) viewer.zoomTo(Object.assign(selectionOf(i), { byres: true, expand: 8 }), 400);
    }
    var pocketSet = null;
    function showPocket(i) {
      S.pocket = i;
      pocketSet = null;
      if (i === null) { detail.textContent = ""; style(); if (viewer) { viewer.zoomTo(); viewer.render(); } return; }
      var near = pocket(info, i, 5), r = info.residues[i];
      pocketSet = new Set(near);
      var names = near.map(function(j) { var x = info.residues[j]; return x.name + " " + x.num + (x.ins || "") + (x.chain && x.chain !== r.chain ? " " + x.chain : ""); });
      detail.textContent = "";
      detail.appendChild(el("span", "", near.length + " residue" + (near.length === 1 ? "" : "s") + " within 5 Å of " + r.name + " " + r.num + (r.chain ? " (chain " + r.chain + ")" : "") + ": " + names.join(", ") + "."));
      var b = el("button", "vw-tbtn", "Show ligand in table");
      b.type = "button";
      b.addEventListener("click", function() { o.showRow(i); });
      detail.appendChild(b);
      if (!viewer) return;
      style();
      var all = new Set(near.concat([i]));
      viewer.zoomTo({ predicate: function(atom) { return all.has(rowAt(atom)); } }, 500);
    }
    function selectionOf(i) {
      var r = o.parsed.rows[i], s = { resi: r[cNum], resn: r[cName], chain: r[cChain] || [" ", ""] };
      if (cIns !== -1 && r[cIns]) s.icode = r[cIns];
      return s;
    }

    // ── Drawing ──
    // By what the table calls each residue: HETATM alone would leave gaps
    // at modified amino acids such as MSE.
    function rowAt(atom) {
      var k = S.model + "|" + String(atom.chain || "").trim() + "|" + atom.resi + "|" + String(atom.resn).trim(), ins = String(atom.icode || "").trim();
      return ins && rowOf.has(k + "|" + ins) ? rowOf.get(k + "|" + ins) : rowOf.get(k);
    }
    function ofType(list) {
      return { predicate: function(atom) {
        var i = rowAt(atom);
        if (i === undefined || list.indexOf(o.parsed.rows[i][cType]) === -1) return false;
        if (S.hiddenChains[String(atom.chain || "").trim()]) return false;
        return S.ligands || (list.indexOf("ligand") === -1 && list.indexOf("ion") === -1) || ["ligand", "ion"].indexOf(o.parsed.rows[i][cType]) === -1;
      } };
    }
    var measure = null;
    var POLYMER = ofType(["protein", "DNA", "RNA"]), waters = ofType(["water"]), other = ofType(["ligand", "ion"]);
    var dry = ofType(["protein", "DNA", "RNA", "ligand", "ion"]);
    var sets = null; // each model's atoms, when there are several
    function addModel(keepView) {
      viewer.removeAllModels();
      viewer.removeAllSurfaces();
      // Its atoms as the file has them, not the crystal's repeats
      if (info.models.length > 1 && info.format === "cif") {
        viewer.addModel(cifModel(o.text, S.model), "cif", { doAssembly: false, keepH: true });
      } else if (info.models.length > 1) {
        sets = sets || GL.GLModel.parseMolData(o.text, info.format, { doAssembly: false, keepH: true, multimodel: true });
        viewer.addModel().addAtoms(sets[info.models.indexOf(S.model)]);
      } else viewer.addModel(o.text, info.format, { doAssembly: false, keepH: true });
      viewer.setClickable({}, true, function(atom) {
        if (S.measuring && measure) { measure.pick(atom); return; }
        var i = rowAt(atom);
        if (i !== undefined) choose(i, false);
      });
      style();
      if (!keepView) viewer.zoomTo();
      viewer.render();
    }
    function style() {
      if (!viewer) return;
      var c = colouring(info, S.colour), paint = { colorfunc: c.of };
      var job = ++surface;
      viewer.removeAllSurfaces();
      viewer.setStyle({}, {});
      if (S.shape === "stick") viewer.setStyle(dry, { stick: Object.assign({ radius: 0.15 }, paint) });
      else if (S.shape === "sphere") viewer.setStyle(dry, { sphere: Object.assign({}, paint) });
      else {
        // Around a pocket the cartoon is see-through, so the pocket shows
        viewer.setStyle(POLYMER, { cartoon: Object.assign({ arrows: true, opacity: S.pocket !== null && S.pocket !== undefined ? 0.3 : 1 }, paint) });
        viewer.setStyle(other, { stick: Object.assign({ radius: 0.2 }, paint), sphere: Object.assign({ scale: 0.25 }, paint) });
      }
      if (S.water) viewer.setStyle(waters, { sphere: { scale: 0.2, color: "#56b4e9" } });
      if (S.shape === "surface") {
        note("Working out the surface…");
        Promise.resolve(viewer.addSurface(GL.SurfaceType.MS, Object.assign({ opacity: 0.85 }, paint), info.counts.protein + info.counts.DNA + info.counts.RNA ? POLYMER : dry))
          .then(function() { if (!dead && job === surface) note(""); }, function(e) { if (!dead && job === surface) note("The surface could not be drawn: " + (e && e.message || e)); });
      } else note("");
      if (S.pocket !== null && S.pocket !== undefined && pocketSet) {
        var inPocket = { predicate: function(atom) { var i = rowAt(atom); return i !== undefined && pocketSet.has(i) && !S.hiddenChains[String(atom.chain || "").trim()]; } };
        var theLigand = { predicate: function(atom) { return rowAt(atom) === S.pocket; } };
        viewer.addStyle(inPocket, { stick: Object.assign({ radius: 0.17 }, paint) });
        viewer.setStyle(theLigand, { stick: { radius: 0.24, colorscheme: dark() ? "Jmol" : "default" }, sphere: { scale: 0.28, colorscheme: dark() ? "Jmol" : "default" } });
      }
      if (S.chosen !== null && S.chosen !== undefined) viewer.addStyle(selectionOf(S.chosen), { stick: { radius: 0.25, color: dark() ? "#ffffff" : "#111111" } });
      legend.textContent = "";
      c.legend.forEach(function(l) {
        var item = el("span", "vw-3d-key"), box = el("i");
        box.style.background = l[0] || "transparent";
        if (l[0]) item.appendChild(box);
        item.appendChild(document.createTextNode(l[1]));
        legend.appendChild(item);
      });
      viewer.render();
    }
    function note(text) { message.textContent = text; message.hidden = !text; message.classList.add("vw-3d-note"); }

    load3Dmol().then(function(lib) {
      if (dead) return;
      GL = lib;
      var test = document.createElement("canvas");
      if (!(test.getContext("webgl2") || test.getContext("webgl"))) throw new Error("this browser has WebGL turned off, which 3D needs");
      var holder = el("div", "vw-3d-canvas");
      stage.insertBefore(holder, message);
      viewer = createViewer(lib, holder);
      if (!viewer) throw new Error("WebGL did not start");
      measure = measurer(function() { return viewer; }, function(a) { return String(a.resn).trim() + " " + a.resi + (String(a.chain || "").trim() ? " " + String(a.chain).trim() : "") + " " + a.atom; }, function(t) { detail.textContent = t; });
      addModel(false);
      if (S.pocket !== null && S.pocket !== undefined) showPocket(S.pocket);
      if (S.view) { viewer.setView(S.view); viewer.render(); }
      viewer.setViewChangeCallback(function(v) { S.view = v; });
      viewer.render();
      if (o.row !== null && o.row !== undefined) choose(o.row, true);
      else if (S.chosen !== null && S.chosen !== undefined) choose(S.chosen, false);
      stage.dataset.ready = "true";
      view.viewer = viewer;
      sizes = new ResizeObserver(function() { if (!dead) { viewer.resize(); viewer.render(); } });
      sizes.observe(stage);
      theme = new MutationObserver(function() { viewer.setBackgroundColor(background()); style(); });
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }).catch(function(e) {
      if (dead) return;
      stage.dataset.ready = "failed";
      note("The 3D view could not start: " + (e && e.message || e) + ". The table still shows every residue.");
    });
    stage.addEventListener("keydown", function(e) {
      if (!viewer || e.target !== stage || e.ctrlKey || e.metaKey || e.altKey) return;
      var run = { ArrowLeft: function() { viewer.rotate(-10, "y"); }, ArrowRight: function() { viewer.rotate(10, "y"); }, ArrowUp: function() { viewer.rotate(-10, "x"); }, ArrowDown: function() { viewer.rotate(10, "x"); },
        "+": function() { viewer.zoom(1.2); }, "=": function() { viewer.zoom(1.2); }, "-": function() { viewer.zoom(0.83); } }[e.key];
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
      viewer.render();
    });
    return view;
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
