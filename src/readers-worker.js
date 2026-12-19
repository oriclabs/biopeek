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
var files = {};
var reader = new FileReaderSync();
// The files an open stream reads (pieces_open), by stream; they stay given
// until it is closed.
var streams = {};
function held(name) {
  return Object.keys(streams).some(function(id) { return streams[id].indexOf(name) !== -1; });
}

self.__blFetch = {
  sync: function() { return "ERROR:BioPeek's readers do not fetch from the network"; },
  // A whole file (h5ad, .h5 and R files are read whole)
  syncBytes: function(name) {
    var f = files[name];
    if (!f) return "ERROR:" + name + " was not given to BioPeek's readers";
    return new Uint8Array(reader.readAsArrayBuffer(f));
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

var ready = init().then(function() { bl.init(); });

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
  pieces_open: function(a, given) {
    var id = bl.pieces_open(a.kind, a.name, a.reference || "", a.region || "");
    streams[id] = Object.keys(given || {});
    return id;
  },
  pieces_next: function(a) {
    if (a.sites) bl.pieces_sites_only(a.id, true);
    var text = bl.pieces_next(a.id, a.chars);
    var info = JSON.parse(bl.pieces_info(a.id));
    return { text: text, records: info.records, done: info.done, bytes: info.bytes };
  },
  pieces_close: function(a) {
    bl.pieces_close(a.id);
    delete streams[a.id];
    Object.keys(files).forEach(function(n) { if (!held(n)) delete files[n]; });
    return true;
  },
  // A CRAM as SAM text: the first `most` reads, or those of `region`
  cram: function(a) {
    return JSON.parse(bl.cram_to_sam(a.name, a.reference || "", a.region || "", a.most));
  },
  // An R file: each data frame or matrix in it as CSV; anything else as
  // the text BioLang prints for it.
  r: function(a) {
    var call = a.rdata ? "read_rdata" : "read_rds";
    var kind = evaluate("let __r = " + call + "(" + quoted(a.name) + ")\ntypeof(__r)").value.replace(/"/g, "");
    var out = { objects: [] };
    var take = function(expr, label) {
      var k = evaluate("let __o = " + expr + "\ntypeof(__o)").value.replace(/"/g, "");
      if (k === "Table") out.objects.push({ name: label, csv: csvOf("__o") });
      else out.objects.push({ name: label, kind: k, text: evaluate("str(__o)").value.replace(/^"|"$/g, "") });
    };
    if (a.rdata) {
      var names = evaluate("keys(__r)").value.replace(/^\[|\]$/g, "").split(", ").filter(Boolean);
      names.forEach(function(n) { take("__r[" + quoted(n) + "]", n); });
    } else {
      take("__r", kind === "Table" ? null : kind);
    }
    evaluate("__r = nil\n__o = nil");
    return out;
  },
  // AnnData or 10x .h5, cells by genes: obs and var as CSV; the counts per
  // cell and per gene (total, how many detected, and the mitochondrial and
  // ribosomal protein genes' counts per cell, named as the .mtx view names
  // them); the first embeddings. The page lays these out as the .mtx view
  // does, with obs's columns beside.
  cells: function(a) {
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
    evaluate("__a = nil\n__m = nil\n__s = nil\n__obs = nil\n__var = nil\n__e = nil\n__j = nil");
    return out;
  },
};

// The genes of var's CSV, as the .mtx view takes features.tsv: id, name and
// type. The name is the symbol column when there is one (CELLxGENE's
// feature_name, Scanpy's gene_symbols), else the index.
function geneList(csv) {
  var lines = csv.replace(/\n$/, "").split("\n");
  var head = splitCsv(lines[0]);
  var col = function(names) { for (var i = 0; i < names.length; i++) { var k = head.indexOf(names[i]); if (k !== -1) return k; } return -1; };
  var name = col(["gene_symbols", "feature_name", "gene_name", "symbol", "gene"]), id = col(["gene_ids", "gene_id", "feature_id"]), type = col(["feature_types", "feature_type"]);
  return lines.slice(1).map(function(l) {
    var w = splitCsv(l);
    return { id: id >= 0 ? w[id] : w[0], name: name >= 0 && w[name] ? w[name] : w[0], type: type >= 0 ? w[type] : "" };
  });
}

function splitCsv(line) {
  var out = [], field = "", quoted = false;
  for (var i = 0; i < line.length; i++) {
    var c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(field); field = ""; }
    else field += c;
  }
  out.push(field);
  return out;
}

function jsonOf2(expr) {
  evaluate("let __j = " + expr + "\nnil");
  return jsonOf("__j");
}

self.onmessage = function(e) {
  var m = e.data;
  ready.then(function() {
    Object.keys(m.files || {}).forEach(function(n) { files[n] = m.files[n]; });
    var out = ops[m.op](m.args || {}, m.files);
    self.postMessage({ id: m.id, ok: true, out: out });
  }).catch(function(err) {
    self.postMessage({ id: m.id, ok: false, error: String(err && err.message || err) });
  }).finally(function() {
    // The files are needed only for this request; the reference stays
    // while its CRAM's tab is open (the page sends it again for a region)
    Object.keys(m.files || {}).forEach(function(n) { if (!held(n)) delete files[n]; });
    if (!Object.keys(streams).length) bl.clear_files && bl.clear_files();
  });
};
