// Matrix Market count matrices, as Cell Ranger writes them (matrix.mtx with
// barcodes.tsv and features.tsv, or genes.tsv before Cell Ranger 3): read a
// piece at a time, keeping only each cell's and each gene's totals, so a
// matrix of any size fits. A row per cell (barcode): total counts, genes
// with a count, and the share of counts in mitochondrial genes (names
// starting MT-, as in the Scanpy and Seurat tutorials) and ribosomal
// protein genes (RPS, RPL), with the column names of Scanpy's
// calculate_qc_metrics. scripts/check-mtx.mjs compares them with SciPy.
(function(root) {
  "use strict";

  // The matrix, line by line: push(text) as it is read, then end().
  // groups: { mt, ribo } flags per gene, to sum each cell's counts in them
  // Rows (genes or peaks) and columns (cells) at most: each takes a few
  // numbers, and the table a row per cell
  var MOST_ROWS = 20000000, MOST_COLS = 20000000;

  function reader(groups) {
    var st = { header: null, rows: 0, cols: 0, nnz: 0, seen: 0, stored: 0, sizeRead: false, carry: "", problems: [], lineNo: 0, symmetric: false, pattern: false };
    var cellSum = null, cellGenes = null, geneSum = null, geneCells = null, cellMt = null, cellRibo = null;
    var mtF = groups && groups.mt, riboF = groups && groups.ribo;
    function line(l) {
      st.lineNo++;
      if (!st.header) {
        if (!/^%%MatrixMarket\s+matrix\s+coordinate\s+(real|integer|pattern)\s+(general|symmetric)/i.test(l)) {
          throw new Error(/^%%MatrixMarket/i.test(l) ? "This Matrix Market file is not a coordinate (sparse) matrix: " + l.trim() : "Not a Matrix Market file: the first line is not %%MatrixMarket");
        }
        st.header = l.trim();
        st.pattern = /pattern/i.test(l);
        st.symmetric = /symmetric/i.test(l);
        return;
      }
      if (!st.sizeRead) {
        if (l.charAt(0) === "%" || !l.trim()) return;
        var s = l.trim().split(/\s+/).map(Number);
        st.rows = s[0]; st.cols = s[1]; st.nnz = s[2];
        if (!(Number.isInteger(st.rows) && Number.isInteger(st.cols) && Number.isInteger(st.nnz) && st.rows >= 0 && st.cols >= 0 && st.nnz >= 0)) throw new Error("The size line is not three whole numbers: " + l.trim());
        // a total per row and per column is kept: past these the page would run out of memory
        if (st.rows > MOST_ROWS || st.cols > MOST_COLS) throw new Error("The matrix is " + st.rows.toLocaleString("en-US") + " by " + st.cols.toLocaleString("en-US") + "; BioPeek reads up to " + MOST_ROWS.toLocaleString("en-US") + " rows (genes) and " + MOST_COLS.toLocaleString("en-US") + " columns (cells).");
        if (st.symmetric && st.rows !== st.cols) throw new Error("The matrix is marked symmetric but is " + st.rows.toLocaleString("en-US") + " by " + st.cols.toLocaleString("en-US") + ": a symmetric matrix is square.");
        cellSum = new Float64Array(st.cols); cellGenes = new Int32Array(st.cols);
        geneSum = new Float64Array(st.rows); geneCells = new Int32Array(st.rows);
        if (groups) { cellMt = new Float64Array(st.cols); cellRibo = new Float64Array(st.cols); }
        if (groups && mtF.length !== st.rows) { mtF = riboF = null; cellMt = cellRibo = null; }
        st.sizeRead = true;
        return;
      }
      // i j value, by hand: this runs once per entry
      var n = l.length, p = 0, i = 0, j = 0, c;
      while (p < n && ((c = l.charCodeAt(p)) === 32 || c === 9)) p++;
      if (p >= n) return;
      while (p < n && (c = l.charCodeAt(p)) >= 48 && c <= 57) { i = i * 10 + c - 48; p++; }
      while (p < n && ((c = l.charCodeAt(p)) === 32 || c === 9)) p++;
      while (p < n && (c = l.charCodeAt(p)) >= 48 && c <= 57) { j = j * 10 + c - 48; p++; }
      var v = 1;
      if (!st.pattern) {
        while (p < n && ((c = l.charCodeAt(p)) === 32 || c === 9)) p++;
        var start = p, whole = 0, simple = true;
        while (p < n && (c = l.charCodeAt(p)) > 32) { if (c >= 48 && c <= 57) whole = whole * 10 + c - 48; else simple = false; p++; }
        // no value at all is not a 0
        v = p === start ? NaN : simple ? whole : parseFloat(l.substring(start, p));
      }
      if (i < 1 || j < 1 || i > st.rows || j > st.cols || !isFinite(v)) {
        if (st.problems.length < 5) st.problems.push("Line " + st.lineNo + " is not an entry inside the matrix: " + l.trim().slice(0, 60));
        return;
      }
      st.seen++; st.stored++;
      add(i - 1, j - 1, v);
      // the other half of a symmetric matrix, which the file leaves out
      if (st.symmetric && i !== j) { add(j - 1, i - 1, v); st.stored++; }
    }
    function add(g, cell, v) {
      cellSum[cell] += v; geneSum[g] += v;
      if (v !== 0) { cellGenes[cell]++; geneCells[g]++; }
      if (mtF) { if (mtF[g]) cellMt[cell] += v; if (riboF[g]) cellRibo[cell] += v; }
    }
    return {
      push: function(text) {
        var all = st.carry + text, from = 0, nl;
        while ((nl = all.indexOf("\n", from)) !== -1) {
          var l = all.substring(from, nl);
          if (l.charCodeAt(l.length - 1) === 13) l = l.slice(0, -1);
          line(l);
          from = nl + 1;
        }
        st.carry = all.substring(from);
      },
      end: function() {
        if (st.carry) { line(st.carry); st.carry = ""; }
        if (!st.sizeRead) throw new Error("The matrix has no size line");
        if (st.seen !== st.nnz) st.problems.push("The size line says " + st.nnz.toLocaleString("en-US") + " entries; " + st.seen.toLocaleString("en-US") + " were read" + (st.seen < st.nnz ? ": the file may be cut short." : "."));
        return { rows: st.rows, cols: st.cols, nnz: st.nnz, entries: st.seen, stored: st.stored, header: st.header, cellSum: cellSum, cellGenes: cellGenes, geneSum: geneSum, geneCells: geneCells, problems: st.problems,
          groupSums: cellMt ? { mt: cellMt, ribo: cellRibo } : null };
      },
      progress: function() { return st.nnz ? st.seen / st.nnz : 0; }
    };
  }

  // barcodes.tsv: one per line. features.tsv: id, name, type; genes.tsv: id, name
  function lines(text) { var l = text.split(/\r?\n/); if (l.length && l[l.length - 1] === "") l.pop(); return l; }
  function features(text) {
    return lines(text).map(function(l) { var w = l.split("\t"); return { id: w[0], name: w[1] === undefined ? w[0] : w[1], type: w[2] || "" }; });
  }

  // The table and figures. m: from end(); cells: barcodes or null; genes:
  // features or null
  function summarise(m, cells, genes) {
    var problems = m.problems.slice();
    if (cells && cells.length !== m.cols) { problems.push("barcodes has " + cells.length.toLocaleString("en-US") + " lines for the matrix's " + m.cols.toLocaleString("en-US") + " columns, so it is not used."); cells = null; }
    if (genes && genes.length !== m.rows) { problems.push("The features file has " + genes.length.toLocaleString("en-US") + " lines for the matrix's " + m.rows.toLocaleString("en-US") + " rows, so it is not used."); genes = null; }
    // Mitochondrial and ribosomal protein genes, by name
    var mt = new Uint8Array(m.rows), ribo = new Uint8Array(m.rows), anyMt = false, anyRibo = false;
    if (genes) genes.forEach(function(g, k) {
      if (/^MT-/i.test(g.name)) { mt[k] = 1; anyMt = true; }
      if (/^RP[SL]/i.test(g.name)) { ribo[k] = 1; anyRibo = true; }
    });
    var cellMt = m.groupSums ? m.groupSums.mt : null, cellRibo = m.groupSums ? m.groupSums.ribo : null;
    var columns = ["barcode", "total_counts", "n_genes_by_counts"], types = ["str", "num", "num"];
    if (cellMt && anyMt) { columns.push("pct_counts_mt"); types.push("num"); }
    if (cellRibo && anyRibo) { columns.push("pct_counts_ribo"); types.push("num"); }
    var rows = new Array(m.cols), round = function(v) { return Math.round(v * 10000) / 10000; };
    for (var c = 0; c < m.cols; c++) {
      var r = [cells ? cells[c] : "cell " + (c + 1), m.cellSum[c], m.cellGenes[c]], t = m.cellSum[c];
      if (cellMt && anyMt) r.push(t ? round(100 * cellMt[c] / t) : 0);
      if (cellRibo && anyRibo) r.push(t ? round(100 * cellRibo[c] / t) : 0);
      rows[c] = r;
    }
    var median = function(arr) {
      var a = Array.prototype.slice.call(arr).sort(function(x, y) { return x - y; }), n = a.length;
      return !n ? 0 : n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
    };
    var total = 0, detected = 0;
    for (var g = 0; g < m.rows; g++) { total += m.geneSum[g]; if (m.geneCells[g]) detected++; }
    var fmt = function(v) { return Number(v).toLocaleString("en-US"); };
    var stats = {};
    stats["Cells (barcodes)"] = fmt(m.cols);
    stats[genes && genes.some(function(x) { return x.type && x.type !== "Gene Expression"; }) ? "Features" : "Genes"] = fmt(m.rows);
    stats["Non-zero entries"] = fmt(m.entries);
    // a symmetric file lists one half: the entries of the whole matrix count here
    var stored = m.stored !== undefined ? m.stored : m.entries;
    stats["Sparsity"] = (m.rows * m.cols ? (100 * (1 - stored / (m.rows * m.cols))).toFixed(2) : "0") + "% zeros";
    stats["Total counts"] = fmt(total);
    stats["Median counts per cell"] = fmt(median(m.cellSum));
    stats["Median genes per cell"] = fmt(median(m.cellGenes));
    stats["Genes detected (in any cell)"] = fmt(detected);
    if (genes) {
      var kinds = Object.create(null); // keyed by the file's type names, so none is a built-in
      genes.forEach(function(x) { if (x.type) kinds[x.type] = (kinds[x.type] || 0) + 1; });
      if (Object.keys(kinds).length > 1) stats["Feature types"] = Object.keys(kinds).map(function(k) { return k + " " + fmt(kinds[k]); }).join(", ");
    }
    // The genes with the most counts, as Scanpy's highest_expr_genes ranks them
    var order = [];
    for (g = 0; g < m.rows; g++) order.push(g);
    order.sort(function(a, b) { return m.geneSum[b] - m.geneSum[a] || a - b; });
    var top = order.slice(0, 20).map(function(k) { return { name: genes ? genes[k].name : "gene " + (k + 1), total: m.geneSum[k], cells: m.geneCells[k], share: total ? 100 * m.geneSum[k] / total : 0 }; });
    if (!cells) problems.push("Open barcodes.tsv(.gz) together with the matrix to see the cells' barcodes.");
    if (!genes) problems.push("Open features.tsv(.gz) (or genes.tsv) together with the matrix for gene names and the mitochondrial share.");
    return { columns: columns, colTypes: types, rows: rows, stats: stats, warnings: problems, top: top, mtNames: anyMt, riboNames: anyRibo };
  }

  function groupsOf(genes) {
    if (!genes) return null;
    var mt = new Uint8Array(genes.length), ribo = new Uint8Array(genes.length), any = false;
    genes.forEach(function(g, k) { if (/^MT-/i.test(g.name)) { mt[k] = 1; any = true; } if (/^RP[SL]/i.test(g.name)) { ribo[k] = 1; any = true; } });
    return any ? { mt: mt, ribo: ribo } : null;
  }

  // Which of several files are a matrix and its barcodes and features
  function isMatrixName(name) { return /\.mtx(\.gz)?$/i.test(name); }
  function isBarcodes(name) { return /(^|[\\/_.-])barcodes\.tsv(\.gz)?$/i.test(name); }
  function isFeatures(name) { return /(^|[\\/_.-])(features|genes)\.tsv(\.gz)?$/i.test(name); }

  var api = { reader: reader, features: features, lines: lines, summarise: summarise, groupsOf: groupsOf,
    isMatrixName: isMatrixName, isBarcodes: isBarcodes, isFeatures: isFeatures };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekMtx = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
