// BioPeek's readers that run in BioLang's WebAssembly (the "readers" build):
// BCF, CRAM, AnnData (.h5ad), 10x Genomics .h5 and R's .rds/.RData. They run
// in this worker so the page stays responsive, and read the files a piece at
// a time with FileReaderSync, so a CRAM or BCF larger than memory, or the
// genome a CRAM needs, can be read: only the pieces asked for are copied.
//
// Messages: { id, op, files: { name: File }, args } in; { id, ok, out } or
// { id, ok: false, error } out.

import init, * as bl from "./wasm/bl_wasm.js";

self.window = self;
// The files given, by the name BioLang is told: each request's files are
// put in a folder of their own ("biopeek-7/sample.cram"), so two files of
// the same name, as a CRAM still being read and another opened later, never
// stand for each other. A file's companions keep their names beside it
// (sample.cram.crai, ref.fa.fai), as the readers look for them.
var files = Object.create(null);
var given = 0;
var FOLDER = /biopeek-\d+\//g;
var reader = new FileReaderSync();
// The files an open stream reads (pieces_open), by stream; they stay given
// until it is closed.
var streams = Object.create(null);
function held(name) {
  return Object.keys(streams).some(function(id) { return streams[id].indexOf(name) !== -1; });
}
function forget(name) {
  delete files[name];
  try { if (started && bl.unregister_file) bl.unregister_file(name); } catch (e) { /* nothing held */ }
}

self.__blFetch = {
  sync: function() { return "ERROR:BioPeek's readers do not fetch from the network"; },
  // A whole file (h5ad, .h5 and R files are read whole)
  syncBytes: function(name) {
    var f = files[name];
    if (!f) return "ERROR:" + name.replace(FOLDER, "") + " was not given to BioPeek's readers";
    try {
      return new Uint8Array(reader.readAsArrayBuffer(f));
    } catch (e) {
      return "ERROR:" + (e && e.message || e);
    }
  },
  // A piece of a file (BCF, CRAM and the reference genome)
  readChunk: function(name, offset, length) {
    var f = files[name];
    if (!f) return null;
    try {
      return new Uint8Array(reader.readAsArrayBuffer(f.slice(offset, offset + length)));
    } catch (e) {
      return "ERROR:" + (e && e.message || e);
    }
  },
};

var started = false;
var ready = init().then(function() { bl.init(); started = true; });

function evaluate(code) {
  var r = JSON.parse(bl.evaluate(code));
  if (!r.ok) throw new Error(r.error || "BioLang could not read the file");
  return r;
}

function csvOf(variable) {
  return new TextDecoder().decode(bl.export_variable(variable, "csv", 1 << 30));
}

function jsonOf(variable) {
  return JSON.parse(new TextDecoder().decode(bl.export_variable(variable, "json", 1 << 30)));
}

function quoted(name) {
  return JSON.stringify(name);
}

var ops = {
  // A BCF as VCF text or a CRAM as SAM text, a piece at a time: open, then
  // next until done, then close. Only the piece asked for is ever held.
  pieces_open: function(a, names) {
    var id = bl.pieces_open(a.kind, a.name, a.reference || "", a.region || "");
    streams[id] = names;
    return id;
  },
  pieces_next: function(a) {
    if (a.sites) bl.pieces_sites_only(a.id, true);
    var text = bl.pieces_next(a.id, a.chars);
    var info = JSON.parse(bl.pieces_info(a.id));
    return { text: text, records: info.records, done: info.done, bytes: info.bytes };
  },
  pieces_close: function(a) {
    try {
      bl.pieces_close(a.id);
    } finally {
      var names = streams[a.id] || [];
      delete streams[a.id];
      names.forEach(function(n) { if (!held(n)) forget(n); });
    }
    return true;
  },
  // A CRAM as SAM text: the first `most` reads, or those of `region`
  cram: function(a) {
    return JSON.parse(bl.cram_to_sam(a.name, a.reference || "", a.region || "", a.most));
  },
  // An R file: each data frame or matrix in it as CSV; anything else as
  // the text BioLang prints for it.
  r: function(a) {
    try { return readR(a); } finally { tidy("__r", "__o", "__j"); }
  },
  cells: function(a) {
    try { return readCells(a); } finally { tidy("__a", "__m", "__s", "__obs", "__var", "__e", "__j"); }
  },
};

// Lets go of what a reader left in BioLang's memory, whether it finished or
// failed part way
function tidy() {
  if (!started) return;
  var code = Array.prototype.map.call(arguments, function(v) { return "let " + v + " = nil"; }).join("\n") + "\nnil";
  try { bl.evaluate(code); } catch (e) { /* nothing more to do */ }
}

function readR(a) {
    var call = a.rdata ? "read_rdata" : "read_rds";
    // R's other two .RData forms, rarely used: as text (save(ascii = TRUE))
    // and in the machine's own binary form
    var head = files[a.name] ? String.fromCharCode.apply(null, new Uint8Array(reader.readAsArrayBuffer(files[a.name].slice(0, 4)))) : "";
    if (a.rdata && /^RD[AB][23]$/.test(head)) {
      throw new Error("this .RData was saved " + (head[2] === "A" ? "as text (save(..., ascii = TRUE))" : "in the computer's own binary form") +
        "; BioPeek reads the form R saves by default. In R: load(\"file.RData\"), then save() the objects again without ascii = TRUE.");
    }
    var kind = evaluate("let __r = " + call + "(" + quoted(a.name) + ")\ntypeof(__r)").value.replace(/"/g, "");
    var out = { objects: [] };
    var take = function(expr, label) {
      var k = evaluate("let __o = " + expr + "\ntypeof(__o)").value.replace(/"/g, "");
      if (k === "Table") out.objects.push({ name: label, csv: csvOf("__o") });
      else out.objects.push({ name: label, kind: k, text: evaluate("str(__o)").value.replace(/^"|"$/g, "") });
    };
    if (a.rdata) {
      // the object names as JSON: an R name may hold commas, quotes or brackets
      jsonOf2("keys(__r)").forEach(function(n) { take("__r[" + quoted(n) + "]", n); });
    } else {
      take("__r", kind === "Table" ? null : kind);
    }
    return out;
}
  // AnnData or 10x .h5, cells by genes: obs and var as CSV; the counts per
  // cell and per gene (total, how many detected, and the mitochondrial and
  // ribosomal protein genes' counts per cell, named as the .mtx view names
  // them); the first embeddings. The page lays these out as the .mtx view
  // does, with obs's columns beside.
function readCells(a) {
    var call = a.tenx ? "read_10x_h5" : "read_h5ad";
    evaluate("let __a = " + call + "(" + quoted(a.name) + (a.tenx ? "" : ", {layers: false, raw: false}") + ")\nnil");
    var shape = jsonOf2("[__a.n_cells, __a.n_genes, typeof(__a.matrix)]");
    evaluate("let __e = nil\nlet __j = nil\nlet __m = __a.matrix\nlet __s = if typeof(__m) == \"SparseMatrix\" { __m } else { to_sparse(__m) }\nlet __obs = __a.obs\nlet __var = __a.var\nnil");
    var varCsv = csvOf("__var");
    var genes = geneList(varCsv);
    var mt = [], ribo = [];
    genes.forEach(function(g, k) { if (/^MT-/i.test(g.name)) mt.push(k); if (/^RP[SL]/i.test(g.name)) ribo.push(k); });
    var sums = function(cols) { return cols.length ? jsonOf2("sparse_row_sums(__s, " + JSON.stringify(cols) + ")") : null; };
    var out = {
      cells: shape[0], genes: shape[1], matrix: shape[2], nnz: jsonOf2("nnz(__s)"),
      obs: csvOf("__obs"), var: varCsv, geneList: genes,
      cellTotal: jsonOf2("sparse_row_sums(__s)"), cellGenes: jsonOf2("sparse_row_nnz(__s)"),
      geneTotal: jsonOf2("sparse_col_sums(__s)"), geneCells: jsonOf2("sparse_col_nnz(__s)"),
      cellMt: sums(mt), cellRibo: sums(ribo), embeddings: [],
    };
    if (!a.tenx) {
      var keys = jsonOf2("if typeof(__a.obsm) == \"Record\" { keys(__a.obsm) } else { [] }");
      keys.forEach(function(k) {
        var t = evaluate("let __e = __a.obsm[" + quoted(k) + "]\ntypeof(__e)").value.replace(/"/g, "");
        if (t === "Matrix") out.embeddings.push({ name: k, csv: csvOf("__e") });
      });
    }
    return out;
}

// The genes of var's CSV, as the .mtx view takes features.tsv: id, name and
// type. The name is the symbol column when there is one (CELLxGENE's
// feature_name, Scanpy's gene_symbols), else the index.
function geneList(csv) {
  var lines = csvRecords(csv);
  var head = lines[0] || [];
  var col = function(names) { for (var i = 0; i < names.length; i++) { var k = head.indexOf(names[i]); if (k !== -1) return k; } return -1; };
  var name = col(["gene_symbols", "feature_name", "gene_name", "symbol", "gene"]), id = col(["gene_ids", "gene_id", "feature_id"]), type = col(["feature_types", "feature_type"]);
  return lines.slice(1).map(function(w) {
    return { id: id >= 0 ? w[id] : w[0], name: name >= 0 && w[name] ? w[name] : w[0], type: type >= 0 ? w[type] : "" };
  });
}

// CSV's records, each a list of fields (RFC 4180): a quoted field may hold
// commas, quotes and line breaks; lines end in \n or \r\n
function csvRecords(text) {
  var out = [], row = [], field = "", quoted = false, any = false;
  for (var i = 0; i < text.length; i++) {
    var c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') { quoted = true; any = true; }
    else if (c === ",") { row.push(field); field = ""; any = true; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); out.push(row); row = []; field = ""; any = false;
    } else { field += c; any = true; }
  }
  if (any || row.length) { row.push(field); out.push(row); }
  return out;
}

function jsonOf2(expr) {
  evaluate("let __j = " + expr + "\nnil");
  return jsonOf("__j");
}

self.onmessage = function(e) {
  var m = e.data, names = [];
  ready.then(function() {
    // This request's files in a folder of their own; the arguments that
    // name them are told the new names
    var args = Object.assign({}, m.args || {}), folder = "biopeek-" + (++given) + "/";
    Object.keys(m.files || {}).forEach(function(n) {
      files[folder + n] = m.files[n];
      names.push(folder + n);
    });
    ["name", "reference"].forEach(function(k) { if (args[k] && m.files && m.files[args[k]]) args[k] = folder + args[k]; });
    if (!ops[m.op]) throw new Error("BioPeek's readers have no " + m.op);
    var out = ops[m.op](args, names);
    if (out && typeof out.error === "string") out.error = out.error.replace(FOLDER, "");
    self.postMessage({ id: m.id, ok: true, out: out });
  }).catch(function(err) {
    self.postMessage({ id: m.id, ok: false, error: String(err && err.message || err).replace(FOLDER, "") });
  }).finally(function() {
    // The files are needed only for this request, or while the stream it
    // opened is read
    names.forEach(function(n) { if (!held(n)) forget(n); });
  });
};
