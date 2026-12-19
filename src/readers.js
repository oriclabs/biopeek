// The files BioPeek reads with BioLang's own readers, in readers-worker.js:
// BCF (as VCF), CRAM (as SAM), AnnData .h5ad and 10x Genomics .h5 (cells and
// genes), and R's .rds and .RData (tables). The worker, and the WebAssembly
// it loads, start the first time such a file is opened.
(function(root) {
  "use strict";

  // started: which worker this is, so a stream opened in one that has since
  // failed is not closed in a new one
  var worker = null, nextId = 1, waiting = {}, started = 0;

  function workerUrl() {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) return chrome.runtime.getURL("readers-worker.js");
    return "readers-worker.js";
  }

  function failAll(message) {
    var was = waiting;
    waiting = {};
    if (worker) { try { worker.terminate(); } catch (e) { /* already gone */ } }
    worker = null;
    Object.keys(was).forEach(function(id) { was[id].reject(new Error(message)); });
  }

  function start() {
    if (worker) return worker;
    worker = new Worker(workerUrl(), { type: "module" });
    started++;
    worker.onmessage = function(e) {
      var w = waiting[e.data.id];
      if (!w) return;
      delete waiting[e.data.id];
      if (e.data.ok) w.resolve(e.data.out); else w.reject(new Error(e.data.error));
    };
    worker.onerror = function(e) {
      if (e && e.preventDefault) e.preventDefault();
      failAll("BioLang's readers could not start in this browser" + (e && e.message ? " (" + e.message + ")" : "") + ".");
    };
    worker.onmessageerror = function() {
      failAll("BioLang's readers sent back something the page could not read.");
    };
    return worker;
  }

  // Ask the worker: op is bcf, cram, r or cells; files are the File objects
  // it may read, by the names the arguments use.
  function ask(op, files, args) {
    return new Promise(function(resolve, reject) {
      var id = nextId++;
      waiting[id] = { resolve: resolve, reject: reject };
      try {
        start().postMessage({ id: id, op: op, files: files, args: args });
      } catch (e) {
        delete waiting[id];
        reject(e);
      }
    });
  }

  // A BCF as VCF text or a CRAM as SAM text, piece by piece, as BioPeek
  // reads a large compressed file: { next() -> { text, done, frac }, cancel }.
  // args: name, and for a CRAM reference and region; size is the file's, for
  // how far through it each piece is.
  var PIECE = 4 * 1024 * 1024;
  // sitesOnly(): from then on a BCF's records end after INFO (as bcftools
  // view -G), for counting and whole-file figures, which read only the first
  // eight columns: no genotypes are written for them.
  function pieces(kind, files, args, size) {
    var closed = false, sites = false, end = { text: "", done: true, frac: 1 };
    var opened = ask("pieces_open", files, Object.assign({ kind: kind }, args)), by = started;
    function close() {
      if (closed) return;
      closed = true;
      // a stream of a worker that has failed went with it
      opened.then(function(n) { return worker && by === started ? ask("pieces_close", null, { id: n }) : null; }).catch(function() {});
    }
    return {
      next: function() {
        if (closed) return Promise.resolve(end);
        return opened.then(function(n) {
          // cancelled while it opened: nothing more is read
          return closed ? end : ask("pieces_next", null, { id: n, chars: PIECE, sites: sites });
        }).then(function(r) {
          if (r === end) return end;
          if (r.done) close();
          return { text: r.text, done: r.done, frac: r.done ? 1 : Math.min(1, r.bytes / Math.max(1, size)), records: r.records };
        }, function(e) { close(); throw e; });
      },
      cancel: close,
      sitesOnly: kind === "bcf" ? function() { sites = true; } : null
    };
  }

  var HDF5 = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

  function startsWith(b, bytes) {
    for (var i = 0; i < bytes.length; i++) if (b[i] !== bytes[i]) return false;
    return true;
  }

  // Which of these readers a file is for, from its first bytes and name;
  // null for none. A BCF, .rds or .RData is usually gzip inside, so for
  // those the name decides once the bytes say gzip.
  function kindOf(name, b) {
    var gz = b[0] === 0x1f && b[1] === 0x8b;
    if (startsWith(b, [0x42, 0x43, 0x46, 0x02]) || (gz && /\.bcf$/i.test(name))) return "bcf";
    if (startsWith(b, [0x43, 0x52, 0x41, 0x4d])) return "cram";
    if (startsWith(b, HDF5)) return /\.h5ad$/i.test(name) ? "h5ad" : "h5";
    // RDX2/RDX3 (as R saves by default), and RDA (text) or RDB (binary),
    // which the reader names when it cannot read them
    if (/^RD[XAB][23]\n$/.test(String.fromCharCode(b[0], b[1], b[2], b[3], b[4])) || (gz && /\.(rdata|rda)$/i.test(name))) return "rdata";
    if (/\.rds$/i.test(name) && (gz || startsWith(b, [0x58, 0x0a]) || startsWith(b, [0x42, 0x0a]) || startsWith(b, [0x41, 0x0a]))) return "rds";
    return null;
  }

  // A CRAM's companions among the files opened with it: its .crai, and a
  // FASTA with its .fai (the reference it was written against).
  function cramCompanions(cram, all) {
    var lower = function(f) { return f.name.toLowerCase(); };
    var crai = all.filter(function(f) { var n = lower(f); return n === lower(cram) + ".crai" || n === lower(cram).replace(/\.cram$/, "") + ".crai"; })[0] || null;
    var fais = all.filter(function(f) { return /\.fai$/i.test(f.name); });
    var fasta = null, fai = null;
    all.forEach(function(f) {
      if (fasta || !/\.(fa|fasta|fna|fas)$/i.test(f.name)) return;
      var index = fais.filter(function(x) { return lower(x) === lower(f) + ".fai"; })[0];
      if (index) { fasta = f; fai = index; }
    });
    return { crai: crai, fasta: fasta, fai: fai };
  }

  root.BioPeekReaders = { kindOf: kindOf, ask: ask, pieces: pieces, cramCompanions: cramCompanions };
})(typeof window !== "undefined" ? window : this);
