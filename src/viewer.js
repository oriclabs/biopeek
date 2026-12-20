(function() {
  "use strict";

  // BioPeek's pure logic lives in viewer-core.js, loaded before this file, so
  // the unit tests run the same code as the viewer.
  var core = window.BioPeekCore;
  var FORMAT_MAP = core.FORMAT_MAP;
  var expandIUPAC = core.expandIUPAC;
  var validateParsed = core.validateParsed;
  var safeMin = core.safeMin;
  var safeMax = core.safeMax;
  var detectFormatFromName = core.detectFormatFromName;
  var detectFormat = core.detectFormat;
  var detectSeqType = core.detectSeqType;
  var parseFasta = core.parseFasta;
  var vcfVariantStats = core.vcfVariantStats;
  var bedCoveredBases = core.bedCoveredBases;
  var fastaStats = core.fastaStats;
  var proteinStats = core.proteinStats;
  var countKmers = core.countKmers;
  var gcWindowPoints = core.gcWindowPoints;
  var BamReader = window.BioPeekBam; // bam.js and tracks.js are loaded before this file
  var Tracks = window.BioPeekTracks;
  var Structure = window.BioPeekStructure; // structure.js
  var Abif = window.BioPeekAbif; // abif.js: Sanger trace files
  var Tabix = window.BioPeekTabix; // tabix.js: .tbi and .csi region reads
  var Compare = window.BioPeekCompare; // compare.js: files side by side
  var Intersect = window.BioPeekIntersect; // intersect.js: what two files share
  var Bbi = window.BioPeekBbi; // bbi.js: bigWig and bigBed
  var Trace = window.BioPeekTrace; // trace.js: their chromatogram
  var Msa = window.BioPeekMsa; // msa.js: multiple sequence alignments
  var Tree = window.BioPeekTree; // tree.js: Newick and Nexus trees
  var Hits = window.BioPeekHits; // hits.js: PAF and BLAST tabular
  var Xlsx = window.BioPeekXlsx; // xlsx.js: Excel workbooks
  var Parquet = window.BioPeekParquet; // parquet.js (with zstd.js)
  var Readers = window.BioPeekReaders; // readers.js: BCF, CRAM, h5ad, 10x .h5 and R files, in BioLang
  var Zstd = window.BioPeekZstd; // zstd.js: Zstandard
  var Mtx = window.BioPeekMtx; // mtx.js: 10x count matrices
  // .zst files are decompressed whole in the page: up to 200 MB of them,
  // up to 1 GB once decompressed
  var ZST_MOST = 200 * 1048576, ZST_OUT_MOST = 1024 * 1048576;
  var Metrics = window.BioPeekMetrics; // metrics.js: what each figure means
  var Plots = window.BioPeekPlots; // plots.js: volcano, MA, Manhattan, QQ
  var Tables = window.BioPeekTableCharts; // tablecharts.js: groups, correlation, clustering
  var Scatter = window.BioPeekScatter; // scatter.js

  // Saved settings. A browser can refuse storage outright (private windows,
  // blocked site data) and what is stored can be damaged; neither may stop
  // the viewer from starting, so a setting that cannot be read is its default
  // and one that cannot be written is kept for this visit only.
  function guarded(area) {
    return {
      get: function(key) {
        try { return window[area].getItem(key); } catch (e) { return null; }
      },
      // true when kept; false when the browser refused (no room, or storage off)
      set: function(key, value) {
        try { window[area].setItem(key, value); return true; } catch (e) { return false; }
      },
      remove: function(key) {
        try { window[area].removeItem(key); } catch (e) { /* nothing to remove */ }
      },
      json: function(key, fallback) {
        try {
          var value = JSON.parse(window[area].getItem(key) || "null");
          return value && typeof value === "object" ? value : fallback;
        } catch (e) { return fallback; }
      }
    };
  }
  var store = guarded("localStorage");     // kept between visits
  var tabStore = guarded("sessionStorage"); // kept until the tab closes

  // ── State ──────────────────────────────────────────────────────
  var files = [];         // [{name, format, size, text, parsed, stats}]
  var activeTab = -1;
  var currentView = "table";
  var sortCol = -1;
  var sortAsc = true;
  var sortCols = []; // [{col, asc}] for multi-column sort (Feature 7)
  var searchTerm = "";
  var colFilters = {}; // {colIndex: Set of allowed values}
  var regionFilter = null; // {col, name, start, end} asked for in the coordinate box
  var rowDetailEnabled = store.get("vw-row-detail") === "1"; // default off
  var bookmarkedRows = {}; // {tabIdx: Set of rowIdx}
  var bookmarkMode = false;
  var pinColumnsMode = false;
  var pinnedCols = new Set(); // Feature 4: per-column pinning
  var motifTerm = ""; // regex pattern for sequence motif search

  var seqColorEnabled = store.get("vw-seq-color") !== "0"; // default on
  var tabSortState = {}; // {tabIdx: {col, asc}}
  var modifiedCells = new Set(); // Feature 18: "rowIdx:colIdx" strings
  var savedViews = store.json("vw-saved-views", {}); // Feature 9
  var wasm = null;
  var wasmLoading = false;
  var wasmQueue = [];
  // Tests set lower sizes, to read small files in part.
  var MAX_PREVIEW = window.BIOPEEK_MAX_PREVIEW || 50 * 1024 * 1024; // 50 MB text preview limit
  var pageSize = 100;   // rows per page (pagination)
  var currentPage = 0;  // current page index
  var hiddenCols = {};  // {tabIdx: Set of colIndex}
  var heatmapCols = {}; // {colIndex: {min, max, enabled}}
  var heatmapGlobal = store.get("vw-heatmap") !== "0"; // default on
  var groupByCol = -1;  // column index for row grouping (-1 = off)
  var highlightRule = null; // {col, op, value} for conditional row highlighting
  var undoStack = []; // state snapshots for undo
  var cellNavRow = -1; // keyboard cell navigation
  var cellNavCol = -1;
  var showMinimap = false; // row density minimap off by default
  var isFullscreen = false; // Feature 5: fullscreen mode
  var showRowNumbers = true; // Feature 6: row number toggle
  var textWrap = false; // Feature 10: text wrap toggle
  var formatNumbers = true; // numbers with separators; the 1,234 button turns them off
  var regexSearch = false; // Feature 16: regex search mode
  var splitViewMode = false; // Feature 19: split view (dual tab panes)
  var splitViewTab = -1; // Feature 19: right pane tab index
  var bookmarkFilterActive = false; // Feature 17: show only starred rows

  // ── History DB (IndexedDB) ───────────────────────────────────────
  var HistoryDB = (function() {
    var DB_NAME = "BioPeekHistory";
    var DB_VERSION = 1;
    var STORE_NAME = "files";
    var MAX_ENTRIES = 50; // the newest; older ones drop off
    var SESSION_LIMIT = 5 * 1024 * 1024; // 5 MB — store content for files under this

    var dbPromise = null;

    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function(resolve, reject) {
        var req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function(e) {
          var db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            var store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
            store.createIndex("date", "date", { unique: false });
          }
        };
        req.onsuccess = function() { resolve(req.result); };
        req.onerror = function() { reject(req.error); };
      });
      return dbPromise;
    }

    // An entry takes the place of the ones the same file had before. An id is
    // the file's name and the time, so only entries of that name are read.
    function addEntry(entry) {
      return open().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readwrite");
          var store = tx.objectStore(STORE_NAME);
          store.openCursor(IDBKeyRange.bound(entry.name + "_", entry.name + "_\uffff")).onsuccess = function(e) {
            var cursor = e.target.result;
            if (!cursor) { store.put(entry); return; }
            if (core.sameRecent(cursor.value, entry)) cursor.delete();
            cursor.continue();
          };
          tx.oncomplete = function() { pruneOld(db).then(resolve); };
          tx.onerror = function() { reject(tx.error); };
        });
      });
    }

    function pruneOld(db) {
      return new Promise(function(resolve) {
        var tx = db.transaction(STORE_NAME, "readwrite");
        var store = tx.objectStore(STORE_NAME);
        var idx = store.index("date");
        var all = [];
        idx.openCursor().onsuccess = function(e) {
          var cursor = e.target.result;
          if (cursor) { all.push(cursor.value.id); cursor.continue(); }
          else {
            if (all.length > MAX_ENTRIES) {
              // all is sorted by date asc — remove oldest
              var toRemove = all.slice(0, all.length - MAX_ENTRIES);
              toRemove.forEach(function(id) { store.delete(id); });
            }
            resolve();
          }
        };
      });
    }

    function getAll() {
      return open().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readonly");
          var store = tx.objectStore(STORE_NAME);
          var req = store.getAll();
          req.onsuccess = function() {
            var results = req.result || [];
            results.sort(function(a, b) { return b.date - a.date; });
            resolve(results);
          };
          req.onerror = function() { reject(req.error); };
        });
      });
    }

    function getById(id) {
      return open().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readonly");
          var req = tx.objectStore(STORE_NAME).get(id);
          req.onsuccess = function() { resolve(req.result || null); };
          req.onerror = function() { reject(req.error); };
        });
      });
    }

    function remove(id) {
      return open().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = function() { resolve(); };
          tx.onerror = function() { reject(tx.error); };
        });
      });
    }

    function clearAll() {
      return open().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(STORE_NAME, "readwrite");
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = function() { resolve(); };
          tx.onerror = function() { reject(tx.error); };
        });
      });
    }

    return { open: open, addEntry: addEntry, getAll: getAll, getById: getById, remove: remove, clearAll: clearAll, SESSION_LIMIT: SESSION_LIMIT, MAX_ENTRIES: MAX_ENTRIES };
  })();

  // Where a file came from on disk, when the browser says (Chrome and Edge,
  // for a file dropped or opened with the installed app): a recent file too
  // large to keep then opens from there again, after the browser asks once.
  // By name, to a promise of the handle.
  var diskHandles = (function() {
    var byName = new Map();
    function note(name, handle) { if (name && handle) byName.set(name, Promise.resolve(handle).catch(function() { return null; })); }
    function fromDrop(dt) {
      Array.from(dt.items || []).forEach(function(item) {
        if (item.kind !== "file" || typeof item.getAsFileSystemHandle !== "function") return;
        var file = item.getAsFile();
        if (file) note(file.name, item.getAsFileSystemHandle().then(function(h) { return h && h.kind === "file" ? h : null; }));
      });
    }
    // A decompressed file keeps its .gz, .bgz or .zst handle
    function of(name) {
      return byName.get(name) || byName.get(name + ".gz") || byName.get(name + ".bgz") || byName.get(name + ".zst") || Promise.resolve(null);
    }
    // The file again, or why not: "denied" when the person said no,
    // "gone" when it is not there any more
    function reopen(handle) {
      var ask = handle.queryPermission ? handle.queryPermission({ mode: "read" }) : Promise.resolve("granted");
      return ask.then(function(state) {
        return state === "granted" || !handle.requestPermission ? state : handle.requestPermission({ mode: "read" });
      }).then(function(state) {
        if (state !== "granted") throw new Error("denied");
        return handle.getFile().catch(function() { throw new Error("gone"); });
      });
    }
    return { note: note, fromDrop: fromDrop, of: of, reopen: reopen };
  })();

  // ── DOM refs ───────────────────────────────────────────────────
  var dropZone = document.getElementById("vw-drop-zone");
  var workspace = document.getElementById("vw-workspace");
  var tabsEl = document.getElementById("vw-tabs");
  var addTabBtn = document.getElementById("vw-add-tab");
  var contentEl = document.getElementById("vw-content");
  var searchInput = document.getElementById("vw-search");
  var formatChip = document.getElementById("vw-format-chip");
  var countChip = document.getElementById("vw-count-chip");
  var sizeChip = document.getElementById("vw-size-chip");
  var footerRows = document.getElementById("vw-footer-rows");
  var footerFilter = document.getElementById("vw-footer-filter");
  var footerParse = document.getElementById("vw-footer-parse-time");
  var fileInput = document.getElementById("vw-file-input");
  var openBtn = document.getElementById("vw-open-btn");

  // ── Format detection ───────────────────────────────────────────

  // Stage 0: Extension-based rejection for non-data text files
  var REJECT_EXTS = {
    // Source code / scripts
    bl: "BioLang script", py: "Python script", r: "R script", rb: "Ruby script",
    js: "JavaScript", ts: "TypeScript", jsx: "JSX", tsx: "TSX",
    rs: "Rust source", go: "Go source", java: "Java source", kt: "Kotlin source",
    cpp: "C++ source", c: "C source", h: "C/C++ header", hpp: "C++ header",
    cs: "C# source", swift: "Swift source", scala: "Scala source",
    sh: "Shell script", bash: "Bash script", zsh: "Zsh script", ps1: "PowerShell script",
    pl: "Perl script", lua: "Lua script", jl: "Julia source",
    // Markup / config
    html: "HTML file", htm: "HTML file", xml: "XML file", svg: "SVG image",
    css: "CSS stylesheet", scss: "SCSS stylesheet", less: "LESS stylesheet",
    json: "JSON file", yaml: "YAML file", yml: "YAML file", toml: "TOML file",
    ini: "INI config", cfg: "Config file", conf: "Config file",
    // Documents
    md: "Markdown document", rst: "reStructuredText", tex: "LaTeX document",
    log: "Log file",
    // Compiled / build
    lock: "Lock file", sum: "Checksum file",
    wasm: "WebAssembly binary", o: "Object file", a: "Archive",
    exe: "Executable", dll: "DLL", so: "Shared library", dylib: "Dynamic library"
  };

  // Known bioinformatics data extensions (allowed even if not in FORMAT_MAP directly)
  var BIO_EXTS = {
    fa: 1, fna: 1, faa: 1, fasta: 1, fq: 1, fastq: 1, ab1: 1, abi: 1, fsa: 1, bw: 1, bigwig: 1, bb: 1, bigbed: 1,
    vcf: 1, bed: 1, gff: 1, gff3: 1, gtf: 1,
    csv: 1, tsv: 1, sam: 1, txt: 1, dat: 1, tab: 1,
    gb: 1, gbk: 1, gbff: 1, genbank: 1, embl: 1, aln: 1, clustal: 1, clw: 1, sto: 1, sth: 1, stk: 1, stockholm: 1, afa: 1, afasta: 1, fas: 1, mfa: 1,
    xlsx: 1, xlsm: 1, parquet: 1, pq: 1, zst: 1, paf: 1, blast: 1, blastn: 1, blastp: 1, blastx: 1, tblastn: 1, tblastx: 1, m8: 1, b6: 1, outfmt6: 1, outfmt7: 1, blast6: 1, blast7: 1,
    nwk: 1, newick: 1, tree: 1, tre: 1, treefile: 1, nex: 1, nexus: 1, nxs: 1, contree: 1,
    maf: 1, wig: 1, bedgraph: 1, bdg: 1, narrowpeak: 1, broadpeak: 1, psl: 1, chain: 1, axt: 1,
    pdb: 1, mol: 1, sdf: 1, sd: 1, mol2: 1, mtx: 1, phr: 1, nhr: 1, qual: 1,
    bcf: 1, cram: 1, h5ad: 1, h5: 1, rds: 1, rdata: 1, rda: 1
  };


  function checkExtension(name) {
    var ext = (name.match(/\.([^.]+)$/) || [,""])[1].toLowerCase();
    if (BIO_EXTS[ext] || FORMAT_MAP[ext]) return null; // known data format
    var desc = REJECT_EXTS[ext];
    if (desc) return { reason: desc, hint: "BioPeek is for bioinformatics data files (FASTA, FASTQ, VCF, BED, GFF, SAM, CSV, TSV).\nThis appears to be a " + desc.toLowerCase() + "." };
    return null; // unknown extension — allow and let content detection handle it
  }

  // Stage 1: Magic byte detection for binary files (called on raw ArrayBuffer)
  // Returns {ok:true} for text files, or {ok:false, reason, hint} for binary/unsupported
  function checkMagicBytes(bytes, name) {
    if (bytes.length < 4) return { ok: true }; // too small to check
    var b = new Uint8Array(bytes.slice(0, 16));

    // Gzip / BGZF (covers .gz, .bgz, .bam)
    if (b[0] === 0x1F && b[1] === 0x8B) {
      var ext = (name.match(/\.([^.]+?)(?:\.gz)?$/i) || [,""])[1].toLowerCase();
      if (ext === "bcf") {
        return { ok: false, reason: "BCF (binary variant)", hint: "BCF is the binary equivalent of VCF. Convert for viewing:\n\n  bcftools view file.bcf > file.vcf\n\nFor a specific region:\n  bcftools view file.bcf chr1:1000-50000 > region.vcf" };
      }
      // Allow gzipped text files — will be decompressed in browser
      return { ok: true, gzipped: true };
    }

    // BAM's own marker with no compression around it, as some pipes write
    if (b[0] === 0x42 && b[1] === 0x41 && b[2] === 0x4D && b[3] === 0x01) {
      return { ok: false, reason: "Uncompressed BAM", hint: "BioPeek reads BAM in its usual compressed form. Compress it first:\n\n  samtools view -b file.bam > compressed.bam" };
    }

    // Indexes: "BAI\1" is handled before this; the others have no use here
    if ((b[0] === 0x43 && b[1] === 0x53 && b[2] === 0x49 || b[0] === 0x54 && b[1] === 0x42 && b[2] === 0x49) && b[3] === 0x01) {
      return { ok: false, reason: "Index file", hint: "BioPeek uses .bai indexes, with their BAM file. Make one with:\n\n  samtools index file.bam" };
    }

    // BCF magic: "BCF\2"
    if (b[0] === 0x42 && b[1] === 0x43 && b[2] === 0x46) {
      return { ok: false, reason: "BCF (binary variant)", hint: "BCF is the binary equivalent of VCF. Convert for viewing:\n\n  bcftools view file.bcf > file.vcf\n\nFor a specific region:\n  bcftools view file.bcf chr1:1000-50000 > region.vcf" };
    }

    // CRAM magic: "CRAM"
    if (b[0] === 0x43 && b[1] === 0x52 && b[2] === 0x41 && b[3] === 0x4D) {
      return { ok: false, reason: "CRAM (compressed alignment)", hint: "CRAM is a highly compressed alignment format. Convert to SAM:\n\n  samtools view -h -T ref.fa file.cram > file.sam\n\nNote: CRAM requires the reference FASTA used during alignment.\n\nFor a specific region:\n  samtools view -h -T ref.fa file.cram chr1:1000-50000 > region.sam" };
    }

    // PDF: "%PDF"
    if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) {
      return { ok: false, reason: "PDF document", hint: "This is a PDF file, not a bioinformatics data file." };
    }

    // ZIP / XLSX / DOCX: "PK\x03\x04"
    if (b[0] === 0x50 && b[1] === 0x4B && b[2] === 0x03 && b[3] === 0x04) {
      var ext = (name.match(/\.([^.]+)$/) || [,""])[1].toLowerCase();
      if (ext === "xls") {
        return { ok: false, reason: "Older Excel spreadsheet (.xls)", hint: "BioPeek reads .xlsx workbooks. Save this one as .xlsx (or CSV) in Excel, then open it here." };
      }
      if (ext === "docx" || ext === "doc") {
        return { ok: false, reason: "Word document", hint: "This is a Word file, not a data file." };
      }
      return { ok: false, reason: "ZIP archive", hint: "Extract the archive first, then drop individual files." };
    }

    // PNG: "\x89PNG"
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) {
      return { ok: false, reason: "PNG image", hint: "This is an image file, not a data file." };
    }

    // JPEG: "\xFF\xD8\xFF"
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) {
      return { ok: false, reason: "JPEG image", hint: "This is an image file, not a data file." };
    }

    // GIF: "GIF8"
    if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
      return { ok: false, reason: "GIF image", hint: "This is an image file, not a data file." };
    }

    // BZ2: "BZ"
    if (b[0] === 0x42 && b[1] === 0x5A && b[2] === 0x68) {
      return { ok: false, reason: "Bzip2 compressed", hint: "Decompress first: bunzip2 file.bz2" };
    }

    // XZ: "\xFD7zXZ"
    if (b[0] === 0xFD && b[1] === 0x37 && b[2] === 0x7A && b[3] === 0x58 && b[4] === 0x5A) {
      return { ok: false, reason: "XZ compressed", hint: "Decompress first: unxz file.xz" };
    }

    // Zstandard: "\x28\xB5\x2F\xFD" (opened before this check, up to ZST_MOST)
    if (b[0] === 0x28 && b[1] === 0xB5 && b[2] === 0x2F && b[3] === 0xFD) {
      return { ok: false, reason: "Zstandard file too large to decompress here", hint: "BioPeek decompresses .zst files of up to 200 MB in the page. Decompress this one first: unzstd file.zst" };
    }

    // SFF: ".sff"
    if (b[0] === 0x2E && b[1] === 0x73 && b[2] === 0x66 && b[3] === 0x66) {
      return { ok: false, reason: "SFF (Standard Flowgram Format)", hint: "Convert to FASTQ: sff2fastq file.sff" };
    }

    // Check for high ratio of non-printable bytes (likely binary)
    var nonPrint = 0;
    var check = Math.min(b.length, 16);
    for (var i = 0; i < check; i++) {
      if (b[i] < 9 || (b[i] > 13 && b[i] < 32 && b[i] !== 27)) nonPrint++;
    }
    if (nonPrint > check * 0.3) {
      return { ok: false, reason: "Binary file", hint: "This appears to be a binary file. BioPeek supports text-based formats only." };
    }

    return { ok: true };
  }



  // ── Parsers ────────────────────────────────────────────────────


  // Four lines a read (@id, sequence, +, quality). Blank lines between
  // reads are passed over, and a line that does not start a read is
  // skipped on its own, so one bad line does not shift every read after it.
  function parseFastq(text) {
    var records = [], warnings = [];
    var lines = text.split("\n");
    var skipped = 0, unequal = 0, firstUnequal = null;
    var i = 0;
    while (i + 3 < lines.length) {
      var head = lines[i].trimEnd();
      if (!head) { i++; continue; }
      if (head.charAt(0) !== "@" || lines[i + 2].charAt(0) !== "+") { skipped++; i++; continue; }
      var id = head.substring(1).split(/\s/)[0];
      var seq = lines[i + 1].trimEnd();
      var qual = lines[i + 3].trimEnd();
      if (seq.length !== qual.length) {
        unequal++;
        if (!firstUnequal) firstUnequal = id + ": " + seq.length + " bases, " + qual.length + " qualities";
      }
      // avg_qual is a number (one decimal, as shown); the stats below
      // read the quality string itself, not this rounded figure.
      var q = readQuality(qual);
      records.push([id, seq.length, q.n ? Math.round(q.sum / q.n * 10) / 10 : 0, seq, qual]);
      i += 4;
    }
    if (unequal) warnings.push(unequal.toLocaleString() + (unequal === 1 ? " read has" : " reads have") + " a quality line of another length than its sequence (" + firstUnequal + "). The file is malformed; Biopython and samtools refuse such reads.");
    if (skipped) warnings.push(skipped.toLocaleString() + (skipped === 1 ? " line was" : " lines were") + " skipped: not part of a four-line read.");
    return {
      columns: ["id", "length", "avg_qual", "sequence", "quality"],
      colTypes: ["str", "num", "num", "seq", "qual"],
      rows: records, warnings: warnings,
      stats: fastqStatsOf(records)
    };
  }

  // A quality string's Phred sum, length and bases at Q20 and Q30 or more
  // (Phred+33).
  function readQuality(qual) {
    var sum = 0, q20 = 0, q30 = 0, n = qual.length;
    for (var j = 0; j < n; j++) {
      var q = qual.charCodeAt(j) - 33;
      sum += q;
      if (q >= 20) q20++;
      if (q >= 30) q30++;
    }
    return { sum: sum, n: n, q20: q20, q30: q30 };
  }

  // Quality over FASTQ rows [id, length, avg_qual, sequence, quality], from
  // the quality strings: each read's exact mean (not the rounded avg_qual),
  // and per-base Q20/Q30 as FastQC and seqkit count them.
  function fastqQualityOf(records) {
    var means = [], bases = 0, q20 = 0, q30 = 0;
    for (var i = 0; i < records.length; i++) {
      var q = readQuality(String(records[i][4] || ""));
      if (!q.n) continue;
      means.push(q.sum / q.n);
      bases += q.n; q20 += q.q20; q30 += q.q30;
    }
    var pct = function(part, whole) { return whole ? (part / whole * 100).toFixed(1) + "%" : "0%"; };
    return {
      means: means,
      meanQ: means.length ? means.reduce(function(a, b) { return a + b; }, 0) / means.length : 0,
      q20Bases: pct(q20, bases), q30Bases: pct(q30, bases),
      q20Reads: pct(means.filter(function(m) { return m >= 20; }).length, means.length),
      q30Reads: pct(means.filter(function(m) { return m >= 30; }).length, means.length)
    };
  }

  function fastqStatsOf(records) {
    var lens = records.map(function(r) { return r[1]; });
    var q = fastqQualityOf(records);
    return {
        "Reads": records.length,
        "Total bp": lens.reduce(function(a, b) { return a + b; }, 0),
        "Avg length": records.length ? Math.round(lens.reduce(function(a, b) { return a + b; }, 0) / records.length) : 0,
        "Min length": records.length ? safeMin(lens) : 0,
        "Max length": records.length ? safeMax(lens) : 0,
        "Mean quality": records.length ? q.meanQ.toFixed(1) : 0,
        "Q30 bases": q.q30Bases,
        "Q30+ reads": q.q30Reads
    };
  }

  // A number when the text is one written the way JavaScript writes it back,
  // so sorting is by value and exports keep the exact text; else the text
  // (such as "." for missing).
  function exactNumber(s) {
    var n = Number(s);
    return s !== "" && s !== undefined && String(n) === s ? n : s;
  }

  function parseVcf(text) {
    var rows = [];
    var lines = text.split("\n");
    var headerLine = null;
    var metaLines = 0, infoLines = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (!line) continue;
      if (line.substring(0, 2) === "##") { metaLines++; if (line.substring(0, 7) === "##INFO=") infoLines.push(line); continue; }
      if (line.charAt(0) === "#") { headerLine = line.substring(1).split("\t"); continue; }
      var parts = line.split("\t");
      if (parts.length < 8) continue;
      var row = [parts[0], parseInt(parts[1]), parts[2] || ".", parts[3], parts[4], exactNumber(parts[5]), parts[6], parts[7]];
      // FORMAT and the samples, kept as written. A record with fewer
      // columns than the header gets "." for each missing one.
      var width = headerLine ? headerLine.length : parts.length;
      for (var c = 8; c < width; c++) row.push(parts[c] === undefined || parts[c] === "" ? "." : parts[c]);
      rows.push(row);
    }
    var siteCols = ["CHROM", "POS", "ID", "REF", "ALT", "QUAL", "FILTER", "INFO"];
    var cols = headerLine ? headerLine.slice(0, 8) : siteCols.slice();
    var types = ["str", "num", "str", "seq", "seq", "num", "str", "str"];
    var width = headerLine ? headerLine.length : rows.reduce(function(m, r) { return Math.max(m, r.length); }, 8);
    for (var c = 8; c < width; c++) {
      cols.push(headerLine ? headerLine[c] : (c === 8 ? "FORMAT" : "SAMPLE" + (c - 8)));
      types.push("str");
    }
    rows.forEach(function(r) { while (r.length < width) r.push("."); });
    var samples = cols.slice(9);
    // vcfColumns: how many of the columns are the file's own (site fields,
    // FORMAT and samples); columns added later, such as INFO_ ones, come after.
    return { columns: cols, colTypes: types, rows: rows, stats: vcfStatsOf(rows, metaLines, samples), vcfColumns: width, vcfSamples: samples,
      vcfInfo: core.vcfInfoDefs(infoLines) };
  }

  function vcfStatsOf(rows, metaLines, samples) {
    var v = vcfVariantStats(rows);
    var stats = {
      "Variants": rows.length - v.refOnly, "SNPs": v.snps, "Indels": v.indels, "Other": v.other,
      "Ti/Tv ratio": v.tv ? (v.ti / v.tv).toFixed(2) : "N/A"
    };
    // gVCF and all-sites files list positions with no variant (ALT ".").
    if (v.refOnly) stats["No-variant records"] = v.refOnly;
    stats["Meta lines"] = metaLines;
    stats["Chromosomes"] = new Set(rows.map(function(r) { return r[0]; })).size;
    if (samples && samples.length) stats["Samples"] = samples.length;
    return stats;
  }

  // BED's relatives share its first three columns: bedGraph adds a value
  // per interval, and ENCODE narrowPeak/broadPeak add peak-call columns.
  // They stay format "bed" (export, Diff and the BED tools apply) with
  // parsed.subtype naming which one. Known from the file name, a track
  // line's type=, or for peaks the shape of the first data line.
  var BED_SUBTYPES = {
    bedgraph: { label: "bedGraph", columns: ["chrom", "start", "end", "value"], nums: [1, 2, 3] },
    narrowpeak: { label: "narrowPeak", columns: ["chrom", "start", "end", "name", "score", "strand", "signalValue", "pValue", "qValue", "peak"], nums: [1, 2, 4, 6, 7, 8, 9] },
    broadpeak: { label: "broadPeak", columns: ["chrom", "start", "end", "name", "score", "strand", "signalValue", "pValue", "qValue"], nums: [1, 2, 4, 6, 7, 8] }
  };

  function bedSubtype(text, name) {
    var n = String(name || "").toLowerCase().replace(/\.gz$/, "");
    if (/\.(bedgraph|bdg)$/.test(n)) return "bedgraph";
    if (/\.narrowpeak$/.test(n)) return "narrowpeak";
    if (/\.broadpeak$/.test(n)) return "broadpeak";
    var head = text.substring(0, 4000);
    var tm = head.match(/^track[^\n]*\btype=(\w+)/im);
    if (tm && BED_SUBTYPES[tm[1].toLowerCase()]) return tm[1].toLowerCase();
    var first = head.split("\n").filter(function(l) {
      return l && l.charAt(0) !== "#" && l.substring(0, 5) !== "track" && l.substring(0, 7) !== "browser";
    })[0];
    if (!first) return null;
    var p = first.split("\t");
    var num = function(v) { return v !== undefined && v !== "" && !isNaN(Number(v)); };
    var peakish = /^[+\-.]$/.test(p[5] || "") && num(p[4]) && num(p[6]) && num(p[7]) && num(p[8]);
    if (p.length === 10 && peakish && num(p[9])) return "narrowpeak";
    if (p.length === 9 && peakish) return "broadpeak";
    return null;
  }

  function median(values) {
    if (!values.length) return 0;
    var v = values.slice().sort(function(a, b) { return a - b; });
    var m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }

  function parseBed(text, name) {
    var sub = bedSubtype(text, name);
    var spec = sub ? BED_SUBTYPES[sub] : null;
    var rows = [];
    var lines = text.split("\n");
    var maxCols = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (!line || line.charAt(0) === "#" || /^(track|browser)(\s|$)/.test(line)) continue;
      var parts = line.split("\t");
      if (parts.length < 3) continue;
      parts[1] = parseInt(parts[1]); parts[2] = parseInt(parts[2]);
      if (spec) spec.nums.forEach(function(ci) { if (ci > 2 && parts[ci] !== undefined) parts[ci] = parseFloat(parts[ci]); });
      // The score is a number ("." when not given stays as it is)
      else if (parts.length > 4 && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(parts[4])) parts[4] = Number(parts[4]);
      if (maxCols < parts.length) maxCols = parts.length;
      rows.push(parts);
    }
    if (spec) return parseBedSubtype(sub, spec, rows);
    var colNames = ["chrom", "start", "end", "name", "score", "strand", "thickStart", "thickEnd", "itemRgb", "blockCount", "blockSizes", "blockStarts"];
    var cols = colNames.slice(0, maxCols);
    var types = cols.map(function(c) { return (c === "start" || c === "end" || c === "score") ? "num" : "str"; });
    return { columns: cols, colTypes: types, rows: rows, stats: bedStatsOf(rows) };
  }

  function bedStatsOf(rows) {
    // Overlapping regions cover their shared bases once.
    var totalLength = rows.reduce(function(a, r) { return a + (r[2] - r[1]); }, 0);
    return {
      "Regions": rows.length, "Total bp covered": bedCoveredBases(rows),
      "Avg region size": rows.length ? Math.round(totalLength / rows.length) : 0,
      "Chromosomes": new Set(rows.map(function(r) { return r[0]; })).size
    };
  }

  function parseGff(text) {
    var rows = [];
    var lines = text.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (!line || line.charAt(0) === "#") continue;
      var parts = line.split("\t");
      if (parts.length < 9) continue;
      parts[3] = parseInt(parts[3]); parts[4] = parseInt(parts[4]); parts[5] = exactNumber(parts[5]);
      rows.push(parts.slice(0, 9));
    }
    return {
      columns: ["seqid", "source", "type", "start", "end", "score", "strand", "phase", "attributes"],
      colTypes: ["str", "str", "str", "num", "num", "num", "str", "str", "str"],
      rows: rows, stats: gffStatsOf(rows)
    };
  }

  function gffStatsOf(rows) {
    var featureTypes = {};
    rows.forEach(function(r) { featureTypes[r[2]] = (featureTypes[r[2]] || 0) + 1; });
    var topFeatures = Object.entries(featureTypes).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 5);
    var stats = { "Features": rows.length, "Chromosomes": new Set(rows.map(function(r) { return r[0]; })).size };
    topFeatures.forEach(function(f) { stats[f[0]] = f[1]; });
    return stats;
  }

  function parseCsv(text, sep) {
    // Comment lines before the header are kept apart, not read as rows
    var skip = core.tablePreamble(text);
    var preamble = skip ? text.substring(0, skip).trim() : "";
    if (skip) text = text.substring(skip);
    var lines = text.split("\n");
    var header = splitCsvLine(lines[0], sep);
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (!line) continue;
      rows.push(splitCsvLine(line, sep));
    }
    // Infer types from first 100 rows
    var types = header.map(function(_, ci) {
      var nums = 0;
      var count = Math.min(rows.length, 100);
      for (var ri = 0; ri < count; ri++) {
        var cell = rows[ri][ci];
        if (cell !== undefined && String(cell).trim() !== "" && !isNaN(Number(cell))) nums++;
      }
      return nums > count * 0.7 ? "num" : "str";
    });
    // A first row of data, not names: it is a row, and the columns are
    // named as R names them (V1, V2, ...)
    var noHeader = rows.length > 0 && core.firstRowIsData(header, rows, types);
    if (noHeader) {
      rows.unshift(header);
      header = header.map(function(_, ci) { return "V" + (ci + 1); });
    }
    // Convert numeric columns: a number becomes one; "NA", "." or a blank
    // stays as written (it became NaN, or 0 for a space)
    rows.forEach(function(row) {
      types.forEach(function(t, ci) {
        if (t !== "num" || row[ci] === undefined) return;
        var text = String(row[ci]).trim();
        if (text === "") return;
        var n = Number(text);
        if (!isNaN(n)) row[ci] = n;
      });
    });
    var stats = csvStatsOf(header, types, rows);
    if (preamble) stats["Comment lines"] = preamble.split("\n").filter(function(l) { return l.charAt(0) === "#"; }).length;
    var warnings = noHeader ? ["The first row holds values, not column names, so it is read as a row; the columns are named V1 to V" + header.length + "."] : [];
    return { columns: header, colTypes: types, rows: rows, preamble: preamble, stats: stats, noHeader: noHeader, warnings: warnings };
  }

  // Stats for numeric columns
  function csvStatsOf(header, types, rows) {
    var stats = { "Rows": rows.length, "Columns": header.length };
    header.forEach(function(col, ci) {
      if (types[ci] === "num") {
        var vals = rows.map(function(r) { return r[ci]; }).filter(function(v) { return typeof v === "number" && !isNaN(v); });
        if (vals.length) {
          stats[col + " (mean)"] = (vals.reduce(function(a, b) { return a + b; }, 0) / vals.length).toFixed(2);
        }
      }
    });
    return stats;
  }

  function splitCsvLine(line, sep) {
    if (sep === "\t") return line.split("\t");
    var result = []; var field = ""; var inQ = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (inQ) {
        if (c === '"' && line.charAt(i + 1) === '"') { field += '"'; i++; }
        else if (c === '"') inQ = false;
        else field += c;
      } else {
        if (c === '"') inQ = true;
        else if (c === sep) { result.push(field); field = ""; }
        else field += c;
      }
    }
    result.push(field);
    return result;
  }

  function parseSam(text) {
    var rows = [], header = [], exactTags = {};
    var lines = text.split("\n");
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\r$/, "");
      if (!line) continue;
      // A read's name cannot start with @, so every such line is a header line
      if (line.charAt(0) === "@") { header.push(line); continue; }
      var parts = line.split("\t");
      if (parts.length < 11) continue;
      var tags = parts.slice(11).filter(Boolean);
      if (tags.some(function(t) { return t.indexOf(" ") !== -1; })) exactTags[rows.length] = tags.join("\t");
      rows.push([parts[0], parseInt(parts[1]), parts[2], parseInt(parts[3]), parseInt(parts[4]), parts[5], parts[6], parseInt(parts[7]), parseInt(parts[8]), parts[9], parts[10], tags.join(" ")]);
    }
    return samTable(rows, header.length ? header.join("\n") + "\n" : "", exactTags);
  }

  // The table for SAM and BAM alike: SAM's 11 columns, and TAGS with the
  // optional fields when any read has them, separated by spaces. A tag whose
  // own text has a space is kept as it was in exactTags, for export as SAM.
  function samTable(rows, headerText, exactTags) {
    var hasTags = rows.some(function(r) { return r[11]; });
    if (!hasTags) rows.forEach(function(r) { r.length = 11; });
    return {
      columns: ["QNAME", "FLAG", "RNAME", "POS", "MAPQ", "CIGAR", "RNEXT", "PNEXT", "TLEN", "SEQ", "QUAL"].concat(hasTags ? ["TAGS"] : []),
      colTypes: ["str", "num", "str", "num", "num", "str", "str", "num", "num", "seq", "qual"].concat(hasTags ? ["str"] : []),
      rows: rows, headerText: headerText, exactTags: exactTags || {},
      stats: samStatsOf(rows, headerText)
    };
  }

  function samStatsOf(rows, headerText) {
    var mapped = 0, paired = 0;
    rows.forEach(function(r) { if (!(r[1] & 4)) mapped++; if (r[1] & 1) paired++; });
    return {
      "Alignments": rows.length, "Mapped": mapped,
      "Unmapped": rows.length - mapped,
      "Paired": paired,
      "Map rate": rows.length ? (mapped / rows.length * 100).toFixed(1) + "%" : "0%",
      "Header lines": headerText ? headerText.trimEnd().split("\n").length : 0
    };
  }

  function parseBedSubtype(sub, spec, rows) {
    var cols = spec.columns.slice();
    var types = cols.map(function(c, i) { return spec.nums.indexOf(i) !== -1 ? "num" : "str"; });
    return { columns: cols, colTypes: types, rows: rows, subtype: sub, label: spec.label, stats: bedSubtypeStatsOf(sub, rows) };
  }

  function bedSubtypeStatsOf(sub, rows) {
    var chroms = new Set(rows.map(function(r) { return r[0]; })).size;
    var stats;
    if (sub === "bedgraph") {
      var len = 0, weighted = 0, min = Infinity, max = -Infinity;
      rows.forEach(function(r) {
        var l = r[2] - r[1], v = r[3];
        if (isNaN(v)) return;
        len += l; weighted += v * l;
        if (v < min) min = v;
        if (v > max) max = v;
      });
      stats = {
        "Intervals": rows.length, "Total bp covered": bedCoveredBases(rows),
        "Mean value": len ? Number((weighted / len).toPrecision(4)) : 0,
        "Min value": rows.length ? min : 0, "Max value": rows.length ? max : 0,
        "Chromosomes": chroms
      };
    } else {
      var widths = rows.map(function(r) { return r[2] - r[1]; });
      var signal = rows.map(function(r) { return r[6]; }).filter(function(v) { return !isNaN(v); });
      // qValue is -log10(q); -1 means not given. q < 0.05 is -log10 > 1.301.
      var withQ = rows.filter(function(r) { return !isNaN(r[8]) && r[8] >= 0; });
      stats = {
        "Peaks": rows.length, "Median width": Math.round(median(widths)),
        "Total bp covered": bedCoveredBases(rows),
        "Mean signal": signal.length ? Number((signal.reduce(function(a, v) { return a + v; }, 0) / signal.length).toPrecision(4)) : 0,
        "Chromosomes": chroms
      };
      if (withQ.length) stats["q < 0.05"] = withQ.filter(function(r) { return r[8] > 1.30103; }).length;
    }
    return stats;
  }

  // ── GenBank and EMBL ─────────────────────────────────────────
  // Flat files of one or more records (LOCUS ... // or ID ... //). Each
  // feature is a row; parsed.records keeps each record's name, length,
  // topology and sequence for the stats, the feature map and FASTA export.
  // Locations stay 1-based and inclusive, as in the file. EMBL's FT lines
  // have the same layout as GenBank's feature table once "FT" is blanked.
  var GENBANK_COLUMNS = ["record", "type", "start", "end", "strand", "length", "name", "product", "location", "qualifiers", "translation"];

  // A location such as complement(join(<1..206,4410..>4800)) as parts
  // [[start, end], ...], its strand, and whether it is partial.
  function parseFeatureLocation(loc) {
    var clean = loc.replace(/[A-Za-z][A-Za-z0-9_]*(\.\d+)?:<?\d+(\.\.>?\d+)?/g, ""); // parts in other entries
    var parts = [], re = /<?(\d+)(?:\.\.>?(\d+)|\^(\d+))?/g, m;
    while ((m = re.exec(clean))) {
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : m[3] ? parseInt(m[3], 10) : a;
      parts.push([Math.min(a, b), Math.max(a, b)]);
    }
    return { parts: parts, strand: /complement\(/.test(loc) ? "-" : "+", partial: /[<>]/.test(loc) };
  }

  function genbankQualifiers(lines) {
    // A qualifier can come several times (/db_xref), each with its own quotes.
    var all = [], q = {};
    lines.forEach(function(l) {
      var m = l.match(/^\/([A-Za-z0-9_]+)(?:=(.*))?$/);
      var last = all[all.length - 1];
      if (m) all.push({ key: m[1], v: m[2] === undefined ? "" : m[2] });
      else if (last) last.v += (last.key === "translation" ? "" : " ") + l;
    });
    all.forEach(function(a) {
      var v = a.v;
      if (v.charAt(0) === '"') v = v.replace(/^"|"$/g, "").replace(/""/g, '"');
      if (a.key === "translation") v = v.replace(/\s+/g, "");
      q[a.key] = q[a.key] !== undefined ? q[a.key] + "; " + v : v;
    });
    return q;
  }

  function parseGenbank(text) {
    var embl = /^ID {3}/.test(text.replace(/^\s+/, ""));
    var lines = text.split("\n");
    var records = [], rows = [], extras = [];
    var rec = null, section = null, field = null, feat = null;
    var seqParts = [];

    function finishFeature() {
      if (!feat || !rec) { feat = null; return; }
      var loc = parseFeatureLocation(feat.location);
      var q = genbankQualifiers(feat.lines);
      feat = { type: feat.type, location: feat.location, loc: loc, q: q };
      rec.features.push(feat);
      feat = null;
    }
    var lengthNotes = [];
    function finishRecord() {
      if (!rec) return;
      finishFeature();
      rec.sequence = seqParts.join("").toUpperCase();
      // The sequence is the record's length; a LOCUS / ID line that says
      // otherwise is reported (Biopython goes by the sequence too).
      if (rec.sequence.length && rec.length && rec.sequence.length !== rec.length) {
        lengthNotes.push(rec.name + ": the " + (embl ? "ID" : "LOCUS") + " line says " + rec.length.toLocaleString() + " bp, the sequence has " + rec.sequence.length.toLocaleString());
        rec.length = rec.sequence.length;
      }
      if (!rec.length) rec.length = rec.sequence.length;
      records.push(rec);
      rec = null; seqParts = []; section = null;
    }
    function newRecord(name, length, topology, mol) {
      finishRecord();
      rec = { name: name, length: length, topology: topology, molType: mol, definition: "", accession: "", organism: "", features: [] };
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, "");
      if (!line) continue;
      if (line === "//") { finishRecord(); continue; }
      if (embl) {
        var code = line.substring(0, 2), body = line.substring(5);
        if (code === "ID") {
          var idp = body.split(";").map(function(s) { return s.trim(); });
          var bp = (body.match(/(\d+)\s*(BP|AA)\.?\s*$/i) || [])[1];
          newRecord(idp[0], bp ? parseInt(bp, 10) : 0, /circular/i.test(body) ? "circular" : "linear", idp[3] || "");
        } else if (!rec) { continue; }
        else if (code === "AC") { if (!rec.accession) rec.accession = body.replace(/;.*$/, "").trim(); }
        else if (code === "DE") { rec.definition += (rec.definition ? " " : "") + body.trim(); }
        else if (code === "OS") { if (!rec.organism) rec.organism = body.trim(); }
        else if (code === "FT") { line = "  " + line.substring(2); section = "features"; }
        else if (code === "SQ") { finishFeature(); section = "seq"; continue; }
        else if (code === "  " && section === "seq") { seqParts.push(line.replace(/[^A-Za-z]/g, "")); continue; }
        else { continue; }
        if (section !== "features" || code !== "FT") continue;
      } else {
        if (/^LOCUS\s/.test(line)) {
          var t = line.substring(12).trim().split(/\s+/);
          var len = 0;
          for (var k = 1; k < t.length; k++) if (/^(bp|aa)$/i.test(t[k]) && /^\d+$/.test(t[k - 1])) len = parseInt(t[k - 1], 10);
          newRecord(t[0], len, /\bcircular\b/i.test(line) ? "circular" : "linear", (line.match(/\b(DNA|RNA|mRNA|rRNA|tRNA|ss-DNA|ds-DNA|ss-RNA|ds-RNA|protein)\b/i) || [])[1] || "");
          continue;
        }
        if (!rec) continue;
        if (/^[A-Z]/.test(line)) {
          // A new top-level keyword ends the previous section.
          finishFeature();
          field = line.substring(0, 12).trim();
          var val = line.substring(12).trim();
          section = field === "FEATURES" ? "features" : field === "ORIGIN" ? "seq" : null;
          if (field === "DEFINITION") rec.definition = val;
          else if (field === "ACCESSION") rec.accession = val.split(/\s+/)[0];
          continue;
        }
        if (section === "seq") { seqParts.push(line.replace(/[^A-Za-z]/g, "")); continue; }
        if (section === null) {
          if (/^ {2}ORGANISM/.test(line)) { rec.organism = line.substring(12).trim(); field = "ORGANISM"; }
          else if (/^ {12}/.test(line) && field === "DEFINITION") rec.definition += " " + line.trim();
          else if (/^ {2}\S/.test(line)) field = line.substring(0, 12).trim();
          continue;
        }
        if (section !== "features") continue;
      }
      // Feature table: key in columns 6-20, location or qualifiers from 22.
      var key = line.substring(5, 21).trim();
      var rest = line.substring(21).trim();
      if (key && line.charAt(5) !== " ") {
        finishFeature();
        feat = { type: key, location: rest, lines: [] };
      } else if (feat) {
        if (!feat.lines.length && rest.charAt(0) !== "/") feat.location += rest; // a location over several lines
        else feat.lines.push(rest);
      }
    }
    finishRecord();

    records.forEach(function(r) {
      r.features.forEach(function(ft) {
        var p = ft.loc.parts;
        if (!p.length) return;
        var start = Math.min.apply(null, p.map(function(x) { return x[0]; }));
        var end = Math.max.apply(null, p.map(function(x) { return x[1]; }));
        // A feature across the origin of a circular sequence
        // (join(4900..5000,1..60)) runs from its first part to its last.
        var atEnd = -1, atOne = -1;
        p.forEach(function(x, k) { if (x[1] === r.length && atEnd < 0) atEnd = k; if (x[0] === 1 && atOne < 0) atOne = k; });
        ft.wraps = r.topology === "circular" && p.length > 1 && atEnd >= 0 && atOne >= 0 && atEnd < atOne;
        if (ft.wraps) { start = p[atEnd][0]; end = p[atOne][1]; }
        var length = p.reduce(function(a, x) { return a + x[1] - x[0] + 1; }, 0);
        var q = ft.q;
        var name = q.gene || q.locus_tag || q.label || q.standard_name || q.name || "";
        var others = Object.keys(q).filter(function(k) {
          return ["gene", "product", "translation"].indexOf(k) === -1;
        }).map(function(k) { return q[k] === "" ? k : k + "=" + q[k]; }).join("; ");
        rows.push([r.name, ft.type, start, end, ft.loc.strand, length, name, q.product || "", ft.location, others, q.translation || ""]);
        extras.push({ parts: p, wraps: !!ft.wraps });
      });
    });

    var hasTranslation = rows.some(function(r) { return r[10]; });
    var columns = hasTranslation ? GENBANK_COLUMNS.slice() : GENBANK_COLUMNS.slice(0, 10);
    if (!hasTranslation) rows.forEach(function(r) { r.length = 10; });
    // A translation is a protein sequence
    var types = columns.map(function(c) { return c === "start" || c === "end" || c === "length" ? "num" : c === "translation" ? "pseq" : "str"; });

    var seqAll = records.map(function(r) { return r.sequence; }).join("");
    var gc = 0, acgt = 0;
    for (var s = 0; s < seqAll.length; s++) {
      var c = seqAll.charCodeAt(s);
      if (c === 71 || c === 67) { gc++; acgt++; } else if (c === 65 || c === 84) acgt++;
    }
    var notSource = rows.filter(function(r) { return r[1] !== "source"; });
    var stats = {
      "Records": records.length,
      "Total length": records.reduce(function(a, r) { return a + (r.length || 0); }, 0),
      "Features": notSource.length,
      "Genes": rows.filter(function(r) { return r[1] === "gene"; }).length,
      "CDS": rows.filter(function(r) { return r[1] === "CDS"; }).length
    };
    if (acgt) stats["GC %"] = Number((gc / acgt * 100).toFixed(1));
    if (records.length === 1) stats["Topology"] = records[0].topology;
    if (records.length === 1 && records[0].organism) stats["Organism"] = records[0].organism;

    return {
      columns: columns, colTypes: types, rows: rows, stats: stats,
      records: records.map(function(r) {
        return { name: r.name, length: r.length, topology: r.topology, molType: r.molType, definition: r.definition, accession: r.accession, organism: r.organism, sequence: r.sequence };
      }),
      featureParts: extras,
      warnings: lengthNotes.length ? [lengthNotes.length + (lengthNotes.length === 1 ? " record's" : " records'") + " stated length differs from its sequence; the sequence's is used (" + lengthNotes.slice(0, 3).join("; ") + ")."] : [],
      label: embl ? "EMBL" : "GenBank"
    };
  }

  // ── Feature map (GenBank/EMBL) ───────────────────────────────
  // Common types keep their colour; any other type takes the next colour
  // from a list of distinct hues, the same for the rest of the visit.
  var FEATURE_COLOURS = {
    CDS: "#7c3aed", gene: "#64748b", mRNA: "#0891b2", rRNA: "#059669", tRNA: "#059669", ncRNA: "#059669",
    misc_RNA: "#059669", misc_feature: "#d97706", repeat_region: "#dc2626", rep_origin: "#db2777",
    promoter: "#ea580c", regulatory: "#ea580c", primer_bind: "#0d9488", protein_bind: "#0d9488"
  };
  var EXTRA_FEATURE_COLOURS = ["#2563eb", "#65a30d", "#c026d3", "#ca8a04", "#0284c7", "#be123c", "#4d7c0f", "#9333ea", "#b45309", "#0f766e"];
  function featureColour(type) {
    if (!FEATURE_COLOURS[type]) {
      var used = Object.keys(FEATURE_COLOURS).length - 14;
      FEATURE_COLOURS[type] = EXTRA_FEATURE_COLOURS[used % EXTRA_FEATURE_COLOURS.length];
    }
    return FEATURE_COLOURS[type];
  }

  function mapFeatures(f, recordName) {
    var out = [];
    f.parsed.rows.forEach(function(r, i) {
      if (r[0] !== recordName || r[1] === "source") return;
      var ex = (f.parsed.featureParts || [])[i] || { parts: [[r[2], r[3]]], wraps: false };
      out.push({ type: r[1], start: r[2], end: r[3], strand: r[4], name: r[6] || r[7] || "", parts: ex.parts, wraps: ex.wraps });
    });
    return out;
  }

  function featureTitle(ft, recordName) {
    return (ft.name ? ft.name + " — " : "") + ft.type + ", " + recordName + ":" + ft.start.toLocaleString() + "–" + ft.end.toLocaleString() + " (" + ft.strand + ")";
  }

  // Lanes so features on one strand don't overlap: each goes in the first
  // lane that is free at its start (in map units), up to maxLanes.
  function assignLanes(items, startOf, endOf, minGap, maxLanes) {
    var ends = [];
    items.slice().sort(function(a, b) { return startOf(a) - startOf(b); }).forEach(function(it) {
      var lane = 0;
      while (lane < ends.length && ends[lane] + minGap > startOf(it)) lane++;
      if (lane >= maxLanes) lane = maxLanes - 1;
      ends[lane] = Math.max(ends[lane] || 0, endOf(it));
      it.lane = lane;
    });
    return Math.min(ends.length, maxLanes);
  }

  // A key of the feature types shown, in rows that fit maxW; returns the
  // y below it.
  function featureLegend(svg, features, x0, y, maxW) {
    var seen = [];
    features.forEach(function(ft) { if (seen.indexOf(ft.type) === -1) seen.push(ft.type); });
    var x = x0;
    seen.forEach(function(t) {
      var w = 22 + t.length * 7;
      if (x > x0 && x + w > x0 + maxW) { x = x0; y += 16; }
      svg.appendChild(svgEl("rect", { x: x, y: y - 9, width: 10, height: 10, fill: featureColour(t), rx: 2 }));
      var tx = svgEl("text", { x: x + 14, y: y, "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
      tx.textContent = t;
      svg.appendChild(tx);
      x += w;
    });
    return y + 10;
  }

  function niceStep(len, target) {
    var raw = len / target, p = Math.pow(10, Math.floor(Math.log10(raw)));
    var n = raw / p;
    return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
  }

  // One record as a line: forward-strand features above the axis, reverse
  // below, each an arrow pointing its way.
  // How wide to draw a chart: as usual, or on a phone as wide as its card, so
  // that its text is not scaled down until it cannot be read.
  function chartWidth(usual) {
    var room = contentEl.clientWidth;
    return room && room <= 640 ? Math.min(usual, Math.max(240, room - 46)) : usual;
  }

  function svgLinearFeatureMap(rec, features) {
    var W = chartWidth(960), left = 10, plotW = W - 2 * left, laneH = 14, maxLanes = 8;
    var L = Math.max(1, rec.length || Math.max.apply(null, features.map(function(ft) { return ft.end; }).concat([1])));
    var px = function(pos) { return left + plotW * (pos - 1) / L; };
    var pieces = [];
    features.forEach(function(ft) {
      var segs = ft.wraps ? [[ft.start, L], [1, ft.end]] : [[ft.start, ft.end]];
      segs.forEach(function(sg, k) { pieces.push({ ft: ft, s: sg[0], e: sg[1], tip: ft.strand === "-" ? k === 0 : k === segs.length - 1 }); });
    });
    var fwd = pieces.filter(function(p) { return p.ft.strand !== "-"; }), rev = pieces.filter(function(p) { return p.ft.strand === "-"; });
    var minGap = L / plotW * 2;
    var nf = assignLanes(fwd, function(p) { return p.s; }, function(p) { return p.e; }, minGap, maxLanes);
    var nr = assignLanes(rev, function(p) { return p.s; }, function(p) { return p.e; }, minGap, maxLanes);
    var svg = svgEl("svg", { class: "vw-feature-map" });
    var title = svgEl("text", { x: left, y: 12, "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text)" });
    title.textContent = rec.name + " — " + L.toLocaleString() + " bp, " + rec.topology;
    svg.appendChild(title);
    var top = featureLegend(svg, features, left, 30, plotW) + 8;
    var axisY = top + Math.max(nf, 1) * laneH + 6, H = axisY + 8 + Math.max(nr, 1) * laneH + 30;
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.style.maxWidth = "100%";
    svg.appendChild(svgEl("line", { x1: px(1), x2: px(L), y1: axisY, y2: axisY, stroke: "#94a3b8", "stroke-width": 2 }));
    var step = niceStep(L, Math.min(8, Math.round(W / 90)));
    for (var t = 0; t <= L; t += step) {
      var tx = px(Math.max(1, t));
      svg.appendChild(svgEl("line", { x1: tx, x2: tx, y1: axisY - 3, y2: axisY + 3, stroke: "#94a3b8" }));
    }
    function draw(p, y) {
      var x1 = px(p.s), x2 = px(p.e + 1), w = Math.max(1.5, x2 - x1), h = 10;
      var tipW = p.tip ? Math.min(6, w / 2) : 0;
      var pts = p.ft.strand === "-"
        ? [[x1 + tipW, y], [x1 + w, y], [x1 + w, y + h], [x1 + tipW, y + h], [x1, y + h / 2]]
        : [[x1, y], [x1 + w - tipW, y], [x1 + w, y + h / 2], [x1 + w - tipW, y + h], [x1, y + h]];
      var poly = svgEl("polygon", { points: pts.map(function(q) { return q[0].toFixed(1) + "," + q[1]; }).join(" "), fill: featureColour(p.ft.type), opacity: 0.9 });
      poly.innerHTML = "<title>" + escapeHtml(featureTitle(p.ft, rec.name)) + "</title>";
      svg.appendChild(poly);
    }
    fwd.forEach(function(p) { draw(p, axisY - 6 - (p.lane + 1) * laneH + 2); });
    rev.forEach(function(p) { draw(p, axisY + 6 + p.lane * laneH); });
    var ly = H - 14;
    for (var t2 = 0; t2 <= L; t2 += step) {
      var lx = px(Math.max(1, t2));
      var lt = svgEl("text", { x: lx, y: ly, "text-anchor": t2 === 0 ? "start" : "middle", "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
      lt.textContent = formatBp(t2);
      if (lx < W - 30) svg.appendChild(lt);
    }
    return svg;
  }

  // A circular record (a plasmid) as a ring: forward features outside the
  // backbone, reverse inside. Each name is labelled once (at its longest
  // feature) when there are up to 40 names, with labels spread so they
  // don't overlap and a line back to the feature.
  function svgCircularFeatureMap(rec, features) {
    var W = chartWidth(760), R = Math.min(150, Math.round(W * 0.2)), laneW = W < 500 ? 9 : 13, maxLanes = 4;
    var L = Math.max(1, rec.length);
    var svg = svgEl("svg", { class: "vw-feature-map vw-circular-map" });
    var legendBottom = featureLegend(svg, features, 10, 14, W - 20);
    var cx = W / 2, cy = legendBottom + 60 + R + maxLanes * laneW;
    var H = cy + R + maxLanes * laneW + 70;
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.style.maxWidth = "100%";
    var ang = function(pos) { return (pos - 1) / L * Math.PI * 2 - Math.PI / 2; };
    var fwd = features.filter(function(ft) { return ft.strand !== "-"; }), rev = features.filter(function(ft) { return ft.strand === "-"; });
    var sOf = function(ft) { return ft.start; }, eOf = function(ft) { return ft.wraps ? ft.end + L : ft.end; };
    assignLanes(fwd, sOf, eOf, L / 360, maxLanes);
    assignLanes(rev, sOf, eOf, L / 360, maxLanes);
    svg.appendChild(svgEl("circle", { cx: cx, cy: cy, r: R, fill: "none", stroke: "#94a3b8", "stroke-width": 2 }));
    var step = niceStep(L, R < 100 ? 5 : 12);
    for (var t = 0; t < L; t += step) {
      var a = ang(t + 1);
      svg.appendChild(svgEl("line", { x1: cx + (R - 4) * Math.cos(a), y1: cy + (R - 4) * Math.sin(a), x2: cx + (R + 4) * Math.cos(a), y2: cy + (R + 4) * Math.sin(a), stroke: "#94a3b8" }));
      if (t > 0) {
        var tl = svgEl("text", { x: cx + (R - (R < 100 ? 28 : 18)) * Math.cos(a), y: cy + (R - 18) * Math.sin(a) + 4, "text-anchor": "middle", "font-size": 10, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
        tl.textContent = formatBp(t);
        svg.appendChild(tl);
      }
    }
    function arc(ft, r0, r1) {
      var a0 = ang(ft.start), a1 = ang(ft.wraps ? ft.end + L : ft.end + 1);
      if (a1 - a0 < 0.004) a1 = a0 + 0.004;
      var large = a1 - a0 > Math.PI ? 1 : 0;
      var p = function(r, a) { return (cx + r * Math.cos(a)).toFixed(2) + "," + (cy + r * Math.sin(a)).toFixed(2); };
      var d = "M" + p(r1, a0) + " A" + r1 + "," + r1 + " 0 " + large + ",1 " + p(r1, a1) + " L" + p(r0, a1) + " A" + r0 + "," + r0 + " 0 " + large + ",0 " + p(r0, a0) + "Z";
      var path = svgEl("path", { d: d, fill: featureColour(ft.type), opacity: 0.9 });
      path.innerHTML = "<title>" + escapeHtml(featureTitle(ft, rec.name)) + "</title>";
      svg.appendChild(path);
    }
    fwd.forEach(function(ft) { var r0 = R + 6 + ft.lane * laneW; arc(ft, r0, r0 + laneW - 3); });
    rev.forEach(function(ft) { var r1 = R - 26 - ft.lane * laneW; arc(ft, r1 - laneW + 3, r1); });

    // Labels: one per name, at the middle of its longest feature
    var byName = {};
    features.forEach(function(ft) {
      if (!ft.name) return;
      var span = ft.wraps ? ft.end + L - ft.start : ft.end - ft.start;
      if (!byName[ft.name] || span > byName[ft.name].span) byName[ft.name] = { ft: ft, span: span };
    });
    var names = Object.keys(byName);
    if (names.length && names.length <= 40) {
      var rOut = R + 6 + maxLanes * laneW + 4, rLab = rOut + (W < 500 ? 8 : 26);
      var labels = names.map(function(n) {
        var ft = byName[n].ft;
        var a = ang(ft.wraps ? (ft.start + ft.end + L) / 2 : (ft.start + ft.end) / 2);
        return { name: n, a: a, right: Math.cos(a) >= 0, y: cy + rLab * Math.sin(a) };
      });
      [true, false].forEach(function(side) {
        var col = labels.filter(function(l) { return l.right === side; }).sort(function(p, q) { return p.y - q.y; });
        for (var i = 1; i < col.length; i++) if (col[i].y < col[i - 1].y + 13) col[i].y = col[i - 1].y + 13;
        // Pushed past the bottom: shift the column back up.
        var over = col.length ? col[col.length - 1].y - (H - 10) : 0;
        if (over > 0) col.forEach(function(l) { l.y -= over; });
        col.forEach(function(l) {
          var x = cx + (side ? 1 : -1) * (Math.abs(rLab * Math.cos(l.a)) + 8);
          svg.appendChild(svgEl("polyline", {
            points: [cx + rOut * Math.cos(l.a), cy + rOut * Math.sin(l.a), x - (side ? 4 : -4), l.y - 4].map(function(v) { return v.toFixed(1); }).join(" "),
            fill: "none", stroke: "#94a3b8", "stroke-width": 0.75
          }));
          var tx = svgEl("text", { x: x, y: l.y, "text-anchor": side ? "start" : "end", "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text)" });
          tx.textContent = l.name;
          svg.appendChild(tx);
        });
      });
    }
    var c1 = svgEl("text", { x: cx, y: cy - 4, "text-anchor": "middle", "font-size": 14, "font-weight": 600, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text)" });
    c1.textContent = rec.name;
    var c2 = svgEl("text", { x: cx, y: cy + 14, "text-anchor": "middle", "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
    c2.textContent = L.toLocaleString() + " bp";
    svg.appendChild(c1);
    svg.appendChild(c2);
    return svg;
  }

  // Up to five records: a ring for a circular record up to 2 Mb (plasmids,
  // small genomes), a line otherwise.
  function svgFeatureMaps(f) {
    var wrap = document.createElement("div");
    var recs = f.parsed.records || [];
    recs.slice(0, 5).forEach(function(rec) {
      var feats = mapFeatures(f, rec.name);
      var svg = rec.topology === "circular" && rec.length <= 2000000 ? svgCircularFeatureMap(rec, feats) : svgLinearFeatureMap(rec, feats);
      var box = document.createElement("div");
      box.style.marginBottom = "8px";
      box.appendChild(svg);
      wrap.appendChild(box);
    });
    if (recs.length > 5) {
      var more = document.createElement("div");
      more.style.cssText = "font-size:12px;color:var(--vw-text-dim)";
      more.textContent = "Showing the first 5 of " + recs.length + " records.";
      wrap.appendChild(more);
    }
    return wrap;
  }

  function parseFile(name, text) {
    // A file saved on Windows ends its lines with CRLF. The parsers split on
    // "\n", which left "\r" on the last field of a line, so a CSV's last
    // column was named "pvalue\r" and data.pvalue did not exist.
    if (text.indexOf("\r") >= 0) text = text.replace(/\r\n?/g, "\n");
    // A UTF-8 byte order mark is not part of the first line (it was read
    // into the first column's name)
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    var fmt = detectFormat(name, text);
    var t0 = performance.now();
    var result;
    switch (fmt) {
      case "fasta": result = parseFasta(text, name); break;
      case "fastq": result = parseFastq(text); break;
      case "vcf":   result = parseVcf(text); break;
      case "bed":   result = parseBed(text, name); break;
      case "gff":   result = parseGff(text); break;
      case "csv":   result = parseCsv(text, ","); break;
      case "tsv":   result = parseCsv(text, "\t"); break;
      case "sam":   result = parseSam(text); break;
      case "genbank": result = parseGenbank(text); break;
      case "structure": result = Structure.parse(name, text); break;
      case "alignment": result = Msa.table(Msa.parse(text)); break;
      case "tree": result = Tree.table(Tree.parse(text)); break;
      case "paf": result = Hits.parsePaf(text); break;
      case "blast": result = Hits.parseBlast(text); break;
      default:
        // Auto-detect delimiter for plain text files
        var body = text.substring(core.tablePreamble(text));
        var autoDelim = detectDelimiter(body);
        if (autoDelim !== "\t" || body.indexOf("\t") !== -1) {
          var firstLine = body.split("\n")[0] || "";
          if (firstLine.split(autoDelim).length >= 3) {
            result = parseCsv(text, autoDelim);
            fmt = autoDelim === "," ? "csv" : autoDelim === "\t" ? "tsv" : "tsv";
            break;
          }
        }
        result = parsePlain(text);
        break;
    }
    result.parseTime = ((performance.now() - t0) / 1000).toFixed(3);
    result.format = fmt;
    // Estimate total non-empty lines for validation
    var lineCount = 0;
    for (var i = 0; i < text.length; i++) { if (text.charAt(i) === "\n") lineCount++; }
    result._rawLineCount = lineCount;
    return result;
  }

  function parsePlain(text) {
    var lines = text.split("\n");
    return {
      columns: ["line", "content"],
      colTypes: ["num", "str"],
      rows: lines.map(function(l, i) { return [i + 1, l]; }),
      stats: { "Lines": lines.length, "Characters": text.length },
      format: "txt"
    };
  }

  // ── Loading overlay ────────────────────────────────────────────
  function showLoadingOverlay(fileName, fileSize) {
    hideLoadingOverlay();
    var overlay = document.createElement("div");
    overlay.id = "vw-loading-overlay";
    overlay.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;z-index:9999;" +
      "background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;";
    var sizeMB = (fileSize / (1024 * 1024)).toFixed(1);
    var card = document.createElement("div");
    card.style.cssText = "background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;" +
      "padding:32px 40px;text-align:center;font-family:var(--vw-sans);box-shadow:0 8px 30px rgba(0,0,0,0.4);min-width:300px;";
    card.innerHTML =
      '<div style="margin-bottom:16px">' +
        '<div class="vw-loading-spinner" style="width:36px;height:36px;border:3px solid var(--vw-border);' +
        'border-top-color:var(--vw-accent);border-radius:50%;animation:vw-spin 0.8s linear infinite;margin:0 auto"></div>' +
      '</div>' +
      '<div style="color:var(--vw-text);font-size:14px;font-weight:600;margin-bottom:6px" id="vw-loading-title">Loading ' + escapeHtml(fileName) + '</div>' +
      '<div style="color:var(--vw-text-dim);font-size:12px" id="vw-loading-detail">' + sizeMB + ' MB — reading file...</div>' +
      '<div style="margin-top:14px;height:4px;background:var(--vw-border);border-radius:2px;overflow:hidden">' +
        '<div id="vw-loading-bar" style="height:100%;width:0%;background:var(--vw-accent);border-radius:2px;transition:width 0.3s"></div>' +
      '</div>';
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    // Add spin animation if not already present
    if (!document.getElementById("vw-spin-style")) {
      var style = document.createElement("style");
      style.id = "vw-spin-style";
      style.textContent = "@keyframes vw-spin { to { transform: rotate(360deg); } }";
      document.head.appendChild(style);
    }
  }
  function updateLoadingOverlay(phase, pct) {
    var detail = document.getElementById("vw-loading-detail");
    var bar = document.getElementById("vw-loading-bar");
    if (detail) detail.textContent = phase;
    if (bar) bar.style.width = pct + "%";
  }
  function hideLoadingOverlay() {
    var el = document.getElementById("vw-loading-overlay");
    if (el) el.remove();
  }

  // ── GZ decompression helpers ───────────────────────────────────
  function isGzipped(buffer) {
    var bytes = new Uint8Array(buffer);
    return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  }

  async function decompressGz(buffer) {
    // bgzip writes many small gzip blocks one after another; the browser's
    // reader stops with an error after the first.
    if (BamReader.isBgzf(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024)))) return BamReader.bgzfText(BamReader.fileSource(new Blob([buffer])));
    var ds = new DecompressionStream("gzip");
    var stream = new Response(buffer).body.pipeThrough(ds);
    var decompressed = await new Response(stream).text();
    return decompressed;
  }

  // A gzip or BGZF file's text, piece by piece: { next(), cancel() }, where
  // next() gives { text, done, frac } and frac is how far into the
  // compressed file it has read. Nothing but the current piece is kept.
  async function openGzText(file) {
    if (file._pieces) return file._pieces();
    var first = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
    if (BamReader.isBgzf(first)) {
      // bgzip writes many gzip blocks one after another, read one by one
      var rd = BamReader.blockReader(BamReader.fileSource(file), 0), dec = new TextDecoder();
      return {
        next: async function() {
          var part = await rd.next();
          if (!part) {
            if (rd.problem) throw new Error(rd.problem);
            return { text: dec.decode(), done: true, frac: 1 };
          }
          return { text: dec.decode(part.data, { stream: true }), done: false, frac: Math.min(1, rd.pos / file.size) };
        },
        cancel: function() { rd.done = true; }
      };
    }
    var read = 0;
    var counted = file.stream().pipeThrough(new TransformStream({
      transform: function(chunk, out) { read += chunk.byteLength; out.enqueue(chunk); }
    }));
    var reader = counted.pipeThrough(new DecompressionStream("gzip")).pipeThrough(new TextDecoderStream()).getReader();
    return {
      next: async function() {
        var r = await reader.read();
        return r.done ? { text: "", done: true, frac: 1 } : { text: r.value, done: false, frac: Math.min(1, read / file.size) };
      },
      cancel: function() { reader.cancel().catch(function() {}); }
    };
  }


  // Opens a compressed file: decompresses until there is a preview's worth
  // of whole records, shows them, then counts the rest of the file in the
  // background (with progress and a Stop button) without keeping it. A file
  // smaller than the preview opens whole, as any small file does.
  async function loadGzStreaming(file) {
    var name = stripGzExtension(file.name);
    var fail = function(err) {
      hideLoadingOverlay();
      if (file._pieces) { file._piecesFail(err); settled("could not read " + file.name, file.name); return; }
      showFileError(file.name, "Decompression failed", "Could not decompress this gzip file in the browser.\n\nError: " + (err && err.message || err) + "\n\nTry decompressing locally:\n  gunzip " + file.name);
      settled("could not decompress " + file.name, file.name);
    };
    var src;
    try { src = await openGzText(file); } catch (e) { fail(e); return; }
    var reading = file._pieces ? "Reading with BioLang..." : "Decompressing...";
    updateLoadingOverlay(reading, 20);
    var text = "", piece = null;
    try {
      while (text.length < STREAM_PREVIEW_BYTES) {
        piece = await src.next();
        text += piece.text;
        updateLoadingOverlay(reading + " " + Math.round(text.length / 1024 / 1024) + " MB", 20 + Math.round(Math.min(1, text.length / STREAM_PREVIEW_BYTES) * 50));
        if (piece.done) break;
      }
    } catch (e) { fail(e); return; }
    if (piece && piece.done) {
      updateLoadingOverlay("Parsing data...", 75);
      setTimeout(function() {
        var before = files.length;
        addingFrom = file._from || file;
        try { addFile(name, text.length, text, false, file._pieces ? file : null); } finally { addingFrom = null; }
        if (file._pieces && files.length > before) piecesEntry(files[files.length - 1], file, true);
        hideLoadingOverlay();
      }, 10);
      return;
    }
    var fmt = detectFormatFromName(name) || detectFormat(name, text);
    var cut = core.wholeRecordsEnd(text, fmt);
    if (file._pieces) cut = text.length; // BioLang's pieces end with whole records
    var preview = text.slice(0, cut);
    var counter = core.recordCounter(fmt);
    counter.add(text);
    text = null;
    updateLoadingOverlay("Parsing preview...", 80);
    var parsed = parseFile(name, preview);
    validateParsed(parsed, name);
    notePartialRecord(parsed, preview);
    parsed._streaming = true;
    parsed._totalRecords = 0;
    if (parsed.stats) parsed.stats["Compressed size"] = formatBytes(file.size);
    var entry = {
      name: name, size: file.size, text: null, rawPreview: preview.substring(0, 500000), parsed: parsed,
      truncated: true, fileRef: file, _gz: true, _fullText: null,
      _previewLines: parsed.rows.length, _totalLines: null,
      _scan: { state: "counting", frac: 0, cancel: src.cancel }
    };
    preview = null;
    if (file._pieces) piecesEntry(entry, file, false);
    files.push(entry);
    sessionHook(entry);
    noteInHistory(entry, null);
    if (file._tabix) readTabixIndex(entry, file._tabix).then(function() { if (files[activeTab] === entry) updateToolbar(); },
      function(err) { showFileError(file._tabix.name, "Could not use this index", String(err && err.message || err)); });
    dropZone.style.display = "none";
    workspace.classList.add("active");
    activeTab = files.length - 1;
    renderTabs();
    updateToolbar();
    hideLoadingOverlay();
    renderView();
    updateFooter(entry);
    settled(null);
    // The rest of the file: counted, not kept (a BCF's genotypes are not
    // even written: counting needs the lines, not their samples)
    if (src.sitesOnly) src.sitesOnly();
    var last = 0;
    try {
      while (entry._scan.state === "counting") {
        piece = await src.next();
        counter.add(piece.text);
        entry._scan.chars = (entry._scan.chars || 0) + piece.text.length;
        entry._scan.frac = piece.frac;
        if (piece.done) break;
        if (Date.now() - last > 100) {
          // Let the page paint and take clicks (Stop counting) between pieces
          last = Date.now(); showScanStatus(entry);
          await new Promise(function(r) { setTimeout(r, 0); });
        }
      }
    } catch (e) {
      if (entry._scan.state === "counting") { entry._scan.state = "failed"; entry._scan.problem = e && e.message || String(e); }
    }
    if (entry._scan.state === "counting") {
      entry._scan.state = "done";
      parsed._totalRecords = counter.end();
    } else {
      parsed._totalRecords = 0;
      entry._scan.atLeast = counter.count();
    }
    entry._scan.cancel = null;
    if (files[activeTab] === entry) { updateToolbar(); renderView(); updateFooter(entry); }
  }

  // The line under the preview banner while a compressed file is counted.
  function scanStatusText(entry) {
    var s = entry._scan, n = entry.parsed.rows.length.toLocaleString();
    if (!s) return "";
    if (s.state === "counting") return "Showing the first " + n + " records. Counting the rest of the file... " + Math.round(s.frac * 100) + "%";
    if (s.state === "stopped") return "Showing the first " + n + " records. Counting stopped at " + Math.round(s.frac * 100) + "% of the file: at least " + (s.atLeast || 0).toLocaleString() + " records.";
    if (s.state === "failed") return "Showing the first " + n + " records. The rest of the file could not be read: " + s.problem;
    return "";
  }
  function showScanStatus(entry) {
    var el = document.getElementById("vw-scan-status");
    if (el && files[activeTab] === entry) el.textContent = scanStatusText(entry);
  }

  function stripGzExtension(name) {
    return name.replace(/\.(gz|bgz)$/i, "");
  }

  // ── Chunked preview for large files ───────────────────────────
  var MAX_PREVIEW_LINES = window.BIOPEEK_MAX_PREVIEW_LINES || 200000;
  var MAX_PREVIEW_BYTES = window.BIOPEEK_MAX_PREVIEW_BYTES || 20 * 1024 * 1024; // 20MB threshold for line-based preview

  // ── Streaming mode for large files (>10MB) ────────────────────
  // Counts records without loading full content, then parses a preview.
  // "Load All Records" re-reads the entire file for full parsing.
  var STREAM_THRESHOLD = 10 * 1024 * 1024; // 10MB
  var STREAM_CHUNK = 2 * 1024 * 1024; // 2MB read chunks
  var STREAM_PREVIEW_BYTES = 5 * 1024 * 1024; // Read first 5MB for initial preview

  // Count records by scanning file in chunks (memory-efficient)
  function streamCount(file, format, onProgress, onDone) {
    var pos = 0;
    var fileSize = file.size;
    var counter = core.recordCounter(format);

    function nextChunk() {
      if (pos >= fileSize) {
        onDone({ totalRecords: counter.end(), headerRow: counter.headerRow(), format: format });
        return;
      }
      var end = Math.min(pos + STREAM_CHUNK, fileSize);
      var reader = new FileReader();
      reader.onload = function() {
        counter.add(reader.result);
        pos = end;
        onProgress(Math.round(pos / fileSize * 100));
        setTimeout(nextChunk, 0);
      };
      reader.readAsText(file.slice(pos, end));
    }
    nextChunk();
  }

  function previewText(text, maxLines, name) {
    var lines = text.split("\n");
    if (lines.length <= maxLines) return { text: text, truncated: false, totalLines: lines.length };
    var part = lines.slice(0, maxLines).join("\n") + "\n";
    return { text: part.slice(0, core.wholeRecordsEnd(part, detectFormat(name || "", part))), truncated: true, totalLines: lines.length };
  }

  // The first part of a longer file, ending at a whole record. A FASTA
  // file whose first record is longer than the part keeps that record cut,
  // and its figures say so.
  function wholeRecordsOf(text, fmt) {
    return text.slice(0, core.wholeRecordsEnd(text, fmt)) || text;
  }
  function notePartialRecord(parsed, preview) {
    if (parsed.format !== "fasta" || !core.fastaCutRecord(preview) || !parsed.stats) return;
    parsed._cutRecord = true;
    parsed.stats = Object.assign({ "Cut record": "the only record loaded goes on past the preview: its length and GC are of the loaded part" }, parsed.stats);
  }

  // ── File loading ───────────────────────────────────────────────
  // Told once when the next file has opened (null) or has not (why).
  // Listeners (a session opening its files) hear of every file, with the
  // name of the one that could not be opened, and choose what is theirs.
  var onSettled = null, settleListeners = [];
  function settled(problem, name) {
    var tell = onSettled;
    onSettled = null;
    if (tell) tell(problem);
    settleListeners.slice().forEach(function(l) { l(problem, name || null); });
  }

  function loadFiles(fileList) {
    var toLoad = Array.from(fileList);
    // A .bai index opens with its BAM, or joins one that is open already.
    var indexes = toLoad.filter(function(file) { return /\.bai$/i.test(file.name); });
    var bams = toLoad.filter(function(file) { return /\.bam$/i.test(file.name); });
    indexes.forEach(function(index) {
      var bam = bams.filter(function(file) { return isIndexOf(index.name, file.name); })[0] || (bams.length === 1 && indexes.length === 1 ? bams[0] : null);
      if (bam) index._bam = bam; else attachBamIndex(index);
    });
    toLoad = toLoad.filter(function(file) { return indexes.indexOf(file) === -1; });
    // A tabix or CSI index goes with its .gz file, in this drop or open already
    var tabixIndexes = toLoad.filter(function(file) { return /\.(tbi|csi)$/i.test(file.name); });
    tabixIndexes.forEach(function(index) {
      var gz = toLoad.filter(function(file) { return isTabixIndexOf(index.name, file.name); })[0];
      if (gz) gz._tabix = index; else attachTabixIndex(index);
    });
    toLoad = toLoad.filter(function(file) { return tabixIndexes.indexOf(file) === -1; });
    // A count matrix opens with the barcodes and features dropped with it
    var matrices = toLoad.filter(function(file) { return Mtx.isMatrixName(file.name); }), withMatrix = [];
    matrices.forEach(function(mf) {
      var one = matrices.length === 1, stem = mf.name.replace(/matrix\.mtx(\.gz)?$/i, "");
      var pick = function(test) { return toLoad.filter(function(x) { return test(x.name) && (one || x.name.indexOf(stem) === 0); })[0] || null; };
      var bc = pick(Mtx.isBarcodes), ft = pick(Mtx.isFeatures);
      withMatrix.push(mf, bc, ft);
      openMtx(mf, bc, ft);
    });
    toLoad = toLoad.filter(function(file) { return withMatrix.indexOf(file) === -1; });
    // A CRAM opens with its .crai and the reference FASTA (with its .fai) given with it
    var withCram = [];
    toLoad.filter(function(file) { return /\.cram$/i.test(file.name); }).forEach(function(cram) {
      var c = Readers.cramCompanions(cram, toLoad);
      cram._with = c;
      [c.crai, c.fasta, c.fai].forEach(function(x) { if (x) withCram.push(x); });
    });
    toLoad = toLoad.filter(function(file) { return withCram.indexOf(file) === -1; });
    toLoad.forEach(function(file) {
      // Stage 0: Extension check for non-data text files
      var extCheck = checkExtension(file.name);
      if (extCheck) {
        showFileError(file.name, extCheck.reason, extCheck.hint);
        return;
      }

      // Show loading overlay for files > 1MB
      if (file.size > 1024 * 1024) {
        showLoadingOverlay(file.name, file.size);
      }

      // Stage 1: Read the first bytes as ArrayBuffer for magic byte check
      var headerReader = new FileReader();
      headerReader.onload = function() {
        // A Sanger trace (ABIF): read whole, they are a few hundred KB
        if (Abif && Abif.isAbif(new Uint8Array(headerReader.result.slice(0, 4)))) {
          openAbif(file);
          return;
        }
        if (isBbi(new Uint8Array(headerReader.result.slice(0, 4)))) {
          openBbi(file);
          return;
        }
        if (Zstd.isZstd(new Uint8Array(headerReader.result.slice(0, 4))) && file.size <= ZST_MOST) {
          openZstd(file);
          return;
        }
        if (Parquet.isParquet(new Uint8Array(headerReader.result.slice(0, 4)))) {
          openParquet(file);
          return;
        }
        if (isXlsxName(file.name) && Xlsx.isZip(new Uint8Array(headerReader.result.slice(0, 4)))) {
          openXlsx(file);
          return;
        }
        var sharedKind = Readers && Readers.kindOf(file.name, new Uint8Array(headerReader.result.slice(0, 16)));
        if (sharedKind) {
          openShared(sharedKind, file, file._with);
          return;
        }
        if (/\.bam$/i.test(file.name)) {
          loadBam(file, indexes.filter(function(index) { return index._bam === file; })[0]);
          return;
        }
        // A BAM under another name: its marker is inside the first block
        if (isGzipped(headerReader.result) && !file._notBam) {
          BamReader.isBam(BamReader.fileSource(file)).then(function(yes) {
            file._notBam = true;
            if (yes) loadBam(file); else headerReader.onload();
          });
          return;
        }
        var check = checkMagicBytes(headerReader.result, file.name);
        if (!check.ok) {
          hideLoadingOverlay();
          showFileError(file.name, check.reason, check.hint);
          return;
        }

        // Gzipped file: decompressed as it is read; the first records show
        // at once and the rest is counted in the background
        if (check.gzipped) {
          loadGzStreaming(file);
          return;
        }

        // Streaming mode for large supported files (>10MB)
        if (file.size > STREAM_THRESHOLD && !check.gzipped) {
          var fmt = detectFormatFromName(file.name);
          if (fmt && (fmt === "fasta" || fmt === "fastq" || fmt === "vcf" || fmt === "bed" || fmt === "gff" || fmt === "csv" || fmt === "tsv")) {
            // Step 1: Count records (fast scan, no parsing)
            updateLoadingOverlay("Counting records...", 10);
            streamCount(file, fmt, function(pct) {
              updateLoadingOverlay("Scanning... " + pct + "%", 10 + Math.round(pct * 0.5));
            }, function(countData) {
              // Step 2: Read preview (first 5MB) and parse it
              updateLoadingOverlay("Reading preview...", 65);
              var previewBlob = file.slice(0, STREAM_PREVIEW_BYTES);
              var previewReader = new FileReader();
              previewReader.onload = function() {
                updateLoadingOverlay("Parsing preview...", 80);
                setTimeout(function() {
                  var previewPart = wholeRecordsOf(previewReader.result, fmt);
                  var parsed = parseFile(file.name, previewPart);
                  validateParsed(parsed, file.name);
                  notePartialRecord(parsed, previewPart);
                  // Mark as streaming with total count
                  parsed._streaming = true;
                  parsed._totalRecords = countData.totalRecords;
                  // Update stats to show total vs loaded
                  // The figures are of the loaded records; say how many of the
                  // file's those are, in a card of its own.
                  if (parsed.stats) {
                    parsed.stats = Object.assign({ "Records loaded": parsed.rows.length.toLocaleString() + " of " + countData.totalRecords.toLocaleString() }, parsed.stats);
                    parsed.stats["File size"] = formatBytes(file.size);
                  }
                  var rawPreview = previewReader.result.substring(0, 500000);
                  files.push({
                    name: file.name, size: file.size, text: null,
                    rawPreview: rawPreview, parsed: parsed,
                    truncated: true, fileRef: file,
                    _fullText: null,
                    _previewLines: parsed.rows.length,
                    _totalLines: countData.totalRecords
                  });
                  sessionHook(files[files.length - 1]);
                  noteInHistory(files[files.length - 1], null);
                  dropZone.style.display = "none";
                  workspace.classList.add("active");
                  activeTab = files.length - 1;
                  renderTabs();
                  updateToolbar();
                  hideLoadingOverlay();
                  renderView();
                  updateFooter(files[activeTab]);
                  settled(null);
                }, 10);
              };
              previewReader.readAsText(previewBlob);
            });
            return;
          }
        }

        // Magic bytes OK — read as text
        if (file.size > MAX_PREVIEW) {
          var reader = new FileReader();
          var blob = file.slice(0, MAX_PREVIEW);
          updateLoadingOverlay("Reading first 50 MB...", 30);
          reader.onprogress = function(e) { if (e.lengthComputable) updateLoadingOverlay("Reading... " + Math.round(e.loaded / 1024 / 1024) + " MB", 20 + Math.round(e.loaded / e.total * 30)); };
          reader.onload = function() {
            updateLoadingOverlay("Parsing data...", 60);
            setTimeout(function() { addFile(file.name, file.size, reader.result, true, file); hideLoadingOverlay(); }, 10);
          };
          reader.readAsText(blob);
        } else {
          var reader = new FileReader();
          updateLoadingOverlay("Reading file...", 30);
          reader.onprogress = function(e) { if (e.lengthComputable) updateLoadingOverlay("Reading... " + Math.round(e.loaded / 1024 / 1024) + " MB", 20 + Math.round(e.loaded / e.total * 40)); };
          reader.onload = function() {
            updateLoadingOverlay("Parsing data...", 70);
            setTimeout(function() { addFile(file.name, file.size, reader.result, false, file); hideLoadingOverlay(); }, 10);
          };
          reader.readAsText(file);
        }
      };
      headerReader.readAsArrayBuffer(file.slice(0, 16));
    });
  }

  // ── BAM files ──────────────────────────────────────────────────
  // bam.js decodes them; the reads go into the same table as SAM's. A file
  // is read from the start up to BAM_FIRST_READS, and a longer one says it
  // is partly loaded. With its .bai index, a region is read straight from
  // its place in the file, and the index's own counts give the totals.
  var BAM_FIRST_READS = 100000;
  var BAM_MAX_READS = 1000000; // about 700 MB of memory

  function isIndexOf(indexName, bamName) {
    var i = indexName.toLowerCase(), b = bamName.toLowerCase();
    return i === b + ".bai" || i === b.replace(/\.bam$/, "") + ".bai";
  }

  function nextPaint() { return new Promise(function(r) { setTimeout(r, 0); }); }

  function bamProgress(size, from, to) {
    return function(pos) {
      updateLoadingOverlay("Reading... " + formatBytes(pos) + " of " + formatBytes(size), from + Math.round(pos / size * (to - from)));
    };
  }

  async function loadBam(file, indexFile) {
    showLoadingOverlay(file.name, file.size);
    try {
      var source = BamReader.fileSource(file);
      var head = await BamReader.openBam(source);
      var t0 = performance.now();
      var res = await BamReader.readRecords(source, head, { limit: BAM_FIRST_READS, onProgress: bamProgress(file.size, 10, 80) });
      updateLoadingOverlay("Building the table...", 85);
      await nextPaint();
      var f = { name: file.name, size: file.size, text: null, rawPreview: "", parsed: null, truncated: false, fileRef: file,
        bam: { source: source, head: head, index: null, indexName: null, region: null, total: null, bytesRead: 0, problem: null, counts: null } };
      setBamReads(f, res, (performance.now() - t0) / 1000);
      f.bam.first = { rows: res.rows, exactTags: res.exactTags, complete: res.complete, problem: res.problem, pos: res.pos };
      if (indexFile) await readBamIndex(f, indexFile);
      openTab(f, f.text);
      if (f.truncated && !f.bam.index) askBamIndex(f);
    } catch (err) {
      showFileError(file.name, "Could not open this BAM file", String(err && err.message || err));
    }
    hideLoadingOverlay();
  }

  // Puts reads in a BAM tab's table: the start of the file, all of it, or a region.
  function setBamReads(f, res, seconds, region) {
    var parsed = samTable(res.rows, f.bam.head.text, res.exactTags);
    parsed.format = "sam";
    parsed.label = "BAM";
    parsed.parseTime = seconds.toFixed(3);
    parsed.warnings = [];
    f.parsed = parsed;
    f.bam.region = region || null;
    f.bam.problem = res.problem;
    if (!region) f.bam.bytesRead = res.problem || !res.complete ? res.pos : f.size;
    f.truncated = !res.complete || !!region;
    if (!region && res.complete) f.bam.total = res.rows.length;
    // The same reads as SAM text: all of it when short, or a start for Raw
    var lines = [f.bam.head.text], length = f.bam.head.text.length, i = 0;
    for (; i < res.rows.length && length < 500000; i++) {
      var line = BamReader.samLine(res.rows[i], res.exactTags[i]) + "\n";
      lines.push(line);
      length += line.length;
    }
    f.rawPreview = lines.join("").substring(0, 500000);
    f.text = i === res.rows.length && length <= 500000 && !f.truncated ? f.rawPreview : null;
  }

  function redrawBam(f) {
    _cachedFile = null; _cachedAll = null; _filterCache = null;
    heatmapCols = {};
    regionFilter = null; colFilters = {};
    selectedRows.clear();
    bookmarkedRows[files.indexOf(f)] = new Set(); // rows have changed places
    if (files[activeTab] !== f) return;
    currentPage = 0;
    renderTabs();
    updateToolbar();
    renderView();
  }

  async function readBamIndex(f, indexFile) {
    var index = BamReader.parseBai(new Uint8Array(await indexFile.arrayBuffer()));
    var refs = f.bam.head.refs.length;
    if (index.refs.length !== refs) {
      throw new Error("This index is for another file: it has " + index.refs.length + " sequences and " + f.name + " has " + refs + ".");
    }
    // Where it points to, there must be a block; its count of reads must be the file's
    var block = index.last + 18 <= f.size ? await f.bam.source.read(index.last, Math.min(f.size, index.last + 1024)) : new Uint8Array(0);
    var total = BamReader.indexTotal(index);
    if (!BamReader.isBgzf(block) || (total !== null && f.bam.first.complete && total !== f.bam.first.rows.length)) {
      throw new Error("This index is for another file, or " + f.name + " has changed since it was made. Make it again with samtools index.");
    }
    f.bam.index = index;
    f.bam.indexName = indexFile.name;
    if (f.bam.total === null) f.bam.total = total;
  }

  // A .bai opened on its own: for the BAM tab of that name, or the only one.
  function attachBamIndex(indexFile) {
    var open = files.filter(function(f) { return f.bam; });
    var f = open.filter(function(b) { return isIndexOf(indexFile.name, b.name); })[0] ||
      (files[activeTab] && files[activeTab].bam && !files[activeTab].bam.index ? files[activeTab] : open.length === 1 ? open[0] : null);
    if (!f) {
      showFileError(indexFile.name, "An index without its BAM file", "Open the BAM file first, or both together. The index tells BioPeek where each region is in it.");
      return;
    }
    readBamIndex(f, indexFile).then(function() {
      showToast("Index added to " + f.name + ": type a region such as " + exampleRegion(f) + " to go there");
      if (files[activeTab] === f) { updateToolbar(); renderView(); }
    }, function(err) { showFileError(indexFile.name, "Could not use this index", String(err && err.message || err)); });
  }

  function exampleRegion(f) {
    var ref = f.bam.head.refs[0];
    return ref ? ref.name + ":1-" + Math.min(ref.length, 10000) : "chr1:1-10000";
  }

  // The reads overlapping a region, through the index.
  async function showBamRegion(f, place) {
    var tid = f.bam.head.refs.findIndex(function(r) { return r.name === place.name; });
    if (tid === -1) { showToast("This file has no sequence named " + place.name); return; }
    var start = place.start === null ? 1 : place.start;
    var end = place.start === null ? f.bam.head.refs[tid].length : place.end === null ? place.start : place.end;
    var label = place.start === null ? place.name : place.name + ":" + start.toLocaleString() + (end !== start ? "-" + end.toLocaleString() : "");
    showLoadingOverlay(f.name, f.size);
    updateLoadingOverlay("Reading " + label + "...", 30);
    try {
      var t0 = performance.now();
      var res = await BamReader.readRegion(f.bam.source, f.bam.head, f.bam.index, tid, start - 1, end, { limit: BAM_FIRST_READS });
      setBamReads(f, res, (performance.now() - t0) / 1000, { label: label, name: place.name, start: start, end: end, complete: res.complete });
      redrawBam(f);
    } catch (err) {
      showFileError(f.name, "Could not read " + label, String(err && err.message || err));
    }
    hideLoadingOverlay();
  }

  // ── bigWig and bigBed (bbi.js) ─────────────────────────────────
  // Binary and indexed. The table holds the start of the file, up to
  // 100,000 records, as bedGraph (bigWig) or BED (bigBed); the coordinate
  // box reads any region. A bigWig region wider than 2 Mb reads the zoom
  // level that fits it, one row per summary bin with the bin's mean. The
  // figures in Stats are the file's own, from its header: the whole file.
  var BBI_FIRST = 100000, BBI_MOST = 200000, BBI_ZOOM_SPAN = 2000000, BBI_BINS = 4000;
  function isBbi(bytes) {
    if (!Bbi || bytes.length < 4) return false;
    var dv = new DataView(bytes.buffer, bytes.byteOffset, 4), le = dv.getUint32(0, true), be = dv.getUint32(0, false);
    return le === Bbi.BIGWIG || le === Bbi.BIGBED || be === Bbi.BIGWIG || be === Bbi.BIGBED;
  }

  async function openBbi(file) {
    try {
      updateLoadingOverlay("Reading the index...", 30);
      var r = await Bbi.open(BamReader.fileSource(file));
      var first = await Bbi.records(r, null, 0, 0, { limit: BBI_FIRST });
      var f = { name: file.name, size: file.size, text: null, rawPreview: "", parsed: null, fileRef: file, bbi: { reader: r, region: null, first: null } };
      setBbiRows(f, first.records, first.more, null);
      f.bbi.first = { parsed: f.parsed, rawPreview: f.rawPreview, truncated: f.truncated };
      hideLoadingOverlay();
      openTab(f, null);
    } catch (e) {
      hideLoadingOverlay();
      showFileError(file.name, "Could not read this bigWig or bigBed file", String(e && e.message || e));
      settled(e);
    }
  }

  // The kind of BED a bigBed holds, from its autoSql table name
  function bbiTextName(f) {
    var r = f.bbi.reader, stem = f.name.replace(/\.[^.]+$/, "");
    if (r.kind === "bigwig") return stem + ".bedgraph";
    var table = /table\s+(\w+)/i.exec(r.autoSql || "");
    var t = table ? table[1].toLowerCase() : "";
    return stem + (t === "narrowpeak" ? ".narrowPeak" : t === "broadpeak" ? ".broadPeak" : ".bed");
  }

  // records: full ones ({ value } or { rest }) or zoom bins ({ sum, validCount }).
  // region: null for the start of the file, else { label, zoom, more }
  function setBbiRows(f, records, more, region) {
    var r = f.bbi.reader, lines = new Array(records.length);
    for (var i = 0; i < records.length; i++) {
      // values to 6 significant digits, as bigWigToBedGraph prints them
      var x = records[i], tail = x.validCount !== undefined ? "\t" + +(x.sum / x.validCount).toPrecision(6)
        : x.value !== undefined ? "\t" + +x.value.toPrecision(6) : x.rest ? "\t" + x.rest : "";
      lines[i] = x.chrom + "\t" + x.start + "\t" + x.end + tail;
    }
    var text = lines.join("\n") + (lines.length ? "\n" : "");
    var parsed = parseFile(bbiTextName(f), text);
    validateParsed(parsed, f.name);
    var inf = Bbi.info(r), stats = {};
    stats[r.kind === "bigwig" ? "bigWig" : "bigBed"] = "version " + inf.version;
    if (r.kind === "bigbed") stats["Items (whole file)"] = inf.items;
    if (inf.basesCovered !== undefined) stats["Bases covered (whole file)"] = inf.basesCovered;
    if (r.kind === "bigwig" && inf.basesCovered) {
      stats["Mean (whole file)"] = +inf.mean.toPrecision(6);
      stats["Min (whole file)"] = +inf.min.toPrecision(6);
      stats["Max (whole file)"] = +inf.max.toPrecision(6);
      stats["Std (whole file)"] = +inf.std.toPrecision(6);
    }
    stats["Chromosomes"] = inf.chromosomes;
    stats["Zoom levels"] = inf.zoomLevels ? r.zooms.map(function(z) { return z.reduction.toLocaleString(); }).join(", ") + " bases" : "none";
    stats["Records loaded"] = records.length.toLocaleString() + (region ? " in " + region.label : " from the start") + (more ? " (more follow)" : "");
    parsed.stats = stats;
    f.parsed = parsed;
    f.rawPreview = text.substring(0, 500000);
    f.truncated = true;
    f.bbi.region = region;
    f.bbi.more = more;
  }

  async function showBbiRegion(f, place) {
    var r = f.bbi.reader, c = r.byName.get(place.name);
    if (!c) { showToast("This file has no sequence named " + place.name); return; }
    var start = place.start === null ? 0 : place.start - 1;
    var end = place.start === null ? c.size : place.end === null ? place.start : place.end;
    var label = place.start === null ? place.name : place.name + ":" + (start + 1).toLocaleString() + (end !== start + 1 ? "-" + end.toLocaleString() : "");
    showLoadingOverlay(f.name, f.size);
    updateLoadingOverlay("Reading " + label + "...", 30);
    try {
      var zoom = r.kind === "bigwig" && end - start > BBI_ZOOM_SPAN ? Bbi.zoomFor(r, end - start, BBI_BINS) : null;
      var res = zoom ? { records: await Bbi.zoomRecords(r, zoom, place.name, start, end), more: false }
        : await Bbi.records(r, place.name, start, end, { limit: BBI_MOST });
      setBbiRows(f, res.records, res.more, { label: label, zoom: zoom });
      redrawBam(f);
    } catch (err) {
      showFileError(f.name, "Could not read " + label, String(err && err.message || err));
    }
    hideLoadingOverlay();
  }

  function backToBbiStart(f) {
    var first = f.bbi.first;
    f.parsed = first.parsed; f.rawPreview = first.rawPreview; f.truncated = first.truncated;
    f.bbi.region = null;
    redrawBam(f);
  }

  function bbiBanner(f) {
    var b = f.bbi, n = f.parsed.rows.length, bar = document.createElement("div"), span = document.createElement("span");
    bar.className = "vw-bam-bar";
    var recs = function(k) { return k.toLocaleString() + (k === 1 ? " record" : " records"); };
    if (!b.region) span.textContent = "The first " + recs(n) + " of the file" + (b.more ? "" : " (all of it)") + ". Type a region in the box beside the search to read it from the file, such as " +
      (b.reader.chroms[0] ? b.reader.chroms[0].name + ":1-100000" : "chr1:1-100000") + ".";
    else if (b.region.zoom) span.textContent = n.toLocaleString() + " bins of " + b.region.zoom.reduction.toLocaleString() + " bases across " + b.region.label +
      ", from the file's zoom level " + b.region.zoom.level + "; each value is its bin's mean. A region of 2 Mb or less reads every record.";
    else span.textContent = (b.more ? "The first " + recs(n) + " overlapping " : recs(n) + (n === 1 ? " overlaps " : " overlap ")) + b.region.label + ", read through the index.";
    bar.appendChild(span);
    // Here too, as the Tracks view hides the box beside the search
    var box = document.createElement("input");
    box.type = "text";
    box.className = "vw-bbi-region";
    box.placeholder = "Region, such as chr1:1-100000";
    box.setAttribute("aria-label", "Read a region from the file");
    box.value = b.region ? b.region.label : "";
    box.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      var val = box.value.trim();
      if (!val) { if (b.region) backToBbiStart(f); return; }
      var place = core.parseRegion(val, b.reader.chroms.map(function(c) { return c.name; }));
      if (!place) { showToast("Use chr1:12345 or chr1:1000-5000"); return; }
      showBbiRegion(f, place);
    });
    bar.appendChild(box);
    if (b.region) bar.appendChild(barButton("Back to the start of the file", "Show the first records again", function() { backToBbiStart(f); }));
    return bar;
  }

  // ── Tabix and CSI indexes ──────────────────────────────────────
  // A bgzipped VCF, BED, GFF or other tab-separated file larger than its
  // preview, opened with its .tbi or .csi: the coordinate box reads a
  // region straight from its place in the file, as tabix does.
  var TABIX_MAX_LINES = 200000;

  function isTabixIndexOf(indexName, gzName) {
    var i = indexName.toLowerCase(), g = gzName.toLowerCase();
    return i === g + ".tbi" || i === g + ".csi";
  }

  async function readTabixIndex(f, indexFile) {
    var rd = BamReader.blockReader(BamReader.fileSource(indexFile), 0), parts = [], n = 0, part;
    while ((part = await rd.next())) { parts.push(part.data); n += part.data.length; }
    if (rd.problem) throw new Error("The index is damaged: " + rd.problem + ".");
    var bytes = new Uint8Array(n), at = 0;
    parts.forEach(function(p) { bytes.set(p, at); at += p.length; });
    if (!n) throw new Error("This is not a tabix or CSI index: it is not compressed as one (BGZF).");
    var index = Tabix.parseIndex(bytes);
    if (!index.format) throw new Error("This CSI index has no tabix header, so it is for a BAM or BCF file, not this text file.");
    f.tabix = { index: index, source: BamReader.fileSource(f.fileRef), indexName: indexFile.name, header: null, region: null, first: null };
  }

  // An index opened on its own: for the open .gz tab of that name, or the
  // only one that is partly loaded.
  function attachTabixIndex(indexFile) {
    var open = files.filter(function(f) { return f._gz && f.fileRef && !f.fileRef._pieces; });
    var f = open.filter(function(g) { return isTabixIndexOf(indexFile.name, g.fileRef.name); })[0] ||
      (open.indexOf(files[activeTab]) !== -1 && !files[activeTab].tabix ? files[activeTab] : open.length === 1 ? open[0] : null);
    if (!f) {
      var whole = files.filter(function(g) { return isTabixIndexOf(indexFile.name, g.name + ".gz") || isTabixIndexOf(indexFile.name, g.name + ".bgz"); })[0];
      if (whole) { showToast(whole.name + " is loaded whole, so it needs no index."); return; }
      showFileError(indexFile.name, "An index without its file", "Open the bgzipped file (.vcf.gz, .bed.gz, .gff.gz) first, or both together. The index tells BioPeek where each region is in it.");
      return;
    }
    readTabixIndex(f, indexFile).then(function() {
      showToast("Index added to " + f.name + ": type a region such as " + (f.tabix.index.names[0] || "chr1") + ":1-100000 to read it");
      if (files[activeTab] === f) { updateToolbar(); renderView(); }
    }, function(err) { showFileError(indexFile.name, "Could not use this index", String(err && err.message || err)); });
  }

  // The lines overlapping a region, through the index, as the table
  async function showTabixRegion(f, place) {
    var t = f.tabix, start = place.start === null ? 1 : place.start;
    // a whole sequence: to its end, which a CSI index allows past 2^31
    var end = place.start === null ? Number.MAX_SAFE_INTEGER : place.end === null ? place.start : place.end;
    var label = place.start === null ? place.name : place.name + ":" + start.toLocaleString() + (end !== start ? "-" + end.toLocaleString() : "");
    showLoadingOverlay(f.name, f.size);
    updateLoadingOverlay("Reading " + label + "...", 30);
    try {
      if (t.header === null) t.header = await Tabix.headerText(t.source, t.index);
      var res = await Tabix.region(t.source, t.index, place.name, start, end, { limit: TABIX_MAX_LINES });
      if (!t.first) t.first = { parsed: f.parsed, rawPreview: f.rawPreview, truncated: f.truncated };
      var text = t.header + res.lines.join("\n") + (res.lines.length ? "\n" : "");
      var parsed = parseFile(f.name, text);
      validateParsed(parsed, f.name);
      f.parsed = parsed;
      f.rawPreview = text.substring(0, 500000);
      f.truncated = true;
      t.region = { label: label, n: res.lines.length, more: res.more, problem: res.problem };
      redrawBam(f);
    } catch (err) {
      showFileError(f.name, "Could not read " + label, String(err && err.message || err));
    }
    hideLoadingOverlay();
  }

  function backToTabixStart(f) {
    var first = f.tabix.first;
    if (first) { f.parsed = first.parsed; f.rawPreview = first.rawPreview; f.truncated = first.truncated; }
    f.tabix.region = null;
    redrawBam(f);
  }

  function tabixBanner(f) {
    var r = f.tabix.region;
    if (!r) return null;
    var bar = document.createElement("div");
    bar.className = "vw-bam-bar" + (r.problem ? " vw-bam-warn" : "");
    var span = document.createElement("span");
    var lines = function(k) { return k.toLocaleString() + (k === 1 ? " line" : " lines"); };
    span.textContent = r.problem ? "The file is damaged: " + r.problem + ". Showing the " + lines(r.n) + " of " + r.label + " before that."
      : (r.more ? "The first " + lines(r.n) + " overlapping " : lines(r.n) + (r.n === 1 ? " overlaps " : " overlap ")) + r.label + ", read through the index.";
    bar.appendChild(span);
    bar.appendChild(barButton("Back to the start of the file", "Show the preview again", function() { backToTabixStart(f); }));
    return bar;
  }

  function backToBamStart(f) {
    setBamReads(f, f.bam.first, 0);
    redrawBam(f);
  }

  async function readMoreBam(f) {
    showLoadingOverlay(f.name, f.size);
    try {
      var t0 = performance.now();
      var res = await BamReader.readRecords(f.bam.source, f.bam.head, { limit: BAM_MAX_READS, onProgress: bamProgress(f.size, 5, 90) });
      setBamReads(f, res, (performance.now() - t0) / 1000);
      f.bam.first = { rows: res.rows, exactTags: res.exactTags, complete: res.complete, problem: res.problem, pos: res.pos };
      f.bam.readMax = !res.complete && !res.problem;
      redrawBam(f);
    } catch (err) {
      showFileError(f.name, "Could not read the whole file", String(err && err.message || err));
    }
    hideLoadingOverlay();
  }

  function barButton(label, title, run) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "vw-tbtn vw-bam-btn";
    b.textContent = label;
    b.title = title;
    b.addEventListener("click", run);
    return b;
  }

  // Above a BAM's table: what part of the file is shown, and how to see the
  // rest. Nothing when the whole file is here and sound.
  function bamBanner(f) {
    var b = f.bam, n = f.parsed.rows.length, text = "", buttons = [];
    var reads = function(k) { return k.toLocaleString() + (k === 1 ? " read" : " reads"); };
    if (b.region) {
      text = (b.region.complete ? reads(n) + (n === 1 ? " overlaps " : " overlap ") : "The first " + reads(n) + " overlapping ") + b.region.label + ".";
      buttons.push(barButton("Back to the start of the file", "Show the first reads again", function() { backToBamStart(f); }));
    } else if (b.problem) {
      text = "This file is damaged: " + b.problem + ". Showing the " + reads(n) + " before that.";
    } else if (f.truncated) {
      text = "Showing the first " + reads(n) + (b.total !== null ? " of " + b.total.toLocaleString() : "") + ". Filters, sorting and Stats cover these reads only.";
      if (!b.readMax) {
        var all = b.total !== null && b.total <= BAM_MAX_READS;
        buttons.push(barButton(all ? "Read all" : "Read up to 1,000,000", "Uses more memory: about 70 MB for 100,000 reads", function() { readMoreBam(f); }));
      }
    } else if (!b.head.complete) {
      text = "This file has no end marker, so it may have been cut short. Its " + reads(n) + " are all shown.";
    }
    if (f.truncated && !b.index && !b.problem) {
      text += " Add the .bai index to go to any region.";
      buttons.push(barButton("Add index (.bai)", "Choose the index made by samtools index", function() {
        var pick = document.createElement("input");
        pick.type = "file";
        pick.accept = ".bai";
        pick.addEventListener("change", function() { if (pick.files[0]) attachBamIndex(pick.files[0]); });
        pick.click();
      }));
    }
    if (!text) return null;
    var bar = document.createElement("div");
    bar.className = "vw-bam-bar" + (b.problem || !b.head.complete ? " vw-bam-warn" : "");
    var span = document.createElement("span");
    span.textContent = text;
    bar.appendChild(span);
    buttons.forEach(function(btn) { bar.appendChild(btn); });
    return bar;
  }

  // Stats of a partly loaded BAM: say so in place of the text files' card.
  function bamPartialCard(f) {
    var card = document.createElement("div");
    card.className = "vw-stat-card";
    card.style.cssText = "border-color:var(--vw-amber);grid-column:1 / -1;";
    card.innerHTML = '<div class="vw-stat-label" style="color:var(--vw-amber)">' + (f.bam.region ? "One region" : "Partly loaded") + '</div>' +
      '<div style="font-size:13px;color:var(--vw-text-dim);margin:6px 0">' + escapeHtml("The figures and charts above cover the " +
      f.parsed.rows.length.toLocaleString() + " loaded reads" + (f.bam.region ? " of " + f.bam.region.label : "") +
      ", except where they say whole file" + (f.bam.counts && !f.bam.region && !f.bam.counts.problem ? ", and the read counts at the top, which are the whole file's (Count every read)" : "") + ".") + '</div>';
    return card;
  }

  // Whole-file figures: per sequence from the index, and the counts that
  // samtools flagstat gives, worked out by reading the file once.
  function addBamCharts(container, f) {
    var b = f.bam;
    if (b.index && f.truncated) {
      var bars = [];
      b.index.refs.forEach(function(r, i) { if (r.mapped) bars.push({ label: b.head.refs[i].name, value: r.mapped, color: "#7c3aed" }); });
      if (bars.length) addChartCard(container, "Mapped reads by sequence (whole file, from the index" + (bars.length > 24 ? "; first 24" : "") + ")",
        svgBarChart(bars.slice(0, 24), { labelWidth: 60 }), 3);
    }
    var card = document.createElement("div");
    card.className = "vw-stat-card vw-bam-counts";
    card.style.gridColumn = "1 / -1";
    card.innerHTML = '<div class="vw-stat-label">Read counts (whole file)</div>';
    var body = document.createElement("div");
    card.appendChild(body);
    container.appendChild(card);
    function show() {
      var c = b.counts.counts, failed = c.total[1] > 0;
      var of = function(k, base) { return c[base][0] ? " (" + (c[k][0] / c[base][0] * 100).toFixed(2) + "%)" : ""; };
      var lines = [["Total", "total"], ["Primary", "primary"], ["Secondary", "secondary"], ["Supplementary", "supplementary"],
        ["Duplicates", "duplicates"], ["Primary duplicates", "primaryDuplicates"], ["Mapped", "mapped", "total"], ["Primary mapped", "primaryMapped", "primary"],
        ["Paired in sequencing", "paired"], ["Read 1", "read1"], ["Read 2", "read2"], ["Properly paired", "properlyPaired", "paired"],
        ["Both mates mapped", "withMateMapped"], ["Mate not mapped (singletons)", "singletons", "paired"],
        ["Mate on another sequence", "mateOtherChrom"], ["Mate on another sequence, MAPQ 5 or more", "mateOtherChromMapq5"]];
      body.innerHTML = (b.counts.problem ? '<div class="vw-bam-note">' + escapeHtml("Counted up to the damage: " + b.counts.problem + ".") + '</div>' : "") +
        '<table class="vw-bam-table"><thead><tr><th>Reads</th><th>Passed QC</th>' + (failed ? "<th>Failed QC</th>" : "") + "</tr></thead><tbody>" +
        lines.map(function(l) {
          return "<tr><td>" + escapeHtml(l[0]) + "</td><td>" + c[l[1]][0].toLocaleString() + (l[2] ? of(l[1], l[2]) : "") + "</td>" +
            (failed ? "<td>" + c[l[1]][1].toLocaleString() + "</td>" : "") + "</tr>";
        }).join("") + '</tbody></table><div class="vw-bam-note">The same counts as samtools flagstat.</div>';
    }
    function count() {
      body.textContent = "Counting...";
      BamReader.flagstat(b.source, b.head, { onProgress: function(pos) { body.textContent = "Counting... " + Math.round(pos / f.size * 100) + "%"; } })
        .then(function(res) {
          b.counts = res;
          // the figures at the top become the whole file's too
          if (f.truncated && !b.region && files[activeTab] === f && currentView === "stats") renderView();
          else show();
        }, function(err) { body.textContent = "Could not count the reads: " + (err && err.message || err); });
    }
    if (b.counts) show();
    else if (!f.truncated || f.size < 20 * 1024 * 1024) count();
    else body.appendChild(barButton("Count every read", "Reads the whole file once (" + formatBytes(f.size) + ") without keeping it in memory", count));
  }

  // `action` ({ label, run }) adds a button for a choice the person makes, such
  // as loading through a proxy; the message then stays until they choose.
  function showFileError(name, reason, hint, action) {
    settled(reason, name);
    // Show inline error in the drop zone or as a notification
    var existing = document.getElementById("vw-file-error");
    if (existing) existing.remove();

    var errDiv = document.createElement("div");
    errDiv.id = "vw-file-error";
    errDiv.style.cssText = "position:fixed;top:80px;left:50%;transform:translateX(-50%);z-index:500;" +
      "background:var(--vw-panel);border:1px solid var(--vw-red);border-radius:10px;padding:16px 24px;" +
      "box-shadow:0 8px 30px rgba(0,0,0,0.4);box-sizing:border-box;width:max-content;max-width:min(480px, calc(100vw - 20px));overflow-wrap:anywhere;font-family:var(--vw-sans);";
    errDiv.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">' +
        '<span style="color:var(--vw-red);font-size:18px">&#9888;</span>' +
        '<strong style="color:var(--vw-text);font-size:14px">' + escapeHtml(name) + '</strong>' +
      '</div>' +
      '<div style="color:var(--vw-red);font-size:13px;font-weight:600;margin-bottom:6px">' + escapeHtml(reason) + '</div>' +
      '<div style="color:var(--vw-text-dim);font-size:12px;white-space:pre-line;line-height:1.5;font-family:var(--vw-mono)">' + escapeHtml(hint) + '</div>' +
      '<div style="display:flex;gap:8px;margin-top:10px">' +
        (action ? '<button type="button" data-action style="padding:4px 14px;border-radius:6px;border:1px solid var(--vw-accent);' +
          'background:var(--vw-panel);color:var(--vw-text);cursor:pointer;font-size:12px;font-family:var(--vw-sans)">' + escapeHtml(action.label) + '</button>' : '') +
        '<button type="button" data-dismiss style="padding:4px 14px;border-radius:6px;border:1px solid var(--vw-border);' +
          'background:var(--vw-panel);color:var(--vw-text-dim);cursor:pointer;font-size:12px;font-family:var(--vw-sans)">Dismiss</button>' +
      '</div>';
    errDiv.setAttribute("role", "alert");
    document.body.appendChild(errDiv);
    errDiv.querySelector("[data-dismiss]").addEventListener("click", function() { errDiv.remove(); });
    if (action) {
      errDiv.querySelector("[data-action]").addEventListener("click", function() { errDiv.remove(); action.run(); });
      return;
    }

    // Auto-dismiss after 10s
    setTimeout(function() { if (errDiv.parentElement) errDiv.remove(); }, 10000);
  }

  // Loads a file from a link. When the server does not let web pages read it,
  // BioPeek does not send the link anywhere else on its own: it explains, and
  // offers AllOrigins, a public proxy, as a choice. The proxy receives the full
  // link, which for a signed or private link includes its access token.
  // A compressed or BAM file opens as if it had been dropped (the answer is
  // then ""); anything else is given back as text.
  var MAX_REMOTE_BINARY = 300 * 1024 * 1024;
  function textOrFile(resp, name) {
    if (/\.(bam|gz|bgz)$/i.test(name) && Number(resp.headers.get("content-length")) > MAX_REMOTE_BINARY) {
      throw new Error("The file is " + formatBytes(Number(resp.headers.get("content-length"))) + ", too large to open from a link.");
    }
    return resp.arrayBuffer().then(function(buf) {
      if (buf.byteLength === 0) throw new Error("The file is empty.");
      if (!isGzipped(buf)) {
        var text = new TextDecoder().decode(buf);
        if (core.isWebPage(text)) throw new Error("The link leads to a web page, not to a file. It may be a sign-in or preview page: look there for a download link.");
        return text;
      }
      loadFiles([new File([buf], name)]);
      return "";
    });
  }

  function loadRemoteFile(url, name, onText, onEnd) {
    fetch(url).then(function(resp) {
      if (!resp.ok) throw new Error("The server answered HTTP " + resp.status + ".");
      return textOrFile(resp, name);
    }, function() {
      return null; // blocked (CORS) or unreachable: offer the choice below
    }).then(function(text) {
      if (text === "") return; // opened as a file
      if (text !== null) { onText(text); return; }
      showFileError(name, "This server does not let web pages read the file",
        "Download the file and drop it here; it stays on this computer.\n\n" +
        "Or load it through AllOrigins, a public proxy. AllOrigins receives the full link" +
        (core.linkCarriesQuery(url) ? ", including the part after \"?\", which can hold a sign-in token" : "") + ".",
        { label: "Load through AllOrigins", run: function() {
          footerRows.textContent = "Loading " + name + " through AllOrigins...";
          fetch(core.proxyUrl(url)).then(function(resp) {
            if (!resp.ok) throw new Error("AllOrigins answered HTTP " + resp.status + ".");
            return textOrFile(resp, name);
          }).then(function(text) { if (text !== null && text !== "") onText(text); }).catch(function(err) {
            showFileError(name, "Failed to load URL", String(err.message || err) + "\n\nDownload the file and drop it here instead.");
          });
        } });
    }).catch(function(err) {
      showFileError(name, "Failed to load URL", String(err.message || err) + "\n\nDownload the file and drop it here instead.");
    }).finally(function() { if (onEnd) onEnd(); });
  }

  function addFile(name, size, text, truncated, fileRef) {
    dismissAllOverlays();
    // Only the start of the file was read (its first MAX_PREVIEW bytes):
    // the text kept for Load Full File is that start, not the file.
    var readPartial = !!(truncated && fileRef);
    // Chunked preview: for large files, only parse first N lines
    var fullText = null;
    var linePreview = null;
    // A structure is read whole: half a molecule is no use
    if (text.length > MAX_PREVIEW_BYTES && detectFormat(name, text) !== "structure") {
      linePreview = previewText(text, MAX_PREVIEW_LINES, name);
      if (linePreview.truncated) {
        fullText = text; // keep reference for "Load Full File"
        text = linePreview.text;
        truncated = true;
      }
    }

    var parsed = parseFile(name, text);

    // Stage 3: Post-parse validation
    validateParsed(parsed, name);
    if (linePreview && linePreview.truncated) notePartialRecord(parsed, text);

    // Keep raw text only for raw view and browser bridge — for files >10MB, discard to save memory
    var keepText = size <= 10 * 1024 * 1024 ? text : null;
    var rawPreview = text.substring(0, 500000); // keep first 500K chars for raw view
    if (parsed.structure) parsed.structure.text = text; // for the 3D view

    openTab({ name: name, size: size, text: keepText, rawPreview: rawPreview, parsed: parsed, truncated: truncated, fileRef: fileRef || null, _from: addingFrom || undefined,
      _fullText: fullText, _readPartial: readPartial, _previewLines: linePreview ? Math.min(MAX_PREVIEW_LINES, linePreview.totalLines) : null, _totalLines: linePreview ? linePreview.totalLines : null },
      text);
  }

  // A new tab for a file that has been read, noted in the recent files with
  // its text (when there is any) if it is small.
  function openTab(file, text) {
    var name = file.name, size = file.size, parsed = file.parsed;
    files.push(file);
    sessionHook(file);
    dropZone.style.display = "none";
    workspace.classList.add("active");
    renderTabs();
    switchTab(files.length - 1);
    settled(null);

    noteInHistory(file, text);

    // Show validation warnings if any
    if (parsed.warnings && parsed.warnings.length > 0) {
      showFileWarning(name, parsed.warnings);
    }

    // Show validation panel for format-specific issues
    var lastFile = files[files.length - 1];
    if (lastFile) {
      var vIssues = validateFile(lastFile);
      if (vIssues.length > 0) showValidationPanel(lastFile);
    }
  }

  // A tab in the recent files: its text when small, else the way back to
  // the file on disk where the browser gives one; sessions find it there.
  // The File a tab was made from, as given to loadFiles: a .zst's or a
  // small .gz's tab has the File inside, or none, and keeps the one given
  function sourceOf(tab) {
    var f = tab._from || tab.fileRef || null;
    return f && f._from ? f._from : f;
  }

  // A tab made from a file a session is opening: given to that session as
  // it is made, before it is drawn (openSession's waitForTab). A tab made
  // with it (an AnnData file's genes) waits with it.
  function sessionHook(tab) {
    if (tab._partOf) { if (tab._partOf._checking) { tab._checking = true; holdData(tab); } return; }
    var src = sourceOf(tab);
    if (src && src._restore) { var take = src._restore; src._restore = null; take(tab); }
  }
  // While a tab's file is checked, its rows, text and figures are set aside,
  // so nothing (a view, an export, Find in other tabs, Diff, the Excel
  // export of all tabs) can read them; they come back once it matches.
  // What is worked out meanwhile (the count of a large file) is kept.
  function holdData(f) {
    if (f._held || !f.parsed) return;
    f._held = { rows: f.parsed.rows, stats: f.parsed.stats, structure: f.parsed.structure, text: f.text, rawPreview: f.rawPreview, fullText: f._fullText };
    f.parsed.rows = [];
    f.parsed.stats = {};
    f.parsed.structure = null;
    f.text = null;
    f.rawPreview = "";
    f._fullText = null;
  }
  function releaseData(f) {
    var h = f._held;
    if (!h) return;
    f._held = null;
    f.parsed.rows = h.rows;
    f.parsed.stats = Object.assign(h.stats || {}, f.parsed.stats || {});
    f.parsed.structure = h.structure;
    f.text = h.text;
    f.rawPreview = h.rawPreview;
    f._fullText = h.fullText;
  }
  // While the tab shown is checked, nothing in the page acts on it: clicks
  // (but for the tabs), shortcut keys, copying and the context menu
  (function() {
    var told = 0;
    var stop = function(e) {
      var f = files[activeTab];
      if (!f || !f._checking) return;
      var t = e.target && e.target.closest ? e.target : null;
      if (e.type === "click" || e.type === "contextmenu" || e.type === "dragstart") {
        if (!t || !t.closest("#vw-workspace") || t.closest("#vw-tabs")) return;
      } else if (e.type === "keydown") {
        if (!(e.ctrlKey || e.metaKey || e.altKey) || e.key === "Control" || e.key === "Meta" || e.key === "Alt") return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (Date.now() - told > 2000) { told = Date.now(); showToast("Wait until " + f.name + " is checked: it opens as the session saved it, or is closed if it has changed."); }
    };
    ["click", "contextmenu", "dragstart", "keydown", "copy", "cut"].forEach(function(type) { document.addEventListener(type, stop, true); });
  })();
  // While its file is checked, a tab a session opened shows no data
  var addingFrom = null; // the File a tab addFile makes comes from, when its fileRef is not it

  function noteInHistory(file, text) {
    // A tab made with another from one file (an AnnData file's genes) comes
    // back with it
    if (file._partOf) return;
    // a tab a session is checking: noted once it is the session's file
    if (file._checking) { file._noteLater = { text: text }; return; }
    var name = file.name, size = file.size, parsed = file.parsed;
    var entryId = name + "_" + Date.now();
    file._historyId = entryId;
    printSoon(file);
    var histStats = {};
    if (parsed.stats) {
      // Copy a few key stats for the history card
      var s = parsed.stats;
      if (s.sequences !== undefined) histStats.sequences = s.sequences;
      if (s.gc !== undefined) histStats.gc = s.gc;
      if (s.q30 !== undefined) histStats.q30 = s.q30;
      if (s.meanQual !== undefined) histStats.meanQual = s.meanQual;
      if (s.variants !== undefined) histStats.variants = s.variants;
      if (s.intervals !== undefined) histStats.intervals = s.intervals;
    }
    // A BCF or CRAM is kept as the file it is, not as the VCF or SAM text
    // shown for it, with the files it opens with (a CRAM's .crai and
    // reference); a BAM with its index
    var pieces = file.fileRef && file.fileRef._piecesShared;
    var indexName = file.bam && file.bam.indexName;
    var companions = pieces ? [pieces.crai, pieces.fasta, pieces.fai].filter(Boolean).map(function(c) { return c.name; }) : indexName ? [indexName] : [];
    // the handle of the file it was opened from (long.csv.zst for long.csv)
    var source = sourceOf(file);
    Promise.all([diskHandles.of(source && source.name || name)].concat(companions.map(function(c) { return diskHandles.of(c); }))).then(function(h) {
      return HistoryDB.addEntry({
        id: entryId,
        name: name,
        format: parsed.format || (file.bam ? "bam" : "unknown"),
        size: size,
        rowCount: parsed.rows ? parsed.rows.length : 0,
        date: Date.now(),
        stats: histStats,
        content: text && size <= HistoryDB.SESSION_LIMIT && !pieces ? text : null,
        handle: h[0] || null,
        indexHandle: indexName ? h[1] || null : null,
        companionHandles: h.slice(1).filter(Boolean),
        companions: companions,
        // the file to choose on disk (long.csv.zst for the tab long.csv)
        diskName: source && source.name && source.name !== name ? source.name : undefined
      });
    }).catch(function() {});
    store.set("vw-last-session", entryId);
  }

  function showFileWarning(name, warnings) {
    var existing = document.getElementById("vw-file-warning");
    if (existing) existing.remove();

    var warnDiv = document.createElement("div");
    warnDiv.id = "vw-file-warning";
    warnDiv.style.cssText = "position:fixed;top:80px;right:20px;z-index:500;" +
      "background:var(--vw-panel);border:1px solid var(--vw-amber);border-radius:10px;padding:14px 20px;" +
      "box-shadow:0 8px 30px rgba(0,0,0,0.3);box-sizing:border-box;max-width:min(400px, calc(100vw - 40px));overflow-wrap:anywhere;font-family:var(--vw-sans);";
    warnDiv.innerHTML =
      '<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">' +
        '<span style="color:var(--vw-amber);font-size:16px">&#9888;</span>' +
        '<strong style="color:var(--vw-text);font-size:13px">' + escapeHtml(name) + '</strong>' +
      '</div>' +
      '<ul style="color:var(--vw-amber);font-size:12px;margin:0;padding-left:18px;line-height:1.6">' +
        warnings.map(function(w) { return '<li>' + escapeHtml(w) + '</li>'; }).join("") +
      '</ul>' +
      '<button style="margin-top:8px;padding:3px 12px;border-radius:6px;border:1px solid var(--vw-border);' +
        'background:var(--vw-panel);color:var(--vw-text-dim);cursor:pointer;font-size:12px;font-family:var(--vw-sans)" ' +
        '">Dismiss</button>';
    document.body.appendChild(warnDiv);
    warnDiv.querySelector("button").addEventListener("click", function() { warnDiv.remove(); });

    setTimeout(function() { if (warnDiv.parentElement) warnDiv.remove(); }, 8000);
  }

  // ── Tab management ─────────────────────────────────────────────
  // Feature 1: Tab color map by format
  var TAB_FORMAT_COLORS = {
    vcf: "#60a5fa", fasta: "#34d399", fastq: "#2dd4bf", bed: "#fbbf24",
    gff: "#a78bfa", sam: "#f87171", csv: "#fb923c", tsv: "#94a3b8", structure: "#2dd4bf"
  };

  function renderTabs() {
    // Remove all tabs except the add button
    var existing = tabsEl.querySelectorAll(".vw-tab");
    existing.forEach(function(el) { el.remove(); });

    files.forEach(function(f, i) {
      var tab = document.createElement("div");
      tab.className = "vw-tab" + (i === activeTab ? " active" : "");
      var info = FORMAT_MAP[f.parsed.format] || FORMAT_MAP.txt;
      // Feature 1: Colored left border by format
      var fmtColor = TAB_FORMAT_COLORS[f.parsed.format] || "#94a3b8";
      tab.style.borderLeft = "3px solid " + fmtColor;
      // Feature 6: Row count in tab title
      var rc = f.parsed.rows.length;
      var rcLabel = rc < 1000 ? String(rc) : rc < 1000000 ? (rc / 1000).toFixed(rc < 10000 ? 1 : 0) + "K" : (rc / 1000000).toFixed(1) + "M";
      var displayName = f.displayName || f.name;
      tab.innerHTML = '<span class="vw-tab-icon">' + info.icon + '</span>' +
        '<span class="vw-tab-label">' + escapeHtml(displayName) + ' <span style="color:var(--vw-text-muted);font-size:12px">(' + rcLabel + ')</span></span>' +
        '<span class="vw-tab-close" title="Close" data-idx="' + i + '">&times;</span>';
      // Feature 2: Tab tooltip with file info
      var colCount = f.parsed.columns ? f.parsed.columns.length : 0;
      var parseTime = f.parsed.parseTime || "?";
      tab.title = f.parsed.format.toUpperCase() + " | " + formatBytes(f.size) + " | " +
        rc.toLocaleString() + " rows | " + colCount + " cols | parsed in " + parseTime + "s";
      tab.addEventListener("click", function(e) {
        if (e.target.classList.contains("vw-tab-close")) {
          closeTab(parseInt(e.target.dataset.idx));
        } else {
          switchTab(i);
        }
      });
      // Feature 3: Rename tab on double-click
      (function(tabIdx, tabEl) {
        var labelSpan = tabEl.querySelector ? null : null; // will query after insert
        tabEl.addEventListener("dblclick", function(e) {
          if (e.target.classList.contains("vw-tab-close")) return;
          var lbl = tabEl.querySelector(".vw-tab-label");
          if (!lbl) return;
          var curName = files[tabIdx].displayName || files[tabIdx].name;
          var input = document.createElement("input");
          input.type = "text";
          input.value = curName;
          input.style.cssText = "width:100px;font-size:12px;padding:1px 4px;border:1px solid var(--vw-accent);border-radius:3px;background:var(--vw-tab-bg);color:var(--vw-text);outline:none;font-family:var(--vw-sans);";
          input.addEventListener("click", function(ev) { ev.stopPropagation(); });
          input.addEventListener("dblclick", function(ev) { ev.stopPropagation(); });
          lbl.textContent = "";
          lbl.appendChild(input);
          input.focus();
          input.select();
          function commit() {
            var newName = input.value.trim();
            if (newName && newName !== files[tabIdx].name) {
              files[tabIdx].displayName = newName;
            } else {
              delete files[tabIdx].displayName;
            }
            renderTabs();
          }
          input.addEventListener("blur", commit);
          input.addEventListener("keydown", function(ev) {
            if (ev.key === "Enter") { ev.preventDefault(); commit(); }
            else if (ev.key === "Escape") { renderTabs(); }
          });
        });
      })(i, tab);
      // Feature 4: Tab context menu (right-click) for Duplicate
      (function(tabIdx) {
        tab.addEventListener("contextmenu", function(e) {
          e.preventDefault();
          closeContextMenu();
          var menu = document.createElement("div");
          menu.className = "vw-ctx-menu";
          menu.id = "vw-ctx-menu";
          var items = [
            { label: "Duplicate tab", action: function() {
              var src = files[tabIdx];
              var clone = {
                name: (src.displayName || src.name) + " (copy)",
                size: src.size,
                text: src.text,
                rawPreview: src.rawPreview,
                parsed: JSON.parse(JSON.stringify(src.parsed)),
                truncated: src.truncated,
                bam: src.bam && Object.assign({}, src.bam)
              };
              files.push(clone);
              renderTabs();
              switchTab(files.length - 1);
            }},
            { label: "Close tab", action: function() { closeTab(tabIdx); }},
            { label: "Close other tabs", action: function() {
              var keep = files[tabIdx];
              files.length = 0;
              files.push(keep);
              activeTab = 0;
              renderTabs();
              updateToolbar();
              renderView();
            }}
          ];
          items.forEach(function(item) {
            var div = document.createElement("div");
            div.className = "vw-ctx-item";
            div.textContent = item.label;
            div.addEventListener("click", function() { item.action(); closeContextMenu(); });
            menu.appendChild(div);
          });
          document.body.appendChild(menu);
          placePopup(menu, { x: e.clientX, y: e.clientY });
          setTimeout(function() {
            document.addEventListener("mousedown", function handler(ev) {
              if (!menu.contains(ev.target)) { closeContextMenu(); document.removeEventListener("mousedown", handler); }
            });
          }, 0);
        });
      })(i);
      tabsEl.insertBefore(tab, addTabBtn);
    });
  }

  // Dismiss all transient overlays (warnings, offers, errors, toasts)
  function dismissAllOverlays() {
    var ids = ["vw-file-error", "vw-file-warning", "vw-gc-offer"];
    ids.forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.remove();
    });
    // Remove any preview banners
    document.querySelectorAll(".vw-preview-banner").forEach(function(el) { el.remove(); });
    // Remove lingering toasts
    document.querySelectorAll("[style*='position:fixed'][style*='bottom:60px']").forEach(function(el) { el.remove(); });
  }

  function switchTab(idx) {
    dismissAllOverlays();
    // Save current sort state before switching
    if (activeTab >= 0) {
      tabSortState[activeTab] = { col: sortCol, asc: sortAsc, sortCols: sortCols.slice() };
      if (files[activeTab] && activeTab !== idx) files[activeTab].view = currentView;
      // Its filters, search and grouping stay with it until it is shown again
      if (files[activeTab]) files[activeTab]._viewState = captureViewState();
    }
    activeTab = idx;
    applyView((files[idx] && files[idx].view) || "table");
    searchTerm = "";
    colFilters = {};
    regionFilter = null;
    heatmapCols = {}; // reset per-tab — auto-recomputed in renderTableView
    _cachedFile = null; _cachedAll = null; _filterCache = null;
    motifTerm = "";
    currentPage = 0;
    groupByCol = -1;
    searchInput.value = "";
    var motifInput = document.getElementById("vw-motif-input");
    if (motifInput) motifInput.value = "";
    // Restore sort state for this tab
    var saved = tabSortState[idx];
    if (saved) { sortCol = saved.col; sortAsc = saved.asc; sortCols = saved.sortCols || []; }
    else { sortCol = -1; sortAsc = true; sortCols = []; }
    if (files[idx] && files[idx]._viewState) restoreViewState(files[idx]._viewState);
    renderTabs();
    updateToolbar();
    renderView();
  }

  // ── Sessions: the open tabs, each with its view and filters ─────
  // A tab's filters, search and grouping, kept on the file while another
  // tab is shown (the sort is kept in tabSortState)
  function captureViewState() {
    return {
      filters: Object.keys(colFilters).map(function(k) { return { col: Number(k), values: Array.from(colFilters[k]).map(String) }; }),
      region: regionFilter ? Object.assign({}, regionFilter) : null, search: searchTerm || "", motif: motifTerm || "",
      groupBy: groupByCol, page: currentPage
    };
  }
  function restoreViewState(s) {
    colFilters = {};
    (s.filters || []).forEach(function(fl) { colFilters[fl.col] = new Set(fl.values.map(String)); });
    regionFilter = s.region || null;
    searchTerm = s.search || "";
    searchInput.value = searchTerm;
    motifTerm = s.motif || "";
    var mi = document.getElementById("vw-motif-input");
    if (mi) mi.value = motifTerm;
    groupByCol = typeof s.groupBy === "number" ? s.groupBy : -1;
    currentPage = s.page || 0;
  }

  // What a tab's file is, to know it again when a session opens it: the
  // SHA-256 of all of the file's bytes (when the tab has the file), and of
  // all its text (when the tab holds it whole, as a file kept in this
  // browser is opened again). Another file of the same name and size, or the
  // same file changed anywhere since, does not match. Worked out in the
  // background after a tab opens (files up to PRINT_AHEAD), and when a
  // session is saved, for any size.
  var PRINT_AHEAD = 1024 * 1024 * 1024, printQueue = Promise.resolve();
  function tabPrint(f, progress) {
    if (f._print) return Promise.resolve(f._print);
    if (f._printing && !progress) return f._printing;
    var held = f._held ? f._held.text : f.text;
    var text = held && !f.truncated ? held : null;
    f._printing = Promise.all([
      f.fileRef && typeof f.fileRef.slice === "function" ? hashFile(f, progress) : null,
      text ? core.sha256().update(new TextEncoder().encode(text)).hex() : null
    ]).then(function(r) {
      f._print = r[0] || r[1] ? { bytes: r[0], text: r[1] } : null;
      return f._print;
    }, function() { f._printing = null; return null; });
    return f._printing;
  }
  // After a tab opens, its print, one file at a time; the last session is
  // noted again with it
  function printSoon(f) {
    if (!f || (f.fileRef && f.fileRef.size > PRINT_AHEAD)) return;
    printQueue = printQueue.then(function() {
      return files.indexOf(f) >= 0 ? tabPrint(f).then(function() { noteSession(); }) : null;
    }).catch(function() {});
  }
  // Whether a tab opened for a session is the file it was saved with: the
  // bytes when both have them, else the text; nothing to compare is no match
  function samePrint(saved, now) {
    if (!saved || !now) return false;
    if (saved.bytes && now.bytes) return saved.bytes === now.bytes;
    if (saved.text && now.text) return saved.text === now.text;
    return false;
  }

  // Every open tab: the recent-files entry that holds it (its text, or the
  // way back to it on disk), its view, filters, sort, hidden columns and
  // the 3D, Tracks and Scatter settings. A tab with no such entry (a search
  // result, a copy) is listed too, so opening the session says it is not
  // kept rather than leaving it out without a word.
  function sessionSnapshot() {
    var tabs = [];
    files.forEach(function(f, i) {
      if (!f) return;
      var part = f._partOf && f._partOf._historyId && files.indexOf(f._partOf) !== -1;
      if (!f._historyId && !part) { tabs.push({ id: null, name: f.displayName || f.name, size: f.size || 0, notKept: true }); return; }
      var active = i === activeTab;
      var sort = active ? { col: sortCol, asc: sortAsc, sortCols: sortCols.slice() } : tabSortState[i] || null;
      var plain = function(o) { try { return o ? JSON.parse(JSON.stringify(o)) : null; } catch (e) { return null; } };
      tabs.push({
        id: part ? null : f._historyId, partOf: part ? f._partOf._historyId : undefined,
        // the file on disk when it is not the tab's name (long.csv.zst)
        disk: !part && sourceOf(f) && sourceOf(f).name !== f.name ? sourceOf(f).name : undefined,
        name: f.name, size: f.size, print: part ? null : f._print || null, view: active ? currentView : f.view || "table",
        state: active ? captureViewState() : f._viewState || null, sort: sort,
        hidden: hiddenCols[i] ? Array.from(hiddenCols[i]) : [],
        settings: { view3D: plain(f._view3D), scatter: plain(f._viewScatter), align: plain(f._align), tree: plain(f._tree) },
        active: active
      });
    });
    return { v: 1, saved: Date.now(), tabs: tabs };
  }
  var sessionTimer = null;
  function noteSession() {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(function() {
      var s = sessionSnapshot();
      if (s.tabs.some(function(t) { return !t.notKept; })) store.set("vw-session", JSON.stringify(s));
      else store.remove("vw-session");
    }, 800);
  }
  // By name, in an object with no prototype: a session may be named
  // __proto__ or constructor and still be kept as itself
  function savedSessions() {
    var all = Object.create(null), kept;
    try { kept = JSON.parse(store.get("vw-sessions") || "{}"); } catch (e) { kept = null; }
    if (kept && typeof kept === "object") Object.keys(kept).forEach(function(k) { all[k] = kept[k]; });
    return all;
  }
  function saveSessionAs() {
    // Each file's print first, so the session knows its files again
    var todo = files.filter(function(f) { return f && f._historyId && !f._print; });
    if (!todo.length) { saveSessionNamed(); return; }
    var total = todo.reduce(function(n, f) { return n + (f.fileRef ? f.fileRef.size : 0); }, 0), done = 0;
    showToast("Reading the open files, to know them again when the session opens...");
    todo.reduce(function(chain, f) {
      return chain.then(function() {
        var before = done;
        return tabPrint(f, function(p) {
          if (total > 50 * 1024 * 1024) showToast("Reading the open files, to know them again: " + Math.round((before + p * (f.fileRef ? f.fileRef.size : 0)) / total * 100) + "%");
        }).then(function() { done = before + (f.fileRef ? f.fileRef.size : 0); });
      });
    }, Promise.resolve()).then(saveSessionNamed, saveSessionNamed);
  }
  function saveSessionNamed() {
    var s = sessionSnapshot();
    if (!s.tabs.some(function(t) { return !t.notKept; })) { showToast("No open file to keep in a session"); return; }
    var lost = s.tabs.filter(function(t) { return t.notKept; }).map(function(t) { return t.name; });
    askUser({ title: "Save this session", label: "Name", placeholder: "e.g. trio variants", hint: "Keeps the " + s.tabs.length + (s.tabs.length === 1 ? " open file" : " open files") + ", each with its view, filters, sort and hidden columns. The files themselves stay where they are: text files up to 5 MB are kept in this browser, larger ones open from disk again where the browser allows." +
      (lost.length ? " Not kept, as they are made in this page rather than read from a file: " + lost.join(", ") + "." : ""), ok: "Save" }, function(name) {
      name = String(name || "").trim();
      if (!name) return;
      var all = savedSessions();
      all[name] = s;
      // said to be saved only once it reads back
      if (!store.set("vw-sessions", JSON.stringify(all)) || !savedSessions()[name]) {
        showFileError("Session " + name, "The session was not saved", "This browser did not keep it: its storage for this page is full or turned off. Delete a session you no longer need, or clear the recent files, and save again.");
        return;
      }
      showToast("Session saved: " + name);
      renderSessions();
    });
  }
  function deleteSession(name) {
    var all = savedSessions();
    delete all[name];
    store.set("vw-sessions", JSON.stringify(all));
    renderSessions();
  }

  // The recent-files entry of a tab: by its id, or (when that entry was
  // replaced by a later opening of the same file) by name and size. Either
  // may now hold another file of that name; openSession checks what opens.
  function sessionEntry(tab) {
    return HistoryDB.getById(tab.id).then(function(entry) {
      if (entry) return entry;
      return HistoryDB.getAll().then(function(all) {
        return all.filter(function(e) { return e.name === tab.name && e.size === tab.size; }).sort(function(a, b) { return b.date - a.date; })[0] || null;
      });
    }).catch(function() { return null; });
  }
  // Opens each tab of a session in turn (a file from disk may ask to be
  // read again), then puts back each one's view, filters and sort
  function openSession(s) {
    var opened = [], missing = [], changed = [], unchecked = [], notKept = [], failedNames = [], slow = [], tabs = (s && s.tabs) || [];
    var SLOW = {};
    // A tab's view as the session saved it: its search, filters, sort,
    // hidden columns, view and that view's settings
    var applyTabState = function(f, t) {
      var i = files.indexOf(f);
      if (i < 0) return;
      f.view = t.view || "table";
      if (t.state) f._viewState = t.state;
      if (t.sort) tabSortState[i] = t.sort;
      if (t.hidden && t.hidden.length) hiddenCols[i] = new Set(t.hidden);
      var st = t.settings || {};
      if (st.view3D) f._view3D = st.view3D;
      if (st.scatter) f._viewScatter = st.scatter;
      if (st.align) f._align = st.align;
      if (st.tree) f._tree = st.tree;
    };
    var partsOf = function(f) { return files.filter(function(g) { return g && g._partOf === f; }); };
    // The tabs made with a file (an AnnData file's genes): given their view,
    // or closed when they were closed before the session was saved
    var settleParts = function(f, tab, each) {
      partsOf(f).forEach(function(g) {
        var saved = tabs.filter(function(t) { return t.partOf === tab.id && t.name === g.name; })[0];
        if (!saved) { var at = files.indexOf(g); if (at >= 0) closeTab(at); }
        else if (each) each(g, saved);
      });
    };
    var closeWithParts = function(f) {
      partsOf(f).concat(f).forEach(function(g) { var at = files.indexOf(g); if (at >= 0) closeTab(at); });
    };
    // Whether a tab is the file the session was saved with: its SHA-256.
    // Until then the tab shows no data (_checking); then it is shown, or
    // closed with the tabs made with it.
    var check = function(f, tab) {
      var big = f.fileRef && f.fileRef.size > 50 * 1024 * 1024;
      if (big) { showLoadingOverlay(f.name, f.size); updateLoadingOverlay("Checking this is the file the session was saved with...", 5); }
      return tabPrint(f, big ? function(p) { updateLoadingOverlay("Checking this is the file the session was saved with... " + Math.round(p * 100) + "%", 5 + Math.round(p * 90)); } : null).then(function(now) {
        if (big) hideLoadingOverlay();
        var same = samePrint(tab.print, now);
        if (!same) { closeWithParts(f); return false; }
        partsOf(f).concat(f).forEach(function(g) { releaseData(g); g._checking = false; });
        if (f._noteLater) { var later = f._noteLater; f._noteLater = null; noteInHistory(f, later.text); }
        var shown = files[activeTab];
        if (shown === f || (shown && shown._partOf === f)) renderView();
        return true;
      });
    };
    // The tab a file from disk makes. The restore puts a hook on the File
    // it opens; the tab is given to it as it is made (sessionHook), before
    // it is drawn, so no other tab (a file of the same name opened
    // meanwhile, a tab closed meanwhile) can stand for it. An error that
    // names the file, or two minutes, end the wait; the hook stays, so a
    // tab that comes later still meets it and is checked then (late).
    var waitForTab = function(file, start, late) {
      return new Promise(function(resolve) {
        var waiting = true, failed = false;
        var names = [file.name, file.name.replace(/\.zst$/i, "")]; // a .zst's error may name the file inside
        var listen = function(problem, name) {
          if (problem === null || names.indexOf(name) === -1) return;
          failed = true;
          end(null);
        };
        var stop = function() { var k = settleListeners.indexOf(listen); if (k !== -1) settleListeners.splice(k, 1); };
        var timer = setTimeout(function() { end(SLOW); }, window.__biopeekSessionWait || 120000); // tests set a shorter wait
        var end = function(v) {
          if (!waiting) return;
          waiting = false;
          stop();
          clearTimeout(timer);
          resolve(v);
        };
        file._restore = function(f) {
          f._checking = true;
          holdData(f);
          if (waiting) end(f); else late(f, failed);
        };
        settleListeners.push(listen);
        start();
      });
    };
    // The session's own front tab, when it is open
    var front = function() {
      var o = opened.filter(function(x) { return x.tab.active && files.indexOf(x.f) !== -1; })[0];
      return o ? o.f : null;
    };
    var next = function(k) {
      if (k >= tabs.length) return Promise.resolve();
      var tab = tabs[k];
      if (tab.partOf) {
        // opened with its file, above: given its view; when that file was
        // not opened, it is named there
        var from = opened.filter(function(o) { return o.tab.id === tab.partOf; })[0];
        var part = from && files.filter(function(g) { return g && g._partOf === from.f && g.name === tab.name; })[0];
        if (part) opened.push({ f: part, tab: tab });
        return next(k + 1);
      }
      if (tab.notKept || !tab.id) { notKept.push(tab.name); return next(k + 1); }
      // the file as it is on disk (long.csv.zst for the tab long.csv), for messages
      var onDisk = tab.disk || tab.name;
      // A file that opens after the wait: checked, then shown as saved,
      // without taking the front from the session's own front tab
      var late = function(f) {
        check(f, tab).then(function(same) {
          if (!same) {
            showToast(onDisk + " opened late, but is not the file the session was saved with (its contents differ), so it was closed.");
            return;
          }
          applyTabState(f, tab);
          opened.push({ f: f, tab: tab });
          settleParts(f, tab, function(g, saved) { applyTabState(g, saved); opened.push({ f: g, tab: saved }); });
          // It took the front as it opened: the session's own front tab
          // goes there, when it is open; a tab the person chose stays
          var shown = files[activeTab];
          if (!shown || shown === f || shown._partOf === f) {
            activeTab = -1;
            switchTab(files.indexOf(front() || f));
          }
          showToast(onDisk + " has opened, as the session saved it.");
        });
      };
      return sessionEntry(tab).then(function(entry) {
        if (entry) onDisk = diskNameOf(entry);
        if (!entry || (!entry.content && !entry.handle)) {
          missing.push((entry ? diskNameOf(entry) : onDisk) + (entry && entry.companions && entry.companions.length ? " (with " + entry.companions.join(", ") + ")" : ""));
          return null;
        }
        if (entry.content) {
          // Text kept in this browser: the tab addFile makes there and then
          var before = files.length;
          addFile(entry.name, entry.size, entry.content, false);
          var made = files.slice(before).filter(function(g) { return g && !g._partOf; })[0] || null;
          if (!made) failedNames.push(onDisk);
          return made;
        }
        return reopenFiles(entry).then(function(list) {
          return waitForTab(list[0], function() { loadFiles(list); }, late);
        }, function() { missing.push(diskNameOf(entry)); return null; }).then(function(f) {
          if (f === SLOW) { slow.push(onDisk); return null; }
          if (f === null && missing.indexOf(diskNameOf(entry)) === -1) failedNames.push(onDisk);
          return f;
        });
      }).then(function(f) {
        if (!f) return null;
        return check(f, tab).then(function(same) {
          if (!same) { (tab.print ? changed : unchecked).push(onDisk); return; }
          opened.push({ f: f, tab: tab });
          // A tab made with it that was closed before the session was saved
          // stays closed
          settleParts(f, tab, null);
        });
      }).then(function() {
        return next(k + 1);
      });
    };
    return next(0).then(function() {
      var activeIdx = -1;
      opened.forEach(function(o) {
        var i = files.indexOf(o.f);
        if (i < 0) return;
        applyTabState(o.f, o.tab);
        if (o.tab.active) activeIdx = i;
      });
      if (opened.length) {
        // switchTab keeps the shown tab's state on it first; this one is new
        var last = files.indexOf(opened[opened.length - 1].f);
        if (last >= 0 && last === activeTab) files[last]._viewState = opened[opened.length - 1].tab.state || null;
        activeTab = -1;
        var first = opened.map(function(o) { return files.indexOf(o.f); }).filter(function(i) { return i !== -1; })[0];
        switchTab(activeIdx >= 0 ? activeIdx : first !== undefined ? first : files.length - 1);
      } else if (files.length && !files[activeTab]) { activeTab = -1; switchTab(files.length - 1); }
      var said = [];
      if (changed.length) said.push("Not opened, as the file of that name is not the one the session was saved with (its contents differ): " + changed.join(", ") + ".");
      if (unchecked.length) said.push("Not opened, as the session was noted before BioPeek had read " + (unchecked.length === 1 ? "this file" : "these files") + " through, so cannot tell " + (unchecked.length === 1 ? "it is" : "they are") + " the same: " + unchecked.join(", ") + ". Open " + (unchecked.length === 1 ? "it" : "them") + " from the recent files.");
      if (failedNames.length) said.push("Could not be opened: " + failedNames.join(", ") + ".");
      if (slow.length) said.push("Still opening, and checked and shown as saved when " + (slow.length === 1 ? "it opens" : "they open") + ": " + slow.join(", ") + ".");
      if (missing.length) said.push("Not kept in this browser, so choose " + (missing.length === 1 ? "it" : "them") + " again: " + missing.join(", ") + ".");
      if (notKept.length) said.push("Made in the page, so not kept: " + notKept.join(", ") + ".");
      if (said.length) showToast((opened.length ? "Session opened: " + opened.length + (opened.length === 1 ? " file. " : " files. ") : "") + said.join(" "));
      else if (opened.length) showToast("Session opened: " + opened.length + (opened.length === 1 ? " file" : " files"));
    });
  }


  // Saved sessions on the start screen
  function renderSessions() {
    var panel = document.getElementById("vw-sessions-panel");
    if (!panel) {
      var recent = document.getElementById("vw-recent-panel");
      if (!recent) return;
      panel = document.createElement("div");
      panel.id = "vw-sessions-panel";
      panel.className = "vw-recent-panel";
      recent.parentNode.insertBefore(panel, recent);
    }
    var all = savedSessions(), names = Object.keys(all).sort(function(a, b) { return all[b].saved - all[a].saved; });
    panel.style.display = names.length ? "" : "none";
    panel.innerHTML = '<div class="vw-recent-header"><span>Sessions</span></div>';
    var list = document.createElement("ul");
    list.className = "vw-session-list";
    names.forEach(function(name) {
      var s = all[name], li = document.createElement("li");
      var open = document.createElement("button");
      open.type = "button";
      open.className = "vw-session-open";
      open.textContent = name;
      open.title = s.tabs.map(function(t) { return t.name; }).join("\n");
      open.addEventListener("click", function() { openSession(s); });
      var about = document.createElement("span");
      about.className = "vw-session-about";
      about.textContent = s.tabs.length + (s.tabs.length === 1 ? " file" : " files") + ", " + new Date(s.saved).toLocaleDateString();
      var del = document.createElement("button");
      del.type = "button";
      del.className = "vw-session-delete";
      del.textContent = "Delete";
      del.setAttribute("aria-label", "Delete the session " + name);
      del.addEventListener("click", function() { deleteSession(name); });
      li.appendChild(open); li.appendChild(about); li.appendChild(del);
      list.appendChild(li);
    });
    panel.appendChild(list);
  }

  // State kept per tab by its place: after a tab closes, the tabs after it
  // move down one, and so does their state.
  function shiftTabState(map, idx) {
    var out = {};
    Object.keys(map).forEach(function(k) {
      var i = Number(k);
      if (i < idx) out[i] = map[k];
      else if (i > idx) out[i - 1] = map[k];
    });
    return out;
  }

  function closeTab(idx) {
    dismissAllOverlays();
    var closingActive = idx === activeTab;
    if (!closingActive && activeTab >= 0) tabSortState[activeTab] = { col: sortCol, asc: sortAsc, sortCols: sortCols.slice() };
    files.splice(idx, 1);
    tabSortState = shiftTabState(tabSortState, idx);
    hiddenCols = shiftTabState(hiddenCols, idx);
    bookmarkedRows = shiftTabState(bookmarkedRows, idx);
    if (files.length === 0) {
      workspace.classList.remove("active");
      dropZone.style.display = "";
      activeTab = -1;
      store.remove("vw-last-session");
      noteSession();
      renderRecentFiles();
      renderSessions();
    } else if (closingActive) {
      // The tab before it opens, with its own filters and sort
      activeTab = -1;
      switchTab(Math.min(Math.max(0, idx - 1), files.length - 1));
      return;
    } else if (activeTab > idx) {
      activeTab--;
    }
    _cachedFile = null; _cachedAll = null; _filterCache = null;
    renderTabs();
    if (activeTab >= 0) { updateToolbar(); renderView(); }
  }

  // ── Toolbar update ─────────────────────────────────────────────
  var BROWSER_FORMATS = { sam: 1, vcf: 1, bed: 1, gff: 1 };
  var browserBtn = document.getElementById("vw-browser-btn");

  function updateToolbar() {
    var f = files[activeTab];
    if (!f) return;
    var info = FORMAT_MAP[f.parsed.format] || FORMAT_MAP.txt;
    formatChip.textContent = f.parsed.label || f.parsed.format.toUpperCase();
    if (f._paged) {
      var pageEnd = Math.min(f._paged.start + f.parsed.rows.length, f._paged.records);
      countChip.textContent = "Records " + (f._paged.start + 1).toLocaleString() + "\u2013" + pageEnd.toLocaleString() + " of " + f._paged.records.toLocaleString();
    } else if (f.parsed._streaming && f.parsed._totalRecords) {
      countChip.textContent = f.parsed.rows.length.toLocaleString() + " of " + f.parsed._totalRecords.toLocaleString() + " records";
    } else if (f.bam && f.truncated && f.bam.total !== null) {
      countChip.textContent = f.parsed.rows.length.toLocaleString() + " of " + f.bam.total.toLocaleString() + " records";
    } else {
      countChip.textContent = f.parsed.rows.length.toLocaleString() + " records";
    }
    sizeChip.textContent = formatBytes(f.size);
    footerParse.textContent = f.parsed.parseTime != null ? "parsed in " + f.parsed.parseTime + "s" : "";
    // Show "Open in Browser" for coordinate-based formats
    browserBtn.style.display = "none"; // BioBrowser bridge disabled — needs more testing
    // Show motif search for formats with sequence columns
    var hasSeq = f.parsed.colTypes.some(function(t) { return isSeqType(t); });
    var motifInput = document.getElementById("vw-motif-input");
    if (motifInput) motifInput.style.display = hasSeq ? "" : "none";

    document.getElementById("vw-view-tracks").style.display = hasTracks(f) ? "" : "none";
    document.getElementById("vw-view-structure").style.display = f.parsed.structure ? "" : "none";
    document.getElementById("vw-view-scatter").style.display = hasScatter(f) ? "" : "none";
    document.getElementById("vw-view-trace").style.display = f.parsed.abif ? "" : "none";
    document.getElementById("vw-view-align").style.display = alignmentOf(f) ? "" : "none";
    document.getElementById("vw-view-tree").style.display = f.parsed.tree ? "" : "none";
    document.getElementById("vw-view-compare").style.display = files.length >= 2 ? "" : "none";

    // Show diff button when 2+ same-format files are open
    var diffBtn = document.getElementById("vw-diff-btn");
    var mergeBtn = document.getElementById("vw-merge-btn");
    if (diffBtn || mergeBtn) {
      var sameCount = files.filter(function(other) { return other.parsed.format === f.parsed.format; }).length;
      if (diffBtn) diffBtn.style.display = sameCount >= 2 ? "" : "none";
      if (mergeBtn) mergeBtn.style.display = sameCount >= 2 ? "" : "none";
    }
  }

  // How much of a partly loaded file has been read.
  // The tab now holds the whole file: the table, tab, toolbar and footer
  // drop what they kept of the preview, as Load All Records does.
  function showWholeFile(entry) {
    _cachedFile = null; _cachedAll = null; _filterCache = null;
    heatmapCols = {};
    renderTabs(); updateToolbar(); renderView(); updateFooter(entry);
  }

  function loadedBytesOf(f) {
    return f.bam ? f.bam.bytesRead : f.parsed._streaming ? STREAM_PREVIEW_BYTES : MAX_PREVIEW;
  }

  // ── Genome tracks ──────────────────────────────────────────────
  // tracks.js draws them; every tab shows the same place (trackState).
  var liveView = null; // a drawn view to take down before the next one
  var trackState = {}, trackCache = new WeakMap();
  function hasTracks(f) { return f.parsed.format === "vcf" || f.parsed.format === "bed" || f.parsed.format === "gff" || f.parsed.format === "sam"; }

  function renderTracksView(f) {
    if (f.bam && f.bam.region && trackState.region !== f.bam.region) {
      trackState.region = f.bam.region;
      delete trackState.seq; // a region asked for in the table opens here too
    }
    var shown = files.map(function(x, i) { return { x: x, i: i }; }).filter(function(p) { return hasTracks(p.x); });
    liveView = Tracks.mount(contentEl, {
      files: shown.map(function(p) {
        var x = p.x, b = x.bam;
        return {
          id: p.i, label: x.displayName || x.name, format: x.parsed.format, subtype: x.parsed.subtype, rows: x.parsed.rows,
          header: x.parsed.format === "sam" ? x.parsed.headerText : (x.text || x.rawPreview || "").slice(0, 500000),
          refs: b && b.head.refs, head: b && b.head, source: b && b.source, index: b && b.index, region: b && b.region,
          note: b && b.index ? "" : b && b.region ? "Only the reads of " + b.region.label
            : x.bbi && x.bbi.region ? "Only " + x.bbi.region.label + (x.bbi.region.zoom ? ", in bins of " + x.bbi.region.zoom.reduction.toLocaleString() + " bases" : "")
            : x.tabix && x.tabix.region ? "Only " + x.tabix.region.label : x.truncated || x.parsed._streaming ? "Only the loaded part of the file" : ""
        };
      }),
      active: shown.findIndex(function(p) { return p.i === activeTab; }),
      state: trackState, cache: trackCache, bam: BamReader, toast: showToast, save: downloadBlob, ask: askUser,
      addTrack: function() { document.getElementById("vw-file-input").click(); },
      reference: referenceFor(),
      showRow: function(id, row) { openAtRow(id, row); },
      showRegion: function(id, place, name) {
        showInTable(id);
        showBamRegion(files[id], place).then(function() {
          var i = files[id].parsed.rows.findIndex(function(r) { return r[0] === name && r[3] === place.start; });
          if (i >= 0) openAtRow(id, i);
        });
      }
    });
  }

  // The bases of a sequence from an open FASTA file, for the Tracks view's
  // reference row and the mismatches of reads without an MD tag; null when
  // no open FASTA file has it (names match as chr1 and 1 do).
  function referenceFor() {
    var fastas = files.filter(function(x) { return x.parsed.format === "fasta" && x.parsed.columns.indexOf("sequence") !== -1; });
    if (!fastas.length) return null;
    var find = function(seq) {
      for (var i = 0; i < fastas.length; i++) {
        var p = fastas[i].parsed, ids = p.rows.map(function(r) { return String(r[0]); }), own = core.sequenceMatcher(ids)(seq);
        if (own !== null) return p.rows[ids.indexOf(own)][p.columns.indexOf("sequence")];
      }
      return null;
    };
    var cache = new Map(), ref = function(seq) { if (!cache.has(seq)) cache.set(seq, find(seq)); return cache.get(seq); };
    ref.missing = function(seq) { return "The open FASTA " + (fastas.length === 1 ? "file has" : "files have") + " no sequence named " + seq + ", so there is no reference here."; };
    return ref;
  }

  // ── 3D structures ──────────────────────────────────────────────
  // structure.js reads PDB and mmCIF and draws them, with 3Dmol.js, in the
  // web app and the extensions alike.
  function renderStructureView(f) {
    var info = f.parsed.structure, start = f._show3D;
    f._show3D = null;
    liveView = Structure.mount(contentEl, {
      parsed: f.parsed, text: info.text, name: f.displayName || f.name, state: (f._view3D = f._view3D || {}), row: start,
      showRow: function(row) { openAtRow(activeTab, row); }, save: downloadBlob
    });
  }

  // ── 10x count matrices (Matrix Market) ─────────────────────────
  // matrix.mtx(.gz), with barcodes.tsv and features.tsv when they come in
  // the same drop: read a piece at a time, a row per cell.
  async function smallText(file) {
    if (!file) return null;
    var buf = await file.arrayBuffer();
    return isGzipped(buf) ? decompressGz(buf) : new TextDecoder().decode(buf);
  }
  async function openMtx(file, barcodesFile, featuresFile) {
    showLoadingOverlay(file.name, file.size);
    try {
      var cells = barcodesFile ? Mtx.lines(await smallText(barcodesFile)) : null;
      var genes = featuresFile ? Mtx.features(await smallText(featuresFile)) : null;
      var r = Mtx.reader(Mtx.groupsOf(genes)), head = "", HEAD = 65536;
      var take = function(text) { if (head.length < HEAD) head += text.slice(0, HEAD - head.length); r.push(text); };
      var first = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (first[0] === 0x1f && first[1] === 0x8b) {
        var src = await openGzText(file), piece;
        do {
          piece = await src.next();
          take(piece.text);
          updateLoadingOverlay("Reading the matrix... " + Math.round(piece.frac * 100) + "%", 10 + Math.round(piece.frac * 85));
        } while (!piece.done);
      } else {
        var reader = file.stream().pipeThrough(new TextDecoderStream()).getReader(), got;
        while (!(got = await reader.read()).done) {
          take(got.value);
          updateLoadingOverlay("Reading the matrix... " + Math.round(r.progress() * 100) + "%", 10 + Math.round(r.progress() * 85));
        }
      }
      var m = r.end(), s = Mtx.summarise(m, cells, genes);
      var f = { name: file.name, size: file.size, text: null, fileRef: file, mtx: { top: s.top, cells: !!cells, genes: !!genes },
        rawPreview: head + (head.length >= HEAD ? "\n…" : ""),
        parsed: { format: "csv", label: "10x matrix", columns: s.columns, colTypes: s.colTypes, rows: s.rows, stats: s.stats, warnings: s.warnings, parseTime: "0.000" } };
      hideLoadingOverlay();
      openTab(f, null);
    } catch (e) {
      hideLoadingOverlay();
      showFileError(file.name, "Could not read this count matrix", String(e && e.message || e));
      settled(e);
    }
  }

  // ── Zstandard (.zst) ───────────────────────────────────────────
  // Decompressed whole, then opened as the file inside (its name without
  // .zst), as any other file is.
  function openZstd(file) {
    updateLoadingOverlay("Decompressing...", 30);
    file.arrayBuffer().then(function(buf) {
      var out = Zstd.decompress(new Uint8Array(buf), undefined, ZST_OUT_MOST);
      var inner = new File([out], file.name.replace(/\.zst$/i, "") || "decompressed", { lastModified: file.lastModified });
      inner._fromZst = file.name;
      inner._from = file._from || file;
      hideLoadingOverlay();
      loadFiles([inner]);
    }).catch(function(e) {
      hideLoadingOverlay();
      showFileError(file.name, "Could not decompress this Zstandard file", String(e && e.message || e) + "\n\nDecompress it locally instead: unzstd " + file.name);
      settled(e);
    });
  }

  // ── Parquet ────────────────────────────────────────────────────
  // parquet.js reads the footer, then whole row groups until about
  // PQ_CELLS cells are loaded; the footer's figures cover the whole file.
  var PQ_CELLS = 4000000;
  function pqSource(file) {
    return { size: file.size, read: function(at, len) { return file.slice(at, at + len).arrayBuffer().then(function(b) { return new Uint8Array(b); }); } };
  }
  function openParquet(file) {
    updateLoadingOverlay("Reading the footer...", 20);
    Parquet.open(pqSource(file)).then(function(pq) {
      var f = { name: file.name, size: file.size, text: null, rawPreview: "", parsed: null, fileRef: file, pq: { reader: pq } };
      var cols = Math.max(1, pq.leaves.length);
      updateLoadingOverlay("Reading rows...", 50);
      return setParquetRows(f, Math.max(1000, Math.floor(PQ_CELLS / cols))).then(function() { hideLoadingOverlay(); openTab(f, null); });
    }).catch(function(e) {
      hideLoadingOverlay();
      showFileError(file.name, "Could not read this Parquet file", String(e && e.message || e));
      settled(e);
    });
  }
  function setParquetRows(f, limit) {
    var pq = f.pq.reader;
    return Parquet.read(pq, { limit: limit }).then(function(got) {
      var sum = Parquet.summary(pq), leafType = {};
      pq.leaves.forEach(function(l, k) { leafType[l.name] = sum.types[k]; });
      var types = got.leaves.map(function(l) {
        var t = l.el.type, k = l.el.logical && l.el.logical.kind;
        return !l.listed && (t === 1 || t === 2 || t === 4 || t === 5 || k === "DECIMAL" || k === "FLOAT16") && k !== "DATE" && k !== "TIME" && k !== "TIMESTAMP" ? "num" : "str";
      });
      // Numbers past 2^53 come as text; in a number column they stay text
      var own = csvStatsOf(got.columns, types, got.rows), stats = Object.assign({}, sum.stats);
      Object.keys(own).forEach(function(k) {
        if (k === "Rows") { if (got.more) stats["Rows loaded"] = own[k]; }
        else stats[k] = own[k];
      });
      var warnings = Object.keys(got.problems).map(function(name) {
        return "Column " + name + " is " + got.problems[name] + (/^(a |the )/.test(got.problems[name]) ? ", which BioPeek does not show." : "-compressed, which this browser cannot decompress: its cells are left empty.");
      });
      f.pq.more = got.more;
      f.truncated = got.more;
      f.parsed = { format: "csv", label: "Parquet", columns: got.columns, colTypes: types, rows: got.rows, stats: stats, warnings: warnings, parseTime: "0.000" };
      f.rawPreview = "Parquet schema (" + pq.rows.toLocaleString("en-US") + " rows in " + pq.groups.length.toLocaleString("en-US") + " row groups)\n\n" +
        pq.leaves.map(function(l, k) { var n = sum.nulls[l.name]; return l.name + "\t" + sum.types[k] + (n ? "\t" + n.toLocaleString("en-US") + " empty" : "") + (l.unsupported ? "\t(not shown: " + l.unsupported + ")" : ""); }).join("\n") +
        (Object.keys(pq.kv).length ? "\n\nKey-value metadata: " + Object.keys(pq.kv).join(", ") : "");
    });
  }
  // ── Files BioLang reads (readers.js) ───────────────────────────
  // BCF as VCF and CRAM as SAM text, which BioPeek's VCF and SAM views
  // show as they show those files; AnnData and 10x .h5 as a cells table and
  // a genes table; R's .rds and .RData as their tables. A BCF or CRAM is
  // read a piece at a time (openPieces); a region of a CRAM gives at most
  // CRAM_REGION_READS reads.
  var CRAM_REGION_READS = 1000000;

  function sharedFailed(file, what, err, hint) {
    hideLoadingOverlay();
    var message = String(err && err.message || err);
    showFileError(file.name, "Could not read this " + what, message + (hint ? "\n\n" + hint : ""));
  }

  // A BCF or CRAM opens as a large compressed VCF or SAM does
  // (loadGzStreaming): BioLang gives its text a piece at a time, the first
  // pieces are shown, the rest are counted, and Compute Full-File Stats and
  // Load All Records read it again from the start. Its text is never held
  // whole unless Load All Records asks for it.
  function openPieces(file, kind, with_, label, failed) {
    var given = kind === "cram" ? cramFiles(file, with_) : {};
    if (kind !== "cram") given[file.name] = file;
    var args = { name: file.name, reference: with_ && with_.fasta ? with_.fasta.name : "" };
    file._pieces = function() { return Readers.pieces(kind, given, args, file.size); };
    file._piecesLabel = label;
    file._piecesFail = failed;
    file._piecesShared = { label: label, crai: with_ && with_.crai || null, fasta: with_ && with_.fasta || null, fai: with_ && with_.fai || null, region: null };
    loadGzStreaming(file);
  }

  // The tab of a BCF or CRAM: its label, and what reading a region needs.
  function piecesEntry(entry, file, whole) {
    entry.parsed.label = file._piecesLabel;
    if (entry.parsed.stats && entry.parsed.stats["Compressed size"]) {
      entry.parsed.stats["File size"] = entry.parsed.stats["Compressed size"];
      delete entry.parsed.stats["Compressed size"];
    }
    entry.fileRef = file;
    entry._gz = true; // its text comes through BioLang (openGzText), never from its bytes
    entry.size = file.size;
    entry.shared = Object.assign({ complete: whole }, file._piecesShared);
    if (!whole && file._piecesLabel === "CRAM" && !entry.shared.crai) {
      showToast(file.name + " was opened without its .crai index: the first reads are shown, and a region cannot be read. Open it together with " + file.name + ".crai for regions.");
    }
    if (whole) { renderTabs(); updateToolbar(); renderView(); }
  }

  // All the text of a compressed file, or of a BCF or CRAM through BioLang.
  async function allTextOf(file) {
    if (!file._pieces) return decompressGz(await file.arrayBuffer());
    var src = file._pieces(), out = [], piece;
    do { piece = await src.next(); out.push(piece.text); } while (!piece.done);
    return out.join("");
  }

  function openBcf(file) {
    openPieces(file, "bcf", null, "BCF", function(e) {
      sharedFailed(file, "BCF file", e, "To read it another way: bcftools view " + file.name + " > " + file.name.replace(/\.bcf$/i, "") + ".vcf");
    });
  }

  // The files a CRAM is read with, by name: itself, its .crai and its reference.
  function cramFiles(file, with_) {
    var files = {}; files[file.name] = file;
    if (with_.crai) files[file.name + ".crai"] = with_.crai;
    if (with_.fasta) { files[with_.fasta.name] = with_.fasta; files[with_.fasta.name + ".fai"] = with_.fai; }
    return files;
  }

  function openCram(file, with_) {
    with_ = with_ || {};
    openPieces(file, "cram", with_, "CRAM", function(e) {
      var needs = /reference/i.test(String(e && e.message || e));
      sharedFailed(file, "CRAM file", e, needs
        ? "Open the CRAM together with the FASTA it was written against and that FASTA's .fai index (samtools faidx genome.fa makes one): select all three, or drop them at once."
        : "To read it another way: samtools view -h -T genome.fa " + file.name + " > " + file.name.replace(/\.cram$/i, "") + ".sam");
    });
  }

  // The reads of one region of a CRAM, through its .crai.
  function showCramRegion(f, region) {
    var s = f.shared;
    showLoadingOverlay(f.name, f.size);
    updateLoadingOverlay("Reading " + region + " with BioLang...", 30);
    Readers.ask("cram", cramFiles(f.fileRef, s), { name: f.name, reference: s.fasta ? s.fasta.name : "", region: region, most: CRAM_REGION_READS }).then(function(res) {
      if (!res.ok) throw new Error(res.error);
      var parsed = parseFile(f.name, res.text);
      validateParsed(parsed, f.name);
      parsed.label = "CRAM";
      f.parsed = parsed;
      f.rawPreview = res.text.substring(0, 500000);
      f.text = null;
      f.truncated = true;
      s.region = region; s.records = res.records; s.complete = res.complete; s.problem = res.problem;
      hideLoadingOverlay();
      redrawBam(f);
    }).catch(function(e) {
      hideLoadingOverlay();
      showToast("Could not read " + region + ": " + String(e && e.message || e));
    });
  }

  function sharedPartialCard(f) {
    var s = f.shared, card = document.createElement("div");
    card.className = "vw-stat-card vw-shared-card";
    card.style.cssText = "border-color:var(--vw-amber);grid-column:1 / -1;";
    var noun = s.label === "CRAM" ? "reads" : "records";
    var what = s.region ? "The " + s.records.toLocaleString() + " " + noun + " of " + s.region + (s.complete ? "" : " that were read first")
      : (f.truncated ? "The first " : "All ") + f.parsed.rows.length.toLocaleString() + " " + noun + " of the " + s.label + " file";
    card.innerHTML = '<div class="vw-stat-label" style="color:var(--vw-amber)">' + (s.region ? "One region" : "Regions of this CRAM") + '</div>' +
      '<div style="font-size:13px;color:var(--vw-text-dim);margin:6px 0">' + escapeHtml(what + ", read with BioLang" +
      (s.label === "BCF" ? " (as the VCF lines bcftools view prints)" : " (as the SAM lines samtools view prints)") +
      ": the figures and charts above cover these." + (s.label === "CRAM" ? " A region of it can be read on its own." : "")) + '</div>';
    if (s.label === "CRAM") {
      var row = document.createElement("div");
      row.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";
      if (s.crai) {
        var input = document.createElement("input");
        input.type = "text";
        input.className = "vw-shared-region";
        input.placeholder = "chr1:1000000-1100000";
        input.setAttribute("aria-label", "Region of the CRAM to read");
        input.value = s.region || "";
        var go = document.createElement("button");
        go.type = "button";
        go.className = "vw-tbtn";
        go.textContent = "Read this region";
        var read = function() { var r = input.value.trim().replace(/,/g, ""); if (r) showCramRegion(f, r); };
        go.addEventListener("click", read);
        input.addEventListener("keydown", function(e) { if (e.key === "Enter") read(); });
        row.appendChild(input);
        row.appendChild(go);
      } else {
        var hint = document.createElement("span");
        hint.style.cssText = "font-size:12px;color:var(--vw-text-muted);";
        hint.textContent = "No .crai index was opened with this CRAM, so only " + (f.truncated ? "the reads loaded" : "its reads in order") + " can be shown: open it together with " + f.name + ".crai (samtools index " + f.name + " makes one) to read any region of it.";
        row.appendChild(hint);
      }
      card.appendChild(row);
    }
    return card;
  }

  // The first two dimensions of an embedding's CSV ("row,1,2,..."), by row.
  function embeddingColumns(csv) {
    var lines = csv.replace(/\n$/, "").split("\n").slice(1);
    var a = [], b = [];
    lines.forEach(function(l) { var p = l.split(","); a.push(Number(p[1])); b.push(Number(p[2])); });
    return [a, b];
  }

  // AnnData and 10x .h5, as the .mtx view shows a count matrix: a row per
  // cell with its counts (total, genes detected, mitochondrial and
  // ribosomal shares), and for AnnData obs's columns and the first two
  // dimensions of each embedding beside; and a second tab, a row per gene.
  // A matrix with values below zero is scaled, not counts: then the cells
  // tab has obs and the embeddings, and no counts.
  function openCells(file, tenx) {
    updateLoadingOverlay("Reading " + (tenx ? "the 10x matrix" : "the AnnData file") + " with BioLang...", 30);
    var given = {}; given[file.name] = file;
    Readers.ask("cells", given, { name: file.name, tenx: tenx }).then(function(out) {
      var counts = !out.cellTotal.some(function(v) { return v < 0; });
      var obs = parseFile("obs.csv", out.obs), vars = parseFile("var.csv", out.var);
      var barcodes = obs.rows.map(function(r) { return String(r[0]); });
      var columns, colTypes, rows, stats, warnings = [], top = [];
      if (counts) {
        var m = { rows: out.genes, cols: out.cells, entries: out.nnz, cellSum: out.cellTotal, cellGenes: out.cellGenes, geneSum: out.geneTotal, geneCells: out.geneCells,
          problems: [], groupSums: out.cellMt || out.cellRibo ? { mt: out.cellMt || new Array(out.cells).fill(0), ribo: out.cellRibo || new Array(out.cells).fill(0) } : null };
        var s = Mtx.summarise(m, barcodes.length === out.cells ? barcodes : null, out.geneList.length === out.genes ? out.geneList : null);
        columns = s.columns.slice(); colTypes = s.colTypes.slice(); rows = s.rows; stats = s.stats; top = s.top;
        warnings = s.warnings.filter(function(w) { return !/^Open (barcodes|features)/.test(w); });
      } else {
        columns = [obs.columns[0]]; colTypes = ["str"]; rows = barcodes.map(function(b) { return [b]; });
        stats = { "Cells": out.cells.toLocaleString("en-US"), "Genes": out.genes.toLocaleString("en-US") };
        warnings.push("The matrix (X) holds values below zero: it is scaled, not counts, so the counts per cell and per gene are not given.");
      }
      stats["Matrix (X)"] = out.matrix === "SparseMatrix" ? "Sparse" : "Dense";
      if (obs.rows.length === out.cells) {
        obs.columns.forEach(function(c, k) {
          if (k === 0 || columns.indexOf(c) !== -1) return;
          columns.push(c); colTypes.push(obs.colTypes[k]);
          rows.forEach(function(r, i) { r.push(obs.rows[i][k]); });
        });
      } else if (!tenx) warnings.push("obs has " + obs.rows.length.toLocaleString() + " rows for " + out.cells.toLocaleString() + " cells, so its columns are not added.");
      var drawn = [];
      out.embeddings.forEach(function(e) {
        var d = embeddingColumns(e.csv);
        if (d[0].length !== out.cells) return;
        var name = e.name.replace(/^X_/, "");
        columns.push(name + "_1", name + "_2"); colTypes.push("num", "num");
        rows.forEach(function(r, i) { r.push(d[0][i], d[1][i]); });
        drawn.push(name);
      });
      var label = tenx ? "10x matrix" : "AnnData";
      var cellsTab = { name: file.name, size: file.size, text: null, fileRef: file, mtx: { top: top, cells: true, genes: true },
        rawPreview: "Read with BioLang (" + (tenx ? "read_10x_h5" : "read_h5ad") + "): " + out.cells.toLocaleString("en-US") + " cells \u00d7 " + out.genes.toLocaleString("en-US") + " genes, " + stats["Matrix (X)"].toLowerCase() + "\n\nobs:\n" + out.obs.slice(0, 20000) + "\n\nvar:\n" + out.var.slice(0, 20000),
        parsed: { format: "csv", label: label, columns: columns, colTypes: colTypes, rows: rows, stats: stats, warnings: warnings, parseTime: "0.000" },
        shared: { label: label, complete: true } };
      // Genes: var, and scanpy's per-gene counts
      var gCols = vars.columns.slice(), gTypes = vars.colTypes.slice(), gRows = vars.rows;
      if (counts && gRows.length === out.genes) {
        gCols.push("n_cells_by_counts", "mean_counts", "pct_dropout_by_counts", "total_counts"); gTypes.push("num", "num", "num", "num");
        gRows.forEach(function(r, k) {
          var tot = out.geneTotal[k], n = out.geneCells[k];
          r.push(n, Math.round(tot / out.cells * 1e6) / 1e6, Math.round((1 - n / out.cells) * 100 * 1e4) / 1e4, tot);
        });
      }
      var genesTab = { name: file.name + " genes", size: out.var.length, text: null, fileRef: null,
        rawPreview: out.var.slice(0, 500000),
        parsed: { format: "csv", label: label + " genes", columns: gCols, colTypes: gTypes, rows: gRows, stats: { "Genes": out.genes.toLocaleString("en-US") }, warnings: [], parseTime: "0.000" },
        shared: { label: label, complete: true }, _partOf: cellsTab };
      hideLoadingOverlay();
      openTab(cellsTab, null);
      openTab(genesTab, null);
      switchTab(files.indexOf(cellsTab));
      showToast(file.name + ": " + out.cells.toLocaleString() + " cells and " + out.genes.toLocaleString() + " genes, in two tabs" + (drawn.length ? "; Scatter draws " + drawn.join(", ") : ""));
    }).catch(function(e) {
      sharedFailed(file, tenx ? "10x Genomics .h5 file" : "AnnData file", e, tenx ? "BioPeek reads Cell Ranger's filtered_feature_bc_matrix.h5 and raw_feature_bc_matrix.h5." : "");
    });
  }

  function files_last() { return files[files.length - 1]; }

  function openRFile(file, rdata) {
    updateLoadingOverlay("Reading the R file with BioLang...", 30);
    var given = {}; given[file.name] = file;
    Readers.ask("r", given, { name: file.name, rdata: rdata }).then(function(out) {
      hideLoadingOverlay();
      var tables = out.objects.filter(function(o) { return o.csv; }), others = out.objects.filter(function(o) { return !o.csv; });
      tables.forEach(function(o) {
        addingFrom = file._from || file;
        try { addFile(file.name + (o.name ? " " + o.name : "") + ".csv", o.csv.length, o.csv, false, null); } finally { addingFrom = null; }
        var f = files_last();
        f.parsed.label = "R " + (rdata ? ".RData" : ".rds");
        f.shared = { label: f.parsed.label, from: file.name, complete: true };
      });
      if (tables.length) { renderTabs(); updateToolbar(); renderView(); }
      if (others.length) {
        var text = others.map(function(o) { return (o.name ? o.name + " (" + o.kind + ")" : o.kind) + ":\n" + o.text; }).join("\n\n") + "\n";
        if (!tables.length) {
          addingFrom = file._from || file;
          try { addFile(file.name + ".txt", text.length, text, false, null); } finally { addingFrom = null; }
        }
        else showToast(others.length + " other object" + (others.length === 1 ? "" : "s") + " in " + file.name + ": " + others.map(function(o) { return o.name; }).join(", ") + " (not tables)");
      }
    }).catch(function(e) {
      sharedFailed(file, "R file", e, "BioPeek reads data frames, matrices, vectors and lists that R saved. For a Bioconductor object, save its parts: saveRDS(as.data.frame(assay(se)), \"counts.rds\").");
    });
  }

  function openShared(kind, file, with_) {
    if (!file.size || file.size <= 1024 * 1024) showLoadingOverlay(file.name, file.size);
    if (kind === "bcf") openBcf(file);
    else if (kind === "cram") openCram(file, with_);
    else if (kind === "h5ad" || kind === "h5") openCells(file, kind === "h5");
    else openRFile(file, kind === "rdata");
  }

  function parquetPartialCard(f) {
    var pq = f.pq.reader, card = document.createElement("div"), msg = document.createElement("div"), label = document.createElement("div");
    card.className = "vw-stat-card";
    card.style.cssText = "border-color:var(--vw-amber);grid-column:1 / -1;";
    label.className = "vw-stat-label";
    label.style.color = "var(--vw-amber)";
    label.textContent = "Partly loaded";
    msg.style.cssText = "font-size:13px;color:var(--vw-text-dim);margin:6px 0";
    msg.textContent = "The first " + f.parsed.rows.length.toLocaleString() + " of " + pq.rows.toLocaleString() + " rows are loaded. The figures marked whole file come from the file's footer; the rest cover the rows loaded.";
    card.appendChild(label);
    card.appendChild(msg);
    if (pq.rows <= 3000000) {
      var b = barButton("Load all " + pq.rows.toLocaleString() + " rows", "Read every row group into the table", function() {
        showLoadingOverlay(f.name, f.size);
        updateLoadingOverlay("Reading every row group...", 40);
        setParquetRows(f, Infinity).then(function() { hideLoadingOverlay(); redrawBam(f); }, function(e) {
          hideLoadingOverlay();
          showFileError(f.name, "Could not read the rest of this file", String(e && e.message || e));
        });
      });
      card.appendChild(b);
    }
    return card;
  }

  // ── Excel workbooks (.xlsx) ────────────────────────────────────
  // A sheet opens as a table (xlsx.js reads the workbook in the page); a
  // workbook of several sheets has a list above the table to change sheet.
  function isXlsxName(name) { return /\.(xlsx|xlsm)$/i.test(name); }
  function openXlsx(file) {
    file.arrayBuffer().then(function(buffer) { return Xlsx.open(buffer); }).then(function(book) {
      var f = { name: file.name, size: file.size, text: null, rawPreview: "", parsed: null, fileRef: file, xlsx: { book: book, sheet: 0 } };
      // The first sheet that is shown in Excel and has cells
      var tryAt = function(k) {
        if (k >= book.sheets.length) return setXlsxSheet(f, 0);
        if (book.sheets[k].hidden) return tryAt(k + 1);
        return book.sheet(k).then(function(rows) { return rows.some(function(r) { return r && r.length; }) ? setXlsxSheet(f, k, rows) : tryAt(k + 1); });
      };
      return tryAt(0).then(function() { hideLoadingOverlay(); openTab(f, null); });
    }).catch(function(e) {
      hideLoadingOverlay();
      showFileError(file.name, "Could not read this workbook", String(e && e.message || e) + "\n\nBioPeek reads Excel workbooks saved as .xlsx. An older .xls file: save it as .xlsx or CSV first.");
      settled(e);
    });
  }
  // rows: the sheet's cells, when already read
  function setXlsxSheet(f, k, rows) {
    var book = f.xlsx.book;
    return (rows ? Promise.resolve(rows) : book.sheet(k)).then(function(cells) {
      var t = Xlsx.table(cells), n = Math.min(t.rows.length, 100), asText = 0;
      // A column is of numbers when most of its first 100 values are, also
      // numbers saved as text (as CSV columns are read)
      var numberLike = function(v) { return typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))); };
      var types = t.columns.map(function(_, ci) {
        var nums = 0, seen = 0;
        for (var ri = 0; ri < n; ri++) { var v = t.rows[ri][ci]; if (v === "") continue; seen++; if (numberLike(v)) nums++; }
        return seen && nums > seen * 0.7 ? "num" : "str";
      });
      // Numbers in a number column, text in a text column
      types.forEach(function(ty, ci) {
        var converted = false;
        t.rows.forEach(function(r) {
          var v = r[ci];
          if (ty === "num" && typeof v === "string" && numberLike(v)) { r[ci] = Number(v); converted = true; }
          else if (ty === "str" && typeof v === "number") r[ci] = String(v);
        });
        if (converted) asText++;
      });
      var stats = csvStatsOf(t.columns, types, t.rows);
      stats = Object.assign({ "Sheet": book.sheets[k].name + " (" + (k + 1) + " of " + book.sheets.length + ")" }, stats);
      if (t.headerRow) stats["Column names from row"] = t.headerRow;
      if (asText) stats["Columns of numbers saved as text"] = asText + " (read as numbers)";
      if (book.date1904) stats["Date system"] = "1904";
      var warnings = t.headerRow === null && t.rows.length ? ["The sheet's first row holds values, not column names, so the columns are named by their letters."] : [];
      f.xlsx.sheet = k;
      f.parsed = { format: "csv", label: "XLSX", columns: t.columns, colTypes: types, rows: t.rows, stats: stats, warnings: warnings, parseTime: "0.000" };
      f.rawPreview = t.columns.join("\t") + "\n" + t.rows.slice(0, 200).map(function(r) { return r.join("\t"); }).join("\n");
    });
  }
  function xlsxBanner(f) {
    var book = f.xlsx.book;
    if (book.sheets.length < 2) return null;
    var bar = document.createElement("div"), label = document.createElement("label"), pick = document.createElement("select");
    bar.className = "vw-bam-bar";
    label.textContent = "Sheet ";
    pick.className = "vw-xlsx-sheet";
    pick.setAttribute("aria-label", "Sheet of the workbook");
    book.sheets.forEach(function(s, k) { var o = document.createElement("option"); o.value = k; o.textContent = s.name + (s.hidden ? " (hidden)" : ""); pick.appendChild(o); });
    pick.value = f.xlsx.sheet;
    pick.addEventListener("change", function() {
      setXlsxSheet(f, Number(pick.value)).then(function() {
        // Another table in the same tab: as when a BAM region is read
        redrawBam(f);
        var again = document.querySelector(".vw-xlsx-sheet");
        if (again) again.focus();
      }, function(err) {
        pick.value = f.xlsx.sheet;
        showFileError(f.name, "Could not read this sheet", String(err && err.message || err));
      });
    });
    label.appendChild(pick);
    bar.appendChild(label);
    var note = document.createElement("span");
    note.textContent = "This workbook has " + book.sheets.length + " sheets.";
    bar.appendChild(note);
    return bar;
  }

  // ── Sanger traces ──────────────────────────────────────────────
  // An ABIF file opens as a table of its base calls (position, base,
  // quality, peak) and a Trace view of its chromatogram. It is binary, so
  // the recent files keep a way back to it on disk, not its content.
  function openAbif(file) {
    file.arrayBuffer().then(function(buffer) {
      var r;
      try { r = Abif.read(buffer); } catch (e) {
        hideLoadingOverlay();
        showFileError(file.name, "Not a readable trace file", e.message + "\n\nBioPeek reads Applied Biosystems ABIF files (.ab1, .abi, .fsa).");
        settled(e);
        return;
      }
      var rows = r.fragment ? [] : r.sequence.split("").map(function(ch, i) { return [i + 1, ch, r.qualities[i], r.peaks[i] !== undefined ? r.peaks[i] : ""]; });
      var stats = Abif.stats(r);
      r.details.forEach(function(d) { stats[d[0]] = d[1]; });
      var parsed = {
        format: "abi", columns: ["position", "base", "quality", "peak"], colTypes: ["num", "str", "num", "num"], rows: rows,
        stats: stats, abif: r, warnings: r.fragment ? ["A fragment analysis file: no base calls, so its table is empty. The Trace view shows its dye channels."] : []
      };
      var f = { name: file.name, size: file.size, text: null, rawPreview: abifSummary(file.name, r), parsed: parsed, fileRef: file };
      hideLoadingOverlay();
      openTab(f, null);
      applyView("trace");
      renderView();
    }, function(e) { hideLoadingOverlay(); showFileError(file.name, "Could not read the file", String(e && e.message || e)); settled(e); });
  }

  // The Raw view of a trace file: its details, then the read as FASTQ
  function abifSummary(name, r) {
    var lines = r.details.map(function(d) { return d[0] + ": " + d[1]; });
    lines.push("Channels: " + r.channels.map(function(c) { return c.name; }).join(", ") + " (" + (r.channels[0] ? r.channels[0].data.length : 0) + " points)");
    if (!r.fragment) lines.push("Trimmed (Mott, as Biopython's abi-trim): bases " + (r.trim[0] + 1) + "\u2013" + r.trim[1], "", Abif.fastq(r, name.replace(/\.[^.]+$/, ""), false));
    return lines.join("\n");
  }

  function renderTraceView(f) {
    var r = f.parsed.abif, short = (f.displayName || f.name).replace(/\.[^.]+$/, "");
    liveView = Trace.mount(contentEl, {
      read: r, name: f.displayName || f.name, state: (f._trace = f._trace || {}), save: downloadBlob,
      fastq: function(trimmed) { return Abif.fastq(r, short, trimmed); }
    });
  }

  // ── Alignments ─────────────────────────────────────────────────
  // A Clustal or Stockholm file, or a FASTA file whose sequences are aligned
  // (two or more of one length, with gaps). Its alignment is made once.
  function alignmentOf(f) {
    var p = f.parsed;
    if (p.msa) return p.msa;
    if (p.format !== "fasta" || p._msaChecked) return p._msa || null;
    p._msaChecked = true;
    var s = p.columns.indexOf("sequence");
    if (s === -1 || p.rows.length < 2 || p.rows.length > 100000) return null;
    var seqs = p.rows.map(function(r) { return r[s]; });
    if (!Msa.looksAligned(seqs)) return null;
    p._msa = Msa.fromFasta(p.rows.map(function(r) { return String(r[0]); }), seqs);
    return p._msa;
  }
  function renderAlignView(f) {
    var a = alignmentOf(f);
    if (f.truncated || f.parsed._streaming) {
      var note = document.createElement("div");
      note.className = "vw-msa-note";
      note.textContent = "Only the loaded part of the file is drawn.";
      contentEl.appendChild(note);
    }
    liveView = Msa.mount(contentEl, { msa: a, name: f.displayName || f.name, state: (f._align = f._align || {}), save: downloadBlob });
  }

  // ── Scatter plot ───────────────────────────────────────────────
  // scatter.js draws two number columns of a CSV or TSV. The points selected
  // there are kept with the tab (f.picked) and narrow its table.
  function hasScatter(f) {
    var p = f.parsed;
    if (p.format !== "csv" && p.format !== "tsv" && p.format !== "paf" && p.format !== "blast") return false;
    if (p._plots === undefined) p._plots = Scatter.numberColumns(p.columns, p.rows).length >= 2;
    return p._plots;
  }
  // The selection, unless the tab's rows are no longer the ones it was made from.
  function pickedOf(f) { return f.picked && f.picked.rows === f.parsed.rows ? f.picked : null; }

  function renderScatterView(f) {
    var picked = pickedOf(f), all = f.parsed.rows.length;
    f.picked = null; // every point that the table's other filters let through
    var indexes = getFilteredRows(f).map(function(item) { return item.idx; });
    f.picked = picked;
    liveView = Scatter.mount(contentEl, {
      columns: f.parsed.columns, rows: f.parsed.rows, indexes: indexes, name: f.displayName || f.name,
      state: (f._viewScatter = f._viewScatter || {}), picked: picked && picked.mask,
      note: (indexes.length < all ? "Only rows that pass the table's filters are drawn. " : "") + (f.truncated || f.parsed._streaming ? "Only the loaded part of the file is drawn." : ""),
      pick: function(mask, count) { f.picked = mask ? { rows: f.parsed.rows, mask: mask, count: count, id: ++pickCount } : null; currentPage = 0; updateFooter(f); },
      showRow: function(row) { openAtRow(activeTab, row); },
      showTable: function() { applyView("table"); renderView(); },
      save: downloadBlob
    });
  }
  var pickCount = 0;

  function pickedBanner(f) {
    var bar = document.createElement("div"), text = document.createElement("span");
    bar.className = "vw-bam-bar vw-picked-bar";
    var chart = f.picked.from === "chart", rows = f.picked.count.toLocaleString() + (f.picked.count === 1 ? " row" : " rows");
    text.textContent = chart ? "Showing the " + rows + " in " + f.picked.label + (f.truncated ? ", of the records loaded." : ".")
      : "Showing the " + rows + " selected in the scatter plot.";
    bar.appendChild(text);
    [chart ? ["Back to the stats", function() { applyView("stats"); }] : ["Back to the plot", function() { applyView("scatter"); }],
      ["Show every row", function() { f.picked = null; currentPage = 0; }]].forEach(function(b) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "vw-tbtn";
      button.textContent = b[0];
      button.addEventListener("click", function() { b[1](); renderView(); });
      bar.appendChild(button);
    });
    return bar;
  }

  function showInTable(id) {
    if (id !== activeTab) switchTab(id);
    applyView("table");
  }

  // A tab's table, at a row, with its details open.
  function openAtRow(id, row) {
    showInTable(id);
    searchTerm = ""; searchInput.value = "";
    colFilters = {}; regionFilter = null; sortCol = -1; files[id].picked = null;
    _filterCache = null; _filterKey = "";
    currentPage = Math.floor(row / pageSize);
    renderView();
    showDetailPanel(files[id], row);
  }

  // ── View rendering ─────────────────────────────────────────────
  var diffMode = false;
  // Each tab keeps its own view; a newly opened file starts on Table.
  function applyView(v) {
    currentView = v;
    document.querySelectorAll(".vw-tbtn[data-view]").forEach(function(b) { b.classList.toggle("active", b.getAttribute("data-view") === v); });
    searchInput.style.display = ["console", "tracks", "structure", "scatter", "trace", "compare", "align", "tree"].indexOf(v) !== -1 ? "none" : "";
  }
  function syncModeButtons() {
    var tb = document.getElementById("vw-transpose-btn");
    if (tb) { tb.classList.toggle("active", !!transposeMode); tb.setAttribute("aria-pressed", transposeMode ? "true" : "false"); }
    var hb = document.getElementById("vw-highlight-btn");
    if (hb) { hb.classList.toggle("active", !!highlightRule); hb.setAttribute("aria-pressed", highlightRule ? "true" : "false"); }
  }
  function renderView() {
    syncModeButtons();
    noteSession();
    if (diffMode) {
      diffMode = false;
      var db = document.getElementById("vw-diff-btn");
      if (db) { db.classList.remove("vw-view-active"); db.setAttribute("aria-pressed", "false"); }
    }
    if (liveView) { liveView.destroy(); liveView = null; }
    // A tab a session opened, while its file is checked: no data yet
    var checking = files[activeTab];
    if (checking && checking._checking) {
      contentEl.innerHTML = "";
      var wait = document.createElement("div");
      wait.className = "vw-checking";
      wait.setAttribute("role", "status");
      wait.style.cssText = "padding:48px 24px;text-align:center;color:var(--vw-text-dim);";
      wait.textContent = "Checking " + checking.name + " is the file the session was saved with...";
      contentEl.appendChild(wait);
      return;
    }
    contentEl.innerHTML = "";
    selectedRows.clear();
    var f = files[activeTab];
    if (!f) return;

    // Preview banner: shown while only part of the file is in the tab, cut
    // by line count or read only to MAX_PREVIEW bytes; it stays after a read
    // that fails, so Load Full File can be tried again.
    // A paged file has its own banner instead.
    if (!f._paged && ((f._fullText && f._previewLines) || f._readPartial)) {
      var banner = document.createElement("div");
      banner.className = "vw-preview-banner";
      banner.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:8px 16px;" +
        "background:rgba(255,180,0,0.1);border:1px solid var(--vw-amber);border-radius:8px;margin:8px 12px;" +
        "font-family:var(--vw-sans);font-size:13px;color:var(--vw-amber);";
      var infoSpan = document.createElement("span");
      var firstRecords = (f.parsed.format === "fasta" || f.parsed.format === "fastq") ? f.parsed.rows.length.toLocaleString() + " records from " : "";
      // Read in part, the file's lines were not all counted: say how much
      // was read, not a total that is only the part's.
      var tooLarge = f._readPartial && f.size > loadWholeLimit();
      var canPage = PAGED_FORMATS.indexOf(f.parsed.format) >= 0;
      var recordInfo = f._readPartial
        ? firstRecords + "the first " + (f._previewLines ? f._previewLines.toLocaleString() + " lines of the first " : "") + formatBytes(MAX_PREVIEW) + " of " + formatBytes(f.size)
        : firstRecords + "the first " + f._previewLines.toLocaleString() + " lines of ~" + f._totalLines.toLocaleString() + " total";
      infoSpan.textContent = "Showing " + recordInfo + " (preview mode). " +
        (tooLarge && !canPage ? "The file is too large to load whole in a browser; on the Stats view, Compute Full-File Stats gives whole-file figures."
          : tooLarge ? "Load Full File reads it a page at a time." : "Click Load Full File to parse all.");
      banner.appendChild(infoSpan);
      var loadBtn = document.createElement("button");
      loadBtn.className = "vw-tbtn";
      loadBtn.style.cssText = "margin-left:12px;padding:4px 14px;border-radius:6px;border:1px solid var(--vw-amber);" +
        "background:transparent;color:var(--vw-amber);cursor:pointer;font-size:12px;font-weight:600;font-family:var(--vw-sans);white-space:nowrap;";
      loadBtn.textContent = "Load Full File";
      if (tooLarge && !canPage) loadBtn.style.display = "none";
      loadBtn.addEventListener("click", function() {
        var idx = activeTab;
        var entry = files[idx];
        if (!entry) return;
        // The text kept is only the start of the file: read the file itself,
        // or a page at a time when it is too large to hold. The preview is
        // kept until the whole file has been read, so a read that fails
        // leaves it and this button.
        if (entry._readPartial && entry.fileRef && entry.size > loadWholeLimit()) { startPagedView(entry); return; }
        // Read again from the file: only its start was read, or the text
        // kept has gone
        if (entry.fileRef && (entry._readPartial || !entry._fullText)) {
          showLoadingOverlay(entry.name, entry.size);
          updateLoadingOverlay("Re-reading full file...", 20);
          var reader = new FileReader();
          reader.onload = function() {
            if (activeTab !== idx) { hideLoadingOverlay(); return; } // tab changed during load
            updateLoadingOverlay("Parsing full file...", 50);
            setTimeout(function() {
              var fullParsed;
              try {
                fullParsed = parseFile(entry.name, reader.result);
              } catch (e) {
                hideLoadingOverlay();
                showToast("Could not read the whole file: " + (e && e.message || e) + ". The preview is still shown.");
                return;
              }
              validateParsed(fullParsed, entry.name);
              entry.parsed = fullParsed;
              entry.truncated = false;
              entry._readPartial = false;
              entry._fullText = null;
              entry._loadedInFull = true;
              entry.text = reader.result.length <= 10 * 1024 * 1024 ? reader.result : null;
              entry.rawPreview = reader.result.substring(0, 500000);
              entry._previewLines = null;
              entry._totalLines = null;
              hideLoadingOverlay();
              if (activeTab === idx) showWholeFile(entry);
            }, 10);
          };
          reader.onerror = reader.onabort = function() {
            hideLoadingOverlay();
            showToast("Could not read the whole file: " + (reader.error && reader.error.message || "the read stopped") + ". The preview is still shown.");
          };
          reader.readAsText(entry.fileRef);
          return;
        }
        if (!entry._fullText) return;
        showLoadingOverlay(entry.name, entry.size);
        updateLoadingOverlay("Parsing full file (" + Math.round(entry._fullText.length / 1024 / 1024) + " MB)...", 50);
        setTimeout(function() {
          var fullParsed = parseFile(entry.name, entry._fullText);
          validateParsed(fullParsed, entry.name);
          entry.parsed = fullParsed;
          entry.truncated = false;
          entry._loadedInFull = true;
          entry.text = entry._fullText.length <= 10 * 1024 * 1024 ? entry._fullText : null;
          entry.rawPreview = entry._fullText.substring(0, 500000);
          entry._fullText = null;
          entry._previewLines = null;
          entry._totalLines = null;
          hideLoadingOverlay();
          showWholeFile(entry);
        }, 10);
      });
      banner.appendChild(loadBtn);
      contentEl.appendChild(banner);
    }

    if (f.bam) {
      var bamBar = bamBanner(f);
      if (bamBar) contentEl.appendChild(bamBar);
    }
    if (f.tabix) {
      var tabixBar = tabixBanner(f);
      if (tabixBar) contentEl.appendChild(tabixBar);
    }
    if (f.bbi && (currentView === "table" || currentView === "tracks")) contentEl.appendChild(bbiBanner(f));
    if (f.xlsx && currentView === "table") { var sheetBar = xlsxBanner(f); if (sheetBar) contentEl.appendChild(sheetBar); }

    if (pickedOf(f) && currentView === "table") contentEl.appendChild(pickedBanner(f));
    if (f.parsed.format === "vcf" && currentView === "table") contentEl.appendChild(vcfQuickBar(f));

    if (f._paged) {
      contentEl.appendChild(pagedBanner(f));
    } else if (f._foundNote) {
      var foundBar = document.createElement("div");
      foundBar.className = "vw-preview-banner";
      foundBar.style.cssText = "padding:8px 16px;background:rgba(34,211,238,0.08);border:1px solid rgba(34,211,238,0.3);border-radius:8px;margin:8px 12px;font-family:var(--vw-sans);font-size:13px;color:var(--vw-cyan);";
      foundBar.textContent = f._foundNote + ", found in the whole of " + f._foundIn + ".";
      contentEl.appendChild(foundBar);
    }
    // Streaming mode banner
    if (f.parsed._streaming && !f._paged) {
      var sBanner = document.createElement("div");
      sBanner.className = "vw-preview-banner";
      sBanner.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:8px 16px;" +
        "background:rgba(34,211,238,0.08);border:1px solid rgba(34,211,238,0.3);border-radius:8px;margin:8px 12px;" +
        "font-family:var(--vw-sans);font-size:13px;color:var(--vw-cyan);";
      var totalRecs = f.parsed._totalRecords || 0;
      var loadedRecs = f.parsed.rows.length;
      if (f._scan && f._scan.state !== "done") {
        sBanner.innerHTML = '<span id="vw-scan-status"></span>';
        sBanner.firstChild.textContent = scanStatusText(f);
        if (f._scan.state === "counting") {
          var stopBtn = document.createElement("button");
          stopBtn.className = "vw-tbtn";
          stopBtn.id = "vw-scan-stop";
          stopBtn.textContent = "Stop counting";
          stopBtn.addEventListener("click", function() {
            var entry = f;
            if (!entry._scan || entry._scan.state !== "counting") return;
            entry._scan.state = "stopped";
            if (entry._scan.cancel) entry._scan.cancel();
          });
          sBanner.appendChild(stopBtn);
        }
      } else {
        sBanner.innerHTML = '<span>&#9889; Showing ' + loadedRecs.toLocaleString() + ' of ' + totalRecs.toLocaleString() +
          ' total records (preview mode). Load all records to enable full sort/filter.</span>';
      }
      var loadAllBtn = document.createElement("button");
      loadAllBtn.className = "vw-tbtn";
      loadAllBtn.style.cssText = "margin-left:12px;padding:4px 14px;border-radius:6px;border:1px solid var(--vw-cyan);" +
        "background:transparent;color:var(--vw-cyan);cursor:pointer;font-size:12px;font-weight:600;white-space:nowrap;";
      loadAllBtn.textContent = "Load All Records";
      loadAllBtn.addEventListener("click", function() {
        var idx = activeTab;
        var entry = files[idx];
        if (!entry || !entry.fileRef) return;
        showLoadingOverlay(entry.name, entry.size);
        updateLoadingOverlay("Reading full file...", 20);
        if (entry._gz && entry._scan && entry._scan.chars > loadWholeLimit()) {
          hideLoadingOverlay();
          showToast("This file is " + formatBytes(entry._scan.chars) + " of text once decompressed: too large to load whole in a browser, " +
            "and a compressed file cannot be read a page at a time. Compute Full-File Stats gives whole-file figures; " +
            "decompressed, the file can be read a page at a time.");
          return;
        }
        if (entry._gz) {
          // All of it, as asked: decompressed whole, then parsed
          if (entry._scan && entry._scan.cancel) { entry._scan.state = "stopped"; entry._scan.cancel(); }
          allTextOf(entry.fileRef).then(function(text) {
            if (activeTab !== idx) { hideLoadingOverlay(); return; }
            var fullParsed = parseFile(entry.name, text);
            if (entry.fileRef._pieces) fullParsed.label = entry.fileRef._piecesLabel;
            validateParsed(fullParsed, entry.name);
            entry.parsed = fullParsed;
            entry.truncated = false;
            entry._loadedInFull = true;
            entry._scan = null;
            entry.text = text.length <= 10 * 1024 * 1024 ? text : null;
            entry.rawPreview = text.substring(0, 500000);
            hideLoadingOverlay();
            _cachedFile = null; _cachedAll = null; _filterCache = null;
            heatmapCols = {};
            renderTabs(); updateToolbar(); renderView(); updateFooter(entry);
          }).catch(function(err) {
            hideLoadingOverlay();
            showToast("Could not load the whole file: " + (err && err.message || err));
          });
          return;
        }
        if (entry.size > loadWholeLimit()) { hideLoadingOverlay(); startPagedView(entry); return; }
        var reader = new FileReader();
        // A read that fails or stops keeps the preview, and the button
        // stays to try again
        reader.onerror = reader.onabort = function() {
          hideLoadingOverlay();
          showToast("Could not read the whole file: " + (reader.error && reader.error.message || "the read stopped") + ". The preview is still shown.");
        };
        reader.onload = function() {
          if (activeTab !== idx) { hideLoadingOverlay(); return; }
          updateLoadingOverlay("Parsing " + Math.round(reader.result.length / 1024 / 1024) + " MB...", 50);
          setTimeout(function() {
            var fullParsed;
            try {
              fullParsed = parseFile(entry.name, reader.result);
            } catch (e) {
              hideLoadingOverlay();
              showToast("Could not read the whole file: " + (e && e.message || e) + ". The preview is still shown.");
              return;
            }
            validateParsed(fullParsed, entry.name);
            entry.parsed = fullParsed;
            entry.truncated = false;
            entry._loadedInFull = true;
            entry._previewLines = null;
            entry._totalLines = null;
            entry.text = reader.result.length <= 10 * 1024 * 1024 ? reader.result : null;
            entry.rawPreview = reader.result.substring(0, 500000);
            hideLoadingOverlay();
            _cachedFile = null; _cachedAll = null; _filterCache = null;
            heatmapCols = {};
            if (activeTab === idx) { renderTabs(); updateToolbar(); renderView(); updateFooter(entry); }
          }, 10);
        };
        reader.readAsText(entry.fileRef);
      });
      sBanner.appendChild(loadAllBtn);
      contentEl.appendChild(sBanner);
    }

    if (splitMode && currentView === "table") {
      // Split view: table on left, stats on right
      var container = document.createElement("div");
      container.className = "vw-split-container";
      var left = document.createElement("div");
      left.className = "vw-split-left";
      var right = document.createElement("div");
      right.className = "vw-split-right";
      container.appendChild(left);
      container.appendChild(right);
      contentEl.appendChild(container);

      // Render table into left pane
      var origContent = contentEl;
      contentEl = left;
      var strip = renderChromStrip(f);
      if (strip) contentEl.appendChild(strip);
      renderTableView(f);
      contentEl = origContent;

      // Render stats into right pane
      var statsGrid = document.createElement("div");
      statsGrid.className = "vw-stat-grid";
      if (f.parsed.stats) {
        Object.keys(f.parsed.stats).forEach(function(key) {
          var card = document.createElement("div");
          card.className = "vw-stat-card";
          card.innerHTML = '<div class="vw-stat-label">' + escapeHtml(key) + '</div>' +
            '<div class="vw-stat-value">' + escapeHtml(String(f.parsed.stats[key])) + '</div>';
          statsGrid.appendChild(card);
        });
      }
      right.innerHTML = '<div style="padding:12px 16px;font-family:var(--vw-sans);font-size:13px;font-weight:600;color:var(--vw-accent);border-bottom:1px solid var(--vw-border)">Summary</div>';
      right.appendChild(statsGrid);
    } else if (transposeMode && currentView === "table") {
      renderTransposeView(f);
    } else {
      switch (currentView) {
        case "table":
          var strip = renderChromStrip(f);
          if (strip) contentEl.appendChild(strip);
          renderTableView(f);
          break;
        case "stats": renderStatsScoped(f); break;
        case "raw": renderRawView(f); break;
        case "console": renderConsoleView(f); break;
        case "tracks": renderTracksView(f); break;
        case "structure": renderStructureView(f); break;
        case "scatter": renderScatterView(f); break;
        case "trace": renderTraceView(f); break;
        case "tree":
          if (f.parsed.tree) liveView = Tree.mount(contentEl, { tree: f.parsed.tree, name: f.displayName || f.name, state: (f._tree = f._tree || {}), save: downloadBlob, showRow: function(row) { openAtRow(activeTab, row); } });
          else { applyView("table"); renderTableView(f); }
          break;
        case "align":
          if (alignmentOf(f)) renderAlignView(f);
          else { applyView("table"); renderTableView(f); }
          break;
        case "compare":
          if (files.length >= 2) renderCompareView(f);
          else { applyView("table"); renderTableView(f); }
          break;
      }
    }
    updateFooter(f);
  }

  function renderTransposeView(f) {
    var wrap = document.createElement("div");
    wrap.className = "vw-table-wrap";
    var table = document.createElement("table");
    table.className = "vw-table";
    var rows = getFilteredRows(f);
    var maxCols = Math.min(rows.length, 50); // Show first 50 rows as columns

    // Transpose indicator
    var notice = document.createElement("div");
    notice.style.cssText = "padding:6px 12px;font-family:var(--vw-sans);font-size:12px;color:var(--vw-accent);background:var(--vw-tab-bg);border-bottom:1px solid var(--vw-border);display:flex;justify-content:space-between;align-items:center;";
    notice.innerHTML = '<span>Transpose View — columns are rows (Ctrl+T to toggle)</span>' +
      '<span style="color:var(--vw-text-muted)">Showing ' + maxCols + ' of ' + rows.length + ' rows</span>';
    wrap.appendChild(notice);

    // Each original column becomes a row
    f.parsed.columns.forEach(function(col, ci) {
      if (hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)) return;
      var tr = document.createElement("tr");
      var th = document.createElement("th");
      th.textContent = col;
      th.style.cssText = "position:sticky;left:0;background:var(--vw-panel);z-index:1;min-width:120px;font-weight:600;";
      tr.appendChild(th);

      for (var ri = 0; ri < maxCols; ri++) {
        var td = document.createElement("td");
        var val = rows[ri].row[ci];
        var colType = f.parsed.colTypes[ci];
        if (isSeqType(colType)) {
          td.className = "seq-cell";
          td.innerHTML = colorSequence(String(val).substring(0, 40), colType);
        } else if (colType === "num") {
          td.className = "num-cell";
          td.textContent = typeof val === "number" ? val.toLocaleString() : val;
        } else {
          td.textContent = String(val).substring(0, 60);
        }
        tr.appendChild(td);
      }
      table.appendChild(tr);
    });

    wrap.appendChild(table);
    contentEl.appendChild(wrap);
  }

  function showColumnFilter(f, colIndex, colName, anchorEl) {
    // Remove existing dropdown
    var existing = document.getElementById("vw-col-filter");
    if (existing) {
      existing.remove();
      // If clicking the same column's filter icon, toggle off
      if (existing._colIndex === colIndex) return;
    }

    // Collect unique values (sample up to 10000 rows)
    var uniqMap = {};
    var n = Math.min(f.parsed.rows.length, 10000);
    for (var i = 0; i < n; i++) {
      var v = String(f.parsed.rows[i][colIndex]);
      uniqMap[v] = (uniqMap[v] || 0) + 1;
    }
    var entries = Object.entries(uniqMap).sort(function(a, b) { return b[1] - a[1]; });
    if (entries.length > 200) entries = entries.slice(0, 200);

    var currentFilter = colFilters[colIndex];

    var drop = document.createElement("div");
    drop.id = "vw-col-filter";
    drop._colIndex = colIndex;
    drop.style.cssText = "position:absolute;z-index:200;background:var(--vw-panel);border:1px solid var(--vw-border);" +
      "border-radius:8px;padding:8px;box-shadow:0 8px 30px rgba(0,0,0,0.4);max-height:320px;min-width:220px;" +
      "display:flex;flex-direction:column;font-family:var(--vw-sans);font-size:12px;";

    // Header
    var hdr = document.createElement("div");
    hdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:0 4px 6px;border-bottom:1px solid var(--vw-border);margin-bottom:6px;";
    hdr.innerHTML = '<span style="color:var(--vw-accent);font-weight:600">' + escapeHtml(colName) + '</span>';
    var clearBtn = document.createElement("button");
    clearBtn.textContent = "Clear";
    clearBtn.style.cssText = "background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:12px;padding:2px 6px;";
    clearBtn.addEventListener("click", function() {
      delete colFilters[colIndex];
      drop.remove();
      renderView();
    });
    hdr.appendChild(clearBtn);
    drop.appendChild(hdr);

    // Action buttons: Hide, Heatmap, Group by
    var actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:4px;padding:0 4px 6px;border-bottom:1px solid var(--vw-border);margin-bottom:6px;flex-wrap:wrap;";

    var hideBtn = document.createElement("button");
    hideBtn.textContent = "Hide column";
    hideBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
    // Keep one column: with none left the menu that shows them again is gone too.
    var visibleCols = f.parsed.columns.length - (hiddenCols[activeTab] ? hiddenCols[activeTab].size : 0);
    if (visibleCols <= 1) {
      hideBtn.disabled = true;
      hideBtn.title = "The last column can't be hidden";
      hideBtn.style.opacity = "0.5";
      hideBtn.style.cursor = "default";
    }
    hideBtn.addEventListener("click", function() {
      if (hideBtn.disabled) return;
      pushUndo();
      if (!hiddenCols[activeTab]) hiddenCols[activeTab] = new Set();
      hiddenCols[activeTab].add(colIndex);
      drop.remove();
      renderView();
    });
    actions.appendChild(hideBtn);

    var columnButton = function(label, title, able, run) {
      var b = document.createElement("button");
      b.textContent = label;
      b.title = title;
      b.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
      if (!able) { b.disabled = true; b.style.opacity = "0.5"; b.style.cursor = "default"; }
      b.addEventListener("click", run);
      actions.appendChild(b);
    };
    [["Move left", -1], ["Move right", 1]].forEach(function(way) {
      var beside = columnBeside(f, colIndex, way[1]);
      columnButton(way[0], "Change the order of the columns. The file stays as it is.", beside >= 0, function() {
        reorderColumns(f, colIndex, beside);
        drop.remove();
        var th = redrawAt(colIndex);
        if (th) showColumnFilter(f, colIndex, colName, th); // to move it on
      });
    });
    columnButton("Fit width", "As wide as the longest value on this page", true, function() {
      pushUndo();
      drop.remove();
      fitColumn(f, colIndex, anchorEl.closest("table"));
    });
    if (f.colOrder || Object.keys(f.colWidths || {}).length) {
      columnButton("Reset columns", "The order and widths the file opened with", true, function() {
        pushUndo();
        f.colOrder = null;
        f.colWidths = {};
        drop.remove();
        redrawAt(colIndex);
      });
    }

    if (f.parsed.colTypes[colIndex] === "num") {
      // Quick histogram popup
      var chartBtn = document.createElement("button");
      chartBtn.textContent = "Chart";
      chartBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-cyan);cursor:pointer;font-size:12px;";
      chartBtn.addEventListener("click", function() {
        var vals = [];
        for (var ri = 0; ri < f.parsed.rows.length; ri++) {
          var v = f.parsed.rows[ri][colIndex];
          if (typeof v === "number" && !isNaN(v)) vals.push(v);
        }
        drop.remove();
        showQuickChart(colName, vals);
      });
      actions.appendChild(chartBtn);

      var histBtn = document.createElement("button");
      histBtn.textContent = "Quick Histogram";
      histBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-green);cursor:pointer;font-size:12px;";
      histBtn.addEventListener("click", function() {
        drop.remove();
        showQuickHistogram(f, colIndex);
      });
      actions.appendChild(histBtn);

      var heatBtn = document.createElement("button");
      var isHeat = heatmapCols[colIndex] && heatmapCols[colIndex].enabled;
      heatBtn.textContent = isHeat ? "Remove heatmap" : "Heatmap";
      heatBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:" + (isHeat ? "var(--vw-green)" : "var(--vw-text)") + ";cursor:pointer;font-size:12px;";
      heatBtn.addEventListener("click", function() {
        if (isHeat) {
          delete heatmapCols[colIndex];
        } else {
          var vals = [];
          for (var ri = 0; ri < f.parsed.rows.length; ri++) {
            var v = f.parsed.rows[ri][colIndex];
            if (typeof v === "number" && !isNaN(v)) vals.push(v);
          }
          if (vals.length) {
            heatmapCols[colIndex] = { min: safeMin(vals), max: safeMax(vals), enabled: true };
          }
        }
        drop.remove();
        renderView();
      });
      actions.appendChild(heatBtn);
    }

    // Feature 4: Pin/Unpin column
    var pinBtn = document.createElement("button");
    pinBtn.textContent = pinnedCols.has(colIndex) ? "Unpin column" : "Pin column";
    pinBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
    pinBtn.addEventListener("click", function() {
      if (pinnedCols.has(colIndex)) pinnedCols.delete(colIndex);
      else pinnedCols.add(colIndex);
      drop.remove();
      renderView();
    });
    actions.appendChild(pinBtn);

    // Feature 19: Column type override
    var typeNumBtn = document.createElement("button");
    typeNumBtn.textContent = "Treat as Number";
    typeNumBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-cyan);cursor:pointer;font-size:12px;";
    typeNumBtn.addEventListener("click", function() {
      pushUndo();
      f.parsed.colTypes[colIndex] = "num";
      for (var ri = 0; ri < f.parsed.rows.length; ri++) {
        var v = parseFloat(f.parsed.rows[ri][colIndex]);
        if (!isNaN(v)) f.parsed.rows[ri][colIndex] = v;
      }
      f.parsed._summaryCache = null;
      f.parsed._colHints = null;
      _filterCache = null;
      drop.remove();
      renderView();
    });
    actions.appendChild(typeNumBtn);

    var typeTextBtn = document.createElement("button");
    typeTextBtn.textContent = "Treat as Text";
    typeTextBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
    typeTextBtn.addEventListener("click", function() {
      pushUndo();
      f.parsed.colTypes[colIndex] = "str";
      for (var ri = 0; ri < f.parsed.rows.length; ri++) {
        f.parsed.rows[ri][colIndex] = String(f.parsed.rows[ri][colIndex]);
      }
      f.parsed._summaryCache = null;
      f.parsed._colHints = null;
      _filterCache = null;
      drop.remove();
      renderView();
    });
    actions.appendChild(typeTextBtn);

    var grpBtn = document.createElement("button");
    grpBtn.textContent = groupByCol === colIndex ? "Ungroup" : "Group by";
    grpBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
    grpBtn.addEventListener("click", function() {
      groupByCol = groupByCol === colIndex ? -1 : colIndex;
      currentPage = 0;
      drop.remove();
      renderView();
    });
    actions.appendChild(grpBtn);

    // Feature 7: Copy entire column values
    var copyColBtn = document.createElement("button");
    copyColBtn.textContent = "Copy column";
    copyColBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
    copyColBtn.addEventListener("click", function() {
      var filtered = getFilteredRows(f);
      var vals = filtered.map(function(item) { return String(item.row[colIndex]); });
      navigator.clipboard.writeText(vals.join("\n"));
      showToast("Copied " + vals.length + " values from " + colName);
      drop.remove();
    });
    actions.appendChild(copyColBtn);

    // Feature 8: Show unique values
    var uniqBtn = document.createElement("button");
    uniqBtn.textContent = "Unique values";
    uniqBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-accent);cursor:pointer;font-size:12px;";
    uniqBtn.addEventListener("click", function() {
      drop.remove();
      showUniqueValuesPopup(f, colIndex, colName);
    });
    actions.appendChild(uniqBtn);

    // The column's distribution and summary in the side panel
    var statsBtn = document.createElement("button");
    statsBtn.textContent = "Column stats";
    statsBtn.style.cssText = uniqBtn.style.cssText;
    statsBtn.addEventListener("click", function() {
      drop.remove();
      showColumnSidebar(f, colIndex);
    });
    actions.appendChild(statsBtn);

    // UCSC link for the sequence-name column: to the first record's place
    var genomic = ["vcf", "bed", "gff", "sam"].indexOf(f.parsed.format) >= 0;
    var nameCol = { vcf: 0, bed: 0, gff: 0, sam: 2 }[f.parsed.format];
    if ((genomic && colIndex === nameCol) || (!genomic && /^(#?chrom|chr|seqname|seqid)$/i.test(colName))) {
      var ucscBtn = document.createElement("button");
      ucscBtn.textContent = "UCSC Browser";
      ucscBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-cyan);cursor:pointer;font-size:12px;";
      ucscBtn.addEventListener("click", function() {
        drop.remove();
        var row = f.parsed.rows[0];
        if (row) openGenomeLink(f, "ucsc", recordSpan(f, row));
      });
      actions.appendChild(ucscBtn);
    }

    // Computed column options
    var computeOpts = [];
    if (f.parsed.colTypes[colIndex] === "seq") {
      if (f.parsed.columns.indexOf("GC%") < 0 && f.parsed.columns.indexOf("gc_pct") < 0) {
        computeOpts.push({ label: "+ GC%", type: "gc" });
      }
      computeOpts.push({ label: "+ Length", type: "length" });
    } else if (f.parsed.colTypes[colIndex] === "num") {
      computeOpts.push({ label: "+ log₂", type: "log2" });
    } else {
      computeOpts.push({ label: "+ Length", type: "length" });
      computeOpts.push({ label: "+ UPPER", type: "upper" });
    }
    computeOpts.forEach(function(opt) {
      var btn = document.createElement("button");
      btn.textContent = opt.label;
      btn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-green);cursor:pointer;font-size:12px;";
      btn.addEventListener("click", function() { pushUndo(); addComputedColumn(f, opt.type, colIndex); drop.remove(); });
      actions.appendChild(btn);
    });

    drop.appendChild(actions);

    // Show hidden columns restore button if any are hidden
    if (hiddenCols[activeTab] && hiddenCols[activeTab].size > 0) {
      var restoreBtn = document.createElement("button");
      restoreBtn.textContent = "Show all " + hiddenCols[activeTab].size + " hidden cols";
      restoreBtn.style.cssText = "background:none;border:none;color:var(--vw-accent);cursor:pointer;font-size:12px;padding:0 4px 6px;text-decoration:underline;";
      restoreBtn.addEventListener("click", function() {
        hiddenCols[activeTab] = new Set();
        drop.remove();
        renderView();
      });
      drop.appendChild(restoreBtn);
    }

    // Scrollable list
    var list = document.createElement("div");
    list.style.cssText = "overflow-y:auto;max-height:250px;";
    entries.forEach(function(entry) {
      var val = entry[0], count = entry[1];
      var label = document.createElement("label");
      label.style.cssText = "display:flex;align-items:center;gap:6px;padding:3px 4px;cursor:pointer;border-radius:4px;color:var(--vw-text);";
      label.addEventListener("mouseenter", function() { label.style.background = "var(--vw-row-hover)"; });
      label.addEventListener("mouseleave", function() { label.style.background = ""; });
      var cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !currentFilter || currentFilter.has(val);
      cb.style.cssText = "accent-color:var(--vw-accent);";
      cb.addEventListener("change", function() {
        if (!colFilters[colIndex]) {
          colFilters[colIndex] = new Set(entries.map(function(e) { return e[0]; }));
        }
        if (cb.checked) colFilters[colIndex].add(val);
        else colFilters[colIndex].delete(val);
        // If all are checked, remove filter
        if (colFilters[colIndex].size >= entries.length) delete colFilters[colIndex];
        renderView();
        searchInput.focus(); // don't steal focus
      });
      label.appendChild(cb);
      var text = document.createElement("span");
      text.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      text.textContent = val.length > 25 ? val.substring(0, 24) + "\u2026" : val;
      text.title = val;
      label.appendChild(text);
      var cnt = document.createElement("span");
      cnt.style.cssText = "color:var(--vw-text-muted);font-size:12px;font-family:var(--vw-mono);";
      cnt.textContent = count.toLocaleString();
      label.appendChild(cnt);
      list.appendChild(label);
    });
    drop.appendChild(list);

    // Position relative to header cell
    var rect = anchorEl.getBoundingClientRect();
    document.body.appendChild(drop);
    placePopup(drop, rect, { maxWidth: 340 });

    // Close on click outside
    function closeFilter(e) {
      if (!drop.contains(e.target)) {
        drop.remove();
        document.removeEventListener("mousedown", closeFilter);
      }
    }
    setTimeout(function() { document.addEventListener("mousedown", closeFilter); }, 0);
  }

  function renderTableView(f) {
    // Auto-compute heatmap for all columns with numeric values
    if (heatmapGlobal && Object.keys(heatmapCols).length === 0 && f.parsed.rows.length > 0) {
      var sampleCount = Math.min(f.parsed.rows.length, 5000);
      for (var hci = 0; hci < f.parsed.columns.length; hci++) {
        // Skip sequence/quality columns
        var ct = f.parsed.colTypes[hci];
        if (ct === "seq" || ct === "pseq" || ct === "qual") continue;
        // Nor SAM's FLAG, a set of yes/no answers, or CIGAR, which only begins with a number
        if (f.parsed.format === "sam" && (f.parsed.columns[hci] === "FLAG" || f.parsed.columns[hci] === "CIGAR")) continue;
        var hvals = [];
        for (var hri = 0; hri < sampleCount; hri++) {
          var hrow = f.parsed.rows[hri];
          if (!hrow) continue;
          var hv = hrow[hci];
          if (typeof hv === "number" && !isNaN(hv)) { hvals.push(hv); continue; }
          if (hv != null && hv !== "") {
            var hn = parseFloat(hv);
            if (!isNaN(hn)) hvals.push(hn);
          }
        }
        // Enable if >30% of sampled values are numeric and min != max
        if (hvals.length > sampleCount * 0.3 && hvals.length > 1) {
          var hmin = safeMin(hvals), hmax = safeMax(hvals);
          if (hmin !== hmax) heatmapCols[hci] = { min: hmin, max: hmax, enabled: true };
        }
      }
    }

    var wrap = document.createElement("div");
    wrap.className = "vw-table-wrap";

    var table = document.createElement("table");
    table.className = "vw-table";

    // Header
    var thead = document.createElement("thead");
    var tr = document.createElement("tr");
    // Bookmark column (if enabled)
    if (bookmarkMode) {
      var bmTh = document.createElement("th");
      bmTh.textContent = "★";
      bmTh.style.width = "30px";
      bmTh.style.textAlign = "center";
      bmTh.style.cursor = "pointer";
      bmTh.title = "Click to export bookmarked rows";
      bmTh.addEventListener("click", function() { exportBookmarked(f); });
      tr.appendChild(bmTh);
    }

    // Row number column (Feature 6: toggleable)
    var rowTh = document.createElement("th");
    rowTh.textContent = "#";
    rowTh.style.width = "50px";
    rowTh.style.textAlign = "right";
    if (!showRowNumbers) rowTh.style.display = "none";
    tr.appendChild(rowTh);

    // Pre-compute column hints (cached per file)
    if (!f.parsed._colHints) {
      f.parsed._colHints = f.parsed.columns.map(function(col, ci) {
        var type = f.parsed.colTypes[ci];
        if (type === "num") {
          var vals = [];
          var count = Math.min(f.parsed.rows.length, 10000);
          for (var ri = 0; ri < count; ri++) {
            var v = f.parsed.rows[ri][ci];
            if (typeof v === "number" && !isNaN(v)) vals.push(v);
          }
          if (!vals.length) return col + " (numeric)";
          vals.sort(function(a, b) { return a - b; });
          var sum = vals.reduce(function(a, b) { return a + b; }, 0);
          var mean = sum / vals.length;
          var med = vals.length % 2 === 0
            ? (vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2
            : vals[Math.floor(vals.length / 2)];
          return col + " (numeric)\nMin: " + vals[0].toLocaleString() +
            "  Max: " + vals[vals.length - 1].toLocaleString() +
            "\nMean: " + mean.toLocaleString(undefined, {maximumFractionDigits: 2}) +
            "  Median: " + med.toLocaleString(undefined, {maximumFractionDigits: 2}) +
            "\n" + vals.length.toLocaleString() + " values";
        } else if (type === "seq") {
          return col + " (sequence)\nClick to sort";
        } else if (type === "qual") {
          return col + " (quality scores)\nClick to sort";
        } else {
          var uniq = new Set();
          var count = Math.min(f.parsed.rows.length, 5000);
          for (var ri = 0; ri < count; ri++) {
            uniq.add(f.parsed.rows[ri][ci]);
            if (uniq.size > 100) break;
          }
          return col + " (text)\n" + (uniq.size > 100 ? "100+" : uniq.size) + " unique values\nClick to sort";
        }
      });
    }

    f.parsed.columns.forEach(function(col, ci) {
      var th = document.createElement("th");
      // Feature 3 & 7: Sort indicator with multi-sort priority
      var arrow = " \u21C5"; // ⇅ default unsorted indicator
      var isSorted = false;
      if (sortCols.length > 1) {
        for (var si = 0; si < sortCols.length; si++) {
          if (sortCols[si].col === ci) {
            var circled = ["\u2460","\u2461","\u2462","\u2463","\u2464","\u2465","\u2466","\u2467","\u2468"];
            arrow = " " + (circled[si] || (si + 1)) + (sortCols[si].asc ? "\u25B2" : "\u25BC");
            isSorted = true;
            break;
          }
        }
      } else if (sortCol === ci) {
        arrow = sortAsc ? " \u25B2" : " \u25BC";
        isSorted = true;
      }
      // Feature 5: Inline filter icon
      var hasFilter = !!colFilters[ci];
      var fColor = hasFilter ? 'var(--vw-green)' : 'currentColor';
      var fOpacity = hasFilter ? '1' : '0.4';
      var filterIcon = '<span class="col-filter-icon" style="margin-left:6px;cursor:pointer;opacity:' + fOpacity + ';vertical-align:middle;display:inline-block;width:10px;height:10px" title="Filter this column"><svg viewBox="0 0 10 10" width="10" height="10"><polygon points="0,0 10,0 6,5 6,10 4,10 4,5" fill="' + fColor + '"/></svg></span>';
      th.innerHTML = escapeHtml(col) + '<span class="sort-arrow">' + arrow + '</span>' + filterIcon;
      if (isSorted) th.classList.add("sorted");
      if (hasFilter) th.style.borderBottom = "2px solid var(--vw-green)";
      if (f.parsed.colTypes[ci] === "num") th.classList.add("num-col");
      var meaning = columnMeaning(f, col);
      th.title = (meaning ? meaning + "\n\n" : "") + "Click: sort | \u25bc icon: filter";
      // A VCF's site fields end at INFO; FORMAT and the samples are per sample.
      if (vcfSampleStart(f) === ci) th.classList.add("vw-sample-start");
      if (f.parsed.format === "vcf" && ci >= 8 && ci < (f.parsed.vcfColumns || 8)) {
        th.classList.add("vw-sample-col");
        th.title = (ci === 8 ? "Sample-level keys (FORMAT)" : "Sample " + col + ": its values for the FORMAT keys") + "\n" + th.title;
      }
      th.addEventListener("click", function(e) {
        if (e.target.classList.contains("col-resizer")) return;
        if (e.target.closest && e.target.closest(".col-filter-icon")) return;
        if (e.target.classList && e.target.classList.contains("col-filter-icon")) return;
        pushUndo();
        if (e.shiftKey) {
          // Feature 7: Multi-column sort — Shift+click adds secondary sort
          var existing = -1;
          for (var si = 0; si < sortCols.length; si++) {
            if (sortCols[si].col === ci) { existing = si; break; }
          }
          if (existing >= 0) {
            if (sortCols[existing].asc) sortCols[existing].asc = false;
            else sortCols.splice(existing, 1);
          } else {
            sortCols.push({ col: ci, asc: true });
          }
          // Keep legacy sortCol in sync with first entry
          if (sortCols.length > 0) { sortCol = sortCols[0].col; sortAsc = sortCols[0].asc; }
          else { sortCol = -1; sortAsc = true; }
        } else {
          // Regular click: single-column sort
          if (sortCol === ci) {
            if (sortAsc) { sortAsc = false; }
            else { sortCol = -1; sortAsc = true; }
          } else {
            sortCol = ci; sortAsc = true;
          }
          sortCols = sortCol >= 0 ? [{ col: sortCol, asc: sortAsc }] : [];
        }
        currentPage = 0;
        if (sortCol >= 0) tabSortState[activeTab] = { col: sortCol, asc: sortAsc, sortCols: sortCols.slice() };
        else delete tabSortState[activeTab];
        renderView();
      });
      // Feature 5: Inline filter icon click handler
      (function(colIndex, colName, thEl) {
        var filterBtn = thEl.querySelector(".col-filter-icon");
        if (filterBtn) {
          filterBtn.addEventListener("click", function(e) {
            e.stopPropagation();
            showColumnFilter(f, colIndex, colName, thEl);
          });
        }
      })(ci, col, th);
      // Column resizer handle
      var resizer = document.createElement("div");
      resizer.className = "col-resizer";
      resizer.addEventListener("mousedown", function(e) {
        e.preventDefault(); e.stopPropagation();
        resizer.classList.add("resizing");
        var startX = e.clientX;
        var startW = th.offsetWidth;
        var newW = 0, asked = false;
        function onMove(ev) {
          newW = Math.round(Math.max(40, startW + ev.clientX - startX));
          if (asked) return;
          asked = true;
          requestAnimationFrame(function() { asked = false; setColumnWidth(table, ci, newW); });
        }
        function onUp() {
          if (newW) {
            f.colWidths = f.colWidths || {};
            f.colWidths[ci] = newW;
            var swallow = function(ev) { ev.stopPropagation(); };
            document.addEventListener("click", swallow, true);
            setTimeout(function() { document.removeEventListener("click", swallow, true); }, 0);
          }
          resizer.classList.remove("resizing");
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
        }
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
      th.appendChild(resizer);
      // Right-click for column filter dropdown
      (function(colIndex, colName) {
        th.addEventListener("contextmenu", function(e) {
          e.preventDefault();
          showColumnFilter(f, colIndex, colName, th);
        });
      })(ci, col);
      // Column drag reorder (Feature 10)
      setupColumnDrag(th, ci, f);
      // Feature 4: Pin columns — custom pinned set or legacy toggle
      if (pinnedCols.has(ci) || (pinColumnsMode && ci < 2 && f.parsed.columns.length > 6)) {
        th.classList.add("pinned");
        // Calculate cumulative left offset for multiple pinned columns
        var leftPx = 0;
        if (ci > 0) {
          var preceding = document.querySelectorAll(".vw-table thead tr:first-child th.pinned");
          preceding.forEach(function(pth) { leftPx += pth.offsetWidth || 80; });
        }
        th.style.left = leftPx + "px";
      }
      // Hidden columns
      if (hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)) th.style.display = "none";
      tr.appendChild(th);
    });
    thead.appendChild(tr);

    // Frozen summary row — cached per file, computed over ALL rows for accurate stats
    // Whatever cleared the summary (an edited cell, a moved column) makes
    // the one over the rows shown stale too
    if (!f.parsed._summaryCache) { f.parsed._summaryCache = summaryOver(f, f.parsed.rows, 0); f.parsed._summaryShown = null; }
    // With a filter or search, the summary covers the rows shown, as a reader
    // takes it ("39 uniq" above 32 rows read as a mistake); without one, the
    // cached figures for every row (or the whole file, after Full-File Stats).
    var summaryCells = f.parsed._summaryCache, shownForSummary = getFilteredRows(f);
    var summaryOfShown = shownForSummary.length !== f.parsed.rows.length;
    if (summaryOfShown) {
      if (!f.parsed._summaryShown || f.parsed._summaryShown.key !== _filterKey || f.parsed._summaryShown.rows !== shownForSummary) {
        f.parsed._summaryShown = { key: _filterKey, rows: shownForSummary, cells: summaryOver(f, shownForSummary.map(function(it) { return it.row; }), f.parsed.rows.length) };
      }
      summaryCells = f.parsed._summaryShown.cells;
    }
    var summaryTr = document.createElement("tr");
    summaryTr.className = "vw-summary-row";
    summaryTr.style.cssText = "background:var(--vw-tab-bg);font-size:12px;color:var(--vw-text-dim);border-bottom:2px solid var(--vw-border);position:sticky;top:30px;z-index:3;";
    if (bookmarkMode) {
      var sTd = document.createElement("td");
      sTd.style.width = "30px";
      summaryTr.appendChild(sTd);
    }
    var sNumTd = document.createElement("td");
    var ff = files[activeTab];
    if (ff && ff.truncated) {
      sNumTd.textContent = "\u03a3~";
      sNumTd.style.cssText = "text-align:right;width:50px;font-weight:600;color:var(--vw-amber);";
      var approxBytes = loadedBytesOf(ff);
      sNumTd.title = approxBytes < ff.size ? "Stats are approximate — showing first " + formatBytes(approxBytes) + " of " + formatBytes(ff.size) : "Stats for loaded records";
    } else {
      sNumTd.textContent = "\u03a3";
      sNumTd.style.cssText = "text-align:right;width:50px;font-weight:600;color:var(--vw-accent);";
    }
    if (summaryOfShown) sNumTd.title = "Figures for the " + shownForSummary.length.toLocaleString() + " rows shown, of " + f.parsed.rows.length.toLocaleString() + (sNumTd.title ? ". " + sNumTd.title : "");
    if (!showRowNumbers) sNumTd.style.display = "none";
    summaryTr.appendChild(sNumTd);
    summaryCells.forEach(function(sc, ci) {
      var td = document.createElement("td");
      td.style.cssText = "font-family:var(--vw-mono);padding:2px 6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:150px;";
      td.textContent = sc.text;
      if (sc.title) td.title = sc.title;
      if (isSeqType(sc.type)) td.style.color = sc.type === "pseq" ? "var(--vw-cyan, #22d3ee)" : "var(--vw-green)";
      if (hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)) td.style.display = "none";
      summaryTr.appendChild(td);
    });
    thead.appendChild(summaryTr);
    table.appendChild(thead);

    // Body
    var tbody = document.createElement("tbody");
    var rows = getFilteredRows(f);

    // Pre-compute anomaly set for row highlighting
    var anomalySet = {};
    if (!f.parsed._anomalyCache) f.parsed._anomalyCache = detectAnomalies(f);
    f.parsed._anomalyCache.forEach(function(a) { anomalySet[a.row] = a; });

    // Sorted as the view says: grouping first, then the sort columns.
    rows = core.sortView(describeView(f), rows);

    // Column name lookup for format-specific coloring
    var colIdx = {};
    f.parsed.columns.forEach(function(c, i) { colIdx[c] = i; });
    var isSam = f.parsed.format === "sam";
    var isVcf = f.parsed.format === "vcf";
    var isFasta = f.parsed.format === "fasta";

    // Pagination: slice rows by current page
    var totalFiltered = rows.length;
    var totalPages = Math.ceil(totalFiltered / pageSize) || 1;
    if (currentPage >= totalPages) currentPage = totalPages - 1;
    if (currentPage < 0) currentPage = 0;
    var pageStart = currentPage * pageSize;
    var pageEnd = Math.min(pageStart + pageSize, totalFiltered);
    var pageRows = rows.slice(pageStart, pageEnd);

    // Group-by tracking — pre-compute counts in O(n) once
    var lastGroupVal = null;
    var visibleColCount = f.parsed.columns.length + 1 + (bookmarkMode ? 1 : 0);
    var grpCounts = null;
    if (groupByCol >= 0 && groupByCol < f.parsed.columns.length) {
      grpCounts = {};
      for (var gi = 0; gi < rows.length; gi++) {
        var gk = String(rows[gi].row[groupByCol]);
        grpCounts[gk] = (grpCounts[gk] || 0) + 1;
      }
    }

    for (var i = 0; i < pageRows.length; i++) {
      var item = pageRows[i];

      // Group separator row
      if (grpCounts) {
        var grpVal = String(item.row[groupByCol]);
        if (grpVal !== lastGroupVal) {
          lastGroupVal = grpVal;
          var grpRow = document.createElement("tr");
          grpRow.className = "vw-group-row";
          grpRow.style.cssText = "background:var(--vw-tab-bg);border-top:2px solid var(--vw-accent);";
          var grpTd = document.createElement("td");
          grpTd.colSpan = visibleColCount;
          grpTd.style.cssText = "padding:4px 12px;font-family:var(--vw-sans);font-size:12px;font-weight:600;color:var(--vw-accent);";
          grpTd.textContent = f.parsed.columns[groupByCol] + ": " + grpVal + " (" + (grpCounts[grpVal] || 0) + " rows)";
          grpRow.appendChild(grpTd);
          tbody.appendChild(grpRow);
        }
      }

      var row = document.createElement("tr");
      row.dataset.recordIdx = item.idx;

      // Row anomaly highlighting
      if (isSam) {
        var samFlag = item.row[colIdx["FLAG"]];
        if (samFlag & 4) row.className = "row-unmapped";
        else if (item.row[colIdx["MAPQ"]] < 10) row.className = "row-lowmapq";
      }
      if (isVcf && colIdx["FILTER"] !== undefined) {
        var filt = String(item.row[colIdx["FILTER"]]);
        if (filt !== "PASS" && filt !== ".") row.className = "row-fail-filter";
      }

      // Anomaly highlighting
      if (anomalySet[item.idx]) {
        row.classList.add("row-anomaly");
        row.title = anomalySet[item.idx].msg;
      }

      // Conditional highlighting
      if (highlightRule && matchesHighlightRule(item.row)) {
        row.style.borderLeft = "3px solid #f59e0b";
        row.style.background = "rgba(245,158,11,0.08)";
      }

      // Bookmark styling
      var bms = bookmarkedRows[activeTab] || new Set();
      if (bms.has(item.idx)) row.classList.add("bookmarked");

      // Click row for detail (if enabled)
      if (rowDetailEnabled) row.style.cursor = "pointer";
      (function(idx) {
        row.addEventListener("click", function(e) {
          if (e.target.classList.contains("bookmark-star")) return;
          if (rowDetailEnabled) showDetailPanel(f, idx);
        });
      })(item.idx);

      // Bookmark star column
      if (bookmarkMode) {
        var bmTd = document.createElement("td");
        bmTd.style.textAlign = "center";
        bmTd.style.width = "30px";
        var star = document.createElement("span");
        star.className = "bookmark-star" + (bms.has(item.idx) ? " active" : "");
        star.textContent = bms.has(item.idx) ? "★" : "☆";
        (function(idx, starEl) {
          starEl.addEventListener("click", function(e) {
            e.stopPropagation();
            if (!bookmarkedRows[activeTab]) bookmarkedRows[activeTab] = new Set();
            if (bookmarkedRows[activeTab].has(idx)) {
              bookmarkedRows[activeTab].delete(idx);
              starEl.textContent = "☆";
              starEl.classList.remove("active");
              starEl.closest("tr").classList.remove("bookmarked");
            } else {
              bookmarkedRows[activeTab].add(idx);
              starEl.textContent = "★";
              starEl.classList.add("active");
              starEl.closest("tr").classList.add("bookmarked");
            }
          });
        })(item.idx, star);
        bmTd.appendChild(star);
        row.appendChild(bmTd);
      }

      // Row number (Feature 6: toggleable)
      var numTd = document.createElement("td");
      numTd.textContent = (f._paged ? f._paged.start : 0) + item.idx + 1;
      numTd.className = "num-cell";
      numTd.style.width = "50px";
      if (!showRowNumbers) numTd.style.display = "none";
      row.appendChild(numTd);

      var sampleStart = vcfSampleStart(f);
      for (var ci = 0; ci < f.parsed.columns.length; ci++) {
        var td = document.createElement("td");
        if (ci === sampleStart) td.classList.add("vw-sample-start");
        var val = item.row[ci];
        var colType = f.parsed.colTypes[ci];
        var colName = f.parsed.columns[ci];

        // Format-specific coloring for SAM/VCF columns
        if (colName === "FLAG" && isSam) {
          td.innerHTML = colorFlag(val);
        } else if (colName === "CIGAR" && isSam) {
          td.innerHTML = colorCigar(String(val));
        } else if (colName === "FILTER" && isVcf) {
          td.innerHTML = colorFilter(val);
        } else if (isSeqType(colType)) {
          td.className = "seq-cell";
          var seqStr = String(val).substring(0, 120);
          if (colType === "pseq") {
            td.innerHTML = colorProtein(seqStr);
          } else if (motifTerm && motifTerm.length > 0) {
            td.innerHTML = colorSequenceWithMotif(seqStr, motifTerm);
          } else if (isFasta && seqStr.length > 6) {
            td.innerHTML = colorSequenceWithCodons(seqStr);
          } else {
            td.innerHTML = colorSequence(seqStr);
          }
          var unitLabel = colType === "pseq" ? " aa" : " bp";
          if (String(val).length > 120) {
            var lenSpan = document.createElement("span");
            lenSpan.style.color = "var(--vw-text-muted)";
            lenSpan.textContent = "... (" + String(val).length + unitLabel + ")";
            td.appendChild(lenSpan);
          }
        } else if (colType === "qual") {
          td.className = "qual-cell";
          var qstr = String(val);
          // FASTQ quality heatmap bar
          if (f.parsed.format === "fastq" && (colName === "quality" || colName === "Quality")) {
            var qualBar = "";
            for (var qi = 0; qi < Math.min(qstr.length, 50); qi++) {
              var q = qstr.charCodeAt(qi) - 33;
              var color = q >= 30 ? "#4ade80" : q >= 20 ? "#fbbf24" : "#f87171";
              qualBar += '<span style="display:inline-block;width:3px;height:12px;background:' + color + ';margin:0 0.5px;border-radius:1px" title="Q' + q + '"></span>';
            }
            td.innerHTML = '<div style="display:flex;align-items:center;gap:4px"><span style="font-size:12px;color:var(--vw-text-muted)">' + qstr.length + 'bp</span><span>' + qualBar + '</span></div>';
          } else {
            td.innerHTML = colorQuality(qstr.substring(0, 80)) + (qstr.length > 80 ? '<span style="color:var(--vw-text-muted)">...</span>' : '');
          }
        } else if (colType === "num") {
          td.className = "num-cell";
          // Numbers with separators (1,234), or as in the file with the
          // toggle off; every digit either way. The cell keeps the value
          // itself for rules that compare it.
          if (typeof val === "number") {
            td.textContent = formatNumbers ? val.toLocaleString(undefined, { maximumFractionDigits: 20 }) : String(val);
            td.dataset.value = String(val);
          } else {
            td.textContent = val;
          }
        } else if (colName === "strand" || colName === "Strand") {
          // Strand direction indicator for BED/GFF
          var cellVal = String(val);
          if (cellVal === "+") {
            td.innerHTML = '<span style="color:var(--vw-green)" title="Forward strand">&#8594; +</span>';
          } else if (cellVal === "-") {
            td.innerHTML = '<span style="color:var(--vw-red)" title="Reverse strand">&#8592; -</span>';
          } else {
            td.textContent = cellVal;
          }
        } else {
          td.textContent = String(val).substring(0, 200);
          if (String(val).length > 200) td.title = String(val);
        }
        // Feature 10: Text wrap toggle
        if (textWrap) {
          td.style.whiteSpace = "normal";
          td.style.wordBreak = "break-all";
        }
        // Feature 4: Pin columns
        if (pinnedCols.has(ci) || (pinColumnsMode && ci < 2 && f.parsed.columns.length > 6)) {
          td.classList.add("pinned");
        }
        // Hidden columns
        if (hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)) td.style.display = "none";
        // Heatmap coloring
        var numVal = typeof val === "number" ? val : parseFloat(val);
        if (heatmapGlobal && heatmapCols[ci] && heatmapCols[ci].enabled && !isNaN(numVal)) {
          var hm = heatmapCols[ci];
          var range = hm.max - hm.min || 1;
          var ratio = Math.max(0, Math.min(1, (numVal - hm.min) / range));
          // Blue (cold) → Yellow (mid) → Red (hot)
          var r = Math.round(ratio < 0.5 ? ratio * 2 * 255 : 255);
          var g = Math.round(ratio < 0.5 ? ratio * 2 * 200 : (1 - ratio) * 2 * 200);
          var b = Math.round(ratio < 0.5 ? (1 - ratio * 2) * 255 : 0);
          td.classList.add("heat-cell");
          td.style.background = "rgba(" + r + "," + g + "," + b + ",0.25)";
          td.style.color = "var(--vw-text)"; // coloured text is unreadable on the heat colour
        }
        // Right-click context menu for copy (Feature 4)
        (function(rowData, colIndex) {
          td.addEventListener("contextmenu", function(e) {
            showContextMenu(e, f, rowData, colIndex);
          });
        })(item.row, ci);
        row.appendChild(td);
      }
      // Multi-select for selection summary (Feature 11) — Ctrl+click
      (function(idx) {
        row.addEventListener("click", function(e) {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            if (selectedRows.has(idx)) { selectedRows.delete(idx); row.style.outline = ""; }
            else { selectedRows.add(idx); row.style.outline = "1px solid var(--vw-cyan)"; }
            updateSelectionSummary(f);
          }
        });
      })(item.idx);
      tbody.appendChild(row);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);

    // Pagination controls
    if (totalPages > 1) {
      var pagBar = document.createElement("div");
      pagBar.className = "vw-pagination";
      pagBar.style.cssText = "display:flex;align-items:center;justify-content:center;gap:8px;padding:8px 12px;font-family:var(--vw-sans);font-size:12px;color:var(--vw-text-dim);border-top:1px solid var(--vw-border);";

      var btnStyle = "background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:4px;padding:3px 10px;color:var(--vw-text);cursor:pointer;font-size:12px;";

      var firstBtn = document.createElement("button");
      firstBtn.className = "vw-pg-wide";
      firstBtn.textContent = "⏮ First";
      firstBtn.disabled = currentPage === 0;
      firstBtn.style.cssText = btnStyle;
      if (firstBtn.disabled) firstBtn.style.opacity = "0.4";
      firstBtn.addEventListener("click", function() { currentPage = 0; renderView(); });
      pagBar.appendChild(firstBtn);

      var prevBtn = document.createElement("button");
      prevBtn.textContent = "◀ Prev";
      prevBtn.disabled = currentPage === 0;
      prevBtn.style.cssText = btnStyle;
      if (prevBtn.disabled) prevBtn.style.opacity = "0.4";
      prevBtn.addEventListener("click", function() { currentPage--; renderView(); });
      pagBar.appendChild(prevBtn);

      var pageInfo = document.createElement("span");
      pageInfo.textContent = "Page " + (currentPage + 1) + " of " + totalPages;
      var pageRows = document.createElement("span");
      pageRows.className = "vw-pg-wide";
      pageRows.textContent = " (" + totalFiltered.toLocaleString() + " rows)";
      pageInfo.appendChild(pageRows);
      pagBar.appendChild(pageInfo);

      var nextBtn = document.createElement("button");
      nextBtn.textContent = "Next ▶";
      nextBtn.disabled = currentPage >= totalPages - 1;
      nextBtn.style.cssText = btnStyle;
      if (nextBtn.disabled) nextBtn.style.opacity = "0.4";
      nextBtn.addEventListener("click", function() { currentPage++; renderView(); });
      pagBar.appendChild(nextBtn);

      var lastBtn = document.createElement("button");
      lastBtn.className = "vw-pg-wide";
      lastBtn.textContent = "Last ⏭";
      lastBtn.disabled = currentPage >= totalPages - 1;
      lastBtn.style.cssText = btnStyle;
      if (lastBtn.disabled) lastBtn.style.opacity = "0.4";
      lastBtn.addEventListener("click", function() { currentPage = totalPages - 1; renderView(); });
      pagBar.appendChild(lastBtn);

      // Page size selector
      var sizeLabel = document.createElement("span");
      sizeLabel.className = "vw-pg-wide";
      sizeLabel.textContent = "Show:";
      sizeLabel.style.marginLeft = "12px";
      pagBar.appendChild(sizeLabel);
      var sizeSelect = document.createElement("select");
      sizeSelect.className = "vw-pg-wide";
      sizeSelect.style.cssText = "background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:4px;padding:2px 4px;color:var(--vw-text);font-size:12px;";
      [50, 100, 250, 500, 1000].forEach(function(n) {
        var opt = document.createElement("option");
        opt.value = n;
        opt.textContent = n;
        if (n === pageSize) opt.selected = true;
        sizeSelect.appendChild(opt);
      });
      sizeSelect.addEventListener("change", function() {
        pageSize = parseInt(this.value);
        currentPage = 0;
        renderView();
      });
      pagBar.appendChild(sizeSelect);

      // Minimap toggle (only show toggle when there are enough pages)
      if (totalPages >= 3 && totalFiltered >= 300) {
        var mmToggle = document.createElement("button");
        mmToggle.className = "vw-pg-wide";
        mmToggle.textContent = showMinimap ? "Hide Map" : "Map";
        mmToggle.title = "Toggle row density minimap";
        mmToggle.style.cssText = "background:" + (showMinimap ? "var(--vw-accent)" : "var(--vw-tab-bg)") + ";border:1px solid var(--vw-border);border-radius:4px;padding:3px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;margin-left:8px;";
        mmToggle.addEventListener("click", function() {
          showMinimap = !showMinimap;
          renderView();
        });
        pagBar.appendChild(mmToggle);
      }

      // Jump to page input
      if (totalPages > 10) {
        var jumpLabel = document.createElement("span");
        jumpLabel.className = "vw-pg-wide";
        jumpLabel.textContent = "Go:";
        jumpLabel.style.marginLeft = "8px";
        pagBar.appendChild(jumpLabel);
        var jumpInput = document.createElement("input");
        jumpInput.className = "vw-pg-wide";
        jumpInput.type = "number";
        jumpInput.min = 1;
        jumpInput.max = totalPages;
        jumpInput.value = currentPage + 1;
        jumpInput.style.cssText = "width:60px;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:4px;padding:2px 4px;color:var(--vw-text);font-size:12px;text-align:center;";
        jumpInput.addEventListener("keydown", function(e) {
          if (e.key === "Enter") {
            var pg = parseInt(this.value) - 1;
            if (pg >= 0 && pg < totalPages) { currentPage = pg; renderView(); }
          }
        });
        pagBar.appendChild(jumpInput);
      }

    }

    contentEl.appendChild(wrap);

    // Append pagination OUTSIDE the scroll container so it stays sticky at bottom
    if (totalPages > 1) {
      pagBar.style.cssText += "flex-shrink:0;background:var(--vw-panel);";
      contentEl.appendChild(pagBar);
    }

    // Mini-map: row density strip (toggled via toolbar, off by default)
    if (showMinimap && totalPages >= 3 && totalFiltered >= 300) {
      var minimap = document.createElement("canvas");
      minimap.className = "vw-minimap";
      minimap.width = 16;
      minimap.height = 200;
      minimap.style.cssText = "position:absolute;right:20px;top:0;width:14px;height:100%;cursor:pointer;opacity:0.5;border-radius:3px;border:1px solid var(--vw-border);";
      minimap.title = "Row density map — click to jump to page";
      var mmCtx = minimap.getContext("2d");
      // Draw density: color rows by first numeric column value
      var numCol = f.parsed.colTypes.findIndex(function(t) { return t === "num"; });
      var mmH = 200;
      var rowsPerPixel = Math.max(1, Math.ceil(totalFiltered / mmH));
      for (var py = 0; py < mmH; py++) {
        var rStart = py * rowsPerPixel;
        var rEnd = Math.min(rStart + rowsPerPixel, totalFiltered);
        if (numCol >= 0 && rEnd > rStart) {
          var avg = 0, cnt = 0;
          for (var ri = rStart; ri < rEnd; ri++) {
            var v = rows[ri] ? rows[ri].row[numCol] : 0;
            if (typeof v === "number" && !isNaN(v)) { avg += v; cnt++; }
          }
          avg = cnt ? avg / cnt : 0;
          var ratio = 0.5;
          if (heatmapCols[numCol]) {
            var hm = heatmapCols[numCol];
            ratio = Math.max(0, Math.min(1, (avg - hm.min) / ((hm.max - hm.min) || 1)));
          }
          var r = Math.round(ratio * 200 + 55);
          var g = Math.round((1 - ratio) * 150 + 55);
          mmCtx.fillStyle = "rgb(" + r + "," + g + ",180)";
        } else {
          mmCtx.fillStyle = "rgba(100,100,200,0.3)";
        }
        mmCtx.fillRect(0, py, 16, 1);
      }
      // Current page indicator
      var pageStartFrac = pageStart / totalFiltered;
      var pageEndFrac = pageEnd / totalFiltered;
      mmCtx.strokeStyle = "rgba(255,255,255,0.8)";
      mmCtx.lineWidth = 2;
      mmCtx.strokeRect(0, pageStartFrac * mmH, 16, Math.max(3, (pageEndFrac - pageStartFrac) * mmH));

      minimap.addEventListener("click", function(e) {
        var rect = minimap.getBoundingClientRect();
        var frac = (e.clientY - rect.top) / rect.height;
        currentPage = Math.floor(frac * totalPages);
        renderView();
      });
      wrap.style.position = "relative";
      wrap.appendChild(minimap);
    }

    // Keyboard navigation for table (cell-level with arrow keys)
    wrap.tabIndex = 0;
    wrap.style.outline = "none";
    var selectedRowIdx = -1;
    var selectedColIdx = -1;
    var prevCell = null;

    function highlightCell(ri, ci) {
      if (prevCell) { prevCell.style.outline = ""; prevCell.style.background = ""; }
      var trs = tbody.querySelectorAll("tr:not(.vw-group-row)");
      var maxR = trs.length - 1;
      var maxC = f.parsed.columns.length + (bookmarkMode ? 1 : 0); // +1 for row num, already included
      selectedRowIdx = Math.max(0, Math.min(ri, maxR));
      selectedColIdx = Math.max(0, Math.min(ci, maxC));
      if (trs[selectedRowIdx]) {
        var cells = trs[selectedRowIdx].querySelectorAll("td");
        if (cells[selectedColIdx]) {
          cells[selectedColIdx].style.outline = "2px solid var(--vw-accent)";
          cells[selectedColIdx].style.background = "rgba(139,92,246,0.1)";
          cells[selectedColIdx].scrollIntoView({ block: "nearest", inline: "nearest" });
          prevCell = cells[selectedColIdx];
        }
        trs[selectedRowIdx].scrollIntoView({ block: "nearest" });
        // With the detail panel open, it follows the keyboard.
        var rec = trs[selectedRowIdx].dataset.recordIdx;
        if (detailPanel && rec !== undefined) showDetailPanel(f, Number(rec));
      }
    }

    function selectRow(idx) {
      highlightCell(idx, Math.max(0, selectedColIdx));
    }

    wrap.addEventListener("keydown", function(e) {
      if (e.key === "ArrowDown" || e.key === "j") { e.preventDefault(); highlightCell(selectedRowIdx + 1, selectedColIdx); }
      else if (e.key === "ArrowUp" || e.key === "k") { e.preventDefault(); highlightCell(selectedRowIdx - 1, selectedColIdx); }
      else if (e.key === "ArrowRight" || e.key === "l") { e.preventDefault(); highlightCell(selectedRowIdx, selectedColIdx + 1); }
      else if (e.key === "ArrowLeft" || e.key === "h") { e.preventDefault(); highlightCell(selectedRowIdx, selectedColIdx - 1); }
      else if (e.key === "Enter") {
        e.preventDefault();
        // Copy cell value to clipboard
        if (prevCell) { navigator.clipboard.writeText(prevCell.textContent); showToast("Copied: " + prevCell.textContent.substring(0, 40)); }
      }
      else if (e.key === "Escape") { closeDetailPanel(); if (prevCell) { prevCell.style.outline = ""; prevCell.style.background = ""; prevCell = null; } }
      else if (e.key === "g" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); highlightCell(0, selectedColIdx); }
      else if (e.key === "G" && !e.ctrlKey && !e.metaKey) { e.preventDefault(); var trs = tbody.querySelectorAll("tr:not(.vw-group-row)"); highlightCell(trs.length - 1, selectedColIdx); }
      // Ctrl+G is the page's own (below), for every row, not only this page's
      else if (e.key === "/") { e.preventDefault(); searchInput.focus(); }
      // Ctrl+Z for undo
      else if (e.key === "z" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); popUndo(); }
    });
    wrap.focus();
  }

  // ── SVG Chart Primitives ──────────────────────────────────────
  var SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    if (attrs) Object.keys(attrs).forEach(function(k) { el.setAttribute(k, attrs[k]); });
    return el;
  }

  // Ramachandran plot: phi across, psi up, each from -180 to 180 degrees;
  // glycine and proline apart, as their regions differ. Click a point for
  // its residue's row.
  function svgRamachandran(points, info) {
    var w = Math.min(chartWidth(420), 420), pad = { top: 10, right: 12, bottom: 36, left: 44 }, side = w - pad.left - pad.right, h = side + pad.top + pad.bottom;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Ramachandran plot of " + points.length + " amino acids" });
    var X = function(phi) { return pad.left + (phi + 180) / 360 * side; }, Y = function(psi) { return pad.top + (180 - psi) / 360 * side; };
    svg.appendChild(svgEl("rect", { x: pad.left, y: pad.top, width: side, height: side, fill: "none", stroke: "var(--vw-border)" }));
    [-180, -90, 0, 90, 180].forEach(function(v) {
      if (v > -180 && v < 180) {
        svg.appendChild(svgEl("line", { x1: X(v), x2: X(v), y1: pad.top, y2: pad.top + side, stroke: "var(--vw-border)", "stroke-dasharray": v ? "2,3" : "" }));
        svg.appendChild(svgEl("line", { x1: pad.left, x2: pad.left + side, y1: Y(v), y2: Y(v), stroke: "var(--vw-border)", "stroke-dasharray": v ? "2,3" : "" }));
      }
      var tx = svgEl("text", { x: X(v), y: pad.top + side + 13, "text-anchor": "middle", "font-size": 9, style: "fill: var(--vw-text-dim)", "font-family": "var(--vw-mono)" });
      tx.textContent = v;
      svg.appendChild(tx);
      var ty = svgEl("text", { x: pad.left - 5, y: Y(v) + 3, "text-anchor": "end", "font-size": 9, style: "fill: var(--vw-text-dim)", "font-family": "var(--vw-mono)" });
      ty.textContent = v;
      svg.appendChild(ty);
    });
    var lx = svgEl("text", { x: pad.left + side / 2, y: h - 6, "text-anchor": "middle", "font-size": 11, style: "fill: var(--vw-text-dim)" });
    lx.textContent = "\u03c6 (degrees)";
    svg.appendChild(lx);
    var ly = svgEl("text", { x: 11, y: pad.top + side / 2, "text-anchor": "middle", "font-size": 11, style: "fill: var(--vw-text-dim)", transform: "rotate(-90 11 " + (pad.top + side / 2) + ")" });
    ly.textContent = "\u03c8 (degrees)";
    svg.appendChild(ly);
    var KIND = [["Other amino acids", "#0072b2"], ["Glycine", "#e69f00"], ["Proline", "#009e73"]];
    var big = points.length > 3000, r = big ? 1.3 : 2.2;
    points.forEach(function(p) {
      var res = info.residues[p.i], k = res.name === "GLY" ? 1 : res.name === "PRO" ? 2 : 0;
      var c = svgEl("circle", { cx: X(p.phi).toFixed(1), cy: Y(p.psi).toFixed(1), r: r, fill: KIND[k][1], "fill-opacity": big ? 0.6 : 0.85, "data-row": p.i, style: "cursor:pointer" });
      if (!big) c.innerHTML = "<title>" + escapeHtml(res.name + " " + res.num + (res.ins || "") + (res.chain ? " " + res.chain : "") + ": \u03c6 " + p.phi.toFixed(1) + ", \u03c8 " + p.psi.toFixed(1)) + "</title>";
      svg.appendChild(c);
    });
    // The key, at the top left of the plot
    KIND.forEach(function(kd, i) {
      svg.appendChild(svgEl("circle", { cx: pad.left + 10, cy: pad.top + 10 + i * 13, r: 3.5, fill: kd[1] }));
      var t = svgEl("text", { x: pad.left + 18, y: pad.top + 13 + i * 13, "font-size": 10, style: "fill: var(--vw-text)" });
      t.textContent = kd[0];
      svg.appendChild(t);
    });
    svg.addEventListener("click", function(e) { var row = e.target.getAttribute && e.target.getAttribute("data-row"); if (row !== null && row !== undefined && row !== "") openAtRow(activeTab, Number(row)); });
    return svg;
  }

  // Contact map: a dot where two residues' alpha carbons (C1' for
  // nucleotides) are within 8 Å; lines between chains. Drawn on a canvas,
  // a pixel per residue up to 600 of them, then a pixel per few.
  function svgContactMap(con, info) {
    var n = con.order.length, size = Math.min(n, 600), scale = size / n;
    var canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    var g = canvas.getContext("2d"), img = g.createImageData(size, size), d = img.data;
    var dot = function(a, b) { var x = Math.floor(a * scale), y = Math.floor(b * scale), k = 4 * (y * size + x); d[k] = 124; d[k + 1] = 58; d[k + 2] = 237; d[k + 3] = 255; };
    for (var i = 0; i < n; i++) dot(i, i);
    for (var p = 0; p < con.pairs.length; p += 2) { dot(con.pairs[p], con.pairs[p + 1]); dot(con.pairs[p + 1], con.pairs[p]); }
    g.putImageData(img, 0, 0);
    var w = Math.min(chartWidth(420), 420), pad = { top: 10, right: 12, bottom: 22, left: 30 }, side = w - pad.left - pad.right, h = side + pad.top + pad.bottom;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Contact map of " + n + " residues" });
    var im = svgEl("image", { x: pad.left, y: pad.top, width: side, height: side, href: canvas.toDataURL("image/png"), preserveAspectRatio: "none", style: "image-rendering: pixelated" });
    svg.appendChild(svgEl("rect", { x: pad.left, y: pad.top, width: side, height: side, fill: "none", stroke: "var(--vw-border)" }));
    svg.appendChild(im);
    // Chains: a line where one ends, and its name where there is room
    var starts = [];
    con.order.forEach(function(ri, k) { var c = info.residues[ri].chain; if (!starts.length || starts[starts.length - 1].c !== c) starts.push({ c: c, k: k }); });
    starts.forEach(function(s, j) {
      var y0 = pad.top + s.k / n * side, y1 = pad.top + (j + 1 < starts.length ? starts[j + 1].k : n) / n * side;
      if (j > 0) {
        svg.appendChild(svgEl("line", { x1: pad.left, x2: pad.left + side, y1: y0, y2: y0, stroke: "var(--vw-text-dim)", "stroke-width": 0.5 }));
        svg.appendChild(svgEl("line", { x1: pad.left - pad.top + y0, x2: pad.left - pad.top + y0, y1: pad.top, y2: pad.top + side, stroke: "var(--vw-text-dim)", "stroke-width": 0.5 }));
      }
      if (y1 - y0 >= 11) {
        var t = svgEl("text", { x: pad.left - 4, y: (y0 + y1) / 2 + 3, "text-anchor": "end", "font-size": 9, style: "fill: var(--vw-text-dim)", "font-family": "var(--vw-mono)" });
        t.textContent = s.c || "\u2013";
        svg.appendChild(t);
      }
    });
    var lab = svgEl("text", { x: pad.left + side / 2, y: h - 6, "text-anchor": "middle", "font-size": 11, style: "fill: var(--vw-text-dim)" });
    lab.textContent = n.toLocaleString() + " residues in file order" + (scale < 1 ? " (a pixel per " + (1 / scale).toFixed(1) + ")" : "");
    svg.appendChild(lab);
    return svg;
  }

  // ── Table charts: groups, correlation, clustered heatmap ──────────
  // The numbers come from src/tablecharts.js (checked against matplotlib,
  // SciPy, pandas and seaborn); these draw them.
  var GROUP_COLOURS = ["#0072b2", "#e69f00", "#009e73", "#cc79a7", "#56b4e9", "#d55e00", "#f0e442", "#999999"];
  // Blue to white to red, ColorBrewer's RdBu, for values around 0
  function diverging(t) {
    var stops = [[33, 102, 172], [103, 169, 207], [209, 229, 240], [247, 247, 247], [253, 219, 199], [239, 138, 98], [178, 24, 43]];
    return rampOf(stops, (Math.max(-1, Math.min(1, t)) + 1) / 2);
  }
  // viridis, for values from low to high
  function sequential(t) {
    return rampOf([[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]], Math.max(0, Math.min(1, t)));
  }
  function rampOf(stops, t) {
    var x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), u = x - i, a = stops[i], b = stops[i + 1];
    return [Math.round(a[0] + (b[0] - a[0]) * u), Math.round(a[1] + (b[1] - a[1]) * u), Math.round(a[2] + (b[2] - a[2]) * u)];
  }
  function rgbText(c) { return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"; }
  function svgText(svg, x, y, text, attrs) {
    var t = svgEl("text", Object.assign({ x: x, y: y, "font-size": 10, style: "fill: var(--vw-text-dim)" }, attrs || {}));
    t.textContent = text;
    svg.appendChild(t);
    return t;
  }
  function shortLabel(s, most) { s = String(s); return s.length > most ? s.slice(0, most - 1) + "\u2026" : s; }
  function fmtNum(v) {
    if (!isFinite(v)) return String(v);
    var a = Math.abs(v);
    return a !== 0 && (a >= 1e6 || a < 1e-3) ? v.toExponential(2) : Number(v.toPrecision(4)).toLocaleString("en-US", { maximumFractionDigits: 6 });
  }

  // Box and violin plots of one column of numbers by the groups of another
  function svgGroupPlot(groups, opts) {
    var w = chartWidth(Math.min(960, Math.max(420, 70 * groups.length + 90))), h = 300;
    var rot = groups.length > 8 || groups.some(function(g) { return g.name.length > 10; });
    var pad = { top: 14, right: 14, bottom: rot ? 86 : 44, left: 62 };
    h += pad.bottom - 44;
    var cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    var lo = Infinity, hi = -Infinity;
    groups.forEach(function(g) { lo = Math.min(lo, g.box.min); hi = Math.max(hi, g.box.max); });
    if (lo === hi) { lo -= 1; hi += 1; }
    var span = hi - lo; lo -= span * 0.04; hi += span * 0.04;
    var Y = function(v) { return pad.top + ch - (v - lo) / (hi - lo) * ch; };
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": (opts.violin ? "Violin" : "Box") + " plot of " + opts.value + " by " + opts.group });
    // Round ticks: steps of 1, 2 or 5 times a power of ten
    var raw = (hi - lo) / 5, pow = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 5, 10].map(function(m) { return m * pow; }).filter(function(s) { return s >= raw; })[0];
    for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) {
      var y = Y(v), tick = Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12));
      svg.appendChild(svgEl("line", { x1: pad.left, x2: w - pad.right, y1: y, y2: y, stroke: "var(--vw-border)", "stroke-dasharray": "2,3" }));
      svgText(svg, pad.left - 6, y + 3, fmtNum(tick), { "text-anchor": "end", "font-size": 9, "font-family": "var(--vw-mono)" });
    }
    var ly = pad.top + ch / 2;
    svgText(svg, 13, ly, shortLabel(opts.value, 40), { "text-anchor": "middle", "font-size": 11, transform: "rotate(-90 13 " + ly + ")" });
    var slot = cw / groups.length, half = Math.min(40, slot * 0.4);
    groups.forEach(function(g, i) {
      var cx = pad.left + slot * (i + 0.5), colour = GROUP_COLOURS[i % GROUP_COLOURS.length], b = g.box;
      var mark = svgEl("g", { "data-label": g.name });
      mark.innerHTML = "<title>" + escapeHtml(g.name) + ": " + b.n + "</title>";
      // the hit area: the whole slot
      mark.appendChild(svgEl("rect", { x: cx - slot / 2, y: pad.top, width: slot, height: ch, fill: "transparent" }));
      if (opts.violin && g.violin) {
        var dmax = 0, vi = g.violin;
        for (var k = 0; k < vi.density.length; k++) dmax = Math.max(dmax, vi.density[k]);
        var right = [], left = [];
        for (var p = 0; p < vi.at.length; p++) {
          var dx = dmax ? vi.density[p] / dmax * half : 0;
          right.push((cx + dx).toFixed(1) + "," + Y(vi.at[p]).toFixed(1));
          left.unshift((cx - dx).toFixed(1) + "," + Y(vi.at[p]).toFixed(1));
        }
        mark.appendChild(svgEl("path", { d: "M" + right.join("L") + "L" + left.join("L") + "Z", fill: colour, "fill-opacity": 0.35, stroke: colour, "stroke-width": 1 }));
      }
      var bw = opts.violin ? Math.min(8, half * 0.3) : half * 0.6;
      // whiskers, box, median
      mark.appendChild(svgEl("line", { x1: cx, x2: cx, y1: Y(b.whiskerLow), y2: Y(b.q1), stroke: "var(--vw-text-dim)" }));
      mark.appendChild(svgEl("line", { x1: cx, x2: cx, y1: Y(b.q3), y2: Y(b.whiskerHigh), stroke: "var(--vw-text-dim)" }));
      if (!opts.violin) {
        mark.appendChild(svgEl("line", { x1: cx - bw / 2, x2: cx + bw / 2, y1: Y(b.whiskerLow), y2: Y(b.whiskerLow), stroke: "var(--vw-text-dim)" }));
        mark.appendChild(svgEl("line", { x1: cx - bw / 2, x2: cx + bw / 2, y1: Y(b.whiskerHigh), y2: Y(b.whiskerHigh), stroke: "var(--vw-text-dim)" }));
      }
      mark.appendChild(svgEl("rect", { x: cx - bw, y: Y(b.q3), width: 2 * bw, height: Math.max(1, Y(b.q1) - Y(b.q3)), fill: opts.violin ? "var(--vw-text-dim)" : colour, "fill-opacity": opts.violin ? 0.9 : 0.55, stroke: opts.violin ? "none" : colour }));
      mark.appendChild(svgEl("line", { x1: cx - bw, x2: cx + bw, y1: Y(b.median), y2: Y(b.median), stroke: opts.violin ? "var(--vw-bg)" : "var(--vw-text)", "stroke-width": 2 }));
      // outliers: up to 300 per group
      if (!opts.violin) b.outliers.slice(0, 300).forEach(function(o) { mark.appendChild(svgEl("circle", { cx: cx, cy: Y(o).toFixed(1), r: 2, fill: "none", stroke: colour })); });
      svg.appendChild(mark);
      var label = shortLabel(g.name, 18) + (rot ? " (" + b.n + ")" : "");
      if (rot) svgText(svg, cx, pad.top + ch + 10, label, { "text-anchor": "end", transform: "rotate(-40 " + cx + " " + (pad.top + ch + 10) + ")", style: "fill: var(--vw-text)" });
      else {
        svgText(svg, cx, pad.top + ch + 14, label, { "text-anchor": "middle", style: "fill: var(--vw-text)" });
        svgText(svg, cx, pad.top + ch + 27, "n = " + b.n.toLocaleString(), { "text-anchor": "middle", "font-size": 9 });
      }
      mark.querySelector("title").textContent = g.name + ": " + b.n;
      var about = svgEl("desc");
      about.textContent = "median " + fmtNum(b.median) + ", quartiles " + fmtNum(b.q1) + " to " + fmtNum(b.q3) + ", whiskers " + fmtNum(b.whiskerLow) + " to " + fmtNum(b.whiskerHigh) + ", " + b.outliers.length + " beyond";
      mark.appendChild(about);
    });
    return svg;
  }

  // Correlation matrix: a square per pair of columns, blue for -1, red for 1
  function svgCorrelation(names, corr, method) {
    var m = names.length, labelW = Math.min(150, 8 + 6.2 * Math.max.apply(null, names.map(function(n) { return Math.min(22, String(n).length); })));
    var cell = Math.max(12, Math.min(44, Math.floor((chartWidth(640) - labelW - 70) / m)));
    var w = labelW + cell * m + 70, h = labelW + cell * m + 12;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": method + " correlation of " + m + " columns" });
    var x0 = labelW, y0 = labelW, dark = document.documentElement.classList.contains("dark");
    for (var i = 0; i < m; i++) {
      svgText(svg, x0 - 5, y0 + cell * i + cell / 2 + 3, shortLabel(names[i], 22), { "text-anchor": "end", style: "fill: var(--vw-text)" });
      var tx = x0 + cell * i + cell / 2 + 3;
      svgText(svg, tx, y0 - 5, shortLabel(names[i], 22), { "text-anchor": "start", transform: "rotate(-60 " + tx + " " + (y0 - 5) + ")", style: "fill: var(--vw-text)" });
      for (var j = 0; j < m; j++) {
        var r = corr.r[i][j], c = isNaN(r) ? null : diverging(r);
        var sq = svgEl("rect", { x: x0 + cell * j, y: y0 + cell * i, width: cell - 1, height: cell - 1, fill: c ? rgbText(c) : (dark ? "#333" : "#ddd") });
        sq.innerHTML = "<title>" + escapeHtml(names[i] + " and " + names[j] + ": " + (isNaN(r) ? "no value" : r.toFixed(3)) + " (" + corr.n[i][j].toLocaleString() + " rows)") + "</title>";
        svg.appendChild(sq);
        // The value on its square (its title says it to a screen reader)
        if (cell >= 28 && !isNaN(r)) {
          var light = c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114 > 150;
          svgText(svg, x0 + cell * j + cell / 2 - 0.5, y0 + cell * i + cell / 2 + 3, r.toFixed(2), { "text-anchor": "middle", "font-size": 9, "font-family": "var(--vw-mono)", style: "fill:" + (light ? "#111" : "#fff"), "pointer-events": "none", "aria-hidden": "true" });
        }
      }
    }
    // key
    var kx = x0 + cell * m + 22, kh = Math.min(160, cell * m);
    for (var s = 0; s < 40; s++) svg.appendChild(svgEl("rect", { x: kx, y: y0 + kh * s / 40, width: 10, height: kh / 40 + 0.5, fill: rgbText(diverging(1 - 2 * s / 39)) }));
    svgText(svg, kx + 14, y0 + 8, "1", { "font-family": "var(--vw-mono)" });
    svgText(svg, kx + 14, y0 + kh / 2 + 3, "0", { "font-family": "var(--vw-mono)" });
    svgText(svg, kx + 14, y0 + kh, "\u22121", { "font-family": "var(--vw-mono)" });
    return svg;
  }

  // Dendrogram of a linkage, its leaves at `pos(leaf position)`; `along`
  // "x": leaves across, branches up; "y": leaves down, branches left
  function drawDendrogram(svg, Z, n, order, along, x0, y0, length, depth) {
    if (!Z.length) return;
    var at = new Float64Array(2 * n - 1), height = new Float64Array(2 * n - 1), top = Z[Z.length - 1][2] || 1;
    order.forEach(function(leaf, k) { at[leaf] = (k + 0.5) * length / n; });
    var d = [];
    Z.forEach(function(z, i) {
      var c = n + i, a = z[0], b = z[1];
      at[c] = (at[a] + at[b]) / 2;
      height[c] = z[2];
      var ha = height[a] / top * depth, hb = height[b] / top * depth, hc = z[2] / top * depth;
      if (along === "x") d.push("M" + (x0 + at[a]).toFixed(1) + "," + (y0 + depth - ha).toFixed(1) + "V" + (y0 + depth - hc).toFixed(1) + "H" + (x0 + at[b]).toFixed(1) + "V" + (y0 + depth - hb).toFixed(1));
      else d.push("M" + (x0 + depth - ha).toFixed(1) + "," + (y0 + at[a]).toFixed(1) + "H" + (x0 + depth - hc).toFixed(1) + "V" + (y0 + at[b]).toFixed(1) + "H" + (x0 + depth - hb).toFixed(1));
    });
    svg.appendChild(svgEl("path", { d: d.join(""), fill: "none", stroke: "var(--vw-text-dim)", "stroke-width": n > 200 ? 0.5 : 0.8 }));
  }

  // Clustered heatmap: rows and columns in dendrogram order, values as
  // colour (z-scores blue to red; unscaled values in viridis)
  function svgClusteredHeatmap(hm, colNames, rowNames, opts) {
    var n = hm.values.length, m = colNames.length;
    var showRows = rowNames && n <= 80, labelW = showRows ? 110 : 0, colLab = 8 + 6 * Math.max.apply(null, colNames.map(function(c) { return Math.min(22, String(c).length); }));
    var dendW = 70, dendH = 50, keyW = 56;
    var w = chartWidth(900), cellW = Math.max(6, Math.min(40, Math.floor((w - dendW - labelW - keyW - 20) / m)));
    var gridW = cellW * m, gridH = Math.max(160, Math.min(440, n * (showRows ? 12 : 2)));
    w = dendW + gridW + labelW + keyW + 20;
    var h = dendH + gridH + colLab + 8;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Clustered heatmap of " + n + " rows and " + m + " columns" });
    var x0 = dendW + 4, y0 = dendH + 4;
    // colour range
    var lo = Infinity, hi = -Infinity;
    hm.values.forEach(function(r) { r.forEach(function(v) { if (v < lo) lo = v; if (v > hi) hi = v; }); });
    var scaled = opts.scale === "row" || opts.scale === "column", lim = scaled ? Math.min(3, Math.max(Math.abs(lo), Math.abs(hi))) || 1 : 0;
    var colourOf = scaled ? function(v) { return diverging(v / lim); } : function(v) { return sequential(hi > lo ? (v - lo) / (hi - lo) : 0.5); };
    // the cells, as a picture: a pixel per cell
    var canvas = document.createElement("canvas");
    canvas.width = m; canvas.height = n;
    var g = canvas.getContext("2d"), img = g.createImageData(m, n);
    hm.order.forEach(function(ri, y) {
      hm.colOrder.forEach(function(ci, x) {
        var c = colourOf(hm.values[ri][ci]), k = 4 * (y * m + x);
        img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
      });
    });
    g.putImageData(img, 0, 0);
    svg.appendChild(svgEl("image", { x: x0, y: y0, width: gridW, height: gridH, href: canvas.toDataURL("image/png"), preserveAspectRatio: "none", style: "image-rendering: pixelated" }));
    // a row per hit area, for a click that opens it
    var rowH = gridH / n;
    hm.order.forEach(function(ri, y) {
      var hit = svgEl("rect", { x: x0, y: (y0 + y * rowH).toFixed(2), width: gridW, height: Math.max(rowH, 0.5).toFixed(2), fill: "transparent", "data-row": hm.rows[ri], style: "cursor:pointer" });
      hit.innerHTML = "<title>" + escapeHtml((rowNames ? rowNames[ri] + ": " : "row " + (hm.rows[ri] + 1).toLocaleString() + ": ") + "click to open it in the table") + "</title>";
      svg.appendChild(hit);
      if (showRows) svgText(svg, x0 + gridW + 4, y0 + (y + 0.5) * rowH + 3, shortLabel(rowNames[ri], 18), { "font-size": 9, style: "fill: var(--vw-text)" });
    });
    drawDendrogram(svg, hm.rowZ, n, hm.order, "y", 0, y0, gridH, dendW);
    drawDendrogram(svg, hm.colZ, m, hm.colOrder, "x", x0, 0, gridW, dendH);
    hm.colOrder.forEach(function(ci, x) {
      var tx = x0 + (x + 0.5) * cellW + 3, ty = y0 + gridH + 6;
      svgText(svg, tx, ty, shortLabel(colNames[ci], 22), { "text-anchor": "end", transform: "rotate(-60 " + tx + " " + ty + ")", style: "fill: var(--vw-text)" });
    });
    // key
    var kx = x0 + gridW + labelW + 14, kh = Math.min(140, gridH);
    for (var s = 0; s < 40; s++) {
      var t = 1 - s / 39, c = scaled ? diverging(2 * t - 1) : sequential(t);
      svg.appendChild(svgEl("rect", { x: kx, y: y0 + kh * s / 40, width: 10, height: kh / 40 + 0.5, fill: rgbText(c) }));
    }
    svgText(svg, kx + 14, y0 + 8, scaled ? "+" + fmtNum(lim) : fmtNum(hi), { "font-family": "var(--vw-mono)", "font-size": 9 });
    svgText(svg, kx + 14, y0 + kh, scaled ? "\u2212" + fmtNum(lim) : fmtNum(lo), { "font-family": "var(--vw-mono)", "font-size": 9 });
    if (scaled) svgText(svg, kx - 2, y0 + kh + 14, "z-score", { "font-size": 9 });
    svg.addEventListener("click", function(e) { var row = e.target.getAttribute && e.target.getAttribute("data-row"); if (row) openAtRow(activeTab, Number(row)); });
    return svg;
  }

  // A chart card with its own controls: `draw(state)` gives the chart (or a
  // line of text), `title(state)` its heading
  function addChartWithControls(container, f, key, controls, title, draw, pickOf) {
    var state = f._tableCharts = f._tableCharts || {};
    var s = state[key] = state[key] || {};
    controls.forEach(function(c) { if (s[c.key] === undefined || !c.options.some(function(o) { return o[0] === s[c.key]; })) s[c.key] = c.options[0][0]; });
    var place = document.createElement("div");
    container.appendChild(place);
    var paint = function() {
      var holder = document.createElement("div");
      var chart = draw(s); // first: the title may tell what it found
      addChartCard(holder, title(s), chart, "full", pickOf ? pickOf(s) : null);
      var card = holder.firstChild;
      var bar = document.createElement("div");
      bar.className = "vw-recognised-controls vw-chart-controls";
      controls.forEach(function(c) {
        var l = document.createElement("label"), sel = document.createElement("select");
        l.textContent = c.label + " ";
        c.options.forEach(function(o) { var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; sel.appendChild(op); });
        sel.value = s[c.key];
        sel.addEventListener("change", function() {
          s[c.key] = sel.value;
          paint();
          var again = container.querySelector('[data-chart="' + key + '"] select[data-key="' + c.key + '"]');
          if (again) again.focus();
        });
        sel.setAttribute("data-key", c.key);
        l.appendChild(sel);
        bar.appendChild(l);
      });
      card.insertBefore(bar, card.children[1]);
      card.setAttribute("data-chart", key);
      container.replaceChild(card, place);
      place = card;
    };
    paint();
  }

  function addTableCharts(container, f, note) {
    if (!Tables) return;
    var rows = f.parsed.rows, columns = f.parsed.columns, types = f.parsed.colTypes;
    if (rows.length < 3) return;
    // Up to 200,000 rows, spread evenly over those loaded
    var step = Math.max(1, rows.length / 200000), use = [];
    for (var k = 0; k < rows.length; k += step) use.push(rows[Math.floor(k)]);
    var scope = (step > 1 ? " (200,000 rows sampled evenly" + (note ? "; " + note.replace(/^ \(|\)$/g, "") : "") + ")" : note) || "";
    var nums = [], groupsCols = [];
    columns.forEach(function(c, ci) {
      if (types[ci] === "num") {
        var seen = 0;
        for (var r = 0; r < use.length && seen < 3; r++) if (typeof use[r][ci] === "number" && isFinite(use[r][ci])) seen++;
        if (seen >= 3) nums.push(ci);
        return;
      }
      var distinct = new Map();
      for (var q = 0; q < use.length; q++) {
        var v = use[q][ci];
        if (v === "" || v === null || v === undefined) continue;
        distinct.set(String(v), (distinct.get(String(v)) || 0) + 1);
        if (distinct.size > 30) break;
      }
      if (distinct.size >= 2 && distinct.size <= 30 && distinct.size <= use.length / 2) groupsCols.push(ci);
    });
    // Box and violin plots by group
    if (nums.length && groupsCols.length) {
      addChartWithControls(container, f, "groups", [
        { key: "value", label: "Values", options: nums.map(function(ci) { return [String(ci), columns[ci]]; }) },
        { key: "group", label: "by", options: groupsCols.map(function(ci) { return [String(ci), columns[ci]]; }) },
        { key: "shape", label: "Show as", options: [["box", "Box plot"], ["violin", "Violin plot"]] }
      ], function(s) { return (s.shape === "violin" ? "Violin plot" : "Box plot") + " of " + columns[s.value] + " by " + columns[s.group] + scope; },
      function(s) {
        var vi = Number(s.value), gi = Number(s.group), by = new Map();
        use.forEach(function(r) {
          var g = r[gi], v = r[vi];
          if (g === "" || g === null || g === undefined || typeof v !== "number" || !isFinite(v)) return;
          g = String(g);
          if (!by.has(g)) by.set(g, []);
          by.get(g).push(v);
        });
        var groups = [];
        by.forEach(function(vals, name) { var b = Tables.boxStats(vals); groups.push({ name: name, box: b, violin: s.shape === "violin" ? Tables.violin(b.sorted, 64) : null }); });
        if (!groups.length) return document.createTextNode("(no rows with both a value and a group)");
        return svgGroupPlot(groups, { value: columns[vi], group: columns[gi], violin: s.shape === "violin" });
      }, function(s) { var gi = Number(s.group); return { label: function(r) { var g = r[gi]; return g === "" || g === null || g === undefined ? null : String(g); } }; });
    }
    if (nums.length < 2) return;
    var shown = nums.slice(0, 40);
    var colsOf = function() { return shown.map(function(ci) { return use.map(function(r) { var v = r[ci]; return typeof v === "number" ? v : NaN; }); }); };
    addChartWithControls(container, f, "corr", [{ key: "method", label: "Method", options: [["pearson", "Pearson"], ["spearman", "Spearman (ranks)"]] }],
      function(s) { return (s.method === "spearman" ? "Spearman" : "Pearson") + " correlation of " + shown.length + " numeric columns" + (nums.length > shown.length ? " (the first 40)" : "") + scope; },
      function(s) { return svgCorrelation(shown.map(function(ci) { return columns[ci]; }), Tables.correlation(colsOf(), s.method), s.method); });
    // Clustered heatmap: rows with a value in every column, the 1,000 most
    // variable when there are more
    var textCol = -1;
    for (var t = 0; t < columns.length; t++) if (types[t] !== "num") { textCol = t; break; }
    // First choices: counts or intensities (all 0 or more, some over 100)
    // are logged; six columns or more of one kind (medians within 10 times
    // of each other: samples) are scaled by row, other columns each alone
    var lowest = Infinity, highest = -Infinity, medians = shown.map(function(ci) {
      var v = [];
      use.forEach(function(r) { var x = r[ci]; if (typeof x === "number" && isFinite(x)) { v.push(x); if (x < lowest) lowest = x; if (x > highest) highest = x; } });
      v.sort(function(a, b) { return a - b; });
      return Math.abs(Tables.quantile(v, 0.5));
    });
    var counts = lowest >= 0 && highest > 100;
    var spread = Math.max.apply(null, medians) / Math.max(1e-12, Math.min.apply(null, medians.map(function(m) { return m || Infinity; })));
    var samples = shown.length >= 6 && spread <= 10;
    addChartWithControls(container, f, "heatmap", [
      { key: "log", label: "Values", options: counts ? [["log", "log2(x + 1)"], ["raw", "As they are"]] : [["raw", "As they are"], ["log", "log2(x + 1)"]] },
      { key: "scale", label: "Scale", options: samples ? [["row", "Each row (z-score)"], ["column", "Each column (z-score)"], ["none", "None"]] : [["column", "Each column (z-score)"], ["row", "Each row (z-score)"], ["none", "None"]] },
      { key: "method", label: "Linkage", options: [["complete", "Complete"], ["average", "Average"]] }
    ], function(s) {
      var hm = f._heatmapFor === JSON.stringify(s) ? f._heatmap : null;
      return "Clustered heatmap of " + shown.length + " columns" + (hm ? " and " + hm.values.length.toLocaleString() + " rows" + (hm.kept > hm.values.length ? ", the most variable of " + hm.kept.toLocaleString() : "") : "") + scope;
    }, function(s) {
      var keyNow = JSON.stringify(s);
      if (f._heatmapFor !== keyNow) {
        f._heatmap = Tables.heatmap(use, shown, { scale: s.scale, method: s.method, log: s.log === "log", most: 1000 });
        f._heatmapFor = keyNow;
      }
      var hm = f._heatmap;
      if (hm.values.length < 2) return document.createTextNode("(fewer than 2 rows have a value in every numeric column)");
      return svgClusteredHeatmap(hm, shown.map(function(ci) { return columns[ci]; }), textCol >= 0 ? hm.rows.map(function(ri) { return String(use[ri][textCol]); }) : null, { scale: s.scale });
    });
  }

  // Histogram: values → SVG bar chart
  function svgHistogram(values, opts) {
    opts = opts || {};
    var w = opts.width || chartWidth(460), h = opts.height || 160;
    var pad = { top: 16, right: 12, bottom: 32, left: 48 };
    var bins = opts.bins || 25;
    var barColor = opts.color || "#7c3aed";
    var label = opts.label || "";

    if (!values.length) return document.createTextNode("(no data)");
    values = values.filter(function(v) { return typeof v === "number" && !isNaN(v); });
    if (!values.length) return document.createTextNode("(no numeric data)");

    var min = safeMin(values), max = safeMax(values);
    // One value only: one bar, labelled with it
    var constant = min === max;
    if (constant) bins = 1;
    var binW = constant ? 1 : (max - min) / bins;
    var counts = new Array(bins).fill(0);
    values.forEach(function(v) { counts[constant ? 0 : Math.min(Math.floor((v - min) / binW), bins - 1)]++; });
    var maxC = safeMax(counts);
    // Enough decimals to tell one bin's edges from the next
    var whole = values.every(function(v) { return Math.floor(v) === v; });
    var decimals = constant ? (whole ? 0 : 2) : whole && binW >= 1 ? 0 : Math.min(6, Math.max(1, Math.ceil(-Math.log10(binW)) + 1));
    var edge = function(v) { return Number(v.toFixed(decimals)).toLocaleString("en-US", { maximumFractionDigits: decimals, minimumFractionDigits: whole ? 0 : Math.min(decimals, 1) }); };

    var cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h });
    // How a value finds its bar, for a click that shows a bar's records
    svg.setAttribute("data-hist", JSON.stringify({ min: min, max: max, binW: binW, bins: bins, constant: constant }));

    // Bars
    var bw = cw / bins;
    for (var i = 0; i < bins; i++) {
      var bh = maxC ? (counts[i] / maxC) * ch : 0;
      var bar = svgEl("rect", {
        x: pad.left + i * bw + 0.5, y: pad.top + ch - bh,
        width: Math.max(bw - 1, 1), height: bh,
        fill: barColor, rx: 1, "data-bin": i
      });
      // Bins hold [start, end); the last one holds its end too
      bar.innerHTML = "<title>" + (constant ? edge(min) : "[" + edge(min + i * binW) + ", " + edge(i === bins - 1 ? max : min + (i + 1) * binW) + (i === bins - 1 ? "]" : ")")) + ": " + counts[i] + "</title>";
      svg.appendChild(bar);
    }

    // Y-axis ticks: whole counts, each drawn at its own height. (Rounded
    // quarter steps once put "1" halfway to 2 and labelled two lines "2".)
    var steps = Math.max(1, Math.min(4, maxC));
    for (var t = 0; t <= steps; t++) {
      var yv = Math.round(maxC * t / steps);
      var yy = pad.top + ch - (maxC ? yv / maxC : 0) * ch;
      var tick = svgEl("text", { x: pad.left - 6, y: yy + 3, style: "fill: var(--vw-text-dim)", "font-size": 9, "text-anchor": "end", "font-family": "var(--vw-mono)" });
      tick.textContent = yv >= 10000 ? Math.round(yv / 1000) + "k" : yv >= 1000 ? (yv / 1000).toFixed(1) + "k" : yv;
      svg.appendChild(tick);
      if (t > 0) {
        svg.appendChild(svgEl("line", { x1: pad.left, x2: w - pad.right, y1: yy, y2: yy, stroke: "#1e293b", "stroke-dasharray": "2,3" }));
      }
    }

    // X-axis labels: the lowest value at the left edge, the middle of the
    // range in the middle and the highest at the right edge. Millions
    // shortened (123M).
    var axisNum = function(v) {
      var a = Math.abs(v);
      if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e8 ? 0 : 1) + "M";
      return edge(v);
    };
    var xMarks = constant ? [[0.5, min, "middle"]] : [[0, min, "start"], [0.5, min + (max - min) / 2, "middle"], [1, max, "end"]];
    xMarks.forEach(function(m) {
      var xl = svgEl("text", { x: pad.left + m[0] * cw, y: h - 6, style: "fill: var(--vw-text-dim)", "font-size": 9, "text-anchor": m[2], "font-family": "var(--vw-mono)" });
      xl.textContent = axisNum(m[1]);
      svg.appendChild(xl);
    });

    // Label
    if (label) {
      var lb = svgEl("text", { x: w / 2, y: h - 18, style: "fill: var(--vw-text-dim)", "font-size": 10, "text-anchor": "middle", "font-family": "var(--vw-sans)" });
      lb.textContent = label;
      svg.appendChild(lb);
    }

    // Axis lines
    svg.appendChild(svgEl("line", { x1: pad.left, x2: pad.left, y1: pad.top, y2: pad.top + ch, stroke: "#334155" }));
    svg.appendChild(svgEl("line", { x1: pad.left, x2: w - pad.right, y1: pad.top + ch, y2: pad.top + ch, stroke: "#334155" }));

    return svg;
  }

  // Bar chart: [{label, value, color?}] → SVG horizontal bar chart
  function svgBarChart(items, opts) {
    opts = opts || {};
    var w = opts.width || chartWidth(460), barH = 22, gap = 4;
    var maxV = safeMax(items.map(function(d) { return d.value; })) || 1;
    // Room on the right for the longest value, so the largest bar's number shows
    var valueChars = Math.max.apply(null, items.map(function(d) { return d.value.toLocaleString().length; }).concat([1]));
    var pad = { top: 8, right: 12 + valueChars * 6.5, bottom: 8, left: opts.labelWidth || 80 };
    var labelChars = Math.max(10, Math.floor((pad.left - 10) / 6.2));
    var h = pad.top + items.length * (barH + gap) + pad.bottom;
    var cw = w - pad.left - pad.right;

    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h });

    items.forEach(function(d, i) {
      var y = pad.top + i * (barH + gap);
      var bw = (d.value / maxV) * cw;
      var color = d.color || "#7c3aed";

      // Label
      var lbl = svgEl("text", { x: pad.left - 6, y: y + barH / 2 + 4, style: "fill: var(--vw-text-dim)", "font-size": 10, "text-anchor": "end", "font-family": "var(--vw-mono)" });
      lbl.textContent = d.label.length > labelChars ? d.label.substring(0, labelChars - 1) + "\u2026" : d.label;
      if (d.label.length > labelChars) lbl.innerHTML += "<title>" + escapeHtml(d.label) + "</title>";
      svg.appendChild(lbl);

      // Bar, with its full label and value on hover
      var rect = svgEl("rect", { x: pad.left, y: y, width: Math.max(bw, 2), height: barH, fill: color, rx: 3, opacity: 0.85 });
      rect.setAttribute("data-label", d.label);
      rect.innerHTML = "<title>" + escapeHtml(d.label) + ": " + d.value.toLocaleString("en-US") + "</title>";
      svg.appendChild(rect);

      // Value
      var vt = svgEl("text", { x: pad.left + bw + 6, y: y + barH / 2 + 4, style: "fill: var(--vw-text)", "font-size": 10, "font-family": "var(--vw-mono)" });
      vt.textContent = d.value.toLocaleString();
      svg.appendChild(vt);
    });

    return svg;
  }

  // Per-base quality heatmap (FASTQ): compute mean quality at each position
  function svgPerBaseQuality(rows, opts) {
    opts = opts || {};
    var w = opts.width || chartWidth(460), h = opts.height || 130;
    var pad = { top: 16, right: 12, bottom: 28, left: 40 };
    var maxPos = 0;
    // Every loaded read (the chart's title says which records those are)
    var sampleN = opts.totals ? 0 : rows.length;
    if (opts.totals) maxPos = opts.totals.sums.length;

    // Accumulate quality sums per position
    for (var ri = 0; ri < sampleN; ri++) {
      var q = String(rows[ri][4] || rows[ri][rows[ri].length - 1]); // quality column
      if (q.length > maxPos) maxPos = q.length;
    }
    if (maxPos === 0) return document.createTextNode("(no quality data)");

    var posCount = Math.min(maxPos, MAX_QUALITY_POSITIONS);
    var sums = new Float64Array(posCount);
    var counts = new Uint32Array(posCount);
    if (opts.totals) {
      for (var tp = 0; tp < posCount; tp++) { sums[tp] = opts.totals.sums[tp]; counts[tp] = opts.totals.counts[tp]; }
    }

    for (var ri = 0; ri < sampleN; ri++) {
      var q = String(rows[ri][4] || rows[ri][rows[ri].length - 1]);
      var len = Math.min(q.length, posCount);
      for (var p = 0; p < len; p++) {
        sums[p] += q.charCodeAt(p) - 33;
        counts[p]++;
      }
    }

    // Up to 150 bars: longer reads put several positions in a bar, as
    // FastQC groups them, each bar the mean over its bases.
    var group = Math.max(1, Math.ceil(posCount / 150));
    var bars = Math.ceil(posCount / group);
    var means = [], firstPos = [], lastPos = [], top = 0;
    for (var gi = 0; gi < bars; gi++) {
      var gs = 0, gn = 0, from = gi * group, to = Math.min(posCount, from + group);
      for (var gp = from; gp < to; gp++) { gs += sums[gp]; gn += counts[gp]; }
      means.push(gn ? gs / gn : 0);
      firstPos.push(from + 1); lastPos.push(to);
      if (gn && gs / gn > top) top = gs / gn;
    }

    var cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h });

    // Quality zone backgrounds; the scale reaches the highest mean (long-read
    // and binned qualities go past Q41)
    var maxQ = Math.max(42, Math.ceil(top));
    var zones = [
      { y1: 0, y2: 10, color: "rgba(248,113,113,0.08)" },   // bad
      { y1: 10, y2: 20, color: "rgba(251,191,36,0.08)" },    // poor
      { y1: 20, y2: 30, color: "rgba(34,211,238,0.06)" },    // ok
      { y1: 30, y2: maxQ, color: "rgba(52,211,153,0.06)" }   // good
    ];
    zones.forEach(function(z) {
      var zy1 = pad.top + ch - (Math.min(z.y2, maxQ) / maxQ) * ch;
      var zy2 = pad.top + ch - (z.y1 / maxQ) * ch;
      svg.appendChild(svgEl("rect", { x: pad.left, y: zy1, width: cw, height: zy2 - zy1, fill: z.color }));
    });

    // Q threshold lines
    [10, 20, 30].forEach(function(qv) {
      var ly = pad.top + ch - (qv / maxQ) * ch;
      svg.appendChild(svgEl("line", { x1: pad.left, x2: w - pad.right, y1: ly, y2: ly, stroke: "#334155", "stroke-dasharray": "3,4" }));
      var lt = svgEl("text", { x: pad.left - 4, y: ly + 3, style: "fill: var(--vw-text-dim)", "font-size": 8, "text-anchor": "end", "font-family": "var(--vw-mono)" });
      lt.textContent = "Q" + qv;
      svg.appendChild(lt);
    });

    // Bars per position, or per group of positions
    var barW = Math.max(cw / bars - 0.5, 1);
    for (var p = 0; p < bars; p++) {
      var qval = means[p];
      var bh = (qval / maxQ) * ch;
      var color = qval >= 30 ? "#34d399" : qval >= 20 ? "#fbbf24" : qval >= 10 ? "#fb923c" : "#f87171";
      var bar = svgEl("rect", {
        x: pad.left + (p / bars) * cw, y: pad.top + ch - bh,
        width: barW, height: bh, fill: color, rx: 0.5
      });
      bar.innerHTML = "<title>" + (group > 1 ? "Positions " + firstPos[p] + "\u2013" + lastPos[p] : "Pos " + firstPos[p]) + ": mean Q" + qval.toFixed(1) + "</title>";
      svg.appendChild(bar);
    }

    // X-axis labels
    var xTicks = [1, Math.floor(posCount / 4), Math.floor(posCount / 2), Math.floor(posCount * 3 / 4), posCount];
    xTicks.forEach(function(pos) {
      var xt = svgEl("text", { x: pad.left + ((pos - 0.5) / posCount) * cw, y: h - 6, style: "fill: var(--vw-text-dim)", "font-size": 9, "text-anchor": "middle", "font-family": "var(--vw-mono)" });
      xt.textContent = pos;
      svg.appendChild(xt);
    });

    // Axis
    svg.appendChild(svgEl("line", { x1: pad.left, x2: pad.left, y1: pad.top, y2: pad.top + ch, stroke: "#334155" }));
    svg.appendChild(svgEl("line", { x1: pad.left, x2: w - pad.right, y1: pad.top + ch, y2: pad.top + ch, stroke: "#334155" }));

    // Label
    var lb = svgEl("text", { x: w / 2, y: h - 16, style: "fill: var(--vw-text-dim)", "font-size": 10, "text-anchor": "middle", "font-family": "var(--vw-sans)" });
    lb.textContent = "Position in read" + (maxPos > posCount ? " (first " + posCount.toLocaleString() + " of " + maxPos.toLocaleString() + ")" : "") + ", mean quality";
    svg.appendChild(lb);

    return svg;
  }

  // GC% per sequence, counted from the sequence column as the whole-file
  // chart counts it (the gc_pct column is rounded to 0.1, which moves
  // values across bar edges); gc_pct only when there is no sequence.
  // A row's GC %, as svgGcContent works it out, for a click on its bar
  function rowGc(parsed) {
    var gcCol = parsed.columns.indexOf("gc_pct"), seqCol = parsed.colTypes.indexOf("seq");
    if (gcCol >= 0 && seqCol < 0) return function(r) { return Number(r[gcCol]); };
    if (seqCol < 0) return function() { return NaN; };
    return function(r) {
      var seq = String(r[seqCol] || ""), gc = 0, total = 0;
      for (var j = 0; j < seq.length; j++) {
        var c = seq.charAt(j).toUpperCase();
        if (c === "G" || c === "C") { gc++; total++; }
        else if (c === "A" || c === "T" || c === "U") total++;
      }
      return total > 0 ? (gc / total) * 100 : NaN;
    };
  }

  function svgGcContent(parsed) {
    var rows = parsed.rows;
    var gcCol = parsed.columns.indexOf("gc_pct");
    if (gcCol >= 0 && parsed.colTypes.indexOf("seq") < 0) {
      return svgHistogram(rows.map(function(r) { return Number(r[gcCol]); }), { color: "#22d3ee", label: "GC %", bins: 30 });
    }
    var seqCol = parsed.colTypes.indexOf("seq");
    if (seqCol < 0) return document.createTextNode("(no sequence column)");
    var gcValues = [];
    var sampleN = rows.length;
    for (var ri = 0; ri < sampleN; ri++) {
      var seq = String(rows[ri][seqCol] || "");
      if (!seq) continue;
      var gc = 0, total = 0;
      for (var j = 0; j < seq.length; j++) {
        var c = seq.charAt(j).toUpperCase();
        if (c === "G" || c === "C") { gc++; total++; }
        else if (c === "A" || c === "T" || c === "U") { total++; }
      }
      if (total > 0) gcValues.push((gc / total) * 100);
    }
    return svgHistogram(gcValues, { color: "#22d3ee", label: "GC %", bins: 30 });
  }

  // GC% sliding window line chart for a single sequence
  function svgGcSlidingWindow(seq, windowSize) {
    if (!seq || seq.length < windowSize * 2) return null;
    var w = chartWidth(400), h = 120, pad = 30;
    var points = gcWindowPoints(seq, windowSize);
    if (points.length < 2) return null;

    var maxX = points[points.length - 1].x;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h });

    // Y axis: 0-100%
    [0, 25, 50, 75, 100].forEach(function(pct) {
      var y = pad + (h - pad * 2) * (1 - pct / 100);
      svg.appendChild(svgEl("line", { x1: pad, y1: y, x2: w - 10, y2: y, stroke: "var(--vw-border)", "stroke-width": 0.5 }));
      var txt = svgEl("text", { x: pad - 4, y: y + 3, fill: "var(--vw-text-muted)", "font-size": 9, "text-anchor": "end" });
      txt.textContent = pct + "%";
      svg.appendChild(txt);
    });

    // Line path
    var pathD = points.map(function(p, i) {
      var x = pad + (p.x / maxX) * (w - pad - 10);
      var y = pad + (h - pad * 2) * (1 - p.y / 100);
      return (i === 0 ? "M" : "L") + x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    svg.appendChild(svgEl("path", { d: pathD, fill: "none", stroke: "#22d3ee", "stroke-width": 1.5 }));

    // 50% reference line
    var y50 = pad + (h - pad * 2) * 0.5;
    svg.appendChild(svgEl("line", { x1: pad, y1: y50, x2: w - 10, y2: y50, stroke: "#f59e0b", "stroke-width": 1, "stroke-dasharray": "4 3", opacity: 0.5 }));

    // X axis label
    var xLabel = svgEl("text", { x: w / 2, y: h - 4, fill: "var(--vw-text-muted)", "font-size": 9, "text-anchor": "middle" });
    xLabel.textContent = "Position (bp)";
    svg.appendChild(xLabel);

    return svg;
  }

  // K-mer frequency table
  function renderKmerTable(sequences, k, topN) {
    if (!sequences || sequences.length === 0) return null;
    var counted = countKmers(sequences, k);
    var counts = counted.counts;
    var totalKmers = counted.total;
    if (totalKmers === 0) return null;

    var sorted = Object.entries(counts).sort(function(a, b) { return b[1] - a[1]; }).slice(0, topN);

    var table = document.createElement("table");
    table.style.cssText = "width:100%;font-size:12px;font-family:var(--vw-mono);border-collapse:collapse;";
    table.innerHTML = '<thead><tr><th style="text-align:left;padding:2px 6px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">K-mer</th>' +
      '<th style="text-align:right;padding:2px 6px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">Count</th>' +
      '<th style="text-align:right;padding:2px 6px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">Freq %</th>' +
      '<th style="padding:2px 6px;border-bottom:1px solid var(--vw-border)"></th></tr></thead>';

    var tbody = document.createElement("tbody");
    var maxCount = sorted[0][1];
    sorted.forEach(function(entry) {
      var tr = document.createElement("tr");
      var pct = (entry[1] / totalKmers * 100).toFixed(2);
      var barWidth = Math.round(entry[1] / maxCount * 60);
      tr.innerHTML =
        '<td style="padding:2px 6px;color:var(--vw-text)">' + escapeHtml(entry[0]) + '</td>' +
        '<td style="padding:2px 6px;text-align:right;color:var(--vw-text-dim)">' + entry[1].toLocaleString() + '</td>' +
        '<td style="padding:2px 6px;text-align:right;color:var(--vw-text-dim)">' + pct + '</td>' +
        '<td style="padding:2px 6px"><div style="height:8px;width:' + barWidth + 'px;background:var(--vw-accent);border-radius:2px;opacity:0.6"></div></td>';
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }

  // Chromosome distribution bar chart (VCF/BED/GFF/SAM)
  // Chromosome order: chr1-22, then chrX, chrY and the rest by name.
  function chromOrder(a, b) {
    var na = a.replace(/^chr/i, ""), nb = b.replace(/^chr/i, "");
    var ia = parseInt(na), ib = parseInt(nb);
    if (!isNaN(ia) && !isNaN(ib)) return ia - ib;
    if (!isNaN(ia)) return -1;
    if (!isNaN(ib)) return 1;
    return na.localeCompare(nb);
  }

  function formatBp(n) {
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + " Mb";
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + " kb";
    return Math.round(n) + " bp";
  }

  // Where records fall along each chromosome: a row per chromosome (up to
  // 24, in order), cut into 100 bins shaded by how many records start in
  // each, or with o.value by the length-weighted mean value there. The
  // files don't give chromosome lengths, so each row ends at its last
  // record, on a scale shared by all rows. Positions are 0-based half-open
  // as in BED; o.oneBased (VCF, SAM, GFF) moves 1-based starts there once,
  // so the bins agree with the Tracks view.
  function svgPositionTrack(rows, o) {
    var BINS = 100;
    var per = {};
    rows.forEach(function(r) {
      var c = String(r[o.chrom] || "");
      if (!c || c === "*") return;
      var st = Number(r[o.start]), en = Number(r[o.end]);
      if (!isFinite(st)) return;
      if (o.oneBased) st -= 1;
      if (!isFinite(en) || en < st) en = st;
      var v = o.value !== undefined ? Number(r[o.value]) : 1;
      if (isNaN(v)) return;
      (per[c] = per[c] || []).push([st, en, v]);
    });
    var chroms = Object.keys(per).sort(chromOrder).slice(0, 24);
    if (!chroms.length) return document.createTextNode("(no positions)");
    var globalMax = 0, maxEnd = {};
    chroms.forEach(function(c) {
      var m = 0;
      per[c].forEach(function(x) { if (x[1] > m) m = x[1]; });
      maxEnd[c] = Math.max(m, 1);
      if (maxEnd[c] > globalMax) globalMax = maxEnd[c];
    });
    var binSize = Math.max(1, Math.ceil(globalMax / BINS));
    var grid = {}, top = 0;
    chroms.forEach(function(c) {
      var sum = new Array(BINS).fill(0), wt = new Array(BINS).fill(0);
      per[c].forEach(function(x) {
        if (o.value === undefined) {
          var b = Math.min(BINS - 1, Math.floor(x[0] / binSize));
          sum[b] += 1; wt[b] = 1;
          return;
        }
        var b0 = Math.min(BINS - 1, Math.floor(x[0] / binSize));
        var b1 = Math.min(BINS - 1, Math.floor(Math.max(x[0], x[1] - 1) / binSize));
        for (var b = b0; b <= b1; b++) {
          var lo = Math.max(x[0], b * binSize), hi = Math.min(Math.max(x[1], x[0] + 1), (b + 1) * binSize);
          var l = Math.max(1, hi - lo);
          sum[b] += x[2] * l; wt[b] += l;
        }
      });
      var cells = sum.map(function(sv, b) {
        if (!wt[b]) return null;
        return o.value === undefined ? sv : sv / wt[b];
      });
      cells.forEach(function(v) { if (v !== null && Math.abs(v) > top) top = Math.abs(v); });
      grid[c] = cells;
    });
    return drawPositionTrack(chroms, grid, maxEnd, globalMax, binSize, top, o);
  }

  // The same track from the whole-file pass's bins (POSITION_BIN wide). Its
  // bins are a whole number of those, so each count or overlap lands in
  // exactly one of them.
  function svgPositionTrackFromBins(per, o) {
    var BINS = 100;
    var chroms = Object.keys(per).filter(function(c) { return per[c].any; }).sort(chromOrder).slice(0, 24);
    if (!chroms.length) return document.createTextNode("(no positions)");
    var globalMax = 0, maxEnd = {};
    chroms.forEach(function(c) {
      maxEnd[c] = Math.max(per[c].maxEnd, 1);
      if (maxEnd[c] > globalMax) globalMax = maxEnd[c];
    });
    var fine = POSITION_BIN;
    var binSize = Math.max(fine, Math.ceil(Math.ceil(globalMax / BINS) / fine) * fine);
    var grid = {}, top = 0;
    chroms.forEach(function(c) {
      var sum = new Array(BINS).fill(0), wt = new Array(BINS).fill(0), p = per[c];
      var src = o.value === undefined ? p.n : p.s;
      src.forEach(function(v, fb) {
        var b = Math.min(BINS - 1, Math.floor(fb * fine / binSize));
        sum[b] += v;
        wt[b] += o.value === undefined ? 1 : p.w[fb];
      });
      var cells = sum.map(function(sv, b) {
        if (!wt[b]) return null;
        return o.value === undefined ? sv : sv / wt[b];
      });
      cells.forEach(function(v) { if (v !== null && Math.abs(v) > top) top = Math.abs(v); });
      grid[c] = cells;
    });
    return drawPositionTrack(chroms, grid, maxEnd, globalMax, binSize, top, o);
  }

  function drawPositionTrack(chroms, grid, maxEnd, globalMax, binSize, top, o) {
    var labelW = 64, plotW = chartWidth(972) - 72, rowH = 12, gap = 5, axisH = 22;
    var w = labelW + plotW + 8, h = chroms.length * (rowH + gap) + axisH;
    var svg = svgEl("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, class: "vw-position-track" });
    svg.style.maxWidth = "100%";
    chroms.forEach(function(c, i) {
      var y = i * (rowH + gap);
      var label = svgEl("text", { x: labelW - 6, y: y + rowH - 2, "text-anchor": "end", "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
      label.textContent = c;
      svg.appendChild(label);
      var len = plotW * maxEnd[c] / globalMax;
      svg.appendChild(svgEl("rect", { x: labelW, y: y, width: Math.max(1, len), height: rowH, fill: "#94a3b8", opacity: 0.18, rx: 2 }));
      grid[c].forEach(function(v, b) {
        if (v === null) return;
        var x = labelW + plotW * (b * binSize) / globalMax;
        var bw = Math.max(1, plotW * binSize / globalMax);
        var shade = top ? 0.2 + 0.8 * Math.abs(v) / top : 1;
        var cell = svgEl("rect", { x: x, y: y, width: bw, height: rowH, fill: v < 0 ? "#dc2626" : "#7c3aed", opacity: shade.toFixed(2) });
        var what = o.value === undefined ? v.toLocaleString() + " " + (o.noun || "records") : "mean " + formatStatNum(v);
        cell.innerHTML = "<title>" + escapeHtml(c) + ":" + formatBp(b * binSize) + "\u2013" + formatBp((b + 1) * binSize) + " \u2014 " + escapeHtml(what) + "</title>";
        svg.appendChild(cell);
      });
    });
    var ay = chroms.length * (rowH + gap) + 4;
    (plotW < 400 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).forEach(function(t) {
      var x = labelW + plotW * t;
      svg.appendChild(svgEl("line", { x1: x, x2: x, y1: ay, y2: ay + 4, stroke: "#94a3b8" }));
      var tl = svgEl("text", { x: x, y: ay + 15, "text-anchor": t === 0 ? "start" : t === 1 ? "end" : "middle", "font-size": 11, "font-family": "var(--vw-mono)", style: "fill: var(--vw-text-dim)" });
      tl.textContent = formatBp(globalMax * t);
      svg.appendChild(tl);
    });
    return svg;
  }

  function svgChromDistribution(rows, chromCol) {
    var chromCounts = {};
    rows.forEach(function(r) {
      var chr = String(r[chromCol] || "");
      if (chr && chr !== "*") chromCounts[chr] = (chromCounts[chr] || 0) + 1;
    });
    return svgChromBars(chromCounts);
  }

  function svgChromBars(chromCounts) {
    // Sort: chr1-22, chrX, chrY, then others
    var entries = Object.entries(chromCounts).sort(function(a, b) {
      return chromOrder(a[0], b[0]);
    }).slice(0, 24); // top 24 chromosomes

    var colors = ["#7c3aed", "#a78bfa", "#6d28d9", "#8b5cf6", "#c4b5fd"];
    return svgBarChart(entries.map(function(e, i) {
      return { label: e[0], value: e[1], color: colors[i % colors.length] };
    }), { labelWidth: 60 });
  }

  // Variant type donut (VCF)
  // SVG path for one slice of a ring, from angle a0 to a1 (radians). An arc
  // whose ends meet draws nothing, so a slice of the whole ring (every
  // variant one type, every FILTER PASS) is drawn as two halves; any slice
  // over half the ring is split the same way.
  function donutSlicePath(cx, cy, r, ir, a0, a1) {
    if (a1 - a0 > Math.PI) {
      var mid = (a0 + a1) / 2;
      return donutSlicePath(cx, cy, r, ir, a0, mid) + " " + donutSlicePath(cx, cy, r, ir, mid, a1);
    }
    var x1 = cx + r * Math.cos(a0), y1 = cy + r * Math.sin(a0);
    var x2 = cx + r * Math.cos(a1), y2 = cy + r * Math.sin(a1);
    var ix1 = cx + ir * Math.cos(a0), iy1 = cy + ir * Math.sin(a0);
    var ix2 = cx + ir * Math.cos(a1), iy2 = cy + ir * Math.sin(a1);
    return "M" + ix1 + "," + iy1 + " L" + x1 + "," + y1 +
      " A" + r + "," + r + " 0 0,1 " + x2 + "," + y2 +
      " L" + ix2 + "," + iy2 +
      " A" + ir + "," + ir + " 0 0,0 " + ix1 + "," + iy1 + "Z";
  }

  function svgVariantDonut(stats) {
    var items = [
      { label: "SNPs", value: stats["SNPs"] || 0, color: "#34d399" },
      { label: "Indels", value: stats["Indels"] || 0, color: "#60a5fa" },
      { label: "Other", value: stats["Other"] || 0, color: "#fbbf24" }
    ].filter(function(d) { return d.value > 0; });
    if (!items.length) return document.createTextNode("(no variants)");

    var total = items.reduce(function(a, d) { return a + d.value; }, 0);
    var w = 200, h = 200, cx = 100, cy = 100, r = 70, ir = 42;
    // 30 px either side for slice labels such as "Indels", which sit outside the ring.
    var svg = svgEl("svg", { width: w + 60, height: h, viewBox: "-30 0 " + (w + 60) + " " + h });

    var startAngle = -Math.PI / 2;
    items.forEach(function(d) {
      var angle = (d.value / total) * Math.PI * 2;
      var endAngle = startAngle + angle;
      var p = svgEl("path", { d: donutSlicePath(cx, cy, r, ir, startAngle, endAngle), fill: d.color, opacity: 0.85 });
      p.setAttribute("data-label", d.label);
      p.innerHTML = "<title>" + d.label + ": " + d.value.toLocaleString() + " (" + (d.value / total * 100).toFixed(1) + "%)</title>";
      svg.appendChild(p);

      // Label on arc midpoint
      var mid = startAngle + angle / 2;
      var lx = cx + (r + 16) * Math.cos(mid), ly = cy + (r + 16) * Math.sin(mid);
      if (d.value / total > 0.05) {
        var lt = svgEl("text", { x: lx, y: ly + 4, style: "fill: var(--vw-text)", "font-size": 10, "text-anchor": "middle", "font-family": "var(--vw-mono)" });
        lt.textContent = d.label;
        svg.appendChild(lt);
      }

      startAngle = endAngle;
    });

    // Center text
    var ct = svgEl("text", { x: cx, y: cy - 4, style: "fill: var(--vw-text)", "font-size": 18, "font-weight": "bold", "text-anchor": "middle", "font-family": "var(--vw-mono)" });
    ct.textContent = total.toLocaleString();
    svg.appendChild(ct);
    var ct2 = svgEl("text", { x: cx, y: cy + 14, style: "fill: var(--vw-text-dim)", "font-size": 10, "text-anchor": "middle", "font-family": "var(--vw-sans)" });
    ct2.textContent = "variants";
    svg.appendChild(ct2);

    return svg;
  }

  // Feature type bar chart (GFF)
  function svgFeatureTypes(rows) {
    var counts = {};
    rows.forEach(function(r) { var t = String(r[2] || ""); if (t) counts[t] = (counts[t] || 0) + 1; });
    return svgFeatureTypeBars(counts);
  }

  function svgFeatureTypeBars(counts) {
    var entries = Object.entries(counts).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 12);
    var colors = ["#a78bfa", "#7c3aed", "#6d28d9", "#818cf8", "#c084fc", "#e879f9"];
    return svgBarChart(entries.map(function(e, i) {
      return { label: e[0], value: e[1], color: colors[i % colors.length] };
    }), { labelWidth: 70 });
  }

  // Numeric column histogram for CSV/TSV
  function svgNumericColumns(f) {
    var charts = [];
    var colors = ["#7c3aed", "#22d3ee", "#34d399", "#fbbf24", "#f87171", "#a78bfa"];
    f.parsed.columns.forEach(function(col, ci) {
      if (f.parsed.colTypes[ci] !== "num") return;
      // Up to 10,000 rows spread evenly over the whole file: the first rows
      // alone would show only the start of a sorted column (ids, positions).
      var vals = [];
      var total = f.parsed.rows.length;
      var step = Math.max(1, total / 10000);
      for (var k = 0; k < total; k += step) {
        var v = f.parsed.rows[Math.floor(k)][ci];
        if (typeof v === "number" && !isNaN(v)) vals.push(v);
      }
      if (vals.length < 3) return;
      charts.push({ col: col, sampled: step > 1, svg: svgHistogram(vals, { color: colors[charts.length % colors.length], label: col }) });
    });
    return charts;
  }

  // ── Stats View ──────────────────────────────────────────────────
  function getStatsText(stats, format) {
    var keys = Object.keys(stats);
    if (format === "json") {
      return JSON.stringify(stats, null, 2);
    }
    // TSV
    return keys.join("\t") + "\n" + keys.map(function(k) { return String(stats[k]); }).join("\t");
  }

  // The stat cards shown: the parser's, with the whole file's counts once
  // Compute Full-File Stats has run.
  function shownStats(f) {
    var stats = f.parsed.stats || {};
    if (f._fullStats && f._fullStats.charts && f._fullStats.charts.cards) {
      stats = Object.assign({}, stats, f._fullStats.charts.cards);
      delete stats["Records loaded"];
    }
    // A BAM file read only in part, once every read is counted: the counts
    // are the whole file's, as samtools flagstat gives them
    var b = f.bam;
    if (b && b.counts && !b.counts.problem && f.truncated && !b.region) {
      var c = b.counts.counts, both = function(k) { return c[k][0] + c[k][1]; };
      var total = both("total"), mapped = both("mapped");
      stats = Object.assign({}, stats, {
        "Alignments": total, "Mapped": mapped, "Unmapped": total - mapped,
        "Map rate": total ? (mapped / total * 100).toFixed(1) + "%" : "0%"
      });
      // flagstat counts pairs among primary reads; the card counts every
      // record, so it takes the whole-file count only when they are the same
      if (both("secondary") + both("supplementary") === 0) stats["Paired"] = both("paired");
      else delete stats["Paired"];
    }
    return stats;
  }

  // ── Stats report: one HTML file with the figures and charts, no rows ──
  // For a lab notebook or a supplement: the file's name, size and SHA-256,
  // what each figure means and which tools it agrees with, the charts as
  // drawn (in light colours), and what part of the file they cover.
  function hashFile(f, progress) {
    var src = f.fileRef;
    if (!src || typeof src.slice !== "function") return Promise.resolve(null);
    var h = core.sha256(), size = src.size, at = 0, piece = 8 * 1024 * 1024;
    var step = function() {
      if (at >= size) return Promise.resolve(h.hex());
      return src.slice(at, at + piece).arrayBuffer().then(function(b) {
        h.update(new Uint8Array(b));
        at += b.byteLength;
        if (progress) progress(at / size);
        return step();
      });
    };
    return step();
  }

  function statsReportHtml(f, sha, container) {
    var esc = escapeHtml, stats = shownStats(f), fmt = f.bam ? "bam" : f.parsed.structure ? "structure" : f.parsed.format;
    var when = new Date(), version = productVersion();
    var scope = f._paged ? "The figures cover one page of the file, records " + (f._paged.start + 1).toLocaleString() + " to " + (f._paged.start + f.parsed.rows.length).toLocaleString() + "."
      : f.truncated && !f._loadedInFull ? "Part of the file was read: the figures and charts cover the first " + f.parsed.rows.length.toLocaleString() + " records" + (f._fullStats ? ", except those marked as covering the whole file" : "") + "."
      : "The whole file was read.";
    var meta = [
      ["File", esc(f.name)],
      ["Size", esc(formatBytes(f.size)) + " (" + Number(f.size || 0).toLocaleString("en-US") + " bytes)"],
      ["SHA-256", sha ? "<code>" + sha + "</code>" : "Not worked out: BioPeek did not have the file itself (it came from a link or an accession)"],
      ["Format", esc(f.parsed.label || String(f.parsed.format || "").toUpperCase())],
      ["Records read", esc(f.parsed.rows.length.toLocaleString("en-US"))],
      ["Covers", esc(scope)],
      ["Made", esc(when.toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC"))],
      ["By", "BioPeek " + esc(version) + " (" + esc(location.protocol === "chrome-extension:" || location.protocol === "moz-extension:" ? "browser extension" : "web app") + ")"]
    ];
    var figures = Object.keys(stats).map(function(k) {
      var about = Metrics && Metrics.about(fmt, k);
      return '<div><dt>' + esc(k) + '</dt><dd>' + esc(String(stats[k])) + '</dd>' +
        (about ? '<p>' + esc(about.what) + (about.checked.length ? ' <span class="ok">Agrees with ' + esc(about.checked.join("; ")) + '.</span>' : '') + '</p>' : '') + '</div>';
    }).join("");
    // Charts in light colours: the page's own, for as long as they are copied
    var root = document.documentElement, dark = root.classList.contains("dark"), charts = [], table = "";
    if (dark) root.classList.remove("dark");
    try {
      container.querySelectorAll(".vw-stat-card").forEach(function(card) {
        var label = card.querySelector(".vw-stat-label"), title = label ? label.textContent.trim() : "";
        var svg = card.querySelector(":scope > svg"), canvas = card.querySelector(":scope > canvas");
        var about = Metrics && Metrics.aboutChart(title), note = about ? '<p>' + esc(about.what) + '</p>' : "";
        if (svg) {
          var copy = svg.cloneNode(true);
          inlineChartColors(svg, copy);
          copy.setAttribute("xmlns", SVG_NS);
          copy.setAttribute("style", "max-width:100%;height:auto");
          // the page's click areas and their hints have no use on paper
          copy.querySelectorAll('rect[fill="transparent"]').forEach(function(m) { m.remove(); });
          copy.querySelectorAll("[tabindex],[role=button]").forEach(function(m) { m.removeAttribute("tabindex"); if (m.getAttribute("role") === "button") m.removeAttribute("role"); });
          charts.push('<figure><figcaption>' + esc(title) + '</figcaption>' + new XMLSerializer().serializeToString(copy) + note + '</figure>');
        } else if (canvas) {
          var image = card._plot ? card._plot(2) : canvas;
          charts.push('<figure><figcaption>' + esc(title) + '</figcaption><img alt="' + esc(title) + '" src="' + image.toDataURL("image/png") + '" width="' + (parseFloat(canvas.style.maxWidth) || canvas.width) + '">' + note + '</figure>');
        }
      });
      var columns = container.querySelector(".vw-column-stats table, #vw-fullstats-results table");
      if (columns) {
        var t = columns.cloneNode(true);
        t.querySelectorAll("[style]").forEach(function(x) { x.removeAttribute("style"); });
        t.removeAttribute("style");
        var head = columns.parentNode.firstChild;
        table = '<h2>Columns</h2>' + (head && head !== columns ? '<p>' + esc(head.textContent) + '</p>' : '') + t.outerHTML;
      }
    } finally {
      if (dark) root.classList.add("dark");
    }
    return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<meta name="generator" content="BioPeek ' + esc(version) + '">\n<title>' + esc(f.name) + ' \u2014 BioPeek report</title>\n<style>\n' +
      'body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1f2328;background:#fff;max-width:1040px;margin:24px auto;padding:0 16px}\n' +
      'h1{font-size:22px;margin:0 0 12px;word-break:break-all}h2{font-size:17px;margin:28px 0 10px;border-bottom:1px solid #d0d7de;padding-bottom:4px}\n' +
      'table{border-collapse:collapse}td,th{padding:4px 10px;text-align:left;vertical-align:top;border-bottom:1px solid #eaeef2}th{color:#57606a;font-weight:600}\n' +
      '.meta td:first-child{color:#57606a;white-space:nowrap}code{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;word-break:break-all}\n' +
      'dl.fig{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;margin:0}dl.fig div{border:1px solid #d0d7de;border-radius:6px;padding:8px 10px}\n' +
      'dt{font-size:12px;color:#57606a}dd{margin:2px 0 0;font-size:17px;font-weight:600;word-break:break-word}dl.fig p,figure p{font-size:12px;color:#57606a;margin:6px 0 0}.ok{color:#1a7f37}\n' +
      'figure{margin:0 0 16px;border:1px solid #d0d7de;border-radius:6px;padding:10px;break-inside:avoid}figcaption{font-weight:600;margin-bottom:6px}img{max-width:100%;height:auto}\n' +
      'footer{margin-top:28px;font-size:12px;color:#57606a}@media print{body{margin:0}figure,dl.fig div{break-inside:avoid}}\n</style>\n</head>\n<body>\n' +
      '<h1>' + esc(f.name) + '</h1>\n<table class="meta">' + meta.map(function(m) { return '<tr><td>' + m[0] + '</td><td>' + m[1] + '</td></tr>'; }).join("") + '</table>\n' +
      (figures ? '<h2>Figures</h2>\n<dl class="fig">' + figures + '</dl>\n' : '') +
      (charts.length ? '<h2>Charts</h2>\n' + charts.join("\n") + '\n' : '') + table +
      '\n<footer>Made with BioPeek (https://peek.biolang.dev), which read the file in the browser. This report holds the file\u2019s figures and charts, not its records.</footer>\n</body>\n</html>\n';
  }

  function saveStatsReport(f, btn) {
    var container = contentEl.querySelector(".vw-stats");
    if (!container) return;
    var label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Working\u2026";
    hashFile(f, function(p) { btn.textContent = "SHA-256 " + Math.round(p * 100) + "%"; }).then(function(sha) {
      var html = statsReportHtml(f, sha, container);
      downloadBlob(new Blob([html], { type: "text/html" }), f.name.replace(/\.(gz|bgz|zst)$/i, "").replace(/\.[^.]+$/, "") + "_report.html");
    }).catch(function(e) {
      showToast("The report could not be made: " + (e && e.message || e));
    }).then(function() {
      btn.disabled = false;
      btn.textContent = label;
    });
  }

  // A BioLang notebook for the open file: the records shown, BioPeek's
  // figures, and cells that summarise and chart them
  function saveNotebook(f) {
    var view = describeView(f);
    if (!core.notebookFromView(view, { made: "", version: "", bytes: 0, size: "", shown: 0, total: 0 })) {
      showToast("BioLang has no reader for " + (f.parsed.label || f.parsed.format) + " files, so no notebook can read this one");
      return;
    }
    var fmt = f.bam ? "bam" : f.parsed.format, stats = shownStats(f);
    var figures = Object.keys(stats).map(function(k) { var a = Metrics && Metrics.about(fmt, k); return [k, typeof stats[k] === "number" ? stats[k].toLocaleString("en-US") : String(stats[k]), a ? a.what : ""]; });
    var groupCol = -1;
    if (f.parsed.format === "csv" || f.parsed.format === "tsv") {
      var sample = f.parsed.rows.slice(0, 5000);
      for (var ci = 0; ci < f.parsed.columns.length && groupCol < 0; ci++) {
        if (f.parsed.colTypes[ci] === "num") continue;
        var seen = new Set();
        for (var i = 0; i < sample.length && seen.size <= 30; i++) seen.add(String(sample[i][ci]));
        if (seen.size >= 2 && seen.size <= 30 && seen.size < sample.length) groupCol = ci;
      }
    }
    var whole = f.fileRef ? hashFile(f) : Promise.resolve(f.text && !f.truncated ? core.sha256().update(new TextEncoder().encode(f.text)).hex() : null);
    whole.then(function(sha) {
      var text = core.notebookFromView(view, {
        sha256: sha, bytes: f.fileRef ? f.fileRef.size : f.size, size: formatBytes(f.size), version: productVersion(), made: new Date().toISOString(),
        shown: getFilteredRows(f).length, total: f.parsed.rows.length, figures: figures, groupCol: groupCol,
        partial: !!((f.truncated && !f._loadedInFull) || f._paged || f.parsed._streaming), protein: f.parsed.seqType === "protein", warnings: f.parsed.warnings || []
      });
      downloadBlob(new Blob([text], { type: "text/markdown" }), f.name.replace(/\.(gz|bgz|zst)$/i, "").replace(/\.[^.]+$/, "") + ".bln");
      showToast("Notebook saved: open it with bl notebook, or in BioLang Studio");
    }).catch(function(e) { showToast("The notebook could not be made: " + (e && e.message || e)); });
  }

  function downloadStats(f, format) {
    var stats = shownStats(f);
    var text = getStatsText(stats, format);
    var ext = format === "json" ? ".json" : ".tsv";
    var mime = format === "json" ? "application/json" : "text/tab-separated-values";
    var base = f.name.replace(/\.[^.]+$/, "");
    var blob = new Blob([text], { type: mime });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = base + "_stats" + ext;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function copyStats(f, btn) {
    var stats = shownStats(f);
    var text = getStatsText(stats, "json");
    navigator.clipboard.writeText(text).then(function() {
      var orig = btn.textContent;
      btn.textContent = "Copied!";
      btn.classList.add("copied");
      setTimeout(function() { btn.textContent = orig; btn.classList.remove("copied"); }, 2000);
    });
  }

  function exportChartsPng(f) {
    var svgs = contentEl.querySelectorAll(".vw-stat-card svg");
    if (!svgs.length) return;
    var gap = 20;
    var maxW = 0;
    var totalH = gap;
    var items = [];
    svgs.forEach(function(svg) {
      var w = parseInt(svg.getAttribute("width")) || svg.getBoundingClientRect().width || 500;
      var h = parseInt(svg.getAttribute("height")) || svg.getBoundingClientRect().height || 200;
      if (w > maxW) maxW = w;
      items.push({ svg: svg, w: w, h: h });
      totalH += h + gap;
    });
    var canvas = document.createElement("canvas");
    var scale = 2;
    canvas.width = (maxW + gap * 2) * scale;
    canvas.height = totalH * scale;
    var ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = chartBackground();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    var y = gap;
    var pending = items.length;
    items.forEach(function(item, idx) {
      var svgClone = item.svg.cloneNode(true);
      inlineChartColors(item.svg, svgClone);
      svgClone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      var blob = new Blob([new XMLSerializer().serializeToString(svgClone)], { type: "image/svg+xml" });
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function() {
        var yOff = gap;
        for (var j = 0; j < idx; j++) yOff += items[j].h + gap;
        ctx.drawImage(img, gap, yOff, item.w, item.h);
        URL.revokeObjectURL(url);
        pending--;
        if (pending === 0) {
          var a = document.createElement("a");
          a.href = canvas.toDataURL("image/png");
          a.download = f.name.replace(/\.[^.]+$/, "") + "_charts.png";
          a.click();
        }
      };
      img.src = url;
    });
  }

  // ── Stats of the rows the table shows ─────────────────────────
  // With a filter, search or picked points on, the stats view offers the rows
  // the table shows (the default, so the figures match the table) or all
  // records. The choice is kept for each file.

  // The stats a parser gives, for any rows of the file.
  function statsForRows(f, rows) {
    var p = f.parsed;
    switch (p.format) {
      case "fastq": return fastqStatsOf(rows);
      case "fasta":
        var recs = rows.map(function(r) { return { length: r[2], sequence: String(r[p.seqType === "protein" ? 3 : 4] || "") }; });
        return p.seqType === "protein" ? core.proteinStats(recs) : core.fastaStats(recs);
      case "vcf": return vcfStatsOf(rows, (p.stats || {})["Meta lines"] || 0, p.vcfSamples || []);
      case "bed": return p.subtype && p.subtype !== "bed" && BED_SUBTYPES[p.subtype] ? bedSubtypeStatsOf(p.subtype, rows) : bedStatsOf(rows);
      case "gff": return gffStatsOf(rows);
      case "sam": return samStatsOf(rows, p.headerText || "");
      case "csv": case "tsv": return csvStatsOf(p.columns, p.colTypes, rows);
    }
    return { "Records": rows.length };
  }

  // The rows the table shows, when a filter, search or points picked in the
  // scatter plot narrow it; else null.
  function statsSubset(f) {
    var narrowed = searchTerm || motifTerm || bookmarkFilterActive || pickedOf(f) || Object.keys(colFilters).length > 0;
    if (!narrowed) return null;
    return getFilteredRows(f).map(function(it) { return it.row; });
  }

  function renderStatsScoped(f) {
    var sub = statsSubset(f);
    if (!sub) { renderStatsView(f); return; }
    var showSub = f._statsScope !== "all";
    var tabs = document.createElement("div");
    tabs.className = "vw-stats-scope";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "Rows the statistics cover");
    var partOf = f._paged ? " of this page" : f.truncated && !f._loadedInFull ? " of the loaded part" : "";
    var subLabel = "Filtered (" + sub.length.toLocaleString() + " records" + partOf + ")";
    [["sub", subLabel], ["all", "All records"]].forEach(function(t) {
      var b = document.createElement("button");
      b.className = "vw-stats-scope-tab";
      b.setAttribute("role", "tab");
      var on = (t[0] === "sub") === showSub;
      b.setAttribute("aria-selected", on ? "true" : "false");
      b.textContent = t[1];
      b.addEventListener("click", function() {
        f._statsScope = t[0];
        renderView();
      });
      tabs.appendChild(b);
    });
    contentEl.appendChild(tabs);
    if (!showSub) { renderStatsView(f); return; }
    var rows = sub;
    var note = rows.length.toLocaleString() + " filtered records" + partOf;
    renderStatsView(Object.assign({}, f, {
      parsed: Object.assign({}, f.parsed, { rows: rows, stats: statsForRows(f, rows) }),
      truncated: false, _loadedInFull: false, _fullStats: null, _paged: null, _scopeNote: note
    }));
  }

  function renderStatsView(f) {
    // Stats export bar
    var bar = document.createElement("div");
    bar.className = "vw-stats-bar";
    bar.innerHTML = '<span class="vw-stats-bar-label">Statistics — <span class="vw-stats-bar-file">' + escapeHtml(f.name) + '</span></span>';
    var btnJson = document.createElement("button");
    btnJson.className = "vw-stats-btn"; btnJson.textContent = "Save JSON";
    btnJson.addEventListener("click", function() { downloadStats(f, "json"); });
    var btnTsv = document.createElement("button");
    btnTsv.className = "vw-stats-btn"; btnTsv.textContent = "Save TSV";
    btnTsv.addEventListener("click", function() { downloadStats(f, "tsv"); });
    var btnCopy = document.createElement("button");
    btnCopy.className = "vw-stats-btn"; btnCopy.textContent = "Copy";
    btnCopy.addEventListener("click", function() { copyStats(f, btnCopy); });
    var btnReport = document.createElement("button");
    btnReport.className = "vw-stats-btn";
    btnReport.textContent = "Save report";
    btnReport.title = "One HTML page with the file's SHA-256, these figures and charts, and what they cover; no records";
    btnReport.addEventListener("click", function() { saveStatsReport(f, btnReport); });
    bar.appendChild(btnReport);
    bar.appendChild(btnJson);
    bar.appendChild(btnTsv);
    bar.appendChild(btnCopy);
    contentEl.appendChild(bar);

    var container = document.createElement("div");
    container.className = "vw-stats";

    var stats = shownStats(f);

    // Feature 5: FASTQ QC verdict badge
    if (f.parsed.format === "fastq") {
      var qc = fastqQcVerdict(stats);
      var qcCard = document.createElement("div");
      qcCard.className = "vw-stat-card";
      qcCard.style.gridColumn = "span 2";
      qcCard.innerHTML = '<div class="vw-stat-label">QC Verdict</div>' +
        '<div style="display:flex;align-items:center;gap:12px;margin-top:4px">' +
        '<span class="vw-qc-badge ' + qc.cls + '">' + qc.verdict + '</span>' +
        '<span style="font-family:var(--vw-mono);font-size:12px;color:var(--vw-text-dim)">' + escapeHtml(qc.detail) + '</span>' +
        '</div>';
      container.appendChild(qcCard);
    }

    // Feature 1: Generate sparkline data for numeric stats
    var sparkData = {};
    if (f.parsed.format === "fasta") {
      sparkData["Avg length"] = f.parsed.rows.slice(0, 200).map(function(r) { return r[2]; });
    } else if (f.parsed.format === "fastq") {
      sparkData["Mean quality"] = f.parsed.rows.slice(0, 200).map(function(r) { return parseFloat(r[2]); });
      sparkData["Avg length"] = f.parsed.rows.slice(0, 200).map(function(r) { return r[1]; });
    } else if (f.parsed.format === "sam") {
      sparkData["Alignments"] = null; // no sparkline for simple count
    }

    Object.keys(stats).forEach(function(key) {
      var card = document.createElement("div");
      card.className = "vw-stat-card";
      var valueDiv = document.createElement("div");
      valueDiv.className = "vw-stat-value";
      valueDiv.textContent = String(stats[key]);
      card.innerHTML = '<div class="vw-stat-label">' + escapeHtml(key) + '</div>';
      card.appendChild(valueDiv);
      // Feature 1: Add sparkline if data available
      if (sparkData[key] && sparkData[key].length > 1) {
        var spark = svgSparkline(sparkData[key], 50, 16, "#a78bfa");
        if (spark) valueDiv.appendChild(spark);
      }
      addAbout(card, Metrics && Metrics.about(f.bam ? "bam" : f.parsed.structure ? "structure" : f.parsed.format, key), figureScope(f, key));
      container.appendChild(card);
    });

    // ── Format-specific SVG charts ──
    // Once the whole file has been streamed (Compute Full-File Stats), the
    // charts come from that pass: counts are exact, distributions come from
    // a uniform sample of the whole file. Each title says which it shows.
    var whole = (f._fullStats && f._fullStats.charts) || null;
    var firstOnly = f._scopeNote ? " (" + f._scopeNote + ")"
      : f._paged ? " (records " + (f._paged.start + 1).toLocaleString() + "\u2013" + (f._paged.start + f.parsed.rows.length).toLocaleString() + " shown)"
      : f.truncated ? " (first " + f.parsed.rows.length.toLocaleString() + " records)" : "";
    var exactly = whole ? " (whole file)" : firstOnly;
    var sampled = !whole ? firstOnly : whole.sampled
      ? " (" + whole.sample.length.toLocaleString() + " records sampled from the whole file)" : " (whole file)";
    var chartRows = whole ? whole.sample : f.parsed.rows;
    var byChrom = function(rows, col) { return whole ? svgChromBars(whole.chrom) : svgChromDistribution(rows, col); };
    var along = function(rows, o) { return whole ? svgPositionTrackFromBins(whole.positions, o) : svgPositionTrack(rows, o); };
    var valuesOf = function(key, fromRows) {
      if (!whole) return fromRows();
      return whole.values[key] ? whole.values[key].kept : [];
    };
    var valueNote = function(key) {
      if (!whole) return firstOnly;
      var v = whole.values[key];
      return v && v.seen > v.kept.length ? " (" + v.kept.length.toLocaleString() + " of " + v.seen.toLocaleString() + " records, sampled from the whole file)" : " (whole file)";
    };

    // What a click on a bar picks: by chromosome, by width
    var byChromPick = function(col) { return { label: function(r) { var c = String(r[col] || ""); return c && c !== "*" ? c : null; } }; };
    var widthPick = { value: function(r) { return r[2] - r[1]; } };

    // FASTA: Length distribution + GC content
    if (f.parsed.format === "fasta") {
      var lenVals = valuesOf("length", function() { return f.parsed.rows.map(function(r) { return r[2]; }); });
      addChartCard(container, "Length Distribution" + valueNote("length"), svgHistogram(lenVals, { color: "#34d399", label: "Sequence length (bp)" }), 3,
        { value: function(r) { return r[2]; } });
      if (f.parsed.seqType !== "protein") addChartCard(container, "GC Content Distribution" + valueNote("gc"),
        whole ? svgHistogram(valuesOf("gc"), { color: "#22d3ee", label: "GC %", bins: 30 }) : svgGcContent(f.parsed), 3, { value: rowGc(f.parsed) });

      // GC sliding window plot (first sequence only, if long enough)
      if (f.parsed.seqType !== "protein") {
        var seqCol = f.parsed.colTypes.indexOf("seq");
        if (seqCol >= 0 && f.parsed.rows.length > 0) {
          var gcWindowSvg = svgGcSlidingWindow(f.parsed.rows[0][seqCol], 100);
          if (gcWindowSvg) addChartCard(container, "GC% Sliding Window (100bp, seq #1)", gcWindowSvg, 3);
        }
      }

      // K-mer frequency table (k=4, sampled from first 5 sequences)
      if (f.parsed.seqType !== "protein") {
        var seqCol2 = f.parsed.colTypes.indexOf("seq");
        if (seqCol2 >= 0) {
          var kmerEl = renderKmerTable(f.parsed.rows.slice(0, 5).map(function(r) { return r && r[seqCol2] ? r[seqCol2] : ""; }), 4, 20);
          if (kmerEl) addChartCard(container, "Top 4-mer Frequencies", kmerEl, 2);
        }
      }
    }

    // FASTQ: Per-base quality + Length distribution + Quality distribution + GC
    if (f.parsed.format === "fastq") {
      addChartCard(container, "Per-Base Quality" + (whole ? " (whole file)" : firstOnly),
        whole ? svgPerBaseQuality([], { totals: whole.perBase }) : svgPerBaseQuality(f.parsed.rows), 3);
      var fqLens = valuesOf("length", function() { return f.parsed.rows.map(function(r) { return r[1]; }); });
      addChartCard(container, "Read Length Distribution" + valueNote("length"), svgHistogram(fqLens, { color: "#60a5fa", label: "Read length (bp)" }), 3,
        { value: function(r) { return r[1]; } });
      var fqQuals = valuesOf("quality", function() { return f.parsed.rows.map(function(r) { return parseFloat(r[2]); }); });
      addChartCard(container, "Mean Quality Distribution" + valueNote("quality"), svgHistogram(fqQuals, { color: "#34d399", label: "Mean Phred score" }), 3,
        { value: function(r) { return parseFloat(r[2]); } });
    }

    // VCF: Variant type donut + Chromosome distribution
    if (f.parsed.format === "vcf") {
      addChartCard(container, "Variant Types" + exactly, svgVariantDonut(whole ? whole.cards : f.parsed.stats), 2, { label: function(r) { return core.vcfKind(r); } });
      var variantRows = f.parsed.rows.filter(core.vcfHasAlt);
      addChartCard(container, "Variants by Chromosome" + exactly, byChrom(variantRows, 0), 3, { label: function(r) { return core.vcfHasAlt(r) ? r[0] : null; } });
      addChartCard(container, "Variants along Chromosomes" + exactly, along(variantRows, { chrom: 0, start: 1, end: 1, oneBased: true, noun: "variants" }), "full");
    }

    // BED and its relatives: sizes, chromosomes and positions; bedGraph
    // values and peak scores
    if (f.parsed.format === "bed") {
      var bedRows = f.parsed.rows, bedSub = f.parsed.subtype;
      var bedSizes = chartRows.map(function(r) { return r[2] - r[1]; });
      if (bedSub === "bedgraph") {
        addChartCard(container, "Signal along Chromosomes" + exactly, along(bedRows, { chrom: 0, start: 1, end: 2, value: 3, noun: "intervals" }), "full");
        addChartCard(container, "Value Distribution" + sampled, svgHistogram(chartRows.map(function(r) { return r[3]; }).filter(function(v) { return !isNaN(v); }), { color: "#7c3aed", label: "Value" }), 3,
          { value: function(r) { return r[3]; } });
        addChartCard(container, "Intervals by Chromosome" + exactly, byChrom(bedRows, 0), 3, byChromPick(0));
      } else if (bedSub === "narrowpeak" || bedSub === "broadpeak") {
        addChartCard(container, "Peaks along Chromosomes" + exactly, along(bedRows, { chrom: 0, start: 1, end: 2, noun: "peaks" }), "full");
        addChartCard(container, "Peak Width Distribution" + sampled, svgHistogram(bedSizes, { color: "#fbbf24", label: "Peak width (bp)" }), 3, widthPick);
        addChartCard(container, "Signal Value Distribution" + sampled, svgHistogram(chartRows.map(function(r) { return r[6]; }).filter(function(v) { return !isNaN(v); }), { color: "#7c3aed", label: "signalValue" }), 3,
          { value: function(r) { return r[6]; } });
        var qs = chartRows.map(function(r) { return r[8]; }).filter(function(v) { return !isNaN(v) && v >= 0; });
        if (qs.length) addChartCard(container, "q-value Distribution (-log10)" + sampled, svgHistogram(qs, { color: "#22d3ee", label: "-log10 q" }), 3,
          { value: function(r) { return r[8] >= 0 ? r[8] : NaN; } });
        addChartCard(container, "Peaks by Chromosome" + exactly, byChrom(bedRows, 0), 3, byChromPick(0));
      } else {
        addChartCard(container, "Region Size Distribution" + sampled, svgHistogram(bedSizes, { color: "#fbbf24", label: "Region size (bp)" }), 3, widthPick);
        addChartCard(container, "Regions by Chromosome" + exactly, byChrom(bedRows, 0), 3, byChromPick(0));
        addChartCard(container, "Regions along Chromosomes" + exactly, along(bedRows, { chrom: 0, start: 1, end: 2, noun: "regions" }), "full");
      }
    }

    // PAF: a dot plot, and each alignment's identity and MAPQ
    if (f.parsed.format === "paf" && f.parsed.paf) {
      var dot = document.createElement("div");
      dot.innerHTML = Hits.dotPlot(f.parsed.paf.rows);
      addChartCard(container, "Dot plot (targets across, queries up)" + (f.truncated || f.parsed._streaming ? " \u2014 loaded part" : ""), dot.firstChild, "full");
      addChartCard(container, "Identity of each alignment (matches / block)", svgHistogram(f.parsed.paf.rows.map(function(r) { return r[10] ? r[9] / r[10] * 100 : NaN; }), { color: "#fb7185", label: "Identity %", bins: 40 }), 3);
      addChartCard(container, "MAPQ", svgHistogram(f.parsed.paf.rows.map(function(r) { return r[11]; }), { color: "#a78bfa", label: "MAPQ", bins: 30 }), 3);
    }
    // BLAST tabular: % identity and bit scores
    if (f.parsed.format === "blast" && f.parsed.blast) {
      var bc = f.parsed.columns, pi = bc.indexOf("pident"), bs = bc.indexOf("bitscore");
      if (pi !== -1) addChartCard(container, "% identity of each hit", svgHistogram(f.parsed.rows.map(function(r) { return r[pi]; }), { color: "#facc15", label: "% identity", bins: 40 }), 3);
      if (bs !== -1) addChartCard(container, "Bit score of each hit", svgHistogram(f.parsed.rows.map(function(r) { return r[bs]; }), { color: "#22d3ee", label: "Bit score", bins: 40 }), 3);
    }

    // GenBank/EMBL: a map of each record's features, and feature types
    if (f.parsed.format === "genbank") {
      addChartCard(container, "Feature Map", svgFeatureMaps(f), "full");
      var gbTypes = {};
      f.parsed.rows.forEach(function(r) { if (r[1] !== "source") gbTypes[r[1]] = (gbTypes[r[1]] || 0) + 1; });
      var gbEntries = Object.entries(gbTypes).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 12);
      if (gbEntries.length) addChartCard(container, "Feature Types", svgBarChart(gbEntries.map(function(e) {
        return { label: e[0], value: e[1], color: featureColour(e[0]) };
      }), { labelWidth: 100 }), 3, { label: function(r) { return r[1] !== "source" ? r[1] : null; } });
      var gbLens = f.parsed.rows.filter(function(r) { return r[1] !== "source"; }).map(function(r) { return r[5]; });
      if (gbLens.length) addChartCard(container, "Feature Lengths", svgHistogram(gbLens, { color: "#7c3aed", label: "Length (bp)" }), 3,
        { value: function(r) { return r[1] !== "source" ? r[5] : NaN; } });
    }

    // GFF: Feature types + Chromosome distribution
    if (f.parsed.format === "gff") {
      addChartCard(container, "Feature Types" + exactly, whole ? svgFeatureTypeBars(whole.types) : svgFeatureTypes(f.parsed.rows), 3, { label: function(r) { return r[2]; } });
      addChartCard(container, "Features by Chromosome" + exactly, byChrom(f.parsed.rows, 0), 3, byChromPick(0));
      addChartCard(container, "Features along Chromosomes" + exactly, along(f.parsed.rows, { chrom: 0, start: 3, end: 4, oneBased: true, noun: "features" }), "full");
    }

    // SAM: MAPQ distribution + Chromosome distribution + Read length distribution
    if (f.parsed.format === "sam") {
      var samWhole = whole && !f.bam;
      var mapqs = (samWhole ? chartRows : f.parsed.rows).map(function(r) { return r[4]; });
      addChartCard(container, "Mapping Quality Distribution" + (samWhole ? sampled : firstOnly), svgHistogram(mapqs, { color: "#a78bfa", label: "MAPQ", bins: 30 }), 3,
        { value: function(r) { return r[4]; } });
      addChartCard(container, "Alignments by Chromosome" + (samWhole ? exactly : firstOnly), samWhole ? svgChromBars(whole.chrom) : svgChromDistribution(f.parsed.rows, 2), 3, byChromPick(2));
      var readLens = (samWhole ? chartRows : f.parsed.rows).filter(function(r) { return r[9] && r[9] !== "*"; }).map(function(r) { return r[9].length; });
      if (readLens.length) addChartCard(container, "Read Length Distribution" + (samWhole ? sampled : firstOnly), svgHistogram(readLens, { color: "#22d3ee", label: "Read length (bp)" }), 3,
        { value: function(r) { return r[9] && r[9] !== "*" ? r[9].length : NaN; } });
      addChartCard(container, "Alignments along Chromosomes" + (samWhole ? exactly : firstOnly), samWhole ? svgPositionTrackFromBins(whole.positions, { chrom: 2, start: 3, end: 3, noun: "alignments" }) : svgPositionTrack(f.parsed.rows, { chrom: 2, start: 3, end: 3, oneBased: true, noun: "alignments" }), "full");
      if (f.bam) addBamCharts(container, f);
    }

    // 10x matrix: the genes with the most counts, as Scanpy's highest_expr_genes
    if (f.mtx && f.mtx.top.length) {
      addChartCard(container, "Genes with the most counts (% of all counts)", svgBarChart(f.mtx.top.map(function(g) { return { label: g.name, value: Number(g.share.toFixed(2)), color: "#7c3aed" }; }), { labelWidth: 110 }), 3);
    }

    // Structures: backbone angles and contacts of the first model
    var sInfo = f.parsed.structure;
    if (sInfo && sInfo.kind !== "molecules" && sInfo.residues) {
      if (!f._geometry) {
        var angles = Structure.phiPsi(sInfo).filter(function(a) { return a.phi !== null && a.psi !== null; });
        f._geometry = { angles: angles, contacts: Structure.contacts(sInfo, 8) };
      }
      var geo = f._geometry, ofModel = sInfo.models.length > 1 ? ", model " + sInfo.models[0] : "";
      if (geo.angles.length) addChartCard(container, "Ramachandran plot: \u03c6 and \u03c8 of " + geo.angles.length.toLocaleString() + " amino acids" + ofModel, svgRamachandran(geo.angles, sInfo), 3);
      if (geo.contacts.order.length > 1) addChartCard(container, "Contact map: " + (geo.contacts.pairs.length / 2).toLocaleString() + " pairs within 8 \u00c5 (C\u03b1; C1\u2032 for nucleotides)" + ofModel, svgContactMap(geo.contacts, sInfo), 3);
    }

    // Small molecules: weights and sizes
    if (f.parsed.structure && f.parsed.structure.kind === "molecules" && f.parsed.rows.length > 1) {
      var wCol = f.parsed.columns.indexOf("weight"), hCol = f.parsed.columns.indexOf("heavy_atoms");
      addChartCard(container, "Molecular weight (g/mol)", svgHistogram(f.parsed.rows.map(function(r) { return r[wCol]; }), { color: "#2dd4bf", label: "g/mol", bins: 30 }), 3,
        { value: function(r) { return r[wCol]; } });
      addChartCard(container, "Heavy atoms per molecule", svgHistogram(f.parsed.rows.map(function(r) { return r[hCol]; }), { color: "#a78bfa", label: "heavy atoms", bins: 30 }), 3,
        { value: function(r) { return r[hCol]; } });
    }

    // CSV/TSV: plots for a table BioPeek recognises, then histograms for
    // numeric columns (up to 4)
    if ((f.parsed.format === "csv" || f.parsed.format === "tsv") && Plots && f._recognised !== "off") {
      var known = Plots.recognise(f.parsed.columns, f.parsed.colTypes);
      if (known) addRecognisedPlots(container, f, known, whole && whole.plots ? " (whole file)" : firstOnly, whole && whole.plots);
    }
    if (f.parsed.format === "csv" || f.parsed.format === "tsv") {
      var numCharts = svgNumericColumns(whole ? { parsed: { columns: f.parsed.columns, colTypes: f.parsed.colTypes, rows: chartRows } } : f);
      numCharts.slice(0, 4).forEach(function(nc) {
        var ci = f.parsed.columns.indexOf(nc.col);
        addChartCard(container, nc.col + " Distribution" + (whole ? sampled : (nc.sampled ? " (10,000 rows sampled evenly)" : "") + firstOnly), nc.svg, 2,
          ci < 0 ? null : { value: function(r) { return typeof r[ci] === "number" ? r[ci] : NaN; } });
      });
      addTableCharts(container, f, firstOnly);
    }

    // Feature 8: Stats comparison across tabs
    renderStatsComparison(container, f.parsed.format);

    // Truncated warning + full-file stats button. A file loaded in full after
    // a preview keeps the card: the stats above then cover every record, but
    // the per-column table (count, unique, min, max, median, stdev) is only
    // here, so it stays, along with any table already computed.
    // A CRAM opened with its .crai: any region of it
    // A CRAM: any region of it through its .crai, or how to get one
    if (f.shared && f.shared.label === "CRAM" && !f.shared.region) container.appendChild(sharedPartialCard(f));
    if (f.pq && f.truncated) {
      container.appendChild(parquetPartialCard(f));
    } else if (f.bam && f.truncated) {
      container.appendChild(bamPartialCard(f));
    } else if (f.shared && f.shared.region) {
      container.appendChild(sharedPartialCard(f));
    } else if (f.truncated || f._loadedInFull) {
      var warn = document.createElement("div");
      warn.className = "vw-stat-card";
      warn.style.cssText = "border-color:var(--vw-amber);grid-column:span 4;";
      var loadedRows = f.parsed.rows.length.toLocaleString();
      var estTime = Math.max(1, Math.round(f.size / (1024 * 1024) / 100));

      var warnInner = document.createElement("div");
      var loadedBytes = loadedBytesOf(f);
      var isReallyPartial = f.truncated && loadedBytes < f.size;
      if (f._loadedInFull) warn.style.borderColor = "var(--vw-border)";
      warnInner.innerHTML = '<div class="vw-stat-label" style="color:' + (f._loadedInFull ? 'var(--vw-text-dim)' : 'var(--vw-amber)') + '">' +
        (f._paged ? 'Read a page at a time (' + formatBytes(f.size) + ')' : isReallyPartial ? 'Partial Load (first ' + formatBytes(loadedBytes) + ' of ' + formatBytes(f.size) + ')' : f._loadedInFull ? 'Loaded in full (' + formatBytes(f.size) + ')' : 'Loaded') +
        '</div>' +
        '<div style="font-size:13px;color:var(--vw-text-dim);margin:6px 0">' + (f._paged ? loadedRows + ' records on this page of ' + f._paged.records.toLocaleString() +
          (f._fullStats && f._fullStats.charts ? ' — the charts above that say so cover the whole file; the rest reflect this page.' : ' — stats above reflect this page; Compute Full-File Stats covers the whole file.') + '</div>' : loadedRows + ' records loaded' +
        (f._fullStats && f._fullStats.charts && f._fullStats.charts.cards && isReallyPartial ? ' — the figures above and the charts that say so cover the whole file; the rest reflect the loaded portion.'
          : f._fullStats && f._fullStats.charts && isReallyPartial ? ' — the charts above that say so cover the whole file; the rest reflect the loaded portion.'
          : isReallyPartial ? ' — stats above reflect only the loaded portion.' : f._loadedInFull ? ' — stats above cover the whole file.' : '.') + '</div>');

      // Full-file stats button (only if we have the File reference)
      if (f.fileRef) {
        // Show existing full stats if already computed
        if (f._fullStats) {
          // Its own box: the renderer empties the container it is given.
          var doneDiv = document.createElement("div");
          warnInner.appendChild(doneDiv);
          renderFullStatsResults(doneDiv, f._fullStats, f.parsed.columns, f.parsed.colTypes);
        } else {
          var btnRow = document.createElement("div");
          btnRow.style.cssText = "display:flex;align-items:center;gap:12px;margin-top:8px;";
          var computeBtn = document.createElement("button");
          computeBtn.textContent = "Compute Full-File Stats";
          computeBtn.style.cssText = "background:var(--vw-accent);color:var(--vw-bg);border:none;border-radius:6px;padding:8px 18px;font-size:13px;font-weight:600;cursor:pointer;font-family:var(--vw-sans);";
          computeBtn.title = "Stream the entire file to compute accurate statistics without loading it all into memory";
          var estLabel = document.createElement("span");
          estLabel.style.cssText = "font-size:12px;color:var(--vw-text-muted);";
          estLabel.textContent = "Streams " + formatBytes(f.size) + " in chunks — est. ~" + estTime + "s";
          btnRow.appendChild(computeBtn);
          btnRow.appendChild(estLabel);
          warnInner.appendChild(btnRow);

          // Progress bar (hidden initially)
          var progWrap = document.createElement("div");
          progWrap.style.cssText = "display:none;margin-top:10px;";
          progWrap.innerHTML = '<div style="display:flex;justify-content:space-between;font-size:12px;color:var(--vw-text-dim);margin-bottom:4px"><span id="vw-fullstats-phase">Streaming...</span><span id="vw-fullstats-pct">0%</span></div>' +
            '<div style="height:4px;background:var(--vw-border);border-radius:2px;overflow:hidden"><div id="vw-fullstats-bar" style="height:100%;width:0%;background:var(--vw-accent);border-radius:2px;transition:width 0.2s"></div></div>';
          warnInner.appendChild(progWrap);

          // Results container
          var resultsDiv = document.createElement("div");
          resultsDiv.id = "vw-fullstats-results";
          warnInner.appendChild(resultsDiv);

          computeBtn.addEventListener("click", function() {
            computeBtn.disabled = true;
            computeBtn.style.opacity = "0.5";
            computeBtn.textContent = "Computing...";
            progWrap.style.display = "";
            streamFullFileStats(f, function(phase, pct) {
              var phaseEl = document.getElementById("vw-fullstats-phase");
              var pctEl = document.getElementById("vw-fullstats-pct");
              var barEl = document.getElementById("vw-fullstats-bar");
              if (phaseEl) phaseEl.textContent = phase;
              if (pctEl) pctEl.textContent = pct + "%";
              if (barEl) barEl.style.width = pct + "%";
            }, function(stats) {
              f._fullStats = stats;
              // The figures now cover the whole record, not its loaded part
              if (f.parsed._cutRecord && f.parsed.stats) delete f.parsed.stats["Cut record"];
              // Update summary cache with full stats
              updateSummaryCacheFromFullStats(f, stats);
              computeBtn.style.display = "none";
              estLabel.style.display = "none";
              progWrap.style.display = "none";
              // Draw the view again: the charts and counts above now come
              // from the whole file, not the preview.
              if (files[activeTab] === f && currentView === "stats") { renderView(); return; }
              var resEl = document.getElementById("vw-fullstats-results");
              if (resEl) renderFullStatsResults(resEl, stats, f.parsed.columns, f.parsed.colTypes);
            }, function(problem) {
              computeBtn.disabled = false;
              computeBtn.style.opacity = "";
              computeBtn.textContent = "Compute Full-File Stats";
              progWrap.style.display = "none";
              showToast("Could not read the whole file: " + problem);
            });
          });
        }
      }
      warn.appendChild(warnInner);
      container.appendChild(warn);
    } else if (f.parsed.rows.length > 0 && f.parsed.columns.length > 0) {
      // The whole file is loaded, so the per-column table needs no
      // streaming: it is worked out from the rows in memory, exactly.
      var colCard = document.createElement("div");
      colCard.className = "vw-stat-card vw-column-stats";
      colCard.style.gridColumn = "span 4";
      renderFullStatsResults(colCard, columnStatsFromRows(f), f.parsed.columns, f.parsed.colTypes, { exact: true });
      container.appendChild(colCard);
    }

    contentEl.appendChild(container);
  }

  // ── Paged view: files too large to load whole ─────────────────
  // A browser cannot hold such a file as text: Chrome stops at about 512
  // million characters in one string, and Load All Records read it into one.
  // Above LOAD_WHOLE_LIMIT it instead indexes where every PAGE_INDEX_STEP-th
  // record starts, in one pass that keeps nothing else, and the table reads
  // the records of the page shown from the file itself. Only the last few
  // pages read stay in memory. Plain (not compressed) files only: a gzip file
  // can only be read from its start.
  var LOAD_WHOLE_LIMIT = 450 * 1024 * 1024;
  // Tests set a lower limit, to page through small files.
  function loadWholeLimit() { return window.BIOPEEK_LOAD_WHOLE_LIMIT || LOAD_WHOLE_LIMIT; }
  var PAGE_INDEX_STEP = 64;
  var PAGES_KEPT = 6;
  var FIND_MATCHES_KEPT = 200000;
  var PAGED_FORMATS = ["vcf", "gff", "sam", "bed", "csv", "tsv", "fasta", "fastq"];

  // Whether the line starting at buf[i] begins a record. state.lines counts
  // the non-blank lines seen, for CSV/TSV (the first is the header) and FASTQ
  // (four lines a record).
  function startsRecord(fmt, buf, i, state) {
    var c = buf[i];
    if (c === 10 || c === 13 || c === undefined) return false; // blank line
    var n = state.lines++;
    switch (fmt) {
      case "vcf": case "gff": return c !== 35;
      case "sam": return c !== 64;
      case "bed":
        if (c === 35) return false;
        var word = String.fromCharCode.apply(null, buf.subarray(i, i + 8));
        return !/^(track|browser)(\s|$)/.test(word);
      case "csv": case "tsv": return n > 0;
      case "fasta": return c === 62;
      case "fastq": return n % 4 === 0;
    }
    return false;
  }

  // Calls visit(offset) for each line start of the file from `from`, in
  // order, until it returns false. A line is never split from its first
  // eight bytes, which startsRecord reads.
  async function eachLineStart(file, from, visit, onPiece) {
    var CH = 16 * 1024 * 1024, size = file.size, pos = from, atStart = true;
    while (pos < size) {
      var end = Math.min(size, pos + CH), last = end >= size;
      var buf = new Uint8Array(await file.slice(pos, end).arrayBuffer());
      var i = 0;
      if (!atStart) {
        var nl0 = buf.indexOf(10);
        if (nl0 === -1) { pos = end; continue; }
        i = nl0 + 1;
      }
      atStart = true;
      var next = end;
      while (i < buf.length) {
        if (!last && buf.length - i < 8) { next = pos + i; break; }
        if (visit(pos + i, buf, i) === false) return;
        var nl = buf.indexOf(10, i);
        if (nl === -1) { atStart = false; break; }
        i = nl + 1;
      }
      pos = next;
      if (onPiece && onPiece(pos / size) === false) return;
    }
  }

  async function buildRecordIndex(entry, onProgress) {
    var fmt = entry.parsed.format, file = entry.fileRef;
    var offsets = [], records = 0, firstRecord = -1, state = { lines: 0 };
    var lastShown = 0;
    await eachLineStart(file, 0, function(o, buf, i) {
      if (!startsRecord(fmt, buf, i, state)) return;
      if (firstRecord < 0) firstRecord = o;
      if (records % PAGE_INDEX_STEP === 0) offsets.push(o);
      records++;
    }, function(frac) {
      if (Date.now() - lastShown > 100) { lastShown = Date.now(); onProgress(frac, records); }
    });
    if (firstRecord < 0) firstRecord = file.size;
    if (firstRecord > 16 * 1024 * 1024) throw new Error("its header is over 16 MB");
    var header = await file.slice(0, firstRecord).text();
    return { offsets: Float64Array.from(offsets), records: records, header: header, start: 0, cache: new Map() };
  }

  // Records [start, start + count) of a paged file, parsed as the preview is.
  async function readPagedRecords(entry, start, count) {
    var P = entry._paged, key = start + ":" + count;
    if (P.cache.has(key)) {
      var hit = P.cache.get(key);
      P.cache.delete(key); P.cache.set(key, hit); // most recent last
      return hit;
    }
    var k = Math.floor(start / PAGE_INDEX_STEP), skip = start - k * PAGE_INDEX_STEP;
    var from = P.offsets[k], want = skip + count, seen = 0, to = entry.fileRef.size;
    var fmt = entry.parsed.format, state = { lines: fmt === "csv" || fmt === "tsv" ? 1 : 0 };
    await eachLineStart(entry.fileRef, from, function(o, buf, i) {
      if (!startsRecord(fmt, buf, i, state)) return;
      if (seen === want) { to = o; return false; }
      seen++;
    });
    var text = await entry.fileRef.slice(from, to).text();
    var rows = parseFile(entry.name, P.header + text).rows.slice(skip, skip + count);
    P.cache.set(key, rows);
    while (P.cache.size > PAGES_KEPT) P.cache.delete(P.cache.keys().next().value);
    return rows;
  }

  async function showPagedRecords(entry, start) {
    var P = entry._paged;
    start = Math.max(0, Math.min(start, Math.max(0, P.records - 1)));
    start = Math.floor(start / pageSize) * pageSize;
    var rows = await readPagedRecords(entry, start, pageSize);
    P.start = start;
    entry.parsed.rows = rows;
    _cachedFile = null; _cachedAll = null; _filterCache = null;
    currentPage = 0;
    if (files[activeTab] === entry) { renderView(); updateToolbar(); updateFooter(entry); }
  }

  async function startPagedView(entry) {
    if (PAGED_FORMATS.indexOf(entry.parsed.format) < 0) {
      showToast("This file is too large to load whole in a browser, and " + entry.parsed.format.toUpperCase() +
        " files cannot be read a page at a time. Compute Full-File Stats gives whole-file figures.");
      return;
    }
    if (entry._scan && entry._scan.cancel) { entry._scan.state = "stopped"; entry._scan.cancel(); }
    showLoadingOverlay(entry.name, entry.size);
    updateLoadingOverlay("Too large to load whole: indexing its records...", 5);
    try {
      entry._paged = await buildRecordIndex(entry, function(frac, n) {
        updateLoadingOverlay("Indexing records... " + n.toLocaleString() + " so far", 5 + Math.round(frac * 90));
      });
      entry.parsed._totalRecords = entry._paged.records;
      await showPagedRecords(entry, 0);
    } catch (e) {
      entry._paged = null;
      showToast("Could not page through the file: " + (e && e.message || e));
    }
    hideLoadingOverlay();
  }

  // The banner of a paged file: where in the file the page is, and how to move.
  function pagedBanner(f) {
    var P = f._paged;
    var bar = document.createElement("div");
    bar.className = "vw-preview-banner vw-paged-banner";
    bar.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 16px;" +
      "background:rgba(34,211,238,0.08);border:1px solid rgba(34,211,238,0.3);border-radius:8px;margin:8px 12px;" +
      "font-family:var(--vw-sans);font-size:13px;color:var(--vw-cyan);";
    var info = document.createElement("span");
    info.id = "vw-paged-info";
    var last = Math.min(P.start + f.parsed.rows.length, P.records);
    info.textContent = "Records " + (P.start + 1).toLocaleString() + "\u2013" + last.toLocaleString() + " of " + P.records.toLocaleString() +
      ", read from the file a page at a time: it is too large to load whole in a browser. Sorting and filters apply to the page shown.";
    info.style.flex = "1 1 320px";
    bar.appendChild(info);
    var btnStyle = "padding:4px 10px;border-radius:6px;border:1px solid var(--vw-cyan);background:transparent;color:var(--vw-cyan);cursor:pointer;font-size:12px;white-space:nowrap;";
    function button(label, title, disabled, go) {
      var b = document.createElement("button");
      b.className = "vw-tbtn";
      b.textContent = label;
      b.title = title;
      b.disabled = disabled;
      b.style.cssText = btnStyle + (disabled ? "opacity:0.4;cursor:default;" : "");
      b.addEventListener("click", go);
      bar.appendChild(b);
    }
    var lastStart = Math.floor(Math.max(0, P.records - 1) / pageSize) * pageSize;
    button("\u23ee First", "First page", P.start === 0, function() { showPagedRecords(f, 0); });
    button("\u25c0 Prev", "Previous page", P.start === 0, function() { showPagedRecords(f, P.start - pageSize); });
    button("Next \u25b6", "Next page", P.start >= lastStart, function() { showPagedRecords(f, P.start + pageSize); });
    button("Last \u23ed", "Last page", P.start >= lastStart, function() { showPagedRecords(f, lastStart); });
    var go = document.createElement("input");
    go.type = "number"; go.min = 1; go.max = P.records;
    go.placeholder = "Go to record";
    go.setAttribute("aria-label", "Go to record");
    go.style.cssText = "width:120px;padding:3px 6px;border-radius:6px;border:1px solid var(--vw-border);background:var(--vw-bg);color:var(--vw-text);font-size:12px;";
    go.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      var n = parseInt(go.value, 10);
      if (n >= 1 && n <= P.records) showPagedRecords(f, n - 1);
    });
    bar.appendChild(go);
    if (searchTerm) {
      button("Find \u201c" + (searchTerm.length > 20 ? searchTerm.slice(0, 20) + "\u2026" : searchTerm) + "\u201d in the whole file",
        "Read the whole file and show the records that contain it", false, function() { findInWholeFile(f, searchTerm, regexSearch); });
    }
    return bar;
  }

  // The records of a piece of a file that starts where a record starts, as
  // their text: a line each, or for FASTA from one ">" line to the next, and
  // for FASTQ four lines.
  function splitRecords(fmt, text) {
    if (fmt === "fasta") return text.split(/\r?\n(?=>)/).filter(function(r) { return r.trim(); });
    var lines = text.split(/\r?\n/).filter(function(l) { return l.length > 0; });
    if (fmt !== "fastq") return lines;
    var out = [];
    for (var i = 0; i + 3 < lines.length; i += 4) out.push(lines.slice(i, i + 4).join("\n"));
    return out;
  }

  // Reads the whole file and shows the records that contain `term`, as a
  // table of their own, in memory: sorting and filters work on them as on
  // any file. At most FIND_MATCHES_KEPT are kept.
  async function findInWholeFile(entry, term, isRegex) {
    var test;
    try {
      var rx = isRegex ? new RegExp(term, "i") : null, low = term.toLowerCase();
      test = rx ? function(s) { return rx.test(s); } : function(s) { return s.toLowerCase().indexOf(low) >= 0; };
    } catch (e) { showToast("Not a valid regular expression: " + e.message); return; }
    var P = entry._paged, matches = [], more = false, kept = 0;
    showLoadingOverlay(entry.name, entry.size);
    try {
      // Pieces of about 8 MB, cut where the index says a record starts
      var size = entry.fileRef.size, cuts = [], last = P.offsets.length ? P.offsets[0] : size;
      for (var k = 1; k < P.offsets.length; k++) {
        if (P.offsets[k] - last >= 8 * 1024 * 1024) { cuts.push(P.offsets[k]); last = P.offsets[k]; }
      }
      cuts.push(size);
      var pieceStart = P.offsets.length ? P.offsets[0] : size;
      for (var pi = 0; pi < cuts.length && !more; pi++) {
        var text = await entry.fileRef.slice(pieceStart, cuts[pi]).text();
        var recs = splitRecords(entry.parsed.format, text);
        for (var r = 0; r < recs.length; r++) {
          if (!test(recs[r])) continue;
          if (matches.length < FIND_MATCHES_KEPT && kept < LOAD_WHOLE_LIMIT / 2) { matches.push(recs[r]); kept += recs[r].length; }
          else { more = true; break; }
        }
        pieceStart = cuts[pi];
        updateLoadingOverlay("Finding \u201c" + term + "\u201d... " + matches.length.toLocaleString() + " found", Math.round(pieceStart / size * 100));
        await new Promise(function(res) { setTimeout(res, 0); });
      }
    } catch (e) {
      hideLoadingOverlay();
      showToast("Could not search the whole file: " + (e && e.message || e));
      return;
    }
    hideLoadingOverlay();
    if (!matches.length) { showToast("\u201c" + term + "\u201d is not in the file."); return; }
    // Parsed as one file of their own, so its stats and types are theirs
    var parsed = parseFile(entry.name, P.header + matches.join("\n") + "\n");
    validateParsed(parsed, entry.name);
    matches = null;
    var label = parsed.rows.length.toLocaleString() + (more ? "+" : "") + " records containing \u201c" + term + "\u201d";
    files.push({
      name: entry.name + " \u2014 " + term, size: 0, text: null, rawPreview: "", parsed: parsed,
      truncated: false, fileRef: null, _foundIn: entry.name, _foundNote: label + (more ? " (the first " + FIND_MATCHES_KEPT.toLocaleString() + " kept)" : "")
    });
    activeTab = files.length - 1;
    searchTerm = ""; if (searchInput) searchInput.value = "";
    _cachedFile = null; _cachedAll = null; _filterCache = null; currentPage = 0;
    renderTabs(); updateToolbar(); renderView(); updateFooter(files[activeTab]);
    showToast(label + " from " + entry.name + (more ? "; the first " + FIND_MATCHES_KEPT.toLocaleString() + " are shown" : ""));
  }

  // ── Charts for the whole file ─────────────────────────────────
  // The full-file pass gives every piece of whole records to the parser the
  // preview uses, and keeps for the charts only: exact counts by chromosome,
  // feature type and position (in POSITION_BIN bins), a VCF's variant types,
  // and a uniform sample of records (CHART_SAMPLE) for the distributions.
  var CHART_SAMPLE = 10000;
  // A VCF's site columns (CHROM to INFO): all the whole-file pass needs. A
  // file with thousands of samples (1000 Genomes: 2,504) would otherwise be
  // split into every genotype and keep them for the chart sample, which ran
  // the page out of memory.
  var VCF_SITE = 8;
  function vcfSiteText(text) {
    var out = [], at = 0;
    while (at < text.length) {
      var nl = text.indexOf("\n", at), end = nl === -1 ? text.length : nl, cut = at;
      for (var k = 0; k < VCF_SITE && cut !== -1 && cut < end; k++) { cut = text.indexOf("\t", cut) ; if (cut === -1 || cut >= end) { cut = -1; break; } cut++; }
      out.push(text.substring(at, cut === -1 ? end : cut - 1));
      at = end + 1;
    }
    return out.join("\n") + (text.charAt(text.length - 1) === "\n" ? "\n" : "");
  }
  var MAX_QUALITY_POSITIONS = 50000;
  var POSITION_BIN = 5000;
  // Starts of VCF, GFF and SAM are 1-based; BED's are 0-based.
  var CHART_LAYOUT = {
    vcf: { chrom: 0, start: 1, end: 1, oneBased: true },
    bed: { chrom: 0, start: 1, end: 2 },
    gff: { chrom: 0, start: 3, end: 4, type: 2, oneBased: true },
    sam: { chrom: 2, start: 3, end: 3, oneBased: true }
  };
  function chartAccumulator(f) {
    var fmt = f.parsed.format, layout = CHART_LAYOUT[fmt];
    var tabular = !!layout || fmt === "csv" || fmt === "tsv";
    var valueTrack = fmt === "bed" && f.parsed.subtype === "bedgraph";
    var header = null, seen = 0, sample = [], chrom = {}, allChroms = {}, types = {}, positions = {};
    var variants = { snps: 0, indels: 0, other: 0, refOnly: 0, ti: 0, tv: 0 };
    var values = {}, perBase = { sums: [], counts: [] };
    // The summary cards of the whole file (VCF's are counted below)
    var summary = fmt === "vcf" ? null : core.wholeFileSummary(f.parsed);
    function keepRow(row) {
      seen++;
      if (sample.length < CHART_SAMPLE) sample.push(row);
      else { var j = Math.floor(Math.random() * seen); if (j < CHART_SAMPLE) sample[j] = row; }
    }
    function bins(c) { return positions[c] || (positions[c] = { n: [], s: [], w: [], maxEnd: 0, any: false }); }
    // As svgPositionTrack places a row, in fine bins
    function place(r) {
      var c = String(r[layout.chrom] || "");
      if (!c || c === "*") return;
      allChroms[c] = true;
      // The charts count a VCF's variants, as its summary does
      if (fmt === "vcf" && !core.vcfHasAlt(r)) return;
      chrom[c] = (chrom[c] || 0) + 1;
      if (layout.type !== undefined) { var t = String(r[layout.type] || ""); if (t) types[t] = (types[t] || 0) + 1; }
      var st = Number(r[layout.start]), en = Number(r[layout.end]);
      if (!isFinite(st)) return;
      if (layout.oneBased) st -= 1;
      if (!isFinite(en) || en < st) en = st;
      var v = valueTrack ? Number(r[3]) : 1;
      if (isNaN(v)) return;
      var p = bins(c);
      p.any = true;
      if (en > p.maxEnd) p.maxEnd = en;
      if (!valueTrack) {
        var b = Math.floor(st / POSITION_BIN);
        p.n[b] = (p.n[b] || 0) + 1;
        return;
      }
      var b0 = Math.floor(st / POSITION_BIN), b1 = Math.floor(Math.max(st, en - 1) / POSITION_BIN);
      for (var fb = b0; fb <= b1; fb++) {
        var lo = Math.max(st, fb * POSITION_BIN), hi = Math.min(Math.max(en, st + 1), (fb + 1) * POSITION_BIN);
        var l = Math.max(1, hi - lo);
        p.s[fb] = (p.s[fb] || 0) + v * l;
        p.w[fb] = (p.w[fb] || 0) + l;
      }
    }
    function isHeader(line) {
      if (fmt === "vcf" || fmt === "gff") return line.charAt(0) === "#";
      if (fmt === "sam") return line.charAt(0) === "@";
      if (fmt === "bed") return line.charAt(0) === "#" || /^(track|browser)\b/.test(line);
      return false;
    }
    return {
      // Whole lines of the file, in order.
      lines: function(text) {
        if (!tabular || !text) return;
        if (header === null) {
          // The lines before the first record, given again with every piece
          var at = 0, first = true;
          while (at < text.length) {
            var nl = text.indexOf("\n", at);
            var line = text.substring(at, nl === -1 ? text.length : nl).replace(/\r$/, "");
            if (!((fmt === "csv" || fmt === "tsv") ? first : isHeader(line))) break;
            first = false;
            at = nl === -1 ? text.length : nl + 1;
          }
          header = text.substring(0, at);
          if (header && !/\n$/.test(header)) header += "\n";
          text = text.substring(at);
          if (!text) return;
        }
        var parsed = parseFile(f.name, fmt === "vcf" ? vcfSiteText(header + text) : header + text);
        var rows = parsed.rows;
        if (fmt === "vcf") {
          var v = vcfVariantStats(rows);
          Object.keys(variants).forEach(function(k) { variants[k] += v[k]; });
        }
        for (var i = 0; i < rows.length; i++) {
          if (layout) place(rows[i]);
          if (summary) summary.row(rows[i]);
          keepRow(rows[i]);
        }
      },
      // A FASTA line and a FASTQ read, for the summary cards.
      fastaLine: function(line) { if (summary) summary.fastaLine(line); },
      flatLine: function(line) { if (summary) summary.flatLine(line); },
      fastqRead: function(len, qual) { if (summary) summary.fastqRead(len, qual); },
      // One record's number for a distribution (FASTA and FASTQ).
      value: function(key, v) {
        if (typeof v !== "number" || isNaN(v)) return;
        var r = values[key] || (values[key] = { kept: [], seen: 0 });
        r.seen++;
        if (r.kept.length < CHART_SAMPLE) r.kept.push(v);
        else { var j = Math.floor(Math.random() * r.seen); if (j < CHART_SAMPLE) r.kept[j] = v; }
      },
      // A FASTQ quality line, for the per-base chart.
      quality: function(q) {
        var n = Math.min(q.length, MAX_QUALITY_POSITIONS);
        for (var p = 0; p < n; p++) {
          perBase.sums[p] = (perBase.sums[p] || 0) + q.charCodeAt(p) - 33;
          perBase.counts[p] = (perBase.counts[p] || 0) + 1;
        }
      },
      result: function() {
        var out = { sample: sample, sampled: seen > sample.length, records: seen, chrom: chrom, types: types,
          positions: positions, values: values, perBase: perBase, cards: summary ? summary.result() : null };
        if (fmt === "vcf") {
          out.cards = {
            "Variants": seen - variants.refOnly, "SNPs": variants.snps, "Indels": variants.indels, "Other": variants.other,
            "Ti/Tv ratio": variants.tv ? (variants.ti / variants.tv).toFixed(2) : "N/A",
            "Chromosomes": Object.keys(allChroms).length
          };
          if (variants.refOnly) out.cards["No-variant records"] = variants.refOnly;
        }
        return out;
      }
    };
  }

  // The text of an open file, piece by piece: { next() -> { text, done, frac } }.
  // A compressed file is read through its decompressor, a plain one in
  // slices decoded as one stream, so no character is split between pieces.
  async function fileTextPieces(f, chunk) {
    if (f._gz) {
      // Whole-file figures of a VCF read its first eight columns
      // (VCF_SITE): a BCF's genotypes are not written for them
      var gz = await openGzText(f.fileRef);
      if (gz.sitesOnly && f.parsed.format === "vcf") gz.sitesOnly();
      return gz;
    }
    var file = f.fileRef, pos = 0, dec = new TextDecoder();
    return {
      next: async function() {
        if (pos >= file.size) return { text: dec.decode(), done: true, frac: 1 };
        var end = Math.min(pos + chunk, file.size);
        var buf = await file.slice(pos, end).arrayBuffer();
        pos = end;
        return { text: dec.decode(new Uint8Array(buf), { stream: true }), done: false, frac: pos / file.size };
      },
      cancel: function() { pos = file.size; }
    };
  }

  // ── Full-file streaming stats engine ─────────────────────────
  function streamFullFileStats(f, onProgress, onComplete, onError) {
    var fileRef = f.fileRef;
    var fmt = f.parsed.format;
    var colCount = f.parsed.columns.length;
    var colTypes = f.parsed.colTypes;
    var CHUNK_SIZE = 8 * 1024 * 1024; // 8 MB chunks
    var fileSize = fileRef.size;
    var offset = 0;
    var leftover = ""; // partial line from previous chunk
    var totalRows = 0;
    var headerSkipped = false;

    // A recognised table's plot columns (volcano, Manhattan, QQ)
    var plotKnown = (fmt === "csv" || fmt === "tsv") && Plots && f._recognised !== "off" ? Plots.recognise(f.parsed.columns, colTypes) : null;
    var plotRows = plotKnown ? Plots.collector(plotKnown) : null;

    // Per-column accumulators
    var colStats = [];
    for (var ci = 0; ci < colCount; ci++) {
      colStats.push({
        count: 0,
        numCount: 0,
        sum: 0,
        mean: 0, // running mean and sum of squared differences (Welford),
        m2: 0,   // so large coordinates keep their variance
        min: Infinity,
        max: -Infinity,
        // Reservoir sample for median approximation (keep 10000)
        reservoir: [],
        reservoirMax: 10000,
        uniq: core.distinctCounter(20e6) // at most 20M characters kept per column
      });
    }

    // Determine line parser based on format
    function isHeaderLine(line) {
      if (fmt === "vcf" || fmt === "gff") return line.charAt(0) === "#";
      if (fmt === "sam") return line.charAt(0) === "@";
      if (fmt === "fasta") return line.charAt(0) === ">";
      if (fmt === "fastq") return false; // handled differently
      // BED and its kinds: comments and UCSC track / browser lines
      if (fmt === "bed") return line.charAt(0) === "#" || /^(track|browser)(\s|$)/.test(line);
      return false;
    }

    function getDelimiter() {
      if (fmt === "csv") return ",";
      if (fmt === "tsv" || fmt === "vcf" || fmt === "bed" || fmt === "gff" || fmt === "sam") return "\t";
      return detectDelimiter(leftover || "");
    }

    var delim = getDelimiter();
    var isFasta = (fmt === "fasta");
    var isFastq = (fmt === "fastq");
    var fastqLineInRecord = 0; // 0=header, 1=seq, 2=plus, 3=qual
    var fastqSeqLen = 0;
    var fastaSeqLen = 0, fastaGc = 0, fastaAt = 0, fastaOpen = false;
    var charts = chartAccumulator(f);
    // Each column by its name: the FASTA and FASTQ readers give
    // [id, description, length, (gc_pct,) sequence] and
    // [id, length, avg_qual, sequence, quality].
    function columnOf(name) { return f.parsed.columns.indexOf(name); }
    var COL = {
      id: columnOf("id"), description: columnOf("description"), length: columnOf("length"),
      gc: columnOf("gc_pct"), avgQual: columnOf("avg_qual"), sequence: columnOf("sequence"), quality: columnOf("quality")
    };
    function finishFasta() {
      accumulateValue(COL.length, fastaSeqLen);
      if (fastaGc + fastaAt > 0) {
        var gcPct = Math.round(fastaGc / (fastaGc + fastaAt) * 1000) / 10;
        accumulateValue(COL.gc, gcPct);
        charts.value("gc", fastaGc / (fastaGc + fastaAt) * 100);
      }
      countValue(COL.sequence);
      charts.value("length", fastaSeqLen);
      totalRows++;
    }

    function processLine(line) {
      if (!line) return;

      // FASTA: special handling — track sequence lengths
      if (isFasta) {
        charts.fastaLine(line);
        if (line.charAt(0) === ">") {
          if (fastaOpen) finishFasta(); // also a record with no sequence
          fastaOpen = true;
          fastaSeqLen = 0; fastaGc = 0; fastaAt = 0;
          var fastaHeader = line.substring(1);
          accumulateValue(COL.id, fastaHeader.split(/\s/)[0]);
          accumulateValue(COL.description, fastaHeader);
        } else {
          fastaOpen = true;
          fastaSeqLen += line.length;
          for (var gi = 0; gi < line.length; gi++) {
            var ch = line.charCodeAt(gi) | 32; // lower case
            if (ch === 103 || ch === 99) fastaGc++; // g c
            else if (ch === 97 || ch === 116 || ch === 117) fastaAt++; // a t u
          }
        }
        return;
      }

      // FASTQ: 4-line records
      if (isFastq) {
        if (fastqLineInRecord === 0) {
          // header line
          if (line.charAt(0) === "@") {
            accumulateValue(COL.id, line.substring(1).split(/\s/)[0]);
          }
        } else if (fastqLineInRecord === 1) {
          // sequence
          accumulateValue(COL.sequence, line);
          accumulateValue(COL.length, line.length);
          charts.value("length", line.length);
          fastqSeqLen = line.length;
        } else if (fastqLineInRecord === 3) {
          // quality
          countValue(COL.quality);
          // Mean quality, as the table's avg_qual (one decimal)
          var qSum = 0;
          for (var qi = 0; qi < line.length; qi++) qSum += line.charCodeAt(qi) - 33;
          var meanQ = line.length > 0 ? qSum / line.length : 0;
          accumulateValue(COL.avgQual, Math.round(meanQ * 10) / 10);
          charts.value("quality", meanQ);
          charts.quality(line);
          charts.fastqRead(fastqSeqLen, line);
          totalRows++;
        }
        fastqLineInRecord = (fastqLineInRecord + 1) % 4;
        return;
      }

      // GenBank and EMBL: the summary reads them; they are not tables
      if (fmt === "genbank") {
        charts.flatLine(line);
        return;
      }

      // Tabular formats: split by delimiter
      if (!headerSkipped && (fmt === "csv" || fmt === "tsv") && !f.parsed.noHeader) {
        headerSkipped = true;
        return; // skip header row
      }
      if (isHeaderLine(line)) return;

      // CSV cells may be quoted and hold commas
      var fields = fmt === "csv" ? splitCsvLine(line, ",") : fmt === "vcf" ? line.split(delim, VCF_SITE) : line.split(delim);
      if (fmt === "sam" && fields.length > 12) fields = fields.slice(0, 11).concat(fields.slice(11).join(" "));
      totalRows++;
      if (plotRows) plotRows.row(fields);

      for (var ci = 0; ci < Math.min(fields.length, colCount); ci++) {
        var raw = fields[ci];
        if (colTypes[ci] === "num") {
          var num = parseFloat(raw);
          if (!isNaN(num)) accumulateValue(ci, num);
        } else {
          accumulateValue(ci, raw);
        }
      }
    }

    // A value seen, without keeping it (a whole sequence or quality string).
    function countValue(ci) {
      if (ci >= 0 && ci < colStats.length) { colStats[ci].count++; colStats[ci].onlyCounted = true; }
    }

    function accumulateValue(ci, val) {
      if (ci < 0 || ci >= colStats.length) return;
      var cs = colStats[ci];
      cs.count++;

      if (typeof val === "number" && !isNaN(val)) {
        cs.numCount++;
        cs.sum += val;
        var delta = val - cs.mean;
        cs.mean += delta / cs.numCount;
        cs.m2 += delta * (val - cs.mean);
        if (val < cs.min) cs.min = val;
        if (val > cs.max) cs.max = val;

        // Reservoir sampling for median
        if (cs.reservoir.length < cs.reservoirMax) {
          cs.reservoir.push(val);
        } else {
          var j = Math.floor(Math.random() * cs.numCount);
          if (j < cs.reservoirMax) cs.reservoir[j] = val;
        }
      }

      cs.uniq.add(val);
    }

    async function readAll() {
      var src = await fileTextPieces(f, CHUNK_SIZE);
      for (;;) {
        var piece = await src.next();
        var text = leftover + piece.text;
        if (!piece.done) {
          // Keep the incomplete last line for the next piece
          var lastNl = text.lastIndexOf("\n");
          if (lastNl === -1) { leftover = text; continue; }
          leftover = text.substring(lastNl + 1);
          text = text.substring(0, lastNl + 1);
        } else {
          leftover = "";
        }
        var lines = text.split("\n");
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i];
          if (ln.length > 0 && ln.charAt(ln.length - 1) === "\r") ln = ln.substring(0, ln.length - 1);
          if (ln.length > 0) processLine(ln);
        }
        charts.lines(text);
        var pct = Math.round(piece.frac * 100);
        onProgress((f._gz ? "Streaming... " + pct + "% of the compressed file" : "Streaming... " + Math.round(piece.frac * fileSize / (1024 * 1024)) + " / " + Math.round(fileSize / (1024 * 1024)) + " MB") +
          " — " + totalRows.toLocaleString() + " rows", pct);
        if (piece.done) break;
        // Let the page paint between pieces
        await new Promise(function(r) { setTimeout(r, 0); });
      }
      // Finish last FASTA sequence
      if (isFasta && fastaSeqLen > 0) finishFasta();
      finalize();
    }

    function finalize() {
      // Compute final stats per column
      var results = {
        totalRows: totalRows,
        fileSize: fileSize,
        columns: []
      };
      results.charts = charts.result();
      // GenBank and EMBL are read for the summary only: there are no rows
      results.notTable = fmt === "genbank";
      if (plotRows) results.charts.plots = plotRows.result();
      // A VCF's FORMAT and sample columns are counted, not summarised
      if (fmt === "vcf") for (var vc = VCF_SITE; vc < colStats.length; vc++) { colStats[vc].count = totalRows; colStats[vc].onlyCounted = true; }
      for (var ci = 0; ci < colStats.length; ci++) {
        var cs = colStats[ci];
        var col = {
          name: f.parsed.columns[ci],
          type: colTypes[ci],
          count: cs.count,
          unique: cs.onlyCounted ? undefined : cs.uniq.result()
        };
        if (cs.numCount > 0) {
          col.numCount = cs.numCount;
          col.sum = cs.sum;
          col.mean = cs.mean;
          col.min = cs.min;
          col.max = cs.max;
          col.variance = Math.max(0, cs.m2 / cs.numCount);
          col.stdev = Math.sqrt(col.variance);
          // Approximate median from reservoir
          if (cs.reservoir.length > 0) {
            cs.reservoir.sort(function(a, b) { return a - b; });
            var mid = Math.floor(cs.reservoir.length / 2);
            col.median = cs.reservoir.length % 2 === 0
              ? (cs.reservoir[mid - 1] + cs.reservoir[mid]) / 2
              : cs.reservoir[mid];
          }
        }
        results.columns.push(col);
      }
      onProgress("Complete — " + totalRows.toLocaleString() + " rows analyzed", 100);
      onComplete(results);
    }

    // Start
    onProgress("Starting stream...", 0);
    readAll().catch(function(e) {
      // also a failure while the view is drawn again with the results
      if (window.console) console.error(e);
      var problem = e && e.message || String(e);
      onProgress("Stopped: " + problem, 100);
      if (onError) onError(problem);
    });
  }

  // opts.exact: every value is in memory, so medians are exact and the
  // table is headed "Column stats" (a file that loaded whole).
  function renderFullStatsResults(container, stats, columns, colTypes, opts) {
    var exact = !!(opts && opts.exact);
    container.innerHTML = "";
    if (stats.notTable) {
      var note = document.createElement("div");
      note.className = "vw-fullstats-note";
      note.style.cssText = "margin:12px 0 0;font-size:13px;color:var(--vw-text-dim);font-family:var(--vw-sans);";
      note.textContent = "Whole file read (" + formatBytes(stats.fileSize) + "): the figures and the charts above that say so cover all of it. " +
        "Per-column figures (count, unique, min, max) are not worked out for GenBank and EMBL files, which are not tables.";
      container.appendChild(note);
      return;
    }
    var header = document.createElement("div");
    header.style.cssText = "margin:" + (exact ? "0" : "12px") + " 0 8px;font-size:13px;font-weight:600;color:var(--vw-accent);font-family:var(--vw-sans);";
    header.textContent = (exact ? "Column stats — " : "Full-File Stats — ") + stats.totalRows.toLocaleString() + " total rows (" + formatBytes(stats.fileSize) + ")";
    container.appendChild(header);

    var table = document.createElement("table");
    table.style.cssText = "width:100%;border-collapse:collapse;font-family:var(--vw-mono);font-size:12px;";
    var thead = document.createElement("thead");
    var htr = document.createElement("tr");
    var heads = ["Column", "Type", "Count", "Unique", "Min", "Max", "Mean", "Median", "SD (population)"];
    heads.forEach(function(h) {
      var th = document.createElement("th");
      th.textContent = h;
      th.style.cssText = "text-align:left;padding:4px 8px;border-bottom:2px solid var(--vw-border);color:var(--vw-text-dim);font-size:12px;";
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    var tbody = document.createElement("tbody");
    stats.columns.forEach(function(col) {
      var tr = document.createElement("tr");
      tr.style.borderBottom = "1px solid var(--vw-border)";
      var vals = [
        col.name,
        col.type,
        col.count ? col.count.toLocaleString() : "-",
        col.unique !== undefined ? String(col.unique) : "-",
        col.min !== undefined && col.min !== Infinity ? formatStatNum(col.min) : "-",
        col.max !== undefined && col.max !== -Infinity ? formatStatNum(col.max) : "-",
        col.mean !== undefined ? formatStatNum(col.mean) : "-",
        col.median !== undefined ? formatStatNum(col.median) + (exact ? "" : " ~") : "-",
        col.stdev !== undefined ? formatStatNum(col.stdev) : "-"
      ];
      vals.forEach(function(v, i) {
        var td = document.createElement("td");
        td.textContent = v;
        td.setAttribute("data-label", heads[i]); // shown beside it on a phone
        if (v === "-") td.className = "vw-none";
        td.style.cssText = "padding:3px 8px;color:var(--vw-text);";
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    container.appendChild(table);

    var note = document.createElement("div");
    note.style.cssText = "font-size:12px;color:var(--vw-text-muted);margin-top:6px;font-family:var(--vw-sans);";
    note.textContent = exact
      ? "Worked out from every row of the file. The standard deviation divides by n (population SD; R's sd() and pandas' std() divide by n \u2212 1)."
      : "Median values marked with ~ are approximated via reservoir sampling (10,000 samples). The standard deviation divides by n (population SD; R's sd() and pandas' std() divide by n \u2212 1).";
    container.appendChild(note);
  }

  // The same figures as streamFullFileStats, from rows already in memory
  // (a file that loaded whole). Medians are exact.
  function columnStatsFromRows(f) {
    var rows = f.parsed.rows, columns = f.parsed.columns, colTypes = f.parsed.colTypes || [];
    var result = { totalRows: rows.length, fileSize: f.size || 0, columns: [] };
    for (var ci = 0; ci < columns.length; ci++) {
      var count = 0, nums = [], sum = 0, min = Infinity, max = -Infinity;
      var uniq = core.distinctCounter(Infinity); // the values are in memory already
      for (var ri = 0; ri < rows.length; ri++) {
        var v = rows[ri] ? rows[ri][ci] : undefined;
        if (v === undefined || v === null || v === "") continue;
        count++;
        if (colTypes[ci] === "num") {
          var n = typeof v === "number" ? v : parseFloat(v);
          if (!isNaN(n)) {
            nums.push(n); sum += n;
            if (n < min) min = n;
            if (n > max) max = n;
          }
        }
        uniq.add(v);
      }
      var col = { name: columns[ci], type: colTypes[ci], count: count, unique: uniq.result() };
      if (nums.length > 0) {
        col.numCount = nums.length;
        col.sum = sum;
        var moments = core.meanAndVariance(nums);
        col.mean = moments.mean;
        col.min = min;
        col.max = max;
        col.variance = moments.variance;
        col.stdev = Math.sqrt(col.variance);
        nums.sort(function(a, b) { return a - b; });
        var mid = Math.floor(nums.length / 2);
        col.median = nums.length % 2 === 0 ? (nums[mid - 1] + nums[mid]) / 2 : nums[mid];
      }
      result.columns.push(col);
    }
    return result;
  }

  function formatStatNum(n) {
    if (n === undefined || n === null) return "-";
    if (Number.isInteger(n) && Math.abs(n) < 1e9) return n.toLocaleString();
    if (Math.abs(n) < 0.001 && n !== 0) return n.toExponential(3);
    if (Math.abs(n) >= 1e6) return n.toExponential(3);
    return n.toFixed(Math.abs(n) < 10 ? 3 : 1);
  }

  function updateSummaryCacheFromFullStats(f, stats) {
    // Replace the partial summary cache with full-file stats
    f.parsed._summaryCache = stats.columns.map(function(col) {
      if (col.numCount > 0) {
        return {
          text: "\u03bc" + formatStatNum(col.mean),
          title: "Full file — Min: " + formatStatNum(col.min) + " Max: " + formatStatNum(col.max) +
            " Mean: " + formatStatNum(col.mean) + " Stdev: " + formatStatNum(col.stdev) +
            " Median~: " + formatStatNum(col.median) + " n=" + col.numCount.toLocaleString() + "/" + stats.totalRows.toLocaleString(),
          type: "num"
        };
      } else if (col.type === "seq") {
        return { text: "seq", title: "", type: "seq" };
      } else {
        var uLabel = typeof col.unique === "string" ? col.unique : (col.unique > 100 ? "100+" : col.unique);
        return { text: uLabel + " uniq", title: col.unique + " unique values in " + stats.totalRows.toLocaleString() + " rows (full file)", type: "text" };
      }
    });
  }

  // pick, when given, lets a click on a bar show its records in the table:
  // { value: row -> number } for a histogram, { label: row -> text } for bars
  // and slices; null or NaN for a record the chart leaves out.
  function addChartCard(container, title, svgNode, span, pick) {
    var card = document.createElement("div");
    card.className = "vw-stat-card";
    // span "full": the whole row, whatever the number of grid columns
    card.style.gridColumn = span === "full" ? "1 / -1" : "span " + (span || 2);
    card.innerHTML = '<div class="vw-stat-label">' + escapeHtml(title) + '</div>';
    // Fill the card: scale with it, up to 1.35 times the drawn size (the
    // width/height attributes stay, for Save PNG and screenshots)
    // A chart with nothing to draw is a line of text ("(no positions)")
    var drawn = svgNode.nodeType === 1;
    var w0 = drawn ? parseFloat(svgNode.getAttribute("width")) : 0, h0 = drawn ? parseFloat(svgNode.getAttribute("height")) : 0;
    if (w0 > 0 && h0 > 0) {
      if (!svgNode.getAttribute("viewBox")) svgNode.setAttribute("viewBox", "0 0 " + w0 + " " + h0);
      svgNode.style.width = "100%";
      svgNode.style.height = "auto";
      svgNode.style.maxWidth = Math.round(w0 * 1.35) + "px";
      svgNode.style.display = "block";
      svgNode.style.margin = "0 auto";
    }
    card.appendChild(svgNode);
    // Save: PNG at twice or four times the size, or SVG to edit
    var saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "vw-chart-save";
    saveBtn.textContent = "Save \u25be";
    saveBtn.title = "Save this chart as a PNG picture or as SVG";
    var chartName = title.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();
    core.saveMenu(saveBtn, function() {
      var svg = card.querySelector("svg");
      if (!svg) return [];
      return core.pngChoices(function(scale) { saveSingleChartPng(svg, chartName, scale); }).concat([{ label: "SVG (to edit)", run: function() { saveChartSvg(svg, chartName); } }]);
    });
    card.appendChild(saveBtn);
    if (pick) pickable(svgNode, title, pick);
    var scope = /\(([^()]*)\)\s*$/.exec(title);
    addAbout(card, Metrics && Metrics.aboutChart(title), scope ? scope[1].charAt(0).toUpperCase() + scope[1].slice(1) : "The records loaded", true);
    container.appendChild(card);
  }

  // ── Recognised tables ─────────────────────────────────────────
  // Differential expression results get a volcano and an MA plot, GWAS
  // results a Manhattan and a QQ plot. A note says which columns led to the
  // guess, with the thresholds to change and a way to turn the plots off.
  function addRecognisedPlots(container, f, known, scopeNote, wholeFile) {
    var o = f._plotOptions = f._plotOptions || { alpha: 0.05, lfc: 1 };
    var cols = known.cols, columns = f.parsed.columns;
    // the whole file's columns once Compute Full-File Stats has read them
    var src = wholeFile || Plots.fromRows(f.parsed.rows, cols);
    var note = document.createElement("div");
    note.className = "vw-stat-card vw-recognised";
    note.style.gridColumn = "1 / -1";
    var text = document.createElement("p");
    text.textContent = (known.kind === "de" ? "This table looks like differential expression results" : "This table looks like GWAS results") +
      ", from " + known.why + ". The plots below follow from that; they are a first look, not a finding.";
    note.appendChild(text);
    var controls = document.createElement("div");
    controls.className = "vw-recognised-controls";
    var number = function(label, key, step) {
      var l = document.createElement("label"), input = document.createElement("input");
      l.textContent = label + " ";
      input.type = "number"; input.step = step; input.value = o[key]; input.min = "0";
      input.addEventListener("change", function() { var v = Number(input.value); if (isFinite(v) && v >= 0) { o[key] = v; renderView(); } });
      l.appendChild(input);
      controls.appendChild(l);
    };
    if (known.kind === "de") {
      number((cols.adjusted ? "Adjusted p below" : "p below"), "alpha", "0.01");
      number("|log2 fold change| at least", "lfc", "0.5");
    }
    var off = document.createElement("button");
    off.type = "button";
    off.className = "vw-tbtn";
    off.textContent = "Not this kind of table";
    off.addEventListener("click", function() { f._recognised = "off"; renderView(); });
    controls.appendChild(off);
    note.appendChild(controls);
    if (f.truncated && !wholeFile) {
      var partial = document.createElement("p");
      partial.className = "vw-recognised-partial";
      partial.textContent = "These plots cover the records loaded. Compute Full-File Stats, at the end of this page, draws them from the whole file.";
      note.appendChild(partial);
    }
    container.appendChild(note);

    var name = function(d) {
      var g = src.name(d.i);
      return (g ? String(g) + "  " : "") + (d.p !== undefined ? "p = " + Number(d.p).toPrecision(3) : "");
    };
    // a point opens its row in the table, when that row is loaded
    var pick = function(d) { if (d.row >= 0) openAtRow(activeTab, d.row); };
    var w = chartWidth(560);
    if (known.kind === "de") {
      var v = Plots.volcano(src, o);
      var labels = Plots.topRows(v.points, 10).map(function(d) { return { x: d.x, y: d.y, text: String(src.name(d.i) || "") }; });
      var pLabel = cols.adjusted ? "adjusted p" : "p";
      addCanvasCard(container, "Volcano Plot" + scopeNote, {
        points: v.points, xLabel: "log2 fold change (" + columns[cols.lfc] + ")", yLabel: "\u2212log10 " + pLabel + " (" + columns[cols.p] + ")", yFromZero: true,
        hlines: [[-Math.log10(o.alpha), pLabel + " = " + o.alpha]], vlines: o.lfc > 0 ? [[-o.lfc], [o.lfc]] : [], labels: labels, name: name, pick: pick,
        summary: "Volcano plot: " + v.counts.up + " up, " + v.counts.down + " down, " + v.counts.ns + " not significant"
      }, w, 340, [["Up", v.counts.up], ["Down", v.counts.down], ["Not significant", v.counts.ns], ["Left out (NA)", v.counts.missing]]);
      if (cols.mean >= 0) {
        var m = Plots.ma(src, cols.meanLog, { alpha: o.alpha });
        addCanvasCard(container, "MA Plot" + scopeNote, {
          points: m.points, xLabel: (cols.meanLog ? "" : "log10 ") + columns[cols.mean], yLabel: "log2 fold change", hlines: [[0, ""]], name: name, pick: pick,
          summary: "MA plot of " + m.points.length + " genes"
        }, w, 300, [["Significant up", m.counts.up], ["Significant down", m.counts.down], ["Left out", m.counts.missing]]);
      }
    } else {
      var man = Plots.manhattan(src);
      addCanvasCard(container, "Manhattan Plot" + scopeNote, {
        points: man.points, xLabel: "Chromosome", yLabel: "\u2212log10 p", yFromZero: true, xMin: 0,
        xTicks: man.chroms.map(function(c) { return [(c.start + c.end) / 2, c.name.replace(/^chr/i, "")]; }),
        hlines: [[-Math.log10(5e-8), "5\u00d710\u207b\u2078"], [5, "10\u207b\u2075"]], name: name, pick: pick,
        summary: "Manhattan plot: " + man.genomeWide + " variants below 5e-8"
      }, w, 320, [["p < 5\u00d710\u207b\u2078", man.genomeWide], ["p < 10\u207b\u2075", man.suggestive], ["Left out", man.missing]]);
      var q = Plots.qq(src);
      addCanvasCard(container, "QQ Plot" + scopeNote, {
        points: q.points.map(function(d) { return { x: d.x, y: d.y, group: "one" }; }), xLabel: "Expected \u2212log10 p", yLabel: "Observed \u2212log10 p",
        yFromZero: true, xMin: 0, diagonal: true, summary: "QQ plot, lambda " + q.lambda.toFixed(3)
      }, Math.min(w, 380), 320, [["\u03bb (genomic inflation)", Number.isFinite(q.lambda) ? q.lambda.toFixed(3) : "N/A"], ["p-values", q.n]]);
    }
  }

  // A canvas plot in a card, with its figures under it and a Save PNG
  function addCanvasCard(container, title, spec, width, height, figures) {
    var canvas = Plots.draw(spec, width, height);
    var redraw = function(scale) { return Plots.draw(Object.assign({}, spec, { dpr: scale }), width, height); };
    var card = document.createElement("div");
    card.className = "vw-stat-card";
    card.style.gridColumn = "span 3";
    var label = document.createElement("div");
    label.className = "vw-stat-label";
    label.textContent = title;
    card.appendChild(label);
    card.appendChild(canvas);
    var list = document.createElement("dl");
    list.className = "vw-plot-figures";
    (figures || []).forEach(function(fg) {
      var dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = fg[0];
      dd.textContent = typeof fg[1] === "number" ? fg[1].toLocaleString("en-US") : fg[1];
      list.appendChild(dt);
      list.appendChild(dd);
    });
    card.appendChild(list);
    var save = document.createElement("button");
    save.type = "button";
    save.className = "vw-chart-save";
    save.textContent = "Save \u25be";
    save.title = "Save this plot as a PNG picture";
    // drawn again at the size asked for
    card._plot = redraw;
    core.saveMenu(save, core.pngChoices(function(scale) {
      redraw(scale).toBlob(function(b) {
        if (b) downloadBlob(b, title.replace(/\s*\(.*$/, "").replace(/[^a-zA-Z0-9]+/g, "_").toLowerCase() + (scale > 2 ? "_large" : "") + ".png");
      });
    }));
    card.appendChild(save);
    addAbout(card, Metrics && Metrics.aboutChart(title), (/\(([^()]*)\)\s*$/.exec(title) || [0, "The records loaded"])[1], true);
    container.appendChild(card);
  }

  // ── Chart to table ────────────────────────────────────────────
  // A bar's records, the same ones the bar counts (the histogram's own rule
  // finds each value's bar), shown in the table with a note saying so.
  function pickable(svg, title, pick) {
    if (!svg || svg.nodeType !== 1) return;
    var marks = svg.querySelectorAll(pick.value ? "[data-bin]" : "[data-label]");
    if (!marks.length) return;
    var chart = title.replace(/\s*\(.*$/, "");
    var nameOf = function(m) { var t = m.querySelector("title"); return t ? t.textContent.replace(/: [\d,.]+( \([^)]*\))?$/, "") : ""; };
    marks.forEach(function(m) {
      m.classList.add("vw-pickable");
      m.setAttribute("tabindex", "0");
      m.setAttribute("role", "button");
      m.setAttribute("aria-label", chart + ", " + (m.querySelector("title") || { textContent: "" }).textContent + ": show these records in the table");
    });
    var show = function(m) {
      var f = files[activeTab];
      if (!f) return;
      var test;
      if (pick.value) {
        var h = JSON.parse(svg.getAttribute("data-hist")), bin = Number(m.getAttribute("data-bin"));
        test = function(r) {
          var v = pick.value(r);
          if (typeof v !== "number" || isNaN(v) || v < h.min || v > h.max) return false;
          return h.constant ? v === h.min : Math.min(Math.floor((v - h.min) / h.binW), h.bins - 1) === bin;
        };
      } else {
        var want = m.getAttribute("data-label");
        test = function(r) { var l = pick.label(r); return l !== null && l !== undefined && String(l) === want; };
      }
      var rows = f.parsed.rows, mask = new Uint8Array(rows.length), count = 0;
      for (var i = 0; i < rows.length; i++) if (test(rows[i])) { mask[i] = 1; count++; }
      var name = nameOf(m);
      if (!count) { showToast("None of the loaded records are in " + name + "."); return; }
      f.picked = { rows: rows, mask: mask, count: count, id: ++pickCount, from: "chart", label: chart + ": " + name };
      currentPage = 0;
      applyView("table");
      renderView();
    };
    svg.addEventListener("click", function(e) { var m = e.target.closest && e.target.closest(".vw-pickable"); if (m) show(m); });
    svg.addEventListener("keydown", function(e) {
      if ((e.key === "Enter" || e.key === " ") && e.target.classList && e.target.classList.contains("vw-pickable")) { e.preventDefault(); show(e.target); }
    });
  }

  // ── About this metric ─────────────────────────────────────────
  // Figures read from the header are the whole file's, however much of it
  // is loaded.
  var HEADER_FIGURES = { "Samples": 1, "Meta lines": 1, "Header lines": 1, "Columns": 1, "Comment lines": 1, "Entry": 1, "Method": 1,
    "Resolution": 1, "File size": 1, "Compressed size": 1, "Topology": 1, "Organism": 1 };
  var FOOTER_FIGURES = { "Rows (whole file)": 1, "Row groups": 1, "Written by": 1, "Compression": 1, "Encodings": 1, "Column data": 1, "Columns with empty cells": 1 };
  function figureScope(f, key) {
    if (key === "Records loaded") return "";
    if (HEADER_FIGURES[key]) return "The whole file (from its header)";
    if (f.pq && FOOTER_FIGURES[key]) return "The whole file (from its footer)";
    var b = f.bam, full = f._fullStats && f._fullStats.charts && f._fullStats.charts.cards;
    if (b && b.region) return "The region read through the index";
    if (b && b.counts && !b.counts.problem && /^(Alignments|Mapped|Unmapped|Map rate|Paired)$/.test(key)) return "The whole file: every read counted";
    if (full && key in full) return "The whole file (Compute Full-File Stats)";
    if (f._paged) return "Records " + (f._paged.start + 1).toLocaleString() + "\u2013" + (f._paged.start + f.parsed.rows.length).toLocaleString() + ", the page loaded";
    if (f.truncated) return "The first " + f.parsed.rows.length.toLocaleString() + " records, the part loaded; Compute Full-File Stats counts the whole file";
    return "The whole file";
  }

  // A ? beside a card's title opens what the figure means, how it is worked
  // out, what part of the file it covers and what it has been checked
  // against. It sits beside the title, not in it, so the title's text stays
  // the figure's name.
  var aboutCount = 0;
  function addAbout(card, info, scope, chart) {
    if (!info) return;
    var btn = document.createElement("button"), id = "vw-about-" + (++aboutCount), panel = null, span = card.style.gridColumn;
    btn.type = "button";
    btn.className = "vw-about-btn" + (chart ? " vw-about-chart" : "");
    btn.textContent = "?";
    btn.title = "How " + info.key + " is worked out";
    btn.setAttribute("aria-label", "About " + info.key);
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", id);
    btn.addEventListener("click", function() {
      if (panel) {
        panel.remove();
        panel = null;
        card.style.gridColumn = span;
        btn.setAttribute("aria-expanded", "false");
        return;
      }
      panel = document.createElement("div");
      panel.className = "vw-about";
      panel.id = id;
      var list = document.createElement("dl");
      var add = function(term, text) {
        if (!text) return;
        var dt = document.createElement("dt"), dd = document.createElement("dd");
        dt.textContent = term;
        dd.textContent = text;
        list.appendChild(dt);
        list.appendChild(dd);
      };
      add("What", info.what);
      add("Worked out", info.how);
      add("Covers", scope);
      add("Agrees with", info.checked.length ? info.checked.join("; ") : "Not yet checked against another tool");
      add("Note", info.note);
      panel.appendChild(list);
      if (info.checked.length) {
        var foot = document.createElement("p");
        foot.textContent = "Checked on test and public files: this is how BioPeek counts, not a check of this file's content.";
        panel.appendChild(foot);
      }
      card.appendChild(panel);
      if (!chart) card.style.gridColumn = "span 2";
      btn.setAttribute("aria-expanded", "true");
    });
    card.appendChild(btn);
  }

  // Chart labels are coloured by the theme (fill: var(--vw-text...)); a saved
  // image has no stylesheet, so copy each label's colour as it is drawn now,
  // and paint the theme's background behind the chart.
  // A chart's copy, saved on its own, has none of the page's CSS: colours and
  // fonts given as the theme's variables are written in as they are now
  function inlineChartColors(original, clone) {
    var src = original.querySelectorAll("*"), dst = clone.querySelectorAll("*");
    for (var i = 0; i < src.length && i < dst.length; i++) {
      var s = src[i], d = dst[i], cs = null, style = d.getAttribute("style") || "";
      var text = s.tagName === "text" || s.tagName === "tspan";
      ["fill", "stroke", "font-family"].forEach(function(a) {
        var v = d.getAttribute(a);
        if ((v && v.indexOf("var(") !== -1) || style.indexOf(a + ":") !== -1 && /var\(/.test(style) || (text && a === "fill")) {
          cs = cs || getComputedStyle(s);
          d.setAttribute(a, a === "font-family" ? cs.fontFamily : cs.getPropertyValue(a));
        }
      });
      if (style.indexOf("var(") !== -1) {
        style = style.replace(/(^|;)\s*[a-z-]+\s*:\s*[^;]*var\([^;]*/g, "$1").replace(/^;+|;+$/g, "").trim();
        if (style) d.setAttribute("style", style); else d.removeAttribute("style");
      }
    }
  }
  function saveChartSvg(svg, filename) {
    var clone = svg.cloneNode(true);
    inlineChartColors(svg, clone);
    clone.setAttribute("xmlns", SVG_NS);
    clone.removeAttribute("style");
    var bg = document.createElementNS(SVG_NS, "rect");
    bg.setAttribute("width", "100%");
    bg.setAttribute("height", "100%");
    bg.setAttribute("fill", chartBackground());
    clone.insertBefore(bg, clone.firstChild);
    downloadBlob(new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }), filename + ".svg");
  }
  function chartBackground() {
    return getComputedStyle(document.documentElement).getPropertyValue("--vw-panel").trim() || "#ffffff";
  }

  function saveSingleChartPng(svg, filename, scale) {
    var w = parseInt(svg.getAttribute("width")) || svg.getBoundingClientRect().width || 500;
    var h = parseInt(svg.getAttribute("height")) || svg.getBoundingClientRect().height || 200;
    scale = scale || 2;
    var canvas = document.createElement("canvas");
    canvas.width = w * scale;
    canvas.height = h * scale;
    var ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = chartBackground();
    ctx.fillRect(0, 0, w, h);
    var clone = svg.cloneNode(true);
    inlineChartColors(svg, clone);
    clone.setAttribute("xmlns", SVG_NS);
    var blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" });
    var url = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function() {
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      var a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = filename + (scale > 2 ? "_large" : "") + ".png";
      a.click();
    };
    img.src = url;
  }

  function renderRawView(f) {
    var raw = document.createElement("div");
    raw.className = "vw-raw";
    if (f.bam) {
      var note = document.createElement("div");
      note.className = "vw-bam-note";
      note.textContent = "A BAM file is compressed and has no text of its own. These are its header and " +
        (f.truncated ? "the loaded reads" : "reads") + ", written as SAM.";
      contentEl.appendChild(note);
    }
    var source = f.text || f.rawPreview || "";
    var lines = source.split("\n");
    var limit = Math.min(lines.length, 10000);
    var html = [];
    for (var i = 0; i < limit; i++) {
      html.push('<span class="line-num">' + (i + 1) + '</span>' + escapeHtml(lines[i]));
    }
    if (lines.length > 10000) {
      html.push('<span style="color:var(--vw-text-muted)">\n... ' + (lines.length - 10000).toLocaleString() + ' more lines ...</span>');
    }
    raw.innerHTML = html.join("\n");
    contentEl.appendChild(raw);
  }

  function renderConsoleView(f) {
    var con = document.createElement("div");
    con.className = "vw-console";
    var out = document.createElement("div");
    out.className = "vw-console-output";
    out.id = "vw-console-output";
    out.setAttribute("role", "log");
    out.setAttribute("aria-label", "Console output");
    var shown = consoleRows(f);
    out.innerHTML = '<span style="color:var(--vw-green)">BioLang Console</span>\n' +
      '<span style="color:var(--vw-text-dim)">The file is the table data (' + f.parsed.rows.length.toLocaleString() + ' rows)' +
      (shown ? '; the rows the table shows, with its filters, are filtered (' + shown.length.toLocaleString() + ')' : '') + '.</span>\n' +
      '<span style="color:var(--vw-text-dim)">Columns: ' + escapeHtml(core.uniqueNames(f.parsed.columns).join(", ")) + '</span>\n';
    con.appendChild(out);

    var snips = document.createElement("div");
    snips.className = "vw-console-snippets";
    snips.setAttribute("role", "group");
    snips.setAttribute("aria-label", "Starter lines");
    core.consoleSnippets(f.parsed.format, f.parsed.columns, f.parsed.colTypes, !!shown).forEach(function(s) {
      var b = document.createElement("button");
      b.type = "button";
      b.textContent = s.label;
      b.title = s.code + "\n(click to run; Shift+click to edit first)";
      b.addEventListener("click", function(e) {
        var input = document.getElementById("vw-console-input");
        input.value = s.code;
        if (e.shiftKey) { input.focus(); return; }
        runConsoleExpr();
      });
      snips.appendChild(b);
    });
    con.appendChild(snips);

    var inputRow = document.createElement("div");
    inputRow.className = "vw-console-input";
    var input = document.createElement("input");
    input.id = "vw-console-input";
    input.placeholder = "BioLang expression...";
    input.setAttribute("aria-label", "BioLang expression (Up and Down go through earlier lines)");
    input.addEventListener("keydown", function(e) {
      if (e.key === "Enter") runConsoleExpr();
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        var h = consoleHistory;
        if (!h.length) return;
        e.preventDefault();
        consoleAt = Math.max(0, Math.min(h.length, consoleAt + (e.key === "ArrowUp" ? -1 : 1)));
        input.value = consoleAt < h.length ? h[consoleAt] : "";
      }
    });
    var runBtn = document.createElement("button");
    runBtn.textContent = "Run";
    runBtn.addEventListener("click", runConsoleExpr);
    inputRow.appendChild(input);
    inputRow.appendChild(runBtn);
    con.appendChild(inputRow);
    contentEl.appendChild(con);

    // Pre-load the data into WASM
    injectDataIntoWasm(f, shown);
  }
  var consoleHistory = [], consoleAt = 0;

  // The rows the table shows, in its order, when its filters or search
  // leave some out (null when it shows them all)
  function consoleRows(f) {
    var items = core.sortView(describeView(f), getFilteredRows(f));
    if (items.length === f.parsed.rows.length) return null;
    return items.map(function(it) { return f.parsed.rows[it.idx]; });
  }

  function injectDataIntoWasm(f, shown) {
    loadWasm(function(err) {
      // Another tab's console may be open by now: it loads its own file
      if (files[activeTab] !== f || currentView !== "console") return;
      if (err) {
        appendConsole("Error loading WASM: " + String(err), "error");
        return;
      }
      // The parsed table as BioLang code (first 10,000 rows, for memory).
      var maxRows = Math.min(f.parsed.rows.length, 10000);
      var code = core.bioLangTable("data", f.parsed.columns, f.parsed.colTypes, f.parsed.rows, maxRows);
      if (shown) code += "\n" + core.bioLangTable("filtered", f.parsed.columns, f.parsed.colTypes, shown, 10000);
      var names = core.uniqueNames(f.parsed.columns);
      var renamed = names.filter(function(n, i) { return n !== String(f.parsed.columns[i]); });

      try {
        var result = JSON.parse(wasm.evaluate(code));
        if (result.ok) {
          appendConsole("Loaded " + maxRows.toLocaleString() + " rows into data" + (shown ? " and " + Math.min(shown.length, 10000).toLocaleString() + " into filtered" : ""), "info");
          if (renamed.length) appendConsole("Columns with a name used before are named " + renamed.join(", ") + ".", "dim");
          if (maxRows < f.parsed.rows.length || (shown && shown.length > 10000)) {
            appendConsole("(The console holds the first 10,000 rows of each, for memory; the table and Stats use all " + f.parsed.rows.length.toLocaleString() + ".)", "dim");
          }
        } else {
          appendConsole("Error loading data: " + (result.error || "unknown"), "error");
        }
      } catch (e) {
        appendConsole("Error: " + String(e), "error");
      }
    });
  }

  function runConsoleExpr() {
    var input = document.getElementById("vw-console-input");
    var expr = input.value.trim();
    if (!expr) return;
    input.value = "";
    if (consoleHistory[consoleHistory.length - 1] !== expr) consoleHistory.push(expr);
    if (consoleHistory.length > 100) consoleHistory.shift();
    consoleAt = consoleHistory.length;

    appendConsole("bl> " + expr, "cmd");

    if (!wasm) {
      appendConsole("WASM not loaded yet...", "error");
      return;
    }

    try {
      var result = JSON.parse(wasm.evaluate(expr));
      if (result.output && result.output.trim()) {
        appendConsole(result.output.trimEnd(), "out");
      }
      if (result.ok) {
        var s = result.structured;
        if (s && (s.kind === "table" || s.kind === "record")) appendConsoleResult(s, expr);
        else if (result.value && result.value !== "nil" && result.value !== "Nil") {
          appendConsole(result.value, "value");
        }
      } else {
        appendConsole(result.error || "Error", "error");
      }
    } catch (e) {
      appendConsole("Runtime error: " + String(e), "error");
    }
  }

  // A table or record result, as a table; a table also gets Chart and
  // Open as a tab
  var CONSOLE_ROWS_SHOWN = 50;
  function appendConsoleResult(s, expr) {
    var out = document.getElementById("vw-console-output");
    if (!out) return;
    var box = document.createElement("div");
    box.className = "vw-console-result";
    var columns = s.kind === "record" ? ["field", "value"] : s.columns;
    var rows = s.kind === "record" ? Object.keys(s.value).map(function(k) { return [k, s.value[k]]; }) : s.rows;
    var cell = function(v) {
      if (v === null || v === undefined) return "nil";
      if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString() : String(Math.round(v * 1e6) / 1e6);
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    };
    var table = document.createElement("table");
    table.className = "vw-console-table";
    var thead = table.createTHead().insertRow();
    columns.forEach(function(c) { var th = document.createElement("th"); th.textContent = c; thead.appendChild(th); });
    var body = table.createTBody();
    rows.slice(0, CONSOLE_ROWS_SHOWN).forEach(function(r) {
      var tr = body.insertRow();
      r.forEach(function(v) { var td = tr.insertCell(); td.textContent = cell(v); if (typeof v === "number") td.className = "num"; });
    });
    box.appendChild(table);
    if (s.kind === "table") {
      var total = s.totalRows || rows.length;
      var foot = document.createElement("div");
      foot.className = "vw-console-result-bar";
      var note = document.createElement("span");
      note.textContent = total.toLocaleString() + (total === 1 ? " row" : " rows") + " \u00d7 " + columns.length + (columns.length === 1 ? " column" : " columns") +
        (rows.length > CONSOLE_ROWS_SHOWN ? "; the first " + CONSOLE_ROWS_SHOWN + " shown" : "") + (s.truncated ? "; the console received " + rows.length.toLocaleString() : "");
      foot.appendChild(note);
      var chart = consoleChartOf(columns, rows);
      if (chart) {
        var cb = document.createElement("button");
        cb.type = "button";
        cb.textContent = "Chart";
        cb.title = chart.what;
        cb.addEventListener("click", function() {
          cb.remove();
          var holder = document.createElement("div");
          holder.className = "vw-console-chart";
          var cap = document.createElement("div");
          cap.className = "vw-console-chart-title";
          cap.textContent = chart.what;
          holder.appendChild(cap);
          holder.appendChild(chart.draw());
          box.appendChild(holder);
          holder.scrollIntoView({ block: "nearest" });
        });
        foot.appendChild(cb);
      }
      var ob = document.createElement("button");
      ob.type = "button";
      ob.textContent = "Open as a tab";
      ob.title = "The result as a CSV table in its own tab: sort, filter, chart it and save it";
      ob.addEventListener("click", function() {
        var q = function(v) { var t = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
        var csv = [columns.map(q).join(",")].concat(rows.map(function(r) { return r.map(q).join(","); })).join("\n") + "\n";
        addFile("console_result_" + (++consoleResults) + ".csv", csv.length, csv, false);
      });
      foot.appendChild(ob);
      box.appendChild(foot);
    }
    out.appendChild(box);
    out.scrollTop = out.scrollHeight;
  }
  var consoleResults = 0;

  // Which chart a result table suits: labels and one number make bars
  // (value_counts, count_by, summaries by group); one numeric column a
  // histogram; two or more a scatter of the first two
  function consoleChartOf(columns, rows) {
    if (!rows.length) return null;
    var numeric = columns.map(function(c, i) { return rows.every(function(r) { return r[i] === null || typeof r[i] === "number"; }) && rows.some(function(r) { return typeof r[i] === "number"; }); });
    var nums = [], labels = [];
    numeric.forEach(function(isNum, i) { (isNum ? nums : labels).push(i); });
    if (labels.length && nums.length && rows.length <= 60) {
      var li = labels[0], vi = nums[nums.length - 1];
      return { what: "Bars of " + columns[vi] + " by " + columns[li], draw: function() {
        var items = rows.filter(function(r) { return typeof r[vi] === "number"; }).map(function(r) { return { label: String(r[li]), value: r[vi] }; });
        return svgBarChart(items, { labelWidth: 120 });
      } };
    }
    if (nums.length >= 2) {
      var xi = nums[0], yi = nums[1];
      return { what: "Scatter of " + columns[yi] + " against " + columns[xi], draw: function() {
        var pts = [];
        rows.forEach(function(r) { if (typeof r[xi] === "number" && typeof r[yi] === "number" && isFinite(r[xi]) && isFinite(r[yi])) pts.push({ x: r[xi], y: r[yi] }); });
        return Plots.draw({ points: pts, xLabel: columns[xi], yLabel: columns[yi], summary: "Scatter of " + columns[yi] + " against " + columns[xi] + ": " + pts.length + " points" }, Math.min(640, chartWidth(640)), 320);
      } };
    }
    if (nums.length === 1) {
      var ni = nums[0];
      return { what: "Histogram of " + columns[ni], draw: function() { return svgHistogram(rows.map(function(r) { return r[ni]; }), { label: columns[ni] }); } };
    }
    return null;
  }

  function appendConsole(text, type) {
    var out = document.getElementById("vw-console-output");
    if (!out) return;
    var colors = { cmd: "var(--vw-cyan)", out: "var(--vw-text)", value: "var(--vw-green)", error: "var(--vw-red)", info: "var(--vw-accent)", dim: "var(--vw-text-muted)" };
    var span = document.createElement("span");
    span.style.color = colors[type] || colors.out;
    span.textContent = text;
    out.appendChild(span);
    out.appendChild(document.createTextNode("\n"));
    out.scrollTop = out.scrollHeight;
  }

  // ── Motif highlighting ─────────────────────────────────────────
  function colorSequenceWithMotif(seq, pattern) {
    if (!seqColorEnabled) return escapeHtml(seq);
    try {
      var re = new RegExp(pattern, "gi");
    } catch (e) {
      return colorSequence(seq); // invalid regex, fallback
    }
    // Find all motif match ranges
    var matches = [];
    var m;
    while ((m = re.exec(seq)) !== null) {
      matches.push({ start: m.index, end: m.index + m[0].length });
      if (m[0].length === 0) break; // prevent infinite loop on zero-length match
    }
    if (!matches.length) return colorSequence(seq);

    var parts = [];
    var mi = 0;
    for (var i = 0; i < seq.length; i++) {
      var inMotif = false;
      while (mi < matches.length && matches[mi].end <= i) mi++;
      if (mi < matches.length && i >= matches[mi].start && i < matches[mi].end) inMotif = true;

      var c = seq.charAt(i).toUpperCase();
      var ntClass = (c === "A" || c === "T" || c === "C" || c === "G" || c === "U" || c === "N")
        ? ' class="nt-' + (c === "U" ? "T" : c) + '"' : "";
      if (inMotif) {
        parts.push('<span' + ntClass + ' style="background:rgba(52,211,153,0.3);border-radius:2px">' + htmlChar(seq.charAt(i)) + '</span>');
      } else {
        parts.push(ntClass ? '<span' + ntClass + '>' + seq.charAt(i) + '</span>' : htmlChar(seq.charAt(i)));
      }
    }
    return parts.join("");
  }

  // ── Go to row ─────────────────────────────────────────────────
  function showGotoRow(rows, selectRow) {
    var existing = document.querySelector(".vw-goto-overlay");
    if (existing) { existing.remove(); return; }

    var overlay = document.createElement("div");
    overlay.className = "vw-goto-overlay";
    overlay.innerHTML = '<div style="font-size:13px;color:var(--vw-text-dim);margin-bottom:8px">Go to row (1–' + rows.length + ')</div>';
    var inp = document.createElement("input");
    inp.type = "number";
    inp.min = 1;
    inp.max = rows.length;
    inp.placeholder = "Row number...";
    inp.addEventListener("keydown", function(e) {
      if (e.key === "Enter") {
        var n = parseInt(inp.value);
        if (n >= 1 && n <= rows.length) {
          selectRow(n - 1);
          overlay.remove();
        }
      } else if (e.key === "Escape") {
        overlay.remove();
      }
    });
    overlay.appendChild(inp);
    document.body.appendChild(overlay);
    inp.focus();

    // Close on click outside
    function closeOverlay(ev) {
      if (!overlay.contains(ev.target)) {
        overlay.remove();
        document.removeEventListener("mousedown", closeOverlay);
      }
    }
    setTimeout(function() { document.addEventListener("mousedown", closeOverlay); }, 0);
  }

  // ── Export bookmarked rows ────────────────────────────────────
  function exportBookmarked(f) {
    var bms = bookmarkedRows[activeTab];
    if (!bms || bms.size === 0) {
      tellUser("No bookmarked rows", "Click the ☆ star beside a row to bookmark it, then export.");
      return;
    }
    var lines = [f.parsed.columns.join("\t")];
    bms.forEach(function(idx) {
      if (f.parsed.rows[idx]) lines.push(f.parsed.rows[idx].join("\t"));
    });
    var blob = new Blob([lines.join("\n")], { type: "text/tab-separated-values" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = f.name.replace(/\.[^.]+$/, "") + "_bookmarked.tsv";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  // ── Feature 1: Sparkline generator ────────────────────────────
  function svgSparkline(values, w, h, color) {
    w = w || 50; h = h || 16; color = color || "#a78bfa";
    if (!values || values.length < 2) return null;
    var min = Infinity, max = -Infinity;
    for (var i = 0; i < values.length; i++) {
      if (values[i] < min) min = values[i];
      if (values[i] > max) max = values[i];
    }
    if (min === max) max = min + 1;
    var range = max - min;
    var step = w / (values.length - 1);
    var pts = [];
    for (var i = 0; i < values.length; i++) {
      pts.push((i * step).toFixed(1) + "," + (h - ((values[i] - min) / range) * (h - 2) - 1).toFixed(1));
    }
    var s = document.createElementNS(SVG_NS, "svg");
    s.setAttribute("width", w);
    s.setAttribute("height", h);
    s.setAttribute("viewBox", "0 0 " + w + " " + h);
    s.classList.add("vw-sparkline");
    var polyline = document.createElementNS(SVG_NS, "polyline");
    polyline.setAttribute("points", pts.join(" "));
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", color);
    polyline.setAttribute("stroke-width", "1.5");
    polyline.setAttribute("stroke-linecap", "round");
    polyline.setAttribute("stroke-linejoin", "round");
    s.appendChild(polyline);
    return s;
  }

  // ── Feature 2: Keyboard shortcut help overlay ────────────────
  function showHelpOverlay() {
    if (document.querySelector(".vw-help-overlay")) { closeHelpOverlay(); return; }
    var backdrop = document.createElement("div");
    backdrop.className = "vw-help-backdrop";
    backdrop.addEventListener("click", closeHelpOverlay);
    document.body.appendChild(backdrop);

    var overlay = document.createElement("div");
    overlay.className = "vw-help-overlay";
    overlay.innerHTML =
      '<button class="vw-help-close">&times;</button>' +
      '<h3>Keyboard Shortcuts</h3>' +
      '<table>' +
      '<tr><td>?</td><td>Show/hide this help</td></tr>' +
      '<tr><td>j / &darr;</td><td>Next row</td></tr>' +
      '<tr><td>k / &uarr;</td><td>Previous row</td></tr>' +
      '<tr><td>g</td><td>Jump to first row</td></tr>' +
      '<tr><td>G</td><td>Jump to last row</td></tr>' +
      '<tr><td>Ctrl+G</td><td>Go to row number</td></tr>' +
      '<tr><td>Enter</td><td>Open row detail (if enabled)</td></tr>' +
      '<tr><td>/</td><td>Focus search box</td></tr>' +
      '<tr><td>Esc</td><td>Close panel / overlay</td></tr>' +
      '<tr><td>1-7</td><td>Switch view (Table/Stats/Raw/BioLang/Tracks/3D/Scatter)</td></tr>' +
      '</table>' +
      '<h3 style="margin-top:14px">Mouse</h3>' +
      '<table>' +
      '<tr><td>Click header</td><td>Sort: asc &rarr; desc &rarr; default</td></tr>' +
      '<tr><td>Right-click header</td><td>Column value filter</td></tr>' +
      '<tr><td>Right-click cell</td><td>Copy cell / row</td></tr>' +
      '<tr><td>Drag header</td><td>Reorder columns</td></tr>' +
      '<tr><td>Ctrl+click row</td><td>Multi-select rows (summary in footer)</td></tr>' +
      '<tr><td>Hover num header</td><td>Quick stats tooltip</td></tr>' +
      '</table>' +
      '<h3 style="margin-top:14px">Toolbar</h3>' +
      '<table>' +
      '<tr><td>&#9734; Bookmarks</td><td>Toggle bookmark column</td></tr>' +
      '<tr><td>&#128204; Pin Cols</td><td>Freeze first 2 columns (wide tables)</td></tr>' +
      '<tr><td>&#8597; Detail</td><td>Toggle row click detail panel</td></tr>' +
      '<tr><td>&#9788; Theme</td><td>Toggle light/dark mode</td></tr>' +
      '</table>';
    document.body.appendChild(overlay);
    overlay.querySelector(".vw-help-close").addEventListener("click", closeHelpOverlay);
  }

  function closeHelpOverlay() {
    var o = document.querySelector(".vw-help-overlay");
    var b = document.querySelector(".vw-help-backdrop");
    if (o) o.remove();
    if (b) b.remove();
  }

  // ── Feature 3: Chromosome/category distribution strip ────────
  function renderChromStrip(f) {
    var chromFormats = { sam: 2, vcf: 0, bed: 0, gff: 0 };
    if (!(f.parsed.format in chromFormats)) return null;
    var chromCol = chromFormats[f.parsed.format];
    var counts = {}, shown = {};
    f.parsed.rows.forEach(function(r) {
      var c = String(r[chromCol] || "");
      if (c && c !== "*") { counts[c] = (counts[c] || 0) + 1; shown[c] = 0; }
    });
    // Each chip counts the rows the other filters and the search leave, so it
    // says how many rows choosing it shows (the chips' own choice is left out).
    var facet = describeView(f);
    facet.filters = facet.filters.filter(function(x) { return x.col !== chromCol; });
    var facetRows = core.filterView(facet, getAllWrapped(f));
    var narrowed = facetRows.length !== f.parsed.rows.length;
    facetRows.forEach(function(it) { var c = String(it.row[chromCol] || ""); if (c in shown) shown[c]++; });
    var entries = Object.entries(counts).sort(function(a, b) {
      var na = a[0].replace(/^chr/i, ""), nb = b[0].replace(/^chr/i, "");
      var ia = parseInt(na), ib = parseInt(nb);
      if (!isNaN(ia) && !isNaN(ib)) return ia - ib;
      if (!isNaN(ia)) return -1;
      if (!isNaN(ib)) return 1;
      return na.localeCompare(nb);
    }).slice(0, 30);
    if (entries.length < 2) return null;

    var strip = document.createElement("div");
    strip.className = "vw-chrom-strip";
    var label = document.createElement("span");
    label.style.cssText = "font-family:var(--vw-sans);font-size:12px;font-weight:600;color:var(--vw-text-muted);text-transform:uppercase;letter-spacing:0.5px;white-space:nowrap;margin-right:4px;";
    label.textContent = f.parsed.format === "sam" ? "Chroms" : "Regions";
    strip.appendChild(label);

    entries.forEach(function(e) {
      var tag = document.createElement("span");
      tag.className = "vw-chrom-tag";
      var n = narrowed ? shown[e[0]] : e[1];
      tag.innerHTML = escapeHtml(e[0]) + ' <span class="chrom-count">' + n.toLocaleString() + '</span>';
      tag.title = narrowed ? n.toLocaleString() + " of the rows shown are on " + e[0] + " (" + e[1].toLocaleString() + " in the file)" : e[1].toLocaleString() + " rows on " + e[0];
      if (narrowed && !n) tag.style.opacity = "0.5";
      tag.setAttribute("data-chrom", e[0]);
      // Show active state if already filtered
      if (colFilters[chromCol] && colFilters[chromCol].has(e[0])) {
        tag.classList.add("vw-chrom-active");
      }
      tag.addEventListener("click", function(evt) {
        evt.stopPropagation();
        // Multi-select: toggle individual chromosomes
        if (!colFilters[chromCol]) {
          colFilters[chromCol] = new Set([e[0]]);
        } else if (colFilters[chromCol].has(e[0])) {
          colFilters[chromCol].delete(e[0]);
          if (colFilters[chromCol].size === 0) delete colFilters[chromCol];
        } else {
          colFilters[chromCol].add(e[0]);
        }
        // Invalidate filter cache
        _filterCache = null;
        currentPage = 0;
        // Update active state on all chrom tags in DOM (current strip may be replaced)
        document.querySelectorAll(".vw-chrom-tag").forEach(function(t) {
          var isActive = colFilters[chromCol] && colFilters[chromCol].has(t.getAttribute("data-chrom"));
          t.classList.toggle("vw-chrom-active", !!isActive);
        });
        renderView();
      });
      strip.appendChild(tag);
    });
    return strip;
  }

  // ── Feature 4: Context menu (copy cell/row) ──────────────────
  function showContextMenu(e, f, rowData, colIndex) {
    e.preventDefault();
    closeContextMenu();
    var menu = document.createElement("div");
    menu.className = "vw-ctx-menu";
    menu.id = "vw-ctx-menu";

    var cellVal = String(rowData[colIndex] || "");
    var items = [
      { label: "Copy cell", key: "", action: function() { navigator.clipboard.writeText(cellVal); } },
      { label: "Copy row (TSV)", key: "", action: function() { navigator.clipboard.writeText(rowData.join("\t")); } },
      { label: "Copy row (CSV)", key: "", action: function() {
        navigator.clipboard.writeText(rowData.map(function(v) {
          var s = String(v);
          return (s.indexOf(",") !== -1 || s.indexOf('"') !== -1) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }).join(","));
      }},
      { label: "Copy as Markdown", key: "", action: function() {
        var cols = f.parsed.columns;
        var hdr = "| " + cols.join(" | ") + " |";
        var sep = "| " + cols.map(function() { return "---"; }).join(" | ") + " |";
        var row = "| " + rowData.map(function(v) { return String(v).substring(0, 50).replace(/\|/g, "\\|"); }).join(" | ") + " |";
        navigator.clipboard.writeText(hdr + "\n" + sep + "\n" + row);
      }},
      { label: "Copy selection as Markdown", key: "", action: function() {
        if (selectedRows.size === 0) { navigator.clipboard.writeText("(no rows selected)"); return; }
        var cols = f.parsed.columns;
        var lines = ["| " + cols.join(" | ") + " |", "| " + cols.map(function() { return "---"; }).join(" | ") + " |"];
        selectedRows.forEach(function(idx) {
          if (f.parsed.rows[idx]) {
            lines.push("| " + f.parsed.rows[idx].map(function(v) { return String(v).substring(0, 50).replace(/\|/g, "\\|"); }).join(" | ") + " |");
          }
        });
        navigator.clipboard.writeText(lines.join("\n"));
      }}
    ];

    // Feature 12: Reverse complement for sequence cells
    var colType = f.parsed.colTypes[colIndex];
    if (colType === "seq" && cellVal.length >= 1) {
      items.push({ label: "Copy Reverse Complement", key: "", action: function() {
        navigator.clipboard.writeText(reverseComplement(cellVal));
        showToast("Reverse complement copied");
      }});
    }
    // Translate to protein for sequence cells
    if (colType === "seq" && cellVal.length >= 3 && cellVal.length <= 9000) {
      items.push({ label: "Translate to Protein", key: "", action: function() {
        navigator.clipboard.writeText(translateDNA(cellVal));
        showToast("Protein translation copied");
      }});
    }
    // Copy as FASTA for sequence cells
    if (colType === "seq" || (colType === "str" && /^[ATCGNatcgn]{10,}$/.test(cellVal))) {
      items.push({ label: "Copy as FASTA", key: "", action: function() {
        var header = ">" + (rowData[0] || "sequence") + "\n";
        var seq = cellVal.match(/.{1,80}/g).join("\n");
        navigator.clipboard.writeText(header + seq);
        showToast("Copied as FASTA");
      }});
    }
    // BLAST for sequence columns: blastn for DNA, blastp for protein
    if ((colType === "seq" || colType === "pseq") && cellVal.length >= 10) {
      items.push({ label: "BLAST this sequence", key: "", action: function() { openBLAST(cellVal, colType === "pseq"); } });
    }

    // Genome browser links, on the file's own assembly
    var linkSpan = recordSpan(f, rowData);
    if (linkSpan) {
      items.push({ label: "Open in UCSC Browser", key: "", action: function() { openGenomeLink(f, "ucsc", linkSpan); } });
      items.push({ label: "View in Ensembl", key: "", action: function() { openGenomeLink(f, "ensembl", linkSpan); } });
    }

    // Feature 13: dbSNP Lookup for rs IDs in VCF
    if (f.parsed.format === "vcf" && /^rs\d+$/.test(cellVal)) {
      items.push({ label: "Lookup in dbSNP: " + cellVal, key: "", action: function() {
        window.open("https://www.ncbi.nlm.nih.gov/snp/" + encodeURIComponent(cellVal), "_blank", "noopener");
      }});
    }

    // Feature 14: GeneCards link for gene names
    if (/^[A-Z][A-Z0-9]{1,9}$/.test(cellVal)) {
      items.push({ label: "GeneCards: " + cellVal, key: "", action: function() {
        window.open("https://www.genecards.org/cgi-bin/carddisp.pl?gene=" + encodeURIComponent(cellVal), "_blank", "noopener");
      }});
    }

    // Copy as BED interval for VCF rows
    if (f.parsed && f.parsed.format === "vcf") {
      var bedChromIdx = f.parsed.columns.indexOf("CHROM");
      var bedPosIdx = f.parsed.columns.indexOf("POS");
      var bedRefIdx = f.parsed.columns.indexOf("REF");
      if (bedChromIdx >= 0 && bedPosIdx >= 0) {
        items.push({ label: "Copy as BED", key: "", action: function() {
          var chrom = rowData[bedChromIdx];
          var pos = parseInt(rowData[bedPosIdx]);
          var refLen = bedRefIdx >= 0 ? String(rowData[bedRefIdx]).length : 1;
          var bed = chrom + "\t" + (pos - 1) + "\t" + (pos - 1 + refLen);
          navigator.clipboard.writeText(bed);
          showToast("Copied as BED interval");
        }});
        // Copy selected rows as BED when multiple rows are selected
        if (selectedRows && selectedRows.size > 1) {
          items.push({ label: "Copy selected as BED", key: "", action: function() {
            var lines = [];
            selectedRows.forEach(function(idx) {
              var row = f.parsed.rows[idx];
              if (row) {
                var chrom = row[bedChromIdx];
                var pos = parseInt(row[bedPosIdx]);
                var refLen = bedRefIdx >= 0 ? String(row[bedRefIdx]).length : 1;
                lines.push(chrom + "\t" + (pos - 1) + "\t" + (pos - 1 + refLen));
              }
            });
            navigator.clipboard.writeText(lines.join("\n"));
            showToast("Copied " + lines.length + " BED intervals");
          }});
        }
      }
    }

    // Cross-tab highlight — search for this value in all other tabs
    if (cellVal.length >= 2 && cellVal.length <= 100) {
      items.push({ label: "Find in other tabs", key: "", action: function() {
        var matches = 0;
        files.forEach(function(other, ti) {
          if (ti === activeTab) return;
          for (var ri = 0; ri < Math.min(other.parsed.rows.length, 10000); ri++) {
            if (other.parsed.rows[ri].some(function(c) { return String(c) === cellVal; })) {
              matches++;
              break;
            }
          }
        });
        if (matches > 0) {
          showToast("\"" + cellVal.substring(0, 30) + "\" found in " + matches + " other tab(s)");
          // Set as search term to highlight
          searchTerm = cellVal;
          searchInput.value = cellVal;
        } else {
          showToast("\"" + cellVal.substring(0, 30) + "\" not found in other tabs");
        }
      }});
    }

    items.forEach(function(item) {
      var div = document.createElement("div");
      div.className = "vw-ctx-item";
      div.innerHTML = escapeHtml(item.label) + (item.key ? '<span class="ctx-key">' + item.key + '</span>' : '');
      div.addEventListener("click", function() { item.action(); closeContextMenu(); });
      menu.appendChild(div);
    });

    document.body.appendChild(menu);
    placePopup(menu, { x: e.clientX, y: e.clientY });
    setTimeout(function() {
      document.addEventListener("mousedown", function handler(ev) {
        if (!menu.contains(ev.target)) { closeContextMenu(); document.removeEventListener("mousedown", handler); }
      });
    }, 0);
  }

  function closeContextMenu() {
    var m = document.getElementById("vw-ctx-menu");
    if (m) m.remove();
  }

  // ── Feature 5: FASTQ QC verdict ──────────────────────────────
  // Illumina's measure: the share of bases at Q30 or more (not of reads).
  function fastqQcVerdict(stats) {
    var q30str = String(stats["Q30 bases"] || stats["Q30+ reads"] || "0");
    var q30 = parseFloat(q30str);
    var meanQ = parseFloat(stats["Mean quality"] || 0);
    var detail = "Q30 bases " + q30str + ", Mean Q" + meanQ;
    if (q30 >= 80 && meanQ >= 25) return { verdict: "PASS", cls: "vw-qc-pass", detail: detail };
    if (q30 >= 60 && meanQ >= 20) return { verdict: "WARN", cls: "vw-qc-warn", detail: detail };
    return { verdict: "FAIL", cls: "vw-qc-fail", detail: detail };
  }

  // ── Feature 6: VCF INFO field parsing ────────────────────────
  function parseInfoField(infoStr) {
    if (!infoStr || infoStr === ".") return [];
    return String(infoStr).split(";").map(function(pair) {
      var eq = pair.indexOf("=");
      if (eq === -1) return { key: pair, value: "true" };
      return { key: pair.substring(0, eq), value: pair.substring(eq + 1) };
    });
  }

  // Several open files of this format: a way to the Compare view
  function renderStatsComparison(container, currentFormat) {
    var same = files.filter(function(o) { return o.parsed.format === currentFormat; }).length;
    if (same < 2) return;
    var card = document.createElement("div");
    card.className = "vw-stat-card";
    card.style.gridColumn = "1 / -1";
    card.innerHTML = '<div class="vw-stat-label">' + same + ' open ' + escapeHtml(currentFormat.toUpperCase()) + ' files</div>';
    card.appendChild(barButton("Compare them side by side", "Their figures in one table and their charts on common axes (9)", function() {
      compareChosen = null;
      applyView("compare");
      renderView();
    }));
    container.appendChild(card);
  }

  // ── Compare view ───────────────────────────────────────────────
  // Open files side by side (compare.js): their figures in one table and,
  // for FASTQ, FastQC's curves overlaid on common axes; for other files, a
  // number column's distribution on common bins. Each file says whether its
  // figures are the whole file's or the loaded part's, and a mix is said.
  var compareChosen = null; // the files ticked; null: those of the active tab's format
  function compareFiles() {
    var f = files[activeTab];
    if (compareChosen) {
      var kept = compareChosen.filter(function(c) { return files.indexOf(c) !== -1; });
      if (kept.length >= 1) return kept;
    }
    return files.filter(function(o) { return o.parsed.format === f.parsed.format; }).slice(0, Compare.COLOURS.length);
  }
  function figuresWhole(f) { return !f.truncated || !!(f._fullStats && f._fullStats.charts && f._fullStats.charts.cards); }
  function loadedNote(f) { return "loaded part: " + f.parsed.rows.length.toLocaleString() + (f.parsed.format === "fastq" ? " reads" : " records"); }

  function fastqProfileOf(f) {
    if (f._cmp && (f._cmp.whole || f._cmp.rows === f.parsed.rows)) return f._cmp;
    var rows = f.parsed.rows, pr = Compare.profiler();
    for (var i = 0; i < rows.length; i++) pr.add(rows[i][3] || "", rows[i][4] || "");
    return (f._cmp = { rows: rows, whole: !f.truncated, profile: pr.result() });
  }

  // Reads the whole file once, not kept, for FastQC's figures of all its reads
  async function profileWholeFastq(f, progress) {
    var src = await fileTextPieces(f, 8 * 1024 * 1024), pr = Compare.profiler(), leftover = "", k = 0, seq = "";
    for (;;) {
      var piece = await src.next(), text = leftover + piece.text;
      if (!piece.done) {
        var cut = text.lastIndexOf("\n");
        leftover = cut === -1 ? text : text.substring(cut + 1);
        text = cut === -1 ? "" : text.substring(0, cut + 1);
      } else leftover = "";
      var lines = text.split("\n");
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (ln.charCodeAt(ln.length - 1) === 13) ln = ln.substring(0, ln.length - 1);
        if (!ln && k % 4 === 0) continue; // blank lines between records
        if (k % 4 === 1) seq = ln;
        else if (k % 4 === 3) pr.add(seq, ln);
        k++;
      }
      progress(piece.frac);
      if (piece.done) break;
      await new Promise(function(r) { setTimeout(r, 0); });
    }
    f._cmp = { rows: f.parsed.rows, whole: true, profile: pr.result() };
  }

  function renderCompareView(f) {
    var chosen = compareFiles();
    var wrap = document.createElement("div");
    wrap.className = "vw-compare";
    contentEl.appendChild(wrap);
    var h = document.createElement("h2");
    h.className = "vw-compare-title";
    h.textContent = "Compare open files";
    wrap.appendChild(h);

    // Which files
    var pick = document.createElement("fieldset");
    pick.className = "vw-compare-pick";
    pick.innerHTML = "<legend>Files</legend>";
    files.forEach(function(o) {
      var k = chosen.indexOf(o), label = document.createElement("label"), box = document.createElement("input");
      box.type = "checkbox";
      box.checked = k !== -1;
      box.disabled = k === -1 && chosen.length >= Compare.COLOURS.length;
      box.addEventListener("change", function() {
        var next = compareFiles().slice();
        if (box.checked) next.push(o); else next.splice(next.indexOf(o), 1);
        compareChosen = next.length ? files.filter(function(x) { return next.indexOf(x) !== -1; }) : [];
        renderView();
      });
      label.appendChild(box);
      var sw = document.createElement("span");
      sw.className = "vw-compare-swatch";
      if (k !== -1) sw.style.background = Compare.COLOURS[k];
      label.appendChild(sw);
      label.appendChild(document.createTextNode(" " + (o.displayName || o.name)));
      pick.appendChild(label);
    });
    wrap.appendChild(pick);
    if (chosen.length < 2) {
      var none = document.createElement("p");
      none.className = "vw-compare-note";
      none.textContent = "Tick two files or more to compare them.";
      wrap.appendChild(none);
      return;
    }

    // Whole file or loaded part, never mixed without saying so
    var partial = chosen.filter(function(o) { return !figuresWhole(o); });
    if (partial.length && partial.length < chosen.length) {
      var mixed = document.createElement("p");
      mixed.className = "vw-compare-note vw-compare-warn";
      mixed.textContent = "Some figures are of a whole file and some of a loaded part: " + partial.map(function(o) { return o.displayName || o.name; }).join(", ") +
        " " + (partial.length === 1 ? "is" : "are") + " partly loaded. Compute Full-File Stats in their Stats view gives their whole-file figures.";
      wrap.appendChild(mixed);
    }

    // Figures, one column per file
    var table = document.createElement("table");
    table.className = "vw-compare-table";
    var head = document.createElement("tr");
    head.appendChild(document.createElement("th")).textContent = "Figure";
    chosen.forEach(function(o, k) {
      var th = document.createElement("th");
      th.style.borderTop = "3px solid " + Compare.COLOURS[k];
      th.textContent = o.displayName || o.name;
      var scope = document.createElement("div");
      scope.className = "vw-compare-scope";
      scope.textContent = figuresWhole(o) ? "whole file" : loadedNote(o);
      th.appendChild(scope);
      head.appendChild(th);
    });
    var thead = document.createElement("thead");
    thead.appendChild(head);
    table.appendChild(thead);
    var stats = chosen.map(shownStats), keys = [];
    stats.forEach(function(s) { Object.keys(s).forEach(function(key) { if (keys.indexOf(key) === -1) keys.push(key); }); });
    var tbody = document.createElement("tbody");
    keys.forEach(function(key) {
      var tr = document.createElement("tr");
      tr.appendChild(document.createElement("td")).textContent = key;
      stats.forEach(function(s) { tr.appendChild(document.createElement("td")).textContent = s[key] === undefined ? "\u2014" : String(s[key]); });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    var tableBox = document.createElement("div");
    tableBox.className = "vw-compare-figures";
    tableBox.appendChild(table);
    wrap.appendChild(tableBox);

    var grid = document.createElement("div");
    grid.className = "vw-stat-grid vw-compare-charts";
    wrap.appendChild(grid);
    var names = chosen.map(function(o) { return o.displayName || o.name; });
    if (chosen.every(function(o) { return o.parsed.format === "fastq"; })) compareFastq(wrap, grid, chosen, names);
    else {
      if (chosen.length === 2) compareOverlap(grid, chosen[0], chosen[1], names);
      compareDistribution(wrap, grid, chosen, names);
    }
  }

  function compareFastq(wrap, grid, chosen, names) {
    var profiles = chosen.map(fastqProfileOf);
    var part = chosen.filter(function(o, k) { return !profiles[k].whole; });
    var note = document.createElement("p");
    note.className = "vw-compare-note";
    note.textContent = "The charts below are FastQC's, worked out as its manual describes them. Quality by position, read lengths, duplication, overrepresented sequences and adapters agree with FastQC 0.13 on whole files (scripts/check-compare.mjs). GC per read is counted read by read (a read of only N at 0%, as in FastQC); FastQC fits a model to it, so the two curves have the same centre and spread but differ bin by bin, most on small files. " +
      (part.length ? "For " + part.map(function(o) { return o.displayName || o.name; }).join(", ") + " they cover the loaded reads only." : "They cover every read of each file.");
    wrap.insertBefore(note, grid);
    if (part.length && part.every(function(o) { return o.fileRef; })) {
      var size = part.reduce(function(s, o) { return s + o.size; }, 0);
      var btn = barButton("Read the whole files (" + formatBytes(size) + ")", "Reads each file once, without keeping it in memory", async function() {
        btn.disabled = true;
        try {
          for (var i = 0; i < part.length; i++) {
            await profileWholeFastq(part[i], function(frac) { btn.textContent = "Reading " + (part[i].displayName || part[i].name) + "... " + Math.round(frac * 100) + "%"; });
          }
          if (currentView === "compare") renderView();
        } catch (err) {
          btn.disabled = false;
          btn.textContent = "Read the whole files";
          showFileError(part[i].name, "Could not read the whole file", String(err && err.message || err));
        }
      });
      wrap.insertBefore(btn, grid);
    }
    var scope = function(k) { return profiles[k].whole ? "" : " (loaded reads)"; };
    var series = function(pick) { return profiles.map(function(r, k) { return { name: names[k] + scope(k), points: pick(r.profile) }; }); };
    var chart = function(title, s, opts) {
      opts.title = title;
      addChartCard(grid, title, Compare.lineChart(s, opts), 3);
      grid.lastChild.appendChild(compareLegend(s));
    };
    chart("Mean quality by position", series(function(p) { return p.meanQuality; }), { x: "Position in read (bp)", y: "Mean Phred score" });
    chart("GC content of each read", series(function(p) { return p.gc; }), { x: "GC (%)", y: "Reads (%)" });
    chart("Read length", Compare.sharedCounts(profiles.map(function(r, k) { return { name: names[k] + scope(k), counts: r.profile.lengths }; }), 40).series,
      { x: "Length (bp)", y: "Reads (%)" });
    chart("Duplication levels", series(function(p) {
      return p.duplication.levels.map(function(l, i) { return [i, l.ofTotal]; });
    }), { x: "Copies of a sequence", y: "Reads (%)", xLabels: Compare.LEVELS, yMax: 100 });
    // Adapters: each file's highest
    var top = profiles.map(function(r) { return r.profile.adapters.slice().sort(function(a, b) { return b.max - a.max; })[0]; });
    chart("Adapter content (each file's highest)", profiles.map(function(r, k) {
      return { name: names[k] + scope(k) + ": " + (top[k] ? top[k].name : "none"), points: top[k] ? top[k].curve : [] };
    }), { x: "Position in read (bp)", y: "Reads with the adapter by here (%)" });

    // FastQC's table figures
    var t = document.createElement("table");
    t.className = "vw-compare-table";
    var rows = [["Reads profiled", function(p) { return p.reads.toLocaleString(); }],
      ["Deduplicated (% of reads left)", function(p) { return p.duplication.deduplicatedPercent.toFixed(2) + "%"; }],
      ["Overrepresented sequences (> 0.1%)", function(p) { return String(p.overrepresented.length); }],
      ["Most common of them", function(p) { var o = p.overrepresented[0]; return o ? o.sequence + " (" + o.percent.toFixed(2) + "%)" : "\u2014"; }]];
    Compare.ADAPTERS.forEach(function(ad, a) { rows.push([ad.name + " (highest %)", function(p) { return p.adapters[a].max.toFixed(2) + "%"; }]); });
    var hr = document.createElement("tr");
    hr.appendChild(document.createElement("th")).textContent = "FastQC figure";
    names.forEach(function(n, k) { var th = hr.appendChild(document.createElement("th")); th.textContent = n + scope(k); th.style.borderTop = "3px solid " + Compare.COLOURS[k]; });
    t.appendChild(document.createElement("thead")).appendChild(hr);
    var tb = t.appendChild(document.createElement("tbody"));
    rows.forEach(function(r) {
      var tr = tb.appendChild(document.createElement("tr"));
      tr.appendChild(document.createElement("td")).textContent = r[0];
      profiles.forEach(function(x) { var td = tr.appendChild(document.createElement("td")); td.textContent = r[1](x.profile); td.className = "vw-compare-cell"; });
    });
    var card = document.createElement("div");
    card.className = "vw-stat-card";
    card.style.gridColumn = "1 / -1";
    card.innerHTML = '<div class="vw-stat-label">FastQC figures</div>';
    var box = document.createElement("div");
    box.className = "vw-compare-figures";
    box.appendChild(t);
    card.appendChild(box);
    grid.appendChild(card);
  }

  function compareLegend(series) {
    var ul = document.createElement("ul");
    ul.className = "vw-compare-legend";
    series.forEach(function(s, k) {
      var li = ul.appendChild(document.createElement("li"));
      var sw = li.appendChild(document.createElement("span"));
      sw.className = "vw-compare-swatch";
      sw.style.background = Compare.COLOURS[k % Compare.COLOURS.length];
      li.appendChild(document.createTextNode(" " + s.name));
    });
    return ul;
  }

  // ── Overlap of two files (intersect.js) ────────────────────────
  // Intervals: as bedtools intersect -u / -v and bedtools jaccard; VCFs:
  // as bcftools isec; tables: by a key column of each. Each set opens as a
  // tab of its own, in the file's format.
  function intervalsOf(o) {
    var fmt = o.parsed.format, rows = o.parsed.rows;
    if (fmt === "bed") return rows.map(function(r) { return { chrom: String(r[0]), start: Number(r[1]), end: Number(r[2]) }; });
    if (fmt === "gff") return rows.map(function(r) { return { chrom: String(r[0]), start: Number(r[3]) - 1, end: Number(r[4]) }; });
    if (fmt === "vcf") return rows.map(function(r) { var p = Number(r[1]) - 1; return { chrom: String(r[0]), start: p, end: p + String(r[3]).length }; });
    if (fmt === "sam") return null;
    return null;
  }

  var overlapKeys = {}; // the key column chosen for each table, by tab
  function compareOverlap(wrap, a, b, names) {
    var card = document.createElement("div");
    card.className = "vw-stat-card vw-overlap";
    card.style.gridColumn = "1 / -1";
    var label = card.appendChild(document.createElement("div"));
    label.className = "vw-stat-label";
    label.textContent = "Overlap of the two files";
    var body = card.appendChild(document.createElement("div"));
    wrap.appendChild(card);
    var kind, res, how;
    var bothVcf = a.parsed.format === "vcf" && b.parsed.format === "vcf";
    var ia = bothVcf ? null : intervalsOf(a), ib = bothVcf ? null : intervalsOf(b);
    if (bothVcf) {
      kind = "variants";
      res = Intersect.variants(a.parsed.rows, b.parsed.rows);
      how = "Records with the same CHROM, POS, REF and ALT alleles (in any order), as bcftools isec gives them.";
    } else if (ia && ib) {
      kind = "intervals";
      res = Intersect.intervals(ia, ib);
      how = "A record is shared when it overlaps one of the other file's by a base or more, as bedtools intersect -u gives them; the rest are bedtools intersect -v.";
    } else {
      kind = "keys";
      var pickKey = function(o, other) {
        var cols = o.parsed.columns, saved = overlapKeys[files.indexOf(o)];
        if (saved !== undefined && cols[saved] !== undefined) return saved;
        var same = cols.findIndex(function(c) { return other.parsed.columns.indexOf(c) !== -1; });
        return same === -1 ? 0 : same;
      };
      var ka = pickKey(a, b), kb = pickKey(b, a);
      var keyOf = function(o, k) { return o.parsed.rows.map(function(r) { return r[k] === null || r[k] === undefined ? "" : String(r[k]); }); };
      res = Intersect.byKey(keyOf(a, ka), keyOf(b, kb));
      how = "A row is shared when its key is also a key of the other file.";
      var keys = body.appendChild(document.createElement("p"));
      keys.className = "vw-compare-note";
      [[a, ka, names[0]], [b, kb, names[1]]].forEach(function(x, n) {
        var lab = keys.appendChild(document.createElement("label"));
        lab.textContent = (n ? "  Key of " : "Key of ") + x[2] + " ";
        var sel = lab.appendChild(document.createElement("select"));
        x[0].parsed.columns.forEach(function(c, ci) {
          var op = sel.appendChild(document.createElement("option"));
          op.value = ci; op.textContent = c; op.selected = ci === x[1];
        });
        sel.addEventListener("change", function() { overlapKeys[files.indexOf(x[0])] = Number(sel.value); renderView(); });
      });
    }
    var note = body.appendChild(document.createElement("p"));
    note.className = "vw-compare-note";
    note.textContent = how + (a.truncated || b.truncated ? " Of the loaded part of " + [a, b].filter(function(o) { return o.truncated; }).map(function(o) { return o.displayName || o.name; }).join(" and ") + "." : "");

    var count = function(flags, v) { var n = 0; for (var i = 0; i < flags.length; i++) if (flags[i] === v) n++; return n; };
    var pct = function(n, all) { return all ? " (" + (n / all * 100).toFixed(1) + "%)" : ""; };
    var t = document.createElement("table");
    t.className = "vw-compare-table";
    var hr = t.appendChild(document.createElement("thead")).appendChild(document.createElement("tr"));
    hr.appendChild(document.createElement("th")).textContent = kind === "variants" ? "Variants" : kind === "intervals" ? "Records" : "Rows";
    [a, b].forEach(function(o, k) { var th = hr.appendChild(document.createElement("th")); th.textContent = names[k]; th.style.borderTop = "3px solid " + Compare.COLOURS[k]; });
    var tb = t.appendChild(document.createElement("tbody"));
    var sets = [res.aShared, res.bShared], files2 = [a, b];
    var line = function(title, cells) {
      var tr = tb.appendChild(document.createElement("tr"));
      tr.appendChild(document.createElement("td")).textContent = title;
      cells.forEach(function(c) { tr.appendChild(document.createElement("td")).appendChild(c); });
    };
    var openBtn = function(o, flags, v, what) {
      var span = document.createElement("span"), n = count(flags, v);
      span.textContent = n.toLocaleString() + pct(n, flags.length) + " ";
      if (n && rowsAsFileText(o, [])) {
        var btn = barButton("Open", "Open these " + n.toLocaleString() + " rows as a tab of their own", function() {
          var rows = o.parsed.rows.filter(function(r, i) { return flags[i] === v; });
          var text = rowsAsFileText(o, rows), name = setName(o, what);
          addFile(name, text.length, text, false);
        });
        span.appendChild(btn);
      }
      return span;
    };
    line(kind === "intervals" ? "Overlapping the other file" : "In the other file too", files2.map(function(o, k) { return openBtn(o, sets[k], 1, "shared"); }));
    line("Only in this file", files2.map(function(o, k) { return openBtn(o, sets[k], 0, "only"); }));
    if (kind === "variants") {
      var titv = function(o, flags, v) {
        var st = core.vcfVariantStats(o.parsed.rows.filter(function(r, i) { return flags[i] === v; }));
        return document.createTextNode((st.tv ? (st.ti / st.tv).toFixed(2) : "N/A") + "  (" + st.snps.toLocaleString() + " SNPs, " + st.indels.toLocaleString() + " indels)");
      };
      line("Ti/Tv of the shared ones", files2.map(function(o, k) { return titv(o, sets[k], 1); }));
      line("Ti/Tv of the rest", files2.map(function(o, k) { return titv(o, sets[k], 0); }));
    }
    var box = body.appendChild(document.createElement("div"));
    box.className = "vw-compare-figures";
    box.appendChild(t);
    if (kind === "intervals") {
      var j = res.jaccard, jp = body.appendChild(document.createElement("p"));
      jp.className = "vw-compare-note vw-overlap-jaccard";
      jp.textContent = "Jaccard " + j.jaccard.toFixed(6) + ": " + j.intersection.toLocaleString() + " bases covered by both, of " + j.union.toLocaleString() +
        " covered by either (each file's intervals merged first; " + j.intersections.toLocaleString() + " overlapping pieces), as bedtools jaccard gives it.";
    }
  }

  // A set's name: x.narrowPeak → x.shared.narrowPeak
  function setName(o, what) {
    var n = o.displayName || o.name, dot = n.lastIndexOf(".");
    return dot > 0 ? n.substring(0, dot) + "." + what + n.substring(dot) : n + "." + what;
  }

  // Rows as text in the file's own format, to open as a tab; null for
  // formats that cannot be written back from their rows
  function rowsAsFileText(o, rows) {
    var p = o.parsed, fmt = p.format;
    if (fmt === "bed") return rows.map(function(r) { return r.join("\t"); }).join("\n") + "\n";
    if (fmt === "gff") return "##gff-version 3\n" + rows.map(function(r) { return r.slice(0, 9).join("\t"); }).join("\n") + "\n";
    if (fmt === "vcf") {
      var w = p.vcfColumns || 8;
      return "##fileformat=VCFv4.2\n#" + p.columns.slice(0, w).join("\t") + "\n" + rows.map(function(r) { return r.slice(0, w).join("\t"); }).join("\n") + "\n";
    }
    if (fmt === "csv" || fmt === "tsv") {
      var sep = fmt === "csv" ? "," : "\t";
      var cell = function(v) {
        var s = v === null || v === undefined ? "" : String(v);
        return fmt === "csv" && /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      return [p.columns.map(cell).join(sep)].concat(rows.map(function(r) { return r.map(cell).join(sep); })).join("\n") + "\n";
    }
    return null;
  }

  // A value to compare for files other than FASTQ: number columns all the
  // files have, by name, and sizes worked out from coordinates.
  var compareColumn = null;
  function compareChoices(chosen) {
    var derived = [
      { key: "~size", label: "Interval size (end - start)", fits: function(o) { return o.parsed.format === "bed"; }, value: function(r) { return r[2] - r[1]; } },
      { key: "~glen", label: "Feature length (end - start + 1)", fits: function(o) { return o.parsed.format === "gff"; }, value: function(r) { return r[4] - r[3] + 1; } },
      { key: "~rlen", label: "Read length", fits: function(o) { return o.parsed.format === "sam"; }, value: function(r) { return r[9] && r[9] !== "*" ? String(r[9]).length : NaN; } }
    ].filter(function(d) { return chosen.every(d.fits); });
    var common = null;
    chosen.forEach(function(o) {
      var nums = o.parsed.columns.filter(function(c, i) { return o.parsed.colTypes[i] === "num" || o.parsed.colTypes[i] === "qual"; });
      common = common === null ? nums : common.filter(function(c) { return nums.indexOf(c) !== -1; });
    });
    return derived.concat((common || []).map(function(c) {
      return { key: c, label: c, value: null };
    }));
  }

  function compareDistribution(wrap, grid, chosen, names) {
    var choices = compareChoices(chosen);
    if (!choices.length) {
      var none = document.createElement("p");
      none.className = "vw-compare-note";
      none.textContent = "These files have no number column in common to draw.";
      wrap.insertBefore(none, grid);
      return;
    }
    var prefer = { vcf: "QUAL", sam: "MAPQ", fasta: "length" }[chosen[0].parsed.format];
    var current = choices.filter(function(c) { return c.key === compareColumn; })[0] ||
      choices.filter(function(c) { return c.key === prefer; })[0] || choices[0];
    var row = document.createElement("p");
    row.className = "vw-compare-note";
    var label = row.appendChild(document.createElement("label"));
    label.textContent = "Distribution of ";
    var sel = label.appendChild(document.createElement("select"));
    choices.forEach(function(c) {
      var op = sel.appendChild(document.createElement("option"));
      op.value = c.key; op.textContent = c.label; op.selected = c === current;
    });
    sel.addEventListener("change", function() { compareColumn = sel.value; renderView(); });
    wrap.insertBefore(row, grid);
    var sets = chosen.map(function(o, k) {
      var ci = current.value ? -1 : o.parsed.columns.indexOf(current.key), values = [];
      o.parsed.rows.forEach(function(r) {
        var v = current.value ? current.value(r) : r[ci];
        v = typeof v === "number" ? v : parseFloat(v);
        if (isFinite(v)) values.push(v);
      });
      return { name: names[k] + (o.truncated ? " (" + loadedNote(o) + ")" : ""), values: values };
    });
    var hist = Compare.sharedHistogram(sets, 40);
    var title = current.label + " (share of each file's values, on common bins)";
    addChartCard(grid, title, Compare.lineChart(hist.series, { title: title, x: current.label, y: "Values (%)" }), "full");
    grid.lastChild.appendChild(compareLegend(hist.series));
  }

  // ── Feature 9: View transition animation ─────────────────────
  // A switch made while the last one still fades replaces it: only the
  // latest view is drawn (two quick switches drew twice, and loaded the
  // console's WebAssembly twice).
  var viewSwitchTimer = null, viewShowTimer = null;
  function animateViewSwitch(callback) {
    clearTimeout(viewSwitchTimer);
    clearTimeout(viewShowTimer);
    contentEl.classList.add("view-fade");
    contentEl.classList.remove("view-show");
    viewSwitchTimer = setTimeout(function() {
      viewSwitchTimer = null;
      callback();
      contentEl.classList.remove("view-fade");
      contentEl.classList.add("view-show");
      viewShowTimer = setTimeout(function() { contentEl.classList.remove("view-show"); }, 150);
    }, 120);
  }

  // ── Feature 10: Column drag reorder ──────────────────────────
  var dragColIdx = -1;

  function setupColumnDrag(th, colIdx, f) {
    th.draggable = true;
    th.addEventListener("dragstart", function(e) {
      dragColIdx = colIdx;
      th.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", String(colIdx));
    });
    th.addEventListener("dragend", function() {
      th.classList.remove("dragging");
      dragColIdx = -1;
      // Clean up all drag-over classes
      document.querySelectorAll(".drag-over-left,.drag-over-right").forEach(function(el) {
        el.classList.remove("drag-over-left", "drag-over-right");
      });
    });
    th.addEventListener("dragover", function(e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (dragColIdx === -1 || dragColIdx === colIdx) return;
      th.classList.remove("drag-over-left", "drag-over-right");
      if (dragColIdx < colIdx) th.classList.add("drag-over-right");
      else th.classList.add("drag-over-left");
    });
    th.addEventListener("dragleave", function() {
      th.classList.remove("drag-over-left", "drag-over-right");
    });
    th.addEventListener("drop", function(e) {
      e.preventDefault();
      th.classList.remove("drag-over-left", "drag-over-right");
      if (dragColIdx === -1 || dragColIdx === colIdx) return;
      reorderColumns(f, dragColIdx, colIdx);
      dragColIdx = -1;
      renderView();
    });
  }

  // The order and widths of columns belong to the view. The rows stay as they
  // were read, because charts, filters and exports find values by position.
  function shownOrder(f) { return core.columnOrder(f.colOrder, f.parsed.columns.length); }
  function isHidden(ci) { return !!(hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)); }
  function columnOf(cell) { return cell && cell.dataset.col !== undefined ? Number(cell.dataset.col) : -1; }

  function reorderColumns(f, fromIdx, toIdx) {
    pushUndo();
    f.colOrder = core.moveColumn(shownOrder(f), fromIdx, toIdx);
  }

  // The column beside `ci` as shown, hidden ones left out; -1 at the end
  function columnBeside(f, ci, step) {
    var order = shownOrder(f).filter(function(c) { return !isHidden(c); }), at = order.indexOf(ci) + step;
    return at >= 0 && at < order.length ? order[at] : -1;
  }

  // Draw the table again at the place it was scrolled to, with `ci` in sight
  function redrawAt(ci) {
    var wrap = contentEl.querySelector(".vw-table-wrap"), x = wrap ? wrap.scrollLeft : 0, y = wrap ? wrap.scrollTop : 0;
    renderView();
    wrap = contentEl.querySelector(".vw-table-wrap");
    if (!wrap) return null;
    wrap.scrollLeft = x;
    wrap.scrollTop = y;
    var th = wrap.querySelector('thead th[data-col="' + ci + '"]');
    if (th) th.scrollIntoView({ block: "nearest", inline: "nearest" });
    return th;
  }

  function setColumnWidth(table, ci, width) {
    var px = width + "px";
    table.querySelectorAll('[data-col="' + ci + '"]').forEach(function(cell) {
      cell.style.boxSizing = "border-box";
      cell.style.width = cell.style.minWidth = cell.style.maxWidth = px;
      cell.style.overflow = "hidden";
      cell.style.textOverflow = "ellipsis";
      // Too narrow for its name: the filter icon, which opens the column's
      // menu, stays at the right edge
      if (cell.tagName === "TH") {
        cell.classList.remove("vw-narrow");
        cell.classList.toggle("vw-narrow", cell.scrollWidth > cell.clientWidth);
      }
    });
  }

  // As wide as the widest value on this page, up to 600 pixels
  function fitColumn(f, ci, table) {
    var ctx = document.createElement("canvas").getContext("2d"), widest = 0;
    table.querySelectorAll('[data-col="' + ci + '"]').forEach(function(cell) {
      var css = getComputedStyle(cell), head = cell.tagName === "TH";
      ctx.font = css.fontWeight + " " + css.fontSize + " " + css.fontFamily;
      var text = head ? f.parsed.columns[ci] : cell.textContent.substring(0, 200);
      widest = Math.max(widest, ctx.measureText(text).width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) + (head ? 50 : 4));
    });
    f.colWidths = f.colWidths || {};
    f.colWidths[ci] = Math.round(Math.max(60, Math.min(widest, 600)));
    setColumnWidth(table, ci, f.colWidths[ci]);
  }

  // Put the cells of a drawn table in the order and widths of the view. Each
  // cell says which column it is of, as its place no longer does.
  function arrangeColumns(f) {
    if (!f || !f.parsed || !f.parsed.columns) return;
    contentEl.querySelectorAll(".vw-table:not([data-arranged])").forEach(function(table) {
      table.dataset.arranged = "1";
      var count = f.parsed.columns.length, moved = f.colOrder ? shownOrder(f) : null;
      table.querySelectorAll("tr").forEach(function(tr) {
        var lead = tr.children.length - count;
        if (lead < 1 || tr.classList.contains("vw-group-row")) return;
        var cells = Array.prototype.slice.call(tr.children, lead);
        cells.forEach(function(cell, ci) { cell.dataset.col = ci; });
        if (moved) moved.forEach(function(ci) { tr.appendChild(cells[ci]); });
      });
      Object.keys(f.colWidths || {}).forEach(function(ci) { setColumnWidth(table, ci, f.colWidths[ci]); });
      // Pinned columns stand side by side, after the row numbers
      var left = -1;
      table.querySelectorAll("thead tr:first-child th.pinned[data-col]").forEach(function(th) {
        if (th.style.display === "none") return;
        if (left < 0) {
          left = 0;
          for (var lead = th.parentNode.firstElementChild; lead && lead.dataset.col === undefined; lead = lead.nextElementSibling) left += lead.offsetWidth;
        }
        var total = table.querySelector('.vw-summary-row [data-col="' + th.dataset.col + '"]');
        if (total) total.classList.add("pinned");
        table.querySelectorAll('[data-col="' + th.dataset.col + '"].pinned').forEach(function(cell) { cell.style.left = left + "px"; });
        th.style.zIndex = 5;
        left += th.offsetWidth;
      });
    });
  }

  // ── Feature 11: Selection summary ────────────────────────────
  var selectedRows = new Set();

  function updateSelectionSummary(f) {
    var selEl = document.getElementById("vw-footer-selection");
    if (!selEl) return;
    if (selectedRows.size === 0) {
      selEl.style.display = "none";
      return;
    }
    selEl.style.display = "";
    var parts = [selectedRows.size + " selected"];
    // Compute stats for up to 3 numeric columns
    var numCols = [];
    f.parsed.colTypes.forEach(function(t, i) { if (t === "num") numCols.push(i); });
    var showCols = numCols.slice(0, 3);
    showCols.forEach(function(ci) {
      var sum = 0, count = 0, mn = Infinity, mx = -Infinity;
      selectedRows.forEach(function(idx) {
        var v = f.parsed.rows[idx] ? f.parsed.rows[idx][ci] : NaN;
        if (typeof v === "number" && !isNaN(v)) { sum += v; count++; if (v < mn) mn = v; if (v > mx) mx = v; }
      });
      if (count > 0) {
        var fmt = function(n) { return n.toLocaleString(undefined, {maximumFractionDigits:1}); };
        parts.push(f.parsed.columns[ci] + ": Σ" + fmt(sum) + " μ" + fmt(sum / count) + " [" + fmt(mn) + "–" + fmt(mx) + "]");
      }
    });
    // For sequence formats, show total bp
    var seqCols = [];
    f.parsed.colTypes.forEach(function(t, i) { if (isSeqType(t)) seqCols.push(i); });
    if (seqCols.length > 0) {
      var totalBp = 0;
      selectedRows.forEach(function(idx) {
        var s = f.parsed.rows[idx] ? String(f.parsed.rows[idx][seqCols[0]] || "") : "";
        totalBp += s.length;
      });
      if (totalBp > 0) parts.push(totalBp.toLocaleString() + " bp");
    }
    selEl.textContent = parts.join(" | ");
  }

  // ── Filtering ──────────────────────────────────────────────────
  // Cache the wrapped rows array per file to avoid repeated .map() on large datasets
  var _cachedFile = null, _cachedAll = null;
  function getAllWrapped(f) {
    if (_cachedFile === f && _cachedAll) return _cachedAll;
    _cachedFile = f;
    _cachedAll = f.parsed.rows.map(function(r, i) { return { row: r, idx: i }; });
    return _cachedAll;
  }

  // The region narrows its own sequence's filter, so taking that filter off
  // (its tag above the table, or the column's filter) takes the region off.
  function activeRegionFilter() {
    if (!regionFilter) return null;
    var set = colFilters[regionFilter.col];
    if (!set || set.size !== 1 || !set.has(regionFilter.name)) regionFilter = null;
    return regionFilter;
  }

  // The view of a file as one description: what the table filters, sorts
  // and hides. The table, and the BioLang it copies, both come from it.
  function describeView(f) {
    var filters = Object.keys(colFilters).map(function(k) {
      return { col: Number(k), values: Array.from(colFilters[k]) };
    }).sort(function(a, b) { return a.col - b.col; });
    var sort = [];
    if (groupByCol >= 0 && groupByCol < f.parsed.columns.length) sort.push({ col: groupByCol, asc: true });
    var keys = sortCols.length ? sortCols : (sortCol >= 0 ? [{ col: sortCol, asc: sortAsc }] : []);
    keys.forEach(function(k) { if (k.col !== groupByCol) sort.push({ col: k.col, asc: k.asc }); });
    var hidden = hiddenCols[activeTab] ? Array.from(hiddenCols[activeTab]) : [];
    var picked = pickedOf(f);
    return {
      format: f.parsed.format, subtype: f.parsed.subtype || null, file: f.name,
      columns: f.parsed.columns, colTypes: f.parsed.colTypes,
      filters: filters, region: Object.keys(colFilters).length ? activeRegionFilter() : null,
      search: { term: searchTerm || "", regex: !!regexSearch }, motif: motifTerm || "",
      sort: sort, hidden: hidden,
      picked: picked ? picked.mask : null,
      quick: f.quick && f.quick.length ? f.quick : null,
      annotation: f.quick && f.quick.length && f.parsed.format === "vcf" ? core.vcfAnnotationFormat(vcfInfoOf(f)) : null,
      bookmarks: bookmarkFilterActive && bookmarkedRows[activeTab] && bookmarkedRows[activeTab].size ? bookmarkedRows[activeTab] : null
    };
  }

  // Read and set the open file's view, for tests and saved sessions.
  window.BioPeekView = {
    describe: function() { var f = files[activeTab]; return f ? describeView(f) : null; },
    // The record numbers (0-based) the table shows, in its order.
    shown: function() { var f = files[activeTab]; return f ? core.sortView(describeView(f), getFilteredRows(f)).map(function(it) { return it.idx; }) : []; },
    code: function() { var f = files[activeTab]; return f ? core.bioLangFromView(describeView(f)) : null; },
    // The given records' cells in the given columns, as text.
    cells: function(idxs, cols) {
      var f = files[activeTab];
      return f ? idxs.map(function(i) { return cols.map(function(c) { return String(f.parsed.rows[i][c]); }); }) : [];
    },
    // { filters: [{col, values}], region: {col, name, start, end}, search, regex, sort: [{col, asc}], groupBy }
    apply: function(v) {
      colFilters = {};
      (v.filters || []).forEach(function(fl) { colFilters[fl.col] = new Set(fl.values.map(String)); });
      regionFilter = null;
      if (v.region) { colFilters[v.region.col] = new Set([v.region.name]); regionFilter = v.region; }
      searchTerm = v.search || ""; regexSearch = !!v.regex;
      sortCols = (v.sort || []).map(function(k) { return { col: k.col, asc: k.asc }; });
      sortCol = sortCols.length ? sortCols[0].col : -1; sortAsc = sortCols.length ? sortCols[0].asc : true;
      groupByCol = v.groupBy === undefined ? -1 : v.groupBy;
      currentPage = 0; _filterCache = null; _filterKey = "";
      renderView();
    }
  };

  var _filterCache = null, _filterKey = "";
  // The summary row's cells for the given rows. "of" is the file's row count
  // when the rows are a filtered part of it (0 when they are all of them).
  function summaryOver(f, rows, of) {
    var n = rows.length, scope = of ? n.toLocaleString() + " rows shown, of " + of.toLocaleString() : n.toLocaleString() + " rows";
    return f.parsed.columns.map(function(col, ci) {
      var colType = f.parsed.colTypes[ci];
      if (colType === "num") {
        var sum = 0, count = 0, mn = Infinity, mx = -Infinity;
        for (var ri = 0; ri < n; ri++) {
          var v = rows[ri][ci];
          if (typeof v === "number" && !isNaN(v)) { sum += v; count++; if (v < mn) mn = v; if (v > mx) mx = v; }
        }
        if (count) return { text: "\u03bc" + (sum / count).toFixed(1), title: "Min: " + mn + " Max: " + mx + " Mean: " + (sum / count).toFixed(2) + " n=" + count + " of " + scope, type: "num" };
        return { text: "", title: "", type: "num" };
      } else if (colType === "seq") {
        return { text: "seq", title: "", type: "seq" };
      } else {
        var uniq = new Set();
        for (var ri = 0; ri < n; ri++) uniq.add(rows[ri][ci]);
        return { text: (uniq.size > 100 ? "100+" : uniq.size) + " uniq", title: uniq.size + " unique values in " + scope, type: "text" };
      }
    });
  }

  function getFilteredRows(f) {
    // Cache key: avoid recomputing when called multiple times per render
    var cfKey = JSON.stringify(activeRegionFilter()) + Object.keys(colFilters).map(function(k) { return k + ":" + Array.from(colFilters[k]).sort().join("+"); }).join(",");
    var key = activeTab + "|" + searchTerm + "|" + motifTerm + "|" + cfKey + "|" + f.parsed.rows.length + "|rx:" + regexSearch + "|bf:" + bookmarkFilterActive + "|pick:" + (pickedOf(f) ? f.picked.id : "") + "|q:" + JSON.stringify(f.quick || []);
    if (_filterCache && _filterKey === key) return _filterCache;

    var rows = core.filterView(describeView(f), getAllWrapped(f));
    _filterCache = rows;
    _filterKey = key;
    return rows;
  }

  function updateFooter(f) {
    var ff = files[activeTab];
    var hasColFilters = Object.keys(colFilters).length > 0;
    var quickOn = !!(f.quick && f.quick.length);
    var filtered = (searchTerm || hasColFilters || pickedOf(f) || quickOn) ? getFilteredRows(f) : getAllWrapped(f);
    var total = filtered.length;
    var totalPages = Math.ceil(total / pageSize) || 1;
    // Show row range for current page
    var pageLabel = "";
    if (totalPages > 1) {
      var pStart = currentPage * pageSize + 1;
      var pEnd = Math.min((currentPage + 1) * pageSize, total);
      pageLabel = " · showing " + pStart.toLocaleString() + "-" + pEnd.toLocaleString() + " · page " + (currentPage + 1) + "/" + totalPages;
    }
    var groupLabel = "";
    if (groupByCol >= 0 && groupByCol < f.parsed.columns.length) {
      var groups = new Set();
      filtered.forEach(function(item) { groups.add(String(item.row[groupByCol])); });
      groupLabel = " · " + groups.size + " groups";
    }
    var hlLabel = highlightRule ? " · highlight: " + f.parsed.columns[highlightRule.col] + " " + highlightRule.op + " " + highlightRule.value : "";
    var truncLabel = "";
    if (ff && ff.truncated) {
      var loadedSize = loadedBytesOf(ff);
      if (ff.bam) truncLabel = ff.bam.region ? " · REGION " + ff.bam.region.label : " · PREVIEW (the start of " + formatBytes(ff.size) + ")";
      else truncLabel = loadedSize < ff.size ? " · PREVIEW (" + formatBytes(loadedSize) + " of " + formatBytes(ff.size) + ")" : "";
    }
    footerRows.textContent = total.toLocaleString() + " rows" + pageLabel + groupLabel + hlLabel + truncLabel;
    if (ff && ff.truncated) footerRows.style.color = "var(--vw-amber)";
    else footerRows.style.color = "";
    if ((searchTerm || hasColFilters || quickOn) && total !== f.parsed.rows.length) {
      footerFilter.style.display = "";
      footerFilter.textContent = "(filtered from " + f.parsed.rows.length.toLocaleString() + ")";
    } else {
      footerFilter.style.display = "none";
    }
  }

  // ── Helpers ────────────────────────────────────────────────────
  // Text as HTML, quotes too, so it is safe in an attribute as well.
  var HTML_CHARS = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c) { return HTML_CHARS[c]; });
  }
  function htmlChar(c) { return HTML_CHARS[c] || c; }

  function formatBytes(b) {
    if (b < 1024) return b + " B";
    if (b < 1048576) return (b / 1024).toFixed(1) + " KB";
    if (b < 1073741824) return (b / 1048576).toFixed(1) + " MB";
    return (b / 1073741824).toFixed(2) + " GB";
  }

  // Helper: check if colType is any sequence type (DNA or protein)
  function isSeqType(t) { return t === "seq" || t === "pseq"; }

  // Each colouring below returns HTML: every character of the value is
  // escaped (VCF's <DEL>, quality's < and >, anything a file holds).
  function colorSequence(seq, colType) {
    if (!seqColorEnabled) return escapeHtml(seq);
    if (colType === "pseq") return colorProtein(seq);
    var parts = [];
    for (var i = 0; i < seq.length; i++) {
      var c = seq.charAt(i).toUpperCase();
      if (c === "A" || c === "T" || c === "C" || c === "G" || c === "U" || c === "N") {
        parts.push('<span class="nt-' + (c === "U" ? "T" : c) + '">' + seq.charAt(i) + '</span>');
      } else {
        parts.push(htmlChar(seq.charAt(i)));
      }
    }
    return parts.join("");
  }

  // Amino acid coloring by physicochemical property (Zappo scheme)
  // Hydrophobic (amber): A, I, L, M, F, W, V
  // Polar (green): S, T, N, Q
  // Positive charge (blue): K, R, H
  // Negative charge (red): D, E
  // Aromatic (purple): F, W, Y  (F,W overlap with hydrophobic — aromatic takes precedence)
  // Special (cyan): C, G, P
  var AA_CLASS = {
    A:"aa-hyd",I:"aa-hyd",L:"aa-hyd",M:"aa-hyd",V:"aa-hyd",
    F:"aa-aro",W:"aa-aro",Y:"aa-aro",
    S:"aa-pol",T:"aa-pol",N:"aa-pol",Q:"aa-pol",
    K:"aa-pos",R:"aa-pos",H:"aa-pos",
    D:"aa-neg",E:"aa-neg",
    C:"aa-spc",G:"aa-spc",P:"aa-spc",
    X:"aa-unk",U:"aa-spc",O:"aa-spc",B:"aa-unk",Z:"aa-unk",J:"aa-unk"
  };

  function colorProtein(seq) {
    if (!seqColorEnabled) return escapeHtml(seq);
    var parts = [];
    for (var i = 0; i < seq.length; i++) {
      var c = seq.charAt(i).toUpperCase();
      var cls = AA_CLASS[c];
      if (cls) {
        parts.push('<span class="' + cls + '">' + seq.charAt(i) + '</span>');
      } else if (c === "*") {
        parts.push('<span class="aa-stop">*</span>');
      } else {
        parts.push(htmlChar(seq.charAt(i)));
      }
    }
    return parts.join("");
  }

  function colorSequenceWithCodons(seq) {
    if (!seqColorEnabled) return escapeHtml(seq);
    if (seq.length <= 6) return colorSequence(seq);
    var parts = [];
    for (var i = 0; i < seq.length; i++) {
      var c = seq.charAt(i).toUpperCase();
      var codonGroup = Math.floor(i / 3) % 2;
      var bgOpacity = codonGroup === 0 ? "0.05" : "0.12";
      var inner;
      if (c === "A" || c === "T" || c === "C" || c === "G" || c === "U" || c === "N") {
        inner = '<span class="nt-' + (c === "U" ? "T" : c) + '">' + seq.charAt(i) + '</span>';
      } else {
        inner = htmlChar(seq.charAt(i));
      }
      parts.push('<span style="background:rgba(100,116,139,' + bgOpacity + ')">' + inner + '</span>');
    }
    return parts.join("");
  }

  function colorQuality(qual) {
    var parts = [];
    for (var i = 0; i < qual.length; i++) {
      var q = qual.charCodeAt(i) - 33;
      var cls = q >= 30 ? "q-hi" : q >= 20 ? "q-md" : q >= 10 ? "q-lo" : "q-bad";
      parts.push('<span class="' + cls + '">' + htmlChar(qual.charAt(i)) + '</span>');
    }
    return parts.join("");
  }

  function colorCigar(cigar) {
    if (!cigar || cigar === "*") return '<span class="cigar-S">*</span>';
    var out = "", at = 0, re = /(\d+)([MIDNSHP=X])/g, m;
    while ((m = re.exec(cigar)) !== null) {
      out += escapeHtml(cigar.substring(at, m.index)) + '<span class="cigar-' + m[2] + '">' + m[1] + m[2] + '</span>';
      at = re.lastIndex;
    }
    return out + escapeHtml(cigar.substring(at));
  }

  function colorFlag(flag) {
    var parts = [];
    if (flag & 4) parts.push('<span class="flag-unmapped">unmapped</span>');
    else {
      if (flag & 1) parts.push('<span class="flag-paired">paired</span>');
      if (flag & 256) parts.push('<span class="flag-secondary">secondary</span>');
      if (flag & 2048) parts.push('<span class="flag-secondary">supplementary</span>');
      if (flag & 16) parts.push('reverse');
    }
    return escapeHtml(flag) + (parts.length ? ' <span style="font-size:12px;color:var(--vw-text-muted)">(' + parts.join(", ") + ')</span>' : '');
  }

  function colorFilter(val) {
    var s = String(val);
    if (s === "PASS" || s === ".") return '<span class="filter-pass">' + s + '</span>';
    return '<span class="filter-fail">' + escapeHtml(s) + '</span>';
  }

  // ── Row detail panel ──
  var detailPanel = null;

  // ── Genome browser links ───────────────────────────────────────
  // A record's place, 1-based and closed: BED's 0-based start is moved on
  // by one; VCF, GFF and SAM are 1-based already. A CSV or TSV with
  // chrom/start/end columns is read as 1-based, which the link says.
  function recordSpan(f, row) {
    var fmt = f.parsed.format;
    if (["vcf", "bed", "gff", "sam"].indexOf(fmt) >= 0) return core.rowSpan(fmt, row);
    var cols = f.parsed.columns;
    var ci = cols.findIndex(function(c) { return /^(#?chrom|chr|seqname|seqid)$/i.test(c); });
    var si = cols.findIndex(function(c) { return /^(pos|position|start|chromstart)$/i.test(c); });
    if (ci < 0 || si < 0) return null;
    var ei = cols.findIndex(function(c) { return /^(end|chromend|stop)$/i.test(c); });
    var start = Number(row[si]), end = ei >= 0 ? Number(row[ei]) : start;
    return isFinite(start) ? { name: String(row[ci]), start: start, end: isFinite(end) ? end : start, assumed: true } : null;
  }

  // The assembly the file states (as the tracks view reads it), or the one
  // chosen for this file; null when neither.
  function fileAssembly(f) {
    if (f.assemblyChoice) return f.assemblyChoice;
    var header = f.parsed.format === "sam" ? f.parsed.headerText : (f.text || f.rawPreview || "").slice(0, 500000);
    var named = typeof Tracks !== "undefined" && Tracks.statedReference ? Tracks.statedReference(f.parsed.format, header).assembly : "";
    var a = core.assemblyFromName(named);
    return a ? a.key : null;
  }

  function openGenomeLink(f, site, span) {
    if (!span) { showToast("This record has no place on the genome"); return; }
    var key = fileAssembly(f);
    if (!key) {
      askAssembly(f, function(chosen) { f.assemblyChoice = chosen; openGenomeLink(f, site, span); });
      return;
    }
    var link = core.genomeLink(site, key, span);
    if (!link.url) { showToast("No link: " + link.why); return; }
    if (span.assumed) showToast("Start read as 1-based (the file does not say)");
    window.open(link.url, "_blank", "noopener");
  }

  // Messages and questions in BioPeek's own dialog, not the browser's alert
  // and prompt: those look foreign, stop the whole page and can be turned
  // off by the browser.
  var appDialogCount = 0;
  function appDialog(title, className) {
    var d = document.createElement("dialog");
    d.className = "vw-about vw-app-dialog" + (className ? " " + className : "");
    var id = "vw-app-dialog-" + (++appDialogCount);
    d.setAttribute("aria-labelledby", id);
    var h = document.createElement("h2");
    h.id = id;
    h.textContent = title;
    d.appendChild(h);
    return d;
  }
  function appButton(text, value) {
    var b = document.createElement("button");
    b.className = "vw-tbtn";
    b.value = value;
    b.textContent = text;
    return b;
  }
  function tellUser(title, message) {
    var d = appDialog(title);
    var p = document.createElement("p");
    p.textContent = message;
    var form = document.createElement("form");
    form.method = "dialog";
    var row = document.createElement("p");
    var ok = appButton("OK", "ok");
    ok.autofocus = true;
    row.appendChild(ok);
    form.appendChild(row);
    d.append(p, form);
    d.addEventListener("close", function() { d.remove(); });
    document.body.appendChild(d);
    d.showModal();
  }
  // opts: title, label, value, placeholder, hint, ok (button text),
  // check(value) giving a message when the value will not do, multiline,
  // readonly (to show text to copy). done(value) runs on OK only.
  function askUser(opts, done) {
    var d = appDialog(opts.title, "vw-ask");
    var form = document.createElement("form");
    form.method = "dialog";
    var field = document.createElement(opts.multiline ? "textarea" : "input");
    field.id = "vw-ask-field-" + appDialogCount;
    field.className = "vw-ask-field";
    if (!opts.multiline) field.type = "text";
    else field.rows = 8;
    field.value = opts.value || "";
    if (opts.placeholder) field.placeholder = opts.placeholder;
    if (opts.readonly) field.readOnly = true;
    field.spellcheck = false;
    field.setAttribute("autocomplete", "off");
    if (opts.label) {
      var label = document.createElement("label");
      label.htmlFor = field.id;
      label.textContent = opts.label;
      form.appendChild(label);
    }
    form.appendChild(field);
    if (opts.hint) {
      var hint = document.createElement("p");
      hint.className = "vw-ask-hint";
      hint.textContent = opts.hint;
      form.appendChild(hint);
    }
    var problem = document.createElement("p");
    problem.className = "vw-ask-problem";
    problem.setAttribute("role", "alert");
    problem.hidden = true;
    form.appendChild(problem);
    var row = document.createElement("p");
    var ok = appButton(opts.ok || "OK", "ok");
    row.appendChild(ok);
    if (!opts.readonly) {
      row.appendChild(document.createTextNode(" "));
      var cancel = appButton("Cancel", "cancel");
      cancel.formNoValidate = true;
      row.appendChild(cancel);
    }
    form.appendChild(row);
    d.appendChild(form);
    var answer = null;
    form.addEventListener("submit", function(e) {
      var pressed = e.submitter ? e.submitter.value : "ok";
      if (pressed !== "ok" || opts.readonly) return;
      var value = field.value.trim();
      var bad = !value ? "Type something first, or press Cancel." : opts.check ? opts.check(value) : null;
      if (bad) {
        e.preventDefault();
        problem.textContent = bad;
        problem.hidden = false;
        field.setAttribute("aria-invalid", "true");
        field.focus();
        return;
      }
      answer = value;
    });
    field.addEventListener("input", function() { problem.hidden = true; field.removeAttribute("aria-invalid"); });
    d.addEventListener("close", function() {
      d.remove();
      if (answer !== null) done(answer);
    });
    document.body.appendChild(d);
    d.showModal();
    field.focus();
    field.select();
  }

  // A BAM larger than what is shown, opened without its index: ask for the
  // index once, as only with it can BioPeek go to any region. "Don't ask
  // again" is kept between visits; "Add index (.bai)" stays above the reads.
  var ASK_INDEX_KEY = "biopeek-ask-bam-index";
  function askBamIndex(f) {
    if (store.get(ASK_INDEX_KEY) === "no") return;
    var d = document.createElement("dialog");
    d.className = "vw-about vw-index-ask";
    d.setAttribute("aria-labelledby", "vw-index-title");
    d.innerHTML = '<h2 id="vw-index-title">Add the index for ' + escapeHtml(f.name) + '?</h2>' +
      '<p>BioPeek shows the first reads of this file. With its .bai index (made by samtools index), it can go to any region.</p>' +
      '<form method="dialog"><p><label><input type="checkbox" id="vw-index-never"> Don\'t ask again</label></p>' +
      '<p><button class="vw-tbtn" value="choose" autofocus>Choose index file</button> <button class="vw-tbtn" value="skip">Continue without</button></p></form>';
    d.addEventListener("close", function() {
      if (d.querySelector("#vw-index-never").checked) store.set(ASK_INDEX_KEY, "no");
      var choose = d.returnValue === "choose";
      d.remove();
      if (!choose) return;
      var pick = document.createElement("input");
      pick.type = "file";
      pick.accept = ".bai";
      pick.addEventListener("change", function() { if (pick.files[0]) attachBamIndex(pick.files[0]); });
      pick.click();
    });
    document.body.appendChild(d);
    d.showModal();
  }

  // The file does not say its assembly: ask, once per file.
  function askAssembly(f, done) {
    var d = document.createElement("dialog");
    d.className = "vw-about vw-assembly-ask";
    d.setAttribute("aria-labelledby", "vw-asm-title");
    d.innerHTML = '<h2 id="vw-asm-title">Which assembly is this file on?</h2>' +
      '<p>' + escapeHtml(f.displayName || f.name) + ' does not say. A link to the wrong assembly shows the wrong place, so choose the one the file was made on.</p>' +
      '<form method="dialog"><label for="vw-asm-pick">Assembly</label> <select id="vw-asm-pick"></select>' +
      '<p><button class="vw-tbtn" value="ok" autofocus>Open link</button> <button class="vw-tbtn" value="cancel">Cancel</button></p></form>';
    var sel = d.querySelector("select");
    core.ASSEMBLIES.forEach(function(a) {
      var o = document.createElement("option");
      o.value = a.key;
      o.textContent = a.label;
      sel.appendChild(o);
    });
    d.addEventListener("close", function() {
      var ok = d.returnValue === "ok";
      var chosen = sel.value;
      d.remove();
      if (ok) done(chosen);
    });
    document.body.appendChild(d);
    d.showModal();
  }

  function showDetailPanel(f, rowIdx) {
    closeDetailPanel();
    var row = f.parsed.rows[rowIdx];
    if (!row) return;

    detailPanel = document.createElement("div");
    detailPanel.className = "vw-detail-panel";

    // Prev / Next follow the table as shown: sorted, filtered, this page.
    var shown = Array.prototype.slice.call(contentEl.querySelectorAll("tr[data-record-idx]"));
    var pos = shown.findIndex(function(tr) { return Number(tr.dataset.recordIdx) === rowIdx; });
    shown.forEach(function(tr) { tr.classList.toggle("vw-row-current", Number(tr.dataset.recordIdx) === rowIdx); });
    if (pos >= 0) shown[pos].scrollIntoView({ block: "nearest" });

    var header = document.createElement("div");
    header.className = "vw-detail-header";
    header.innerHTML = '<span>Record #' + (rowIdx + 1) + ' — ' + f.parsed.format.toUpperCase() +
      (pos >= 0 ? ' <span class="vw-detail-pos">(' + (pos + 1) + ' of ' + shown.length + ' shown)</span>' : '') + '</span>';
    var nav = document.createElement("div");
    nav.className = "vw-detail-nav";
    [["Previous record", "\u2039 Prev", pos - 1], ["Next record", "Next \u203a", pos + 1]].forEach(function(b) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "vw-detail-step";
      btn.textContent = b[1];
      btn.setAttribute("aria-label", b[0]);
      var target = pos >= 0 ? shown[b[2]] : null;
      btn.disabled = !target;
      if (target) btn.addEventListener("click", function() { showDetailPanel(f, Number(target.dataset.recordIdx)); });
      nav.appendChild(btn);
    });
    header.appendChild(nav);
    var closeBtn = document.createElement("button");
    closeBtn.className = "vw-detail-close";
    closeBtn.textContent = "\u00d7";
    closeBtn.setAttribute("aria-label", "Close record details");
    closeBtn.addEventListener("click", closeDetailPanel);
    header.appendChild(closeBtn);
    detailPanel.appendChild(header);

    var body = document.createElement("div");
    body.className = "vw-detail-body";

    var vcfSampleCols = f.parsed.format === "vcf" ? vcfSampleColumns(f) : [];
    if (vcfSampleCols.length) body.appendChild(detailHeading("Site", "The variant itself, the same for every sample"));

    f.parsed.columns.forEach(function(col, ci) {
      // FORMAT and the samples are shown, decoded, in the Samples section.
      if (vcfSampleCols.length && ci >= 8 && ci < f.parsed.vcfColumns) return;
      var dr = document.createElement("div");
      dr.className = "vw-detail-row";
      var label = document.createElement("div");
      label.className = "vw-detail-label";
      label.textContent = col;
      var value = document.createElement("div");
      value.className = "vw-detail-value";
      var val = row[ci];
      var colType = f.parsed.colTypes[ci];

      if (colType === "seq") {
        value.classList.add("vw-detail-seq");
        value.innerHTML = colorSequence(String(val));
      } else if (colType === "qual") {
        value.classList.add("vw-detail-seq");
        value.innerHTML = colorQuality(String(val));
      } else if (col === "FLAG" && f.parsed.format === "sam") {
        value.innerHTML = colorFlag(val);
      } else if (col === "CIGAR" && f.parsed.format === "sam") {
        value.innerHTML = colorCigar(String(val));
      } else if (col === "FILTER" && f.parsed.format === "vcf") {
        value.innerHTML = colorFilter(val);
      } else if (colType === "num") {
        value.style.color = "var(--vw-cyan)";
        value.textContent = typeof val === "number" ? val.toLocaleString() : val;
      } else {
        value.textContent = String(val);
      }
      dr.appendChild(label);
      dr.appendChild(value);
      body.appendChild(dr);
    });

    // Extra info for SAM
    if (f.parsed.format === "sam") {
      var flag = row[1];
      var extras = [];
      if (flag & 4) extras.push("UNMAPPED");
      if (flag & 1) extras.push("PAIRED");
      if (flag & 2) extras.push("PROPER_PAIR");
      if (flag & 16) extras.push("REVERSE");
      if (flag & 32) extras.push("MATE_REVERSE");
      if (flag & 64) extras.push("READ1");
      if (flag & 128) extras.push("READ2");
      if (flag & 256) extras.push("SECONDARY");
      if (flag & 512) extras.push("FAILED_QC");
      if (flag & 1024) extras.push("DUPLICATE");
      if (flag & 2048) extras.push("SUPPLEMENTARY");
      if (extras.length) {
        var dr2 = document.createElement("div");
        dr2.className = "vw-detail-row";
        dr2.innerHTML = '<div class="vw-detail-label">Flag bits</div><div class="vw-detail-value">' + extras.join(" | ") + '</div>';
        body.appendChild(dr2);
      }
    }

    // Extra info for VCF: parse INFO field into key-value pairs
    if (f.parsed.format === "vcf") {
      var infoIdx = f.parsed.columns.indexOf("INFO");
      if (infoIdx === -1) infoIdx = f.parsed.columns.indexOf("info");
      if (infoIdx >= 0 && row[infoIdx] && row[infoIdx] !== ".") {
        var infoPairs = parseInfoField(row[infoIdx]);
        if (infoPairs.length) {
          var infoHeader = document.createElement("div");
          infoHeader.className = "vw-detail-row";
          infoHeader.innerHTML = '<div class="vw-detail-label" style="color:var(--vw-accent);font-weight:700;border-top:1px solid var(--vw-border);padding-top:8px;margin-top:4px">INFO Fields (' + infoPairs.length + ')</div><div class="vw-detail-value"></div>';
          body.appendChild(infoHeader);
          infoPairs.forEach(function(kv) {
            var dr3 = document.createElement("div");
            dr3.className = "vw-detail-row";
            dr3.innerHTML = '<div class="vw-detail-label" style="padding-left:12px;font-family:monospace;font-size:12px">' + escapeHtml(kv.key) + '</div><div class="vw-detail-value" style="font-family:monospace;font-size:12px">' + escapeHtml(kv.value) + '</div>';
            body.appendChild(dr3);
          });
        }
      }
    }

    if (vcfSampleCols.length) appendVcfSamples(f, row, body, vcfSampleCols);

    detailPanel.appendChild(body);
    document.body.appendChild(detailPanel);
  }

  // ── VCF samples ────────────────────────────────────────────────
  // The index of FORMAT when the VCF has samples, else -1.
  function vcfSampleStart(f) {
    return f.parsed.format === "vcf" && (f.parsed.vcfColumns || 8) > 9 && f.parsed.columns[8] === "FORMAT" ? 8 : -1;
  }
  // The column indexes of the samples.
  function vcfSampleColumns(f) {
    if (vcfSampleStart(f) < 0) return [];
    var out = [];
    for (var c = 9; c < f.parsed.vcfColumns; c++) out.push(c);
    return out;
  }
  function detailHeading(text, hint) {
    var h = document.createElement("div");
    h.className = "vw-detail-row vw-detail-section";
    h.innerHTML = '<div class="vw-detail-label">' + escapeHtml(text) + '</div><div class="vw-detail-value">' + escapeHtml(hint || "") + '</div>';
    return h;
  }
  // The chosen sample's GT, DP, GQ and AD, decoded, and the raw values of
  // every key. The choice is kept per file, so Prev/Next stay on that sample.
  function appendVcfSamples(f, row, body, sampleCols) {
    var chosen = sampleCols.indexOf(f.vcfSample) >= 0 ? f.vcfSample : sampleCols[0];
    f.vcfSample = chosen;
    body.appendChild(detailHeading("Samples", sampleCols.length + (sampleCols.length === 1 ? " sample" : " samples") + "; FORMAT " + row[8]));
    var pick = document.createElement("div");
    pick.className = "vw-detail-row";
    var label = document.createElement("label");
    label.className = "vw-detail-label";
    label.textContent = "Sample";
    label.htmlFor = "vw-vcf-sample";
    var sel = document.createElement("select");
    sel.id = "vw-vcf-sample";
    sel.className = "vw-vcf-sample";
    sampleCols.forEach(function(c) {
      var o = document.createElement("option");
      o.value = String(c);
      o.textContent = f.parsed.columns[c];
      if (c === chosen) o.selected = true;
      sel.appendChild(o);
    });
    var wrap = document.createElement("div");
    wrap.className = "vw-detail-value";
    wrap.appendChild(sel);
    pick.appendChild(label);
    pick.appendChild(wrap);
    body.appendChild(pick);
    var decoded = document.createElement("div");
    decoded.className = "vw-vcf-sample-fields";
    body.appendChild(decoded);
    function show(c) {
      var s = core.vcfSampleSummary(row, f.parsed.columns, c);
      decoded.innerHTML = "";
      if (!s) return;
      var shown = [["GT", s.GT, "Genotype"], ["DP", s.DP, "Read depth"], ["GQ", s.GQ, "Genotype quality"], ["AD", s.AD, "Reads per allele"]];
      Object.keys(s.fields).forEach(function(k) {
        if (["GT", "DP", "GQ", "AD"].indexOf(k) < 0) shown.push([k, s.fields[k], ""]);
      });
      shown.forEach(function(e) {
        var dr = document.createElement("div");
        dr.className = "vw-detail-row";
        dr.dataset.key = e[0];
        dr.innerHTML = '<div class="vw-detail-label" title="' + escapeHtml(e[2]) + '">' + escapeHtml(e[0]) + '</div><div class="vw-detail-value">' + escapeHtml(e[1]) + '</div>';
        decoded.appendChild(dr);
      });
    }
    sel.addEventListener("change", function() { f.vcfSample = Number(sel.value); show(f.vcfSample); });
    show(chosen);
  }

  function closeDetailPanel() {
    document.querySelectorAll("tr.vw-row-current").forEach(function(tr) { tr.classList.remove("vw-row-current"); });
    if (detailPanel) {
      detailPanel.remove();
      detailPanel = null;
    }
  }

  function makeAsciiHistogram(values) {
    if (!values.length) return "(no data)";
    values = values.filter(function(v) { return typeof v === "number" && !isNaN(v); });
    if (!values.length) return "(no numeric data)";
    var min = safeMin(values);
    var max = safeMax(values);
    if (min === max) return "All values: " + min;
    var bins = 20;
    var binWidth = (max - min) / bins;
    var counts = new Array(bins).fill(0);
    values.forEach(function(v) {
      var b = Math.min(Math.floor((v - min) / binWidth), bins - 1);
      counts[b]++;
    });
    var maxCount = safeMax(counts);
    var barWidth = 30;
    var lines = [];
    for (var i = 0; i < bins; i++) {
      var lo = (min + i * binWidth).toFixed(1);
      var hi = (min + (i + 1) * binWidth).toFixed(1);
      var bar = Math.round(counts[i] / maxCount * barWidth);
      lines.push(padLeft(lo, 8) + " |" + "█".repeat(bar) + (counts[i] ? " " + counts[i] : ""));
    }
    return lines.join("\n");
  }

  function padLeft(s, n) { while (s.length < n) s = " " + s; return s; }

  // ── Export ─────────────────────────────────────────────────────
  function exportData(format) {
    var f = files[activeTab];
    if (!f) return;
    // The rows the table shows, in its order (sort and grouping)
    var rows = core.sortView(describeView(f), getFilteredRows(f));

    // Subset modes
    if (format.indexOf(":selected") !== -1) {
      rows = rows.filter(function(item) { return selectedRows.has(item.idx); });
      format = format.split(":")[0];
    } else if (format.indexOf(":page") !== -1) {
      var ps = currentPage * pageSize;
      rows = rows.slice(ps, ps + pageSize);
      format = format.split(":")[0];
    }

    var text, mime, ext;
    // Tables are written in the order shown; BED, SAM and VCF in the order
    // their formats ask for.
    var order = shownOrder(f), asShown = function(row) { return f.colOrder ? order.map(function(c) { return row[c]; }) : row; };

    if (format === "tsv") {
      var lines = [asShown(f.parsed.columns).join("\t")];
      rows.forEach(function(item) { lines.push(asShown(item.row).join("\t")); });
      text = lines.join("\n");
      mime = "text/tab-separated-values";
      ext = ".tsv";
    } else if (format === "bed" && f.parsed.format === "bed") {
      var lines = [];
      rows.forEach(function(item) { lines.push(item.row.slice(0, Math.min(item.row.length, 12)).join("\t")); });
      text = lines.join("\n");
      mime = "text/plain";
      ext = ".bed";
    } else if (format === "sam" && f.parsed.format === "sam") {
      text = (f.parsed.headerText || "") + rows.map(function(item) {
        // An edited tag is written as edited, not as it was read
        var exact = f.parsed.exactTags[item.idx];
        if (exact !== undefined && exact.replace(/\t/g, " ") !== item.row[11]) exact = undefined;
        return BamReader.samLine(item.row, exact) + "\n";
      }).join("");
      mime = "text/plain";
      ext = ".sam";
    } else if (format === "vcf" && f.parsed.format === "vcf") {
      // Only the file's own columns: an expanded INFO_ column is not a sample.
      var vcfWidth = f.parsed.vcfColumns || 8;
      var lines = ["#" + f.parsed.columns.slice(0, vcfWidth).join("\t")];
      rows.forEach(function(item) { lines.push(item.row.slice(0, vcfWidth).join("\t")); });
      text = lines.join("\n");
      mime = "text/plain";
      ext = ".vcf";
    } else {
      // CSV (default): a value with a comma, quote or line break is quoted,
      // the column names too
      var csvCell = function(v) {
        var s = v === null || v === undefined ? "" : String(v);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      var lines = [asShown(f.parsed.columns).map(csvCell).join(",")];
      rows.forEach(function(item) { lines.push(asShown(item.row).map(csvCell).join(",")); });
      text = lines.join("\n");
      mime = "text/csv";
      ext = ".csv";
    }

    var blob = new Blob([text], { type: mime });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = f.name.replace(/\.[^.]+$/, "") + (searchTerm || Object.keys(colFilters).length || pickedOf(f) ? "_filtered" : "") + ext;
    a.click();
    var used = a.href;
    setTimeout(function() { URL.revokeObjectURL(used); }, 30000);
  }

  // ── WASM ───────────────────────────────────────────────────────
  function loadWasm(callback) {
    if (wasm) { callback(null); return; }
    if (wasmLoading) { wasmQueue.push(callback); return; }
    wasmLoading = true;
    wasmQueue.push(callback);

    var script = document.createElement("script");
    script.type = "module";
    // Chrome extensions block inline module scripts (CSP); use external loader
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
      script.src = chrome.runtime.getURL("wasm-loader.js");
    } else {
      script.textContent = [
        'try {',
        '  var mod = await import("./wasm/bl_wasm.js");',
        '  await mod.default();',
        '  mod.init();',
        '  window.__blWasm = { evaluate: mod.evaluate, reset: mod.reset };',
        '  window.dispatchEvent(new Event("bl-wasm-ready"));',
        '} catch(e) {',
        '  window.__blWasmError = e;',
        '  window.dispatchEvent(new Event("bl-wasm-error"));',
        '}'
      ].join("\n");
    }
    document.head.appendChild(script);

    window.addEventListener("bl-wasm-ready", function() {
      wasm = window.__blWasm;
      wasmLoading = false;
      var q = wasmQueue.slice(); wasmQueue = [];
      q.forEach(function(cb) { cb(null); });
    }, { once: true });

    window.addEventListener("bl-wasm-error", function() {
      wasmLoading = false;
      var err = window.__blWasmError || new Error("WASM load failed");
      var q = wasmQueue.slice(); wasmQueue = [];
      q.forEach(function(cb) { cb(err); });
    }, { once: true });
  }

  // ── Feature: Smart Clipboard Paste Detection ──────────────────
  document.addEventListener("paste", function(e) {
    // Only handle paste when not in an input field
    var tag = (document.activeElement || {}).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    var text = (e.clipboardData || window.clipboardData || { getData: function() { return ""; } }).getData("text");
    if (!text || text.length < 5) return;

    // Auto-detect format from content
    var name = "pasted";
    if (text.charAt(0) === ">") name = "pasted.fasta";
    else if (text.charAt(0) === "@" && text.indexOf("+\n") >= 0) name = "pasted.fastq";
    else if (text.indexOf("##fileformat=VCF") === 0) name = "pasted.vcf";
    else if (text.indexOf("##gff") === 0 || text.indexOf("##gff-version") === 0) name = "pasted.gff";
    else if (/^chr\w+\t\d+\t\d+/.test(text)) name = "pasted.bed";
    else if (text.indexOf(",") >= 0 && text.indexOf("\n") >= 0) name = "pasted.csv";
    else if (text.indexOf("\t") >= 0 && text.indexOf("\n") >= 0) name = "pasted.tsv";
    else if (/^[ATCGNatcgn\s]{20,}$/.test(text.trim())) name = "pasted.fasta";
    else name = "pasted.txt";

    // If raw sequence without FASTA header, wrap it
    if (name === "pasted.fasta" && text.charAt(0) !== ">") {
      text = ">pasted_sequence\n" + text.trim();
    }

    e.preventDefault();
    addFile(name, text.length, text, false);
  });

  // ── Feature: Sequence Tools Popup (2) ────────────────────────
  var seqPopup = null;

  // IUPAC codes too (R/Y, K/M, B/V, D/H); U pairs with A.
  var COMPLEMENT = { A: "T", T: "A", U: "A", C: "G", G: "C", R: "Y", Y: "R", K: "M", M: "K", B: "V", V: "B", D: "H", H: "D", S: "S", W: "W", N: "N" };
  function reverseComplement(seq) {
    var out = new Array(seq.length);
    for (var i = 0; i < seq.length; i++) {
      var c = seq.charAt(seq.length - 1 - i), up = c.toUpperCase(), comp = COMPLEMENT[up];
      out[i] = comp ? (c === up ? comp : comp.toLowerCase()) : c;
    }
    return out.join("");
  }

  function calcGC(seq) {
    var s = seq.toUpperCase();
    var gc = 0, total = 0;
    for (var i = 0; i < s.length; i++) {
      if ("ATCG".indexOf(s[i]) >= 0) { total++; if (s[i] === "G" || s[i] === "C") gc++; }
    }
    return total > 0 ? (gc / total * 100).toFixed(1) + "%" : "N/A";
  }

  function translateDNA(seq) {
    var codons = {
      TTT:"F",TTC:"F",TTA:"L",TTG:"L",CTT:"L",CTC:"L",CTA:"L",CTG:"L",
      ATT:"I",ATC:"I",ATA:"I",ATG:"M",GTT:"V",GTC:"V",GTA:"V",GTG:"V",
      TCT:"S",TCC:"S",TCA:"S",TCG:"S",CCT:"P",CCC:"P",CCA:"P",CCG:"P",
      ACT:"T",ACC:"T",ACA:"T",ACG:"T",GCT:"A",GCC:"A",GCA:"A",GCG:"A",
      TAT:"Y",TAC:"Y",TAA:"*",TAG:"*",CAT:"H",CAC:"H",CAA:"Q",CAG:"Q",
      AAT:"N",AAC:"N",AAA:"K",AAG:"K",GAT:"D",GAC:"D",GAA:"E",GAG:"E",
      TGT:"C",TGC:"C",TGA:"*",TGG:"W",CGT:"R",CGC:"R",CGA:"R",CGG:"R",
      AGT:"S",AGC:"S",AGA:"R",AGG:"R",GGT:"G",GGC:"G",GGA:"G",GGG:"G"
    };
    var s = seq.toUpperCase().replace(/[^ATCG]/g, "");
    var aa = [];
    for (var i = 0; i + 2 < s.length; i += 3) aa.push(codons[s.substr(i, 3)] || "?");
    return aa.join("");
  }

  function compressDNA2bit(fastaText) {
    var records = [];
    var lines = fastaText.split("\n");
    var header = "", seq = [];
    function flush() {
      if (header || seq.length) {
        var s = seq.join("");
        var bytes = [];
        var map = {A:0, a:0, C:1, c:1, G:2, g:2, T:3, t:3};
        for (var i = 0; i < s.length; i += 4) {
          var b = 0;
          for (var j = 0; j < 4 && i+j < s.length; j++) {
            b |= ((map[s[i+j]] || 0) << (6 - j*2));
          }
          bytes.push(b);
        }
        var bin = String.fromCharCode.apply(null, bytes);
        records.push([header, btoa(bin), s.length]);
      }
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (line.charAt(0) === ">") {
        flush();
        header = line.substring(1);
        seq = [];
      } else { seq.push(line); }
    }
    flush();
    return btoa(unescape(encodeURIComponent(JSON.stringify(records))));
  }

  function decompressDNA2bit(encoded) {
    var json = decodeURIComponent(escape(atob(encoded)));
    var records = JSON.parse(json);
    var bases = "ACGT";
    var lines = [];
    for (var r = 0; r < records.length; r++) {
      lines.push(">" + records[r][0]);
      var bin = atob(records[r][1]);
      var len = records[r][2];
      var seq = "";
      for (var i = 0; i < bin.length; i++) {
        var b = bin.charCodeAt(i);
        for (var j = 0; j < 4 && seq.length < len; j++) {
          seq += bases[(b >> (6 - j*2)) & 3];
        }
      }
      for (var i = 0; i < seq.length; i += 80) lines.push(seq.substring(i, i + 80));
    }
    return lines.join("\n");
  }

  function showSeqPopup(x, y, seq) {
    closeSeqPopup();
    if (!seq || seq.length < 2) return;
    var clean = seq.replace(/\s/g, "");
    if (!/^[ATCGNatcgn]+$/.test(clean)) return; // not a DNA sequence

    seqPopup = document.createElement("div");
    seqPopup.className = "vw-seq-popup";
    var rows = [
      { label: "Length", value: clean.length + " bp" },
      { label: "GC%", value: calcGC(clean) },
      { label: "Rev Comp", value: clean.length <= 200 ? reverseComplement(clean) : reverseComplement(clean).substring(0, 200) + "..." },
    ];
    if (clean.length >= 3 && clean.length <= 3000) {
      rows.push({ label: "Protein", value: translateDNA(clean) });
    }
    seqPopup.innerHTML = rows.map(function(r) {
      return '<div class="vw-seq-popup-row"><span class="vw-seq-popup-label">' + r.label + '</span><span class="vw-seq-popup-value">' + escapeHtml(r.value) + '</span><button class="vw-seq-popup-copy" title="Copy" data-val="' + escapeHtml(r.value) + '">&#128203;</button></div>';
    }).join("");

    // Position
    document.body.appendChild(seqPopup);
    placePopup(seqPopup, { x: x, y: y + 10 }, { maxWidth: 380 });

    seqPopup.querySelectorAll(".vw-seq-popup-copy").forEach(function(btn) {
      btn.addEventListener("click", function() {
        navigator.clipboard.writeText(this.getAttribute("data-val")).then(function() {
          btn.textContent = "\u2713";
          setTimeout(function() { btn.innerHTML = "&#128203;"; }, 1500);
        });
      });
    });
  }

  function closeSeqPopup() {
    if (seqPopup) { seqPopup.remove(); seqPopup = null; }
  }

  document.addEventListener("mouseup", function(e) {
    var sel = window.getSelection();
    var text = sel ? sel.toString().trim() : "";
    if (text.length >= 3 && /^[ATCGNatcgn\s]+$/.test(text)) {
      showSeqPopup(e.clientX, e.clientY, text);
    }
  });

  document.addEventListener("mousedown", function(e) {
    if (seqPopup && !seqPopup.contains(e.target)) closeSeqPopup();
  });

  // ── Tooltips of icon buttons ─────────────────────────────────
  // The browser shows a title late, and never for the keyboard. For a control
  // without words it is shown here instead: the title is emptied while the tip
  // is up, and put back when it goes.
  (function() {
    var ICONS = "button[title], a[title], [role=button][title], .vw-tab-close[title], .col-filter-icon[title]";
    var tip = document.createElement("div"), owner = null, used = null, title = "", timer = null;
    tip.className = "vw-tip";
    tip.setAttribute("aria-hidden", "true");
    document.body.appendChild(tip);

    function hide() {
      clearTimeout(timer);
      tip.classList.remove("open");
      if (owner && owner.getAttribute("title") === "") owner.title = title;
      owner = null;
    }
    function show(el, wait) {
      if (el === owner) return;
      hide();
      if (!el || !el.title || el.textContent.replace(/[^\p{L}\p{N}]/gu, "").length > 1) return;
      owner = el;
      title = el.title;
      if (!el.hasAttribute("aria-label") && el.matches("button, a")) el.setAttribute("aria-label", title);
      el.title = "";
      timer = setTimeout(function() {
        if (!el.isConnected) return hide();
        tip.textContent = title;
        var at = el.getBoundingClientRect(), size = tip.getBoundingClientRect();
        var below = at.bottom + 6 + size.height <= window.innerHeight;
        tip.style.left = Math.max(6, Math.min(at.left + at.width / 2 - size.width / 2, window.innerWidth - size.width - 6)) + "px";
        tip.style.top = (below ? at.bottom + 6 : at.top - size.height - 6) + "px";
        tip.classList.add("open");
      }, wait);
    }
    var icon = function(e) { return e.target.closest ? e.target.closest(ICONS) : null; };
    document.addEventListener("pointerover", function(e) {
      if (e.pointerType !== "mouse" || (used && used.contains(e.target))) return;
      used = null;
      show(icon(e), 250);
    });
    document.documentElement.addEventListener("pointerleave", hide);
    document.addEventListener("focusin", function(e) { if (e.target.matches(":focus-visible")) show(icon(e), 0); });
    document.addEventListener("focusout", hide);
    // Before the click, which may change the title
    // and no tip again until the mouse has left the button
    document.addEventListener("pointerdown", function(e) { hide(); used = icon(e); }, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("scroll", hide, true);
  })();

  // ── Feature: Column Histogram Sidebar (3) ────────────────────
  var colSidebar = document.getElementById("vw-col-sidebar");
  var colSidebarClose = document.getElementById("vw-col-sidebar-close");

  function showColumnSidebar(f, colIdx) {
    if (!colSidebar) return;
    var colName = f.parsed.columns[colIdx];
    document.getElementById("vw-col-sidebar-title").textContent = colName;
    var body = document.getElementById("vw-col-sidebar-body");
    body.innerHTML = "";

    var values = f.parsed.rows.map(function(r) { return r[colIdx]; });
    var nonNull = values.filter(function(v) { return v != null && v !== "" && v !== "."; });
    var nums = nonNull.map(Number).filter(function(n) { return !isNaN(n); });
    var isNumeric = nums.length > nonNull.length * 0.7;

    // Basic stats
    var statsHtml = '<div class="vw-col-figures" style="margin-bottom:12px">';
    statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Total rows</span><span class="vw-col-stat-value">' + values.length + '</span></div>';
    statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Non-empty</span><span class="vw-col-stat-value">' + nonNull.length + '</span></div>';
    statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Empty/null</span><span class="vw-col-stat-value">' + (values.length - nonNull.length) + '</span></div>';

    if (isNumeric && nums.length > 0) {
      nums.sort(function(a, b) { return a - b; });
      var sum = nums.reduce(function(a, b) { return a + b; }, 0);
      var mean = sum / nums.length;
      var median = nums.length % 2 === 0 ? (nums[nums.length / 2 - 1] + nums[nums.length / 2]) / 2 : nums[Math.floor(nums.length / 2)];
      var variance = nums.reduce(function(s, v) { return s + (v - mean) * (v - mean); }, 0) / nums.length;
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Min</span><span class="vw-col-stat-value">' + nums[0] + '</span></div>';
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Max</span><span class="vw-col-stat-value">' + nums[nums.length - 1] + '</span></div>';
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Mean</span><span class="vw-col-stat-value">' + mean.toFixed(2) + '</span></div>';
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Median</span><span class="vw-col-stat-value">' + median + '</span></div>';
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Std Dev</span><span class="vw-col-stat-value">' + Math.sqrt(variance).toFixed(2) + '</span></div>';
      statsHtml += '</div>';

      // Histogram SVG
      var bins = 20;
      var min = nums[0], max = nums[nums.length - 1];
      var range = max - min || 1;
      var binWidth = range / bins;
      var counts = new Array(bins).fill(0);
      nums.forEach(function(v) {
        var bi = Math.min(Math.floor((v - min) / binWidth), bins - 1);
        counts[bi]++;
      });
      var maxCount = safeMax(counts);
      var svgW = 280, svgH = 120, barW = svgW / bins;
      var svg = '<svg width="100%" viewBox="0 0 ' + svgW + ' ' + svgH + '" style="display:block;max-width:480px" xmlns="http://www.w3.org/2000/svg">';
      counts.forEach(function(c, i) {
        var h = maxCount > 0 ? (c / maxCount) * (svgH - 20) : 0;
        svg += '<rect x="' + (i * barW) + '" y="' + (svgH - 16 - h) + '" width="' + (barW - 1) + '" height="' + h + '" fill="#7c3aed" opacity="0.7" rx="1"/>';
      });
      svg += '<text x="0" y="' + (svgH - 2) + '" fill="#64748b" font-size="9" font-family="system-ui">' + formatStatNum(min) + '</text>';
      svg += '<text x="' + svgW + '" y="' + (svgH - 2) + '" text-anchor="end" fill="#64748b" font-size="9" font-family="system-ui">' + formatStatNum(max) + '</text>';
      svg += '</svg>';
      body.innerHTML = statsHtml + svg;
    } else {
      // Categorical: top values
      var freq = {};
      nonNull.forEach(function(v) { freq[String(v)] = (freq[String(v)] || 0) + 1; });
      var unique = Object.keys(freq);
      statsHtml += '<div class="vw-col-stat-row"><span class="vw-col-stat-label">Unique</span><span class="vw-col-stat-value">' + unique.length + '</span></div>';
      statsHtml += '</div>';

      // Top 15 values
      unique.sort(function(a, b) { return freq[b] - freq[a]; });
      var topHtml = '<div style="margin-top:8px"><div style="font-family:var(--vw-sans);font-size:12px;color:var(--vw-text-dim);text-transform:uppercase;font-weight:600;margin-bottom:4px">Top Values</div>';
      unique.slice(0, 15).forEach(function(v) {
        var pct = (freq[v] / values.length * 100).toFixed(1);
        topHtml += '<div class="vw-col-top-val"><span>' + escapeHtml(v) + '</span><span>' + freq[v] + ' (' + pct + '%)</span></div>';
      });
      if (unique.length > 15) topHtml += '<div style="color:var(--vw-text-muted);font-size:12px;padding-top:4px">...and ' + (unique.length - 15) + ' more</div>';
      topHtml += '</div>';
      body.innerHTML = statsHtml + topHtml;
    }

    colSidebar.classList.add("open");
  }

  if (colSidebarClose) {
    colSidebarClose.setAttribute("aria-label", "Close");
    colSidebarClose.title = "Close";
    colSidebarClose.addEventListener("click", function() { colSidebar.classList.remove("open"); });
  }
  // On a phone the panel is a sheet over the lower part of the table: a tap
  // outside it closes it, and does nothing else.
  document.addEventListener("click", function(e) {
    if (!colSidebar || !colSidebar.classList.contains("open") || colSidebar.contains(e.target)) return;
    if (!e.isTrusted || !window.matchMedia("(max-width: 640px)").matches) return;
    e.preventDefault();
    e.stopPropagation();
    colSidebar.classList.remove("open");
  }, true);
  document.addEventListener("keydown", function(e) {
    if (e.key === "Escape" && colSidebar && colSidebar.classList.contains("open")) colSidebar.classList.remove("open");
  });

  // ── Feature: Format Conversion Export (4) ────────────────────
  function convertFormat(f, targetFormat) {
    var rows = f.parsed.rows;
    var cols = f.parsed.columns;
    var lines = [];

    if (targetFormat === "bed" && (f.parsed.format === "vcf" || f.parsed.format === "gff")) {
      // VCF/GFF → BED: extract chrom, start, end
      rows.forEach(function(r) {
        if (f.parsed.format === "vcf") {
          var chrom = r[cols.indexOf("CHROM")] || r[0];
          var pos = parseInt(r[cols.indexOf("POS")] || r[1]) - 1;
          var ref = r[cols.indexOf("REF")] || r[3] || "";
          lines.push(chrom + "\t" + pos + "\t" + (pos + ref.length));
        } else if (f.parsed.format === "gff") {
          lines.push(r[0] + "\t" + (parseInt(r[3]) - 1) + "\t" + r[4]);
        }
      });
    } else if (targetFormat === "csv") {
      lines.push(cols.join(","));
      rows.forEach(function(r) {
        lines.push(r.map(function(v) {
          var s = String(v == null ? "" : v);
          return s.indexOf(",") >= 0 || s.indexOf('"') >= 0 ? '"' + s.replace(/"/g, '""') + '"' : s;
        }).join(","));
      });
    } else if (targetFormat === "tsv") {
      lines.push(cols.join("\t"));
      rows.forEach(function(r) { lines.push(r.join("\t")); });
    } else if (targetFormat === "newick" && f.parsed.format === "tree") {
      f.parsed.tree.trees.forEach(function(t) { lines.push(Tree.newick(t)); });
    } else if (targetFormat === "fasta" && f.parsed.format === "alignment") {
      // The aligned sequences, gaps kept: aligned FASTA
      f.parsed.msa.names.forEach(function(n, i) {
        var s = f.parsed.msa.seqs[i];
        lines.push(">" + n);
        for (var k = 0; k < s.length; k += 60) lines.push(s.substring(k, k + 60));
      });
    } else if (targetFormat === "fasta" && f.parsed.format === "genbank") {
      (f.parsed.records || []).forEach(function(rec) {
        if (!rec.sequence) return;
        lines.push(">" + rec.name + (rec.definition ? " " + rec.definition : ""));
        for (var i = 0; i < rec.sequence.length; i += 60) lines.push(rec.sequence.substring(i, i + 60));
      });
    } else if (targetFormat === "gff" && f.parsed.format === "genbank") {
      // GFF3: one line per part of each feature, 1-based like GenBank.
      lines.push("##gff-version 3");
      (f.parsed.records || []).forEach(function(rec) { if (rec.length) lines.push("##sequence-region " + rec.name + " 1 " + rec.length); });
      var enc = function(v) { return String(v).replace(/%/g, "%25").replace(/;/g, "%3B").replace(/=/g, "%3D").replace(/&/g, "%26").replace(/,/g, "%2C").replace(/\t/g, "%09"); };
      rows.forEach(function(r, i) {
        var parts = ((f.parsed.featureParts || [])[i] || {}).parts || [[r[2], r[3]]];
        var attrs = ["ID=f" + (i + 1)];
        if (r[6]) attrs.push("Name=" + enc(r[6]));
        if (r[7]) attrs.push("product=" + enc(r[7]));
        parts.forEach(function(p) {
          lines.push([r[0], "GenBank", r[1], p[0], p[1], ".", r[4], ".", attrs.join(";")].join("\t"));
        });
      });
    } else if (targetFormat === "fasta-rc" && f.parsed.format === "fasta" && f.parsed.seqType !== "protein") {
      // The sequence column (not the description), 60 letters a line.
      var seqCol = f.parsed.columns.indexOf("sequence"), descCol = f.parsed.columns.indexOf("description");
      rows.forEach(function(r) {
        lines.push(">" + (descCol >= 0 && r[descCol] ? r[descCol] : r[0]) + " reverse_complement");
        var rc = reverseComplement(String(r[seqCol] || ""));
        for (var i = 0; i < rc.length; i += 60) lines.push(rc.substring(i, i + 60));
      });
    }

    if (lines.length === 0) return null;
    return lines.join("\n");
  }

  // ── Feature: Transpose Mode ──────────────────────────────────
  var transposeMode = false;

  // ── Feature: Column Search (Ctrl+Shift+F) ──────────────────
  function showColumnSearch() {
    var existing = document.getElementById("vw-colsearch");
    if (existing) { existing.remove(); return; }
    var f = files[activeTab];
    if (!f) return;

    var overlay = document.createElement("div");
    overlay.id = "vw-colsearch";
    overlay.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:320px;font-family:var(--vw-sans);";

    var title = document.createElement("div");
    title.style.cssText = "font-weight:600;color:var(--vw-accent);margin-bottom:8px;font-size:13px;";
    title.textContent = "Find Column (Ctrl+Shift+F)";
    overlay.appendChild(title);

    var input = document.createElement("input");
    input.type = "text";
    input.placeholder = "Type column name...";
    input.style.cssText = "width:100%;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:6px;padding:6px 10px;color:var(--vw-text);font-size:13px;margin-bottom:8px;box-sizing:border-box;outline:none;";
    overlay.appendChild(input);

    var results = document.createElement("div");
    results.style.cssText = "max-height:200px;overflow-y:auto;";
    overlay.appendChild(results);

    function updateResults() {
      var term = input.value.toLowerCase();
      results.innerHTML = "";
      f.parsed.columns.forEach(function(col, ci) {
        if (term && col.toLowerCase().indexOf(term) === -1) return;
        if (hiddenCols[activeTab] && hiddenCols[activeTab].has(ci)) return;
        var div = document.createElement("div");
        div.style.cssText = "padding:4px 8px;cursor:pointer;border-radius:4px;font-size:12px;color:var(--vw-text);display:flex;justify-content:space-between;";
        div.innerHTML = '<span>' + escapeHtml(col) + '</span><span style="color:var(--vw-text-muted);font-size:12px">' + (f.parsed.colTypes[ci] || "text") + '</span>';
        div.addEventListener("mouseenter", function() { div.style.background = "var(--vw-row-hover)"; });
        div.addEventListener("mouseleave", function() { div.style.background = ""; });
        div.addEventListener("click", function() {
          overlay.remove();
          // Scroll to column in table
          var th = document.querySelector('.vw-table thead th[data-col="' + ci + '"]');
          if (th) th.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
          sortCol = ci; sortAsc = true; currentPage = 0;
          tabSortState[activeTab] = { col: sortCol, asc: sortAsc };
          renderView();
        });
        results.appendChild(div);
      });
    }
    input.addEventListener("input", updateResults);
    input.addEventListener("keydown", function(e) {
      if (e.key === "Escape") overlay.remove();
      if (e.key === "Enter") {
        var first = results.querySelector("div");
        if (first) first.click();
      }
    });
    document.body.appendChild(overlay);
    updateResults();
    input.focus();
  }

  // ── Feature: File Merge ────────────────────────────────────
  // SAM files one after another: each header line once, then every read.
  function mergedSam(list) {
    var header = new Set(), reads = [];
    list.forEach(function(f) {
      (f.parsed.headerText || "").split("\n").forEach(function(line) { if (line) header.add(line); });
      f.parsed.rows.forEach(function(r, i) { reads.push(BamReader.samLine(r, f.parsed.exactTags[i])); });
    });
    return Array.from(header).concat(reads).join("\n") + "\n";
  }

  function mergeFiles() {
    var f = files[activeTab];
    if (!f) return;
    var sameFormat = files.filter(function(other) { return other.parsed.format === f.parsed.format && other !== f; });
    if (sameFormat.length === 0) return;

    var mergedRows = f.parsed.rows.slice();
    sameFormat.forEach(function(other) {
      other.parsed.rows.forEach(function(r) { mergedRows.push(r); });
    });

    var mergedText = f.parsed.format === "sam" ? mergedSam([f].concat(sameFormat)) :
      f.parsed.columns.join("\t") + "\n" + mergedRows.map(function(r) { return r.join("\t"); }).join("\n");
    var mergedName = "merged_" + f.parsed.format + "_" + (sameFormat.length + 1) + "files." + f.parsed.format;
    addFile(mergedName, mergedText.length, mergedText, false);
  }

  // ── Feature: Quick Chart Popup ──────────────────────────────
  function showQuickChart(colName, values) {
    var existing = document.getElementById("vw-quick-chart");
    if (existing) existing.remove();
    if (!values.length) return;

    var popup = document.createElement("div");
    popup.id = "vw-quick-chart";
    popup.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);font-family:var(--vw-sans);";

    var header = document.createElement("div");
    header.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;";
    header.innerHTML = '<span style="font-weight:600;color:var(--vw-accent);font-size:13px">' + escapeHtml(colName) + '</span>';
    var closeBtn = document.createElement("button");
    closeBtn.textContent = "\u00d7";
    closeBtn.style.cssText = "background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:18px;padding:0 4px;";
    closeBtn.addEventListener("click", function() { popup.remove(); });
    header.appendChild(closeBtn);
    popup.appendChild(header);

    // Stats line
    values.sort(function(a, b) { return a - b; });
    var sum = values.reduce(function(a, b) { return a + b; }, 0);
    var mean = sum / values.length;
    var med = values.length % 2 === 0 ? (values[values.length / 2 - 1] + values[values.length / 2]) / 2 : values[Math.floor(values.length / 2)];
    var statsLine = document.createElement("div");
    statsLine.style.cssText = "font-size:12px;color:var(--vw-text-dim);margin-bottom:8px;font-family:var(--vw-mono);";
    var fmt = function(n) { return n.toLocaleString(undefined, {maximumFractionDigits:2}); };
    statsLine.textContent = "n=" + values.length + "  min=" + fmt(values[0]) + "  max=" + fmt(values[values.length - 1]) + "  mean=" + fmt(mean) + "  median=" + fmt(med);
    popup.appendChild(statsLine);

    // Histogram SVG
    popup.appendChild(svgHistogram(values, { width: 480, height: 180, color: "#7c3aed", label: colName }));

    document.body.appendChild(popup);
    document.addEventListener("keydown", function handler(e) {
      if (e.key === "Escape") { popup.remove(); document.removeEventListener("keydown", handler); }
    });
  }

  // ── Quick Histogram (right-click column header) ──────────────
  function isNumericColumn(f, colIndex) {
    return f.parsed.colTypes[colIndex] === "num";
  }

  function showQuickHistogram(f, colIndex) {
    var colName = f.parsed.columns[colIndex];
    var vals = [];
    for (var ri = 0; ri < f.parsed.rows.length; ri++) {
      var v = f.parsed.rows[ri][colIndex];
      if (typeof v === "number" && !isNaN(v)) vals.push(v);
    }
    if (!vals.length) return;
    var existing = document.getElementById("vw-quick-histogram");
    if (existing) existing.remove();

    vals.sort(function(a, b) { return a - b; });
    var n = vals.length;
    var sum = 0; for (var i = 0; i < n; i++) sum += vals[i];
    var mean = sum / n;
    var med = n % 2 === 0 ? (vals[n / 2 - 1] + vals[n / 2]) / 2 : vals[Math.floor(n / 2)];
    var sqSum = 0; for (var i = 0; i < n; i++) sqSum += (vals[i] - mean) * (vals[i] - mean);
    var stdev = Math.sqrt(sqSum / n);
    var fmt = function(x) { return x.toLocaleString(undefined, {maximumFractionDigits: 2}); };

    var popup = document.createElement("div");
    popup.id = "vw-quick-histogram";
    popup.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);font-family:var(--vw-sans);";

    var header = document.createElement("div");
    header.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;";
    header.innerHTML = '<span style="font-weight:600;color:var(--vw-accent);font-size:13px">Histogram: ' + escapeHtml(colName) + '</span>';
    var closeBtn = document.createElement("button");
    closeBtn.textContent = "\u00d7";
    closeBtn.style.cssText = "background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:18px;padding:0 4px;";
    closeBtn.addEventListener("click", function() { popup.remove(); });
    header.appendChild(closeBtn);
    popup.appendChild(header);

    popup.appendChild(svgHistogram(vals, { width: 480, height: 180, color: "#7c3aed", label: colName }));

    var stats = document.createElement("div");
    stats.style.cssText = "font-size:12px;color:var(--vw-text-dim);margin-top:8px;font-family:var(--vw-mono);line-height:1.6;";
    stats.innerHTML = "n=" + n + "  min=" + fmt(vals[0]) + "  max=" + fmt(vals[n - 1]) +
      "<br>mean=" + fmt(mean) + "  median=" + fmt(med) + "  stdev=" + fmt(stdev);
    popup.appendChild(stats);

    document.body.appendChild(popup);
    document.addEventListener("keydown", function handler(e) {
      if (e.key === "Escape") { popup.remove(); document.removeEventListener("keydown", handler); }
    });
  }

  // ── Feature: Computed Columns ────────────────────────────────
  function addComputedColumn(f, type, sourceCol) {
    var colName, computeFn;
    if (type === "gc") {
      colName = "GC%";
      computeFn = function(row) {
        var seq = String(row[sourceCol] || "").toUpperCase();
        if (!seq.length) return 0;
        var gc = 0;
        for (var i = 0; i < seq.length; i++) { if (seq[i] === "G" || seq[i] === "C") gc++; }
        return Math.round(gc / seq.length * 10000) / 100;
      };
    } else if (type === "length") {
      colName = f.parsed.columns[sourceCol] + "_len";
      computeFn = function(row) { return String(row[sourceCol] || "").length; };
    } else if (type === "upper") {
      colName = f.parsed.columns[sourceCol] + "_upper";
      computeFn = function(row) { return String(row[sourceCol] || "").toUpperCase(); };
    } else if (type === "log2") {
      colName = "log2(" + f.parsed.columns[sourceCol] + ")";
      computeFn = function(row) {
        var v = parseFloat(row[sourceCol]);
        return isNaN(v) || v <= 0 ? 0 : Math.round(Math.log2(v) * 100) / 100;
      };
    } else {
      return;
    }

    f.parsed.columns.push(colName);
    f.parsed.colTypes.push(type === "upper" ? "text" : "num");
    f.parsed.rows.forEach(function(row) { row.push(computeFn(row)); });
    // Clear caches
    f.parsed._colHints = null;
    f.parsed._anomalyCache = null;
    f.parsed._summaryCache = null;
    _cachedFile = null;
    _filterCache = null;
    renderView();
  }

  // ── Feature: Conditional Highlighting ──────────────────────
  function showHighlightDialog() {
    var existing = document.getElementById("vw-highlight-dialog");
    if (existing) { existing.remove(); return; }
    var f = files[activeTab];
    if (!f) return;

    var dlg = document.createElement("div");
    dlg.id = "vw-highlight-dialog";
    dlg.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:320px;font-family:var(--vw-sans);";

    var headerText = 'Conditional Highlight';
    if (highlightRule) {
      headerText += '<div style="font-size:12px;font-weight:400;color:var(--vw-green);margin-top:4px">Active: ' +
        escapeHtml(f.parsed.columns[highlightRule.col] || '') + ' ' +
        escapeHtml(highlightRule.op) + ' ' + escapeHtml(highlightRule.value) + '</div>';
    }
    dlg.innerHTML = '<div style="font-weight:600;color:var(--vw-accent);margin-bottom:10px;font-size:13px">' + headerText + '</div>';

    // Column select
    var colSel = document.createElement("select");
    colSel.style.cssText = "width:100%;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:6px;padding:5px;color:var(--vw-text);font-size:12px;margin-bottom:6px;";
    f.parsed.columns.forEach(function(col, ci) {
      var opt = document.createElement("option");
      opt.value = ci;
      opt.textContent = col;
      if (highlightRule && highlightRule.col === ci) opt.selected = true;
      colSel.appendChild(opt);
    });
    dlg.appendChild(colSel);

    // Operator select
    var opSel = document.createElement("select");
    opSel.style.cssText = "width:100%;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:6px;padding:5px;color:var(--vw-text);font-size:12px;margin-bottom:6px;";
    [">", ">=", "<", "<=", "=", "!=", "contains"].forEach(function(op) {
      var opt = document.createElement("option");
      opt.value = op; opt.textContent = op;
      if (highlightRule && highlightRule.op === op) opt.selected = true;
      opSel.appendChild(opt);
    });
    dlg.appendChild(opSel);

    // Value input
    var valInput = document.createElement("input");
    valInput.type = "text";
    valInput.placeholder = "Value...";
    if (highlightRule) valInput.value = highlightRule.value;
    valInput.style.cssText = "width:100%;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:6px;padding:5px;color:var(--vw-text);font-size:12px;margin-bottom:10px;box-sizing:border-box;";
    dlg.appendChild(valInput);

    var btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;gap:6px;justify-content:flex-end;";

    var clearBtn = document.createElement("button");
    clearBtn.textContent = "Clear";
    clearBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:6px;padding:4px 12px;color:var(--vw-text-dim);cursor:pointer;font-size:12px;";
    clearBtn.addEventListener("click", function() { highlightRule = null; dlg.remove(); renderView(); });
    btnRow.appendChild(clearBtn);

    var applyBtn = document.createElement("button");
    applyBtn.textContent = "Apply";
    applyBtn.style.cssText = "background:var(--vw-accent);border:none;border-radius:6px;padding:4px 12px;color:white;cursor:pointer;font-size:12px;font-weight:600;";
    applyBtn.addEventListener("click", function() {
      highlightRule = { col: parseInt(colSel.value), op: opSel.value, value: valInput.value };
      dlg.remove();
      renderView();
    });
    btnRow.appendChild(applyBtn);
    dlg.appendChild(btnRow);

    document.body.appendChild(dlg);
    valInput.focus();
    valInput.addEventListener("keydown", function(e) { if (e.key === "Escape") dlg.remove(); if (e.key === "Enter") applyBtn.click(); });
  }

  function matchesHighlightRule(row) {
    if (!highlightRule) return false;
    var val = row[highlightRule.col];
    var cmp = highlightRule.value;
    var op = highlightRule.op;
    if (op === "contains") return String(val).toLowerCase().indexOf(cmp.toLowerCase()) !== -1;
    var numVal = parseFloat(val), numCmp = parseFloat(cmp);
    if (op === "=" || op === "==") return String(val) === cmp;
    if (op === "!=") return String(val) !== cmp;
    if (isNaN(numVal) || isNaN(numCmp)) return false;
    if (op === ">") return numVal > numCmp;
    if (op === ">=") return numVal >= numCmp;
    if (op === "<") return numVal < numCmp;
    if (op === "<=") return numVal <= numCmp;
    return false;
  }

  // ── Feature: Auto-detect delimiter ─────────────────────────
  function detectDelimiter(text) {
    var lines = text.split("\n").slice(0, 5).filter(function(l) { return l.trim().length > 0 && l[0] !== "#"; });
    if (lines.length === 0) return "\t";
    var delims = ["\t", ",", ";", "|"];
    var best = "\t", bestScore = 0;
    delims.forEach(function(d) {
      var counts = lines.map(function(l) { return l.split(d).length - 1; });
      var allSame = counts.every(function(c) { return c === counts[0] && c > 0; });
      if (allSame && counts[0] > bestScore) { bestScore = counts[0]; best = d; }
    });
    return best;
  }

  // ── Feature: Undo Stack ────────────────────────────────────
  function pushUndo() {
    var shown = files[activeTab] || {};
    undoStack.push({
      colOrder: shown.colOrder ? shown.colOrder.slice() : null, colWidths: Object.assign({}, shown.colWidths),
      sortCol: sortCol, sortAsc: sortAsc, currentPage: currentPage,
      sortCols: sortCols.slice(),
      pinnedCols: Array.from(pinnedCols),
      groupByCol: groupByCol, searchTerm: searchTerm, transposeMode: transposeMode,
      pageSize: pageSize,
      colFilters: JSON.parse(JSON.stringify(Object.keys(colFilters).reduce(function(acc, k) { acc[k] = Array.from(colFilters[k]); return acc; }, {}))),
      hiddenCols: hiddenCols[activeTab] ? Array.from(hiddenCols[activeTab]) : [],
      highlightRule: highlightRule ? JSON.parse(JSON.stringify(highlightRule)) : null
    });
    if (undoStack.length > 10) undoStack.shift();
  }

  function popUndo() {
    if (undoStack.length === 0) return;
    var state = undoStack.pop();
    sortCol = state.sortCol;
    sortAsc = state.sortAsc;
    sortCols = state.sortCols || [];
    pinnedCols = new Set(state.pinnedCols || []);
    currentPage = state.currentPage;
    if (state.pageSize) pageSize = state.pageSize;
    groupByCol = state.groupByCol;
    searchTerm = state.searchTerm;
    transposeMode = state.transposeMode;
    highlightRule = state.highlightRule;
    // Restore colFilters
    colFilters = {};
    Object.keys(state.colFilters).forEach(function(k) { colFilters[k] = new Set(state.colFilters[k]); });
    // Restore hiddenCols
    hiddenCols[activeTab] = new Set(state.hiddenCols);
    if (files[activeTab]) { files[activeTab].colOrder = state.colOrder; files[activeTab].colWidths = state.colWidths; }
    searchInput.value = searchTerm;
    renderView();
  }

  // ── Feature: Split View (5) ──────────────────────────────────
  var splitMode = store.get("vw-summary-panel") === "1";

  // ── Feature: BLAST Search (6) ────────────────────────────────
  function openBLAST(seq, protein) {
    var clean = seq.replace(/\s/g, "").substring(0, 8000);
    var url = "https://blast.ncbi.nlm.nih.gov/Blast.cgi?PROGRAM=" + (protein ? "blastp&DATABASE=nr" : "blastn&DATABASE=nt") +
      "&QUERY=" + encodeURIComponent(clean);
    window.open(url, "_blank", "noopener");
  }

  // ── Feature: Anomaly Detection (7) ───────────────────────────
  function detectAnomalies(f) {
    var anomalies = []; // [{rowIdx, message, severity}]
    var fmt = f.parsed.format;
    var rows = f.parsed.rows;

    if (fmt === "fasta") {
      // Detect duplicate IDs
      var ids = {};
      rows.forEach(function(r, i) {
        var id = r[0];
        if (ids[id] !== undefined) anomalies.push({ row: i, msg: "Duplicate ID: " + id, sev: "warn" });
        else ids[id] = i;
      });
      // Lengths differ widely in good files (chromosomes beside a mitochondrial
      // genome), so only a record without any sequence is worth a mark.
      var lengthCol = f.parsed.columns.indexOf("length");
      rows.forEach(function(r, i) {
        if (r[lengthCol] === 0) anomalies.push({ row: i, msg: "No sequence", sev: "err" });
      });
    } else if (fmt === "bed") {
      rows.forEach(function(r, i) {
        var start = parseInt(r[1]), end = parseInt(r[2]);
        if (start > end) anomalies.push({ row: i, msg: "Start > End: " + start + " > " + end, sev: "err" });
        if (start < 0) anomalies.push({ row: i, msg: "Negative coordinate: " + start, sev: "err" });
      });
    } else if (fmt === "vcf") {
      var seen = {};
      rows.forEach(function(r, i) {
        var key = r[0] + ":" + r[1] + ":" + r[3] + ">" + r[4];
        if (seen[key]) anomalies.push({ row: i, msg: "Duplicate variant: " + key, sev: "warn" });
        seen[key] = true;
        if (r[5] !== undefined && r[5] !== "." && parseFloat(r[5]) < 20) anomalies.push({ row: i, msg: "Low QUAL: " + r[5], sev: "warn" });
      });
    } else if (fmt === "fastq") {
      var seqCol = f.parsed.columns.indexOf("sequence"), qualCol = f.parsed.columns.indexOf("quality");
      rows.forEach(function(r, i) {
        if ((r[seqCol] || "").length !== (r[qualCol] || "").length) anomalies.push({ row: i, msg: "Seq/qual length mismatch", sev: "err" });
      });
    }

    return anomalies;
  }

  // ── Feature: File Validation Report (8) ──────────────────────
  function validateFile(f) {
    var issues = []; // [{msg, severity: "warn"|"err"}]
    var fmt = f.parsed.format;
    var rows = f.parsed.rows;

    if (fmt === "vcf") {
      var rawText = f.text || f.rawPreview || "";
      if (rawText.indexOf("##fileformat=VCF") === -1) issues.push({ msg: "Missing ##fileformat=VCF header line", sev: "warn" });
      if (f.parsed.columns.indexOf("CHROM") === -1) issues.push({ msg: "Missing standard VCF column headers", sev: "err" });
    } else if (fmt === "bed") {
      rows.forEach(function(r, i) {
        if (i > 10) return; // sample first 10
        if (r.length < 3) issues.push({ msg: "Row " + (i + 1) + ": fewer than 3 columns", sev: "err" });
      });
    } else if (fmt === "fasta") {
      if (rows.length === 0) issues.push({ msg: "No sequences found", sev: "err" });
      rows.forEach(function(r, i) {
        if (i > 20) return;
        if (!r[0] || r[0].trim() === "") issues.push({ msg: "Row " + (i + 1) + ": empty sequence ID", sev: "warn" });
      });
    } else if (fmt === "gff") {
      rows.forEach(function(r, i) {
        if (i > 10) return;
        if (r.length < 9) issues.push({ msg: "Row " + (i + 1) + ": fewer than 9 columns (GFF requires 9)", sev: "warn" });
      });
    }

    // Add anomaly count
    var anomalies = detectAnomalies(f);
    if (anomalies.length > 0) issues.push({ msg: anomalies.length + " data anomalies detected (duplicate IDs, outliers, etc.)", sev: "warn" });

    return issues;
  }

  function showValidationPanel(f) {
    closeValidationPanel();
    var issues = validateFile(f);
    if (issues.length === 0) return;

    var panel = document.createElement("div");
    panel.className = "vw-validation-panel";
    panel.id = "vw-validation-panel";
    panel.innerHTML =
      '<div class="vw-validation-header"><span>&#9888; ' + issues.length + ' validation issue' + (issues.length > 1 ? 's' : '') + '</span><button style="background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:16px">&times;</button></div>' +
      '<div class="vw-validation-body">' + issues.map(function(iss) {
        return '<div class="vw-validation-item"><span class="v-' + iss.sev + '">' + (iss.sev === "err" ? "&#10006;" : "&#9888;") + '</span> ' + escapeHtml(iss.msg) + '</div>';
      }).join("") + '</div>';
    document.body.appendChild(panel);
    panel.querySelector(".vw-validation-header button").addEventListener("click", function() { panel.remove(); });
  }

  function closeValidationPanel() {
    var p = document.getElementById("vw-validation-panel");
    if (p) p.remove();
  }

  // ── Feature: Screenshot (9) ──────────────────────────────────
  function screenshotView() {
    var f = files[activeTab];
    if (!f) return;
    var isDark = document.documentElement.classList.contains("dark");
    if (currentView === "stats") screenshotStats(f, isDark);
    else screenshotCanvas(f, isDark);
  }

  // Stats as shown: the summary cards, then every chart in the page's
  // layout (two columns; full-width charts across both), in the theme's
  // colours.
  function screenshotStats(f, isDark) {
    var root = getComputedStyle(document.documentElement);
    var cv = function(n, d) { return root.getPropertyValue(n).trim() || d; };
    var bg = cv("--vw-bg", isDark ? "#0a0e1a" : "#f8fafc"), panel = cv("--vw-panel", isDark ? "#151b2b" : "#ffffff");
    var text = cv("--vw-text", isDark ? "#e2e8f0" : "#1e293b"), dim = cv("--vw-text-dim", isDark ? "#8494a9" : "#475569");
    var border = cv("--vw-border", isDark ? "#1e293b" : "#e2e8f0");
    var values = [], charts = [];
    contentEl.querySelectorAll(".vw-stat-card").forEach(function(card) {
      var label = card.querySelector(".vw-stat-label"), svg = card.querySelector("svg"), val = card.querySelector(".vw-stat-value");
      var title = label ? label.textContent.trim() : "";
      if (svg) {
        var r = svg.getBoundingClientRect();
        var w = parseFloat(svg.getAttribute("width")) || r.width, h = parseFloat(svg.getAttribute("height")) || r.height;
        if (w > 0 && h > 0) charts.push({ title: title, svg: svg, w: w, h: h, full: card.style.gridColumn === "1 / -1" });
      } else if (val) {
        values.push({ label: title, value: val.textContent.trim() });
      }
    });
    if (!values.length && f.parsed.stats) {
      Object.keys(f.parsed.stats).forEach(function(k) { values.push({ label: k, value: String(f.parsed.stats[k]) }); });
    }

    var W = 1240, M = 20, gap = 16, colW = (W - 2 * M - gap) / 2;
    var valCols = 4, valW = (W - 2 * M - (valCols - 1) * gap) / valCols, valH = 60;
    var y = 66;
    var valTop = y;
    y += Math.ceil(values.length / valCols) * (valH + gap);
    var col = 0, rowH = 0;
    charts.forEach(function(c) {
      var full = c.full || c.w > colW + 40;
      var boxW = full ? W - 2 * M : colW;
      var sc = Math.min(1, (boxW - 24) / c.w);
      c.dw = c.w * sc; c.dh = c.h * sc; c.boxW = boxW; c.boxH = c.dh + 44;
      if (full) {
        if (col === 1) { y += rowH + gap; col = 0; rowH = 0; }
        c.x = M; c.y = y; y += c.boxH + gap;
      } else {
        c.x = M + col * (colW + gap); c.y = y;
        rowH = Math.max(rowH, c.boxH);
        if (++col === 2) { y += rowH + gap; col = 0; rowH = 0; }
      }
    });
    if (col === 1) y += rowH + gap;
    var H = y + 14, scale = 2;
    var canvas = document.createElement("canvas");
    canvas.width = W * scale; canvas.height = H * scale;
    var ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    drawTitle(ctx, f, isDark, W);
    var box = function(x, by, w, h) {
      ctx.fillStyle = panel; ctx.strokeStyle = border; ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x + 0.5, by + 0.5, w - 1, h - 1, 8); else ctx.rect(x + 0.5, by + 0.5, w - 1, h - 1);
      ctx.fill(); ctx.stroke();
    };
    values.forEach(function(v, i) {
      var x = M + (i % valCols) * (valW + gap), vy = valTop + Math.floor(i / valCols) * (valH + gap);
      box(x, vy, valW, valH);
      ctx.fillStyle = dim; ctx.font = "11px system-ui, sans-serif"; ctx.fillText(v.label.toUpperCase(), x + 12, vy + 22);
      ctx.fillStyle = text; ctx.font = "bold 18px system-ui, sans-serif"; ctx.fillText(v.value, x + 12, vy + 46, valW - 24);
    });
    // Each chart as an image: the theme's colours copied in, as Save PNG does
    var loads = charts.map(function(c) {
      var clone = c.svg.cloneNode(true);
      inlineChartColors(c.svg, clone);
      clone.setAttribute("xmlns", SVG_NS);
      clone.setAttribute("width", c.w); clone.setAttribute("height", c.h);
      var str = new XMLSerializer().serializeToString(clone).replace(/var\((--[\w-]+)\)/g, function(m, n) { return root.getPropertyValue(n).trim() || m; });
      return new Promise(function(resolve) {
        var img = new Image();
        img.onload = function() { resolve(img); };
        img.onerror = function() { resolve(null); };
        img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(str);
      });
    });
    Promise.all(loads).then(function(imgs) {
      charts.forEach(function(c, i) {
        box(c.x, c.y, c.boxW, c.boxH);
        ctx.fillStyle = dim; ctx.font = "11px system-ui, sans-serif"; ctx.fillText(c.title.toUpperCase(), c.x + 12, c.y + 22);
        if (imgs[i]) ctx.drawImage(imgs[i], c.x + 12, c.y + 32, c.dw, c.dh);
      });
      ctx.fillStyle = dim; ctx.font = "9px system-ui"; ctx.fillText("BioPeek \u2014 peek.biolang.dev", W - 150, H - 6);
      deliverScreenshot(canvas, f);
    });
  }

  function drawTitle(ctx, f, isDark, canvasW) {
    ctx.fillStyle = isDark ? "#e2e8f0" : "#1e293b";
    ctx.font = "bold 16px system-ui";
    ctx.fillText("BioPeek — " + f.name, 20, 28);
    ctx.font = "12px monospace";
    ctx.fillStyle = isDark ? "#8494a9" : "#475569";
    var info = (f.parsed.label || f.parsed.format.toUpperCase()) + " | " + (f.parsed.rows ? f.parsed.rows.length.toLocaleString() : 0) + " rows | " + formatBytes(f.size);
    if (f.truncated) info += f.bam ? " (partial)" : " (partial — first 50 MB)";
    ctx.fillText(info, 20, 48);
  }

  function screenshotCanvas(f, isDark) {
    var scale = 2;
    var padX = 10;
    var padY = 4;
    var rowH = 18;
    var headerH = 22;
    var charW = 7.2; // monospace char width at 11px
    var titleH = 60;

    var cols = f.parsed.columns;
    var colTypes = f.parsed.colTypes;

    // Nucleotide colors for screenshot
    var ntColors = {
      A: isDark ? "#34d399" : "#047857", // green
      T: isDark ? "#f87171" : "#b91c1c", // red
      C: isDark ? "#60a5fa" : "#2563eb", // blue
      G: isDark ? "#fbbf24" : "#92400e", // amber
      U: isDark ? "#f87171" : "#b91c1c", // red (like T)
      N: isDark ? "#94a3b8" : "#475569"  // gray
    };

    // Determine visible rows (current page)
    var rows = getFilteredRows(f);
    var maxRows = Math.min(rows.length, pageSize, 100); // cap at current page size
    var pageStart = currentPage * pageSize;
    var displayRows = rows.slice(pageStart, pageStart + maxRows);
    if (f.colOrder) {
      var order = shownOrder(f), asShown = function(row) { return order.map(function(c) { return row[c]; }); };
      cols = asShown(cols);
      colTypes = asShown(colTypes);
      displayRows = displayRows.map(function(item) { return { row: asShown(item.row), idx: item.idx }; });
    }

    if (f.parsed.rows) {
      // Table view screenshot — match actual column widths from DOM
      var maxCharPerCol = 80; // allow up to 80 chars per column

      // Measure column widths from actual data (sample more rows, allow wider)
      var tmpCanvas = document.createElement("canvas");
      var tmpCtx = tmpCanvas.getContext("2d");
      tmpCtx.font = "11px monospace";

      var colWidths = cols.map(function(c, ci) {
        // Start with header width
        var maxW = tmpCtx.measureText(c).width + padX * 2;
        // Sample visible rows
        for (var ri = 0; ri < displayRows.length; ri++) {
          var cellText = String(displayRows[ri].row[ci] || "");
          var truncText = cellText.substring(0, maxCharPerCol);
          var w = tmpCtx.measureText(truncText).width + padX * 2;
          if (w > maxW) maxW = w;
        }
        // Cap per column but much wider than before
        return Math.min(maxW, 500);
      });

      var totalW = colWidths.reduce(function(a, b) { return a + b; }, 0) + 24;
      var canvasW = Math.max(totalW, 600);
      var canvasH = titleH + headerH + displayRows.length * rowH + 40;

      var canvas = document.createElement("canvas");
      canvas.width = Math.ceil(canvasW) * scale;
      canvas.height = Math.ceil(canvasH) * scale;
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = isDark ? "#0a0e1a" : "#f8fafc";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.scale(scale, scale);

      drawTitle(ctx, f, isDark, canvasW);

      var y = titleH;

      // Header background
      ctx.fillStyle = isDark ? "#151b2b" : "#f1f5f9";
      ctx.fillRect(12, y, totalW - 24, headerH);

      // Header text
      ctx.font = "bold 11px monospace";
      var x = 12;
      cols.forEach(function(c, ci) {
        ctx.fillStyle = isDark ? "#a78bfa" : "#7c3aed";
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, y, colWidths[ci], headerH);
        ctx.clip();
        ctx.fillText(c, x + padX, y + 15);
        ctx.restore();
        x += colWidths[ci];
      });
      y += headerH;

      // Header bottom border
      ctx.fillStyle = isDark ? "#334155" : "#cbd5e1";
      ctx.fillRect(12, y - 1, totalW - 24, 1.5);

      // Data rows
      ctx.font = "11px monospace";
      for (var ri = 0; ri < displayRows.length; ri++) {
        // Alternating row bg
        if (ri % 2 === 0) {
          ctx.fillStyle = isDark ? "rgba(15,23,42,0.4)" : "rgba(241,245,249,0.5)";
          ctx.fillRect(12, y, totalW - 24, rowH);
        }

        x = 12;
        var row = displayRows[ri].row;
        for (var ci = 0; ci < cols.length; ci++) {
          var rawVal = row[ci];
          var val = String(rawVal || "");
          var type = colTypes[ci];
          var colName = cols[ci];

          ctx.save();
          ctx.beginPath();
          ctx.rect(x, y, colWidths[ci], rowH);
          ctx.clip();

          // Sequence columns: per-base ATCG coloring (respects color toggle)
          if (type === "seq" && val.length > 0) {
            var cx = x + padX;
            if (seqColorEnabled) {
              for (var si = 0; si < Math.min(val.length, maxCharPerCol); si++) {
                var base = val.charAt(si).toUpperCase();
                ctx.fillStyle = ntColors[base] || (isDark ? "#94a3b8" : "#475569");
                ctx.fillText(val.charAt(si), cx, y + 13);
                cx += charW;
              }
            } else {
              ctx.fillStyle = isDark ? "#e2e8f0" : "#1e293b";
              ctx.fillText(val.substring(0, maxCharPerCol), cx, y + 13);
              cx += Math.min(val.length, maxCharPerCol) * charW;
            }
            if (val.length > maxCharPerCol) {
              ctx.fillStyle = isDark ? "#8494a9" : "#475569";
              ctx.fillText("...", cx, y + 13);
            }
          } else {
            // Heatmap background for numeric columns
            var ssNumVal = typeof rawVal === "number" ? rawVal : parseFloat(rawVal);
            var ssHeated = false;
            if (heatmapGlobal && heatmapCols[ci] && heatmapCols[ci].enabled && !isNaN(ssNumVal)) {
              var hm = heatmapCols[ci];
              var range = hm.max - hm.min || 1;
              var ratio = Math.max(0, Math.min(1, (ssNumVal - hm.min) / range));
              var hr = Math.round(ratio < 0.5 ? ratio * 2 * 255 : 255);
              var hg = Math.round(ratio < 0.5 ? ratio * 2 * 200 : (1 - ratio) * 2 * 200);
              var hb = Math.round(ratio < 0.5 ? (1 - ratio * 2) * 255 : 0);
              ctx.fillStyle = "rgba(" + hr + "," + hg + "," + hb + ",0.25)";
              ctx.fillRect(x, y, colWidths[ci], rowH);
              ssHeated = true;
            }
            // Determine text color; on a heat-map colour, plain text.
            if (type === "num" && !ssHeated) {
              ctx.fillStyle = isDark ? "#22d3ee" : "#0e7490";
            } else {
              ctx.fillStyle = isDark ? "#e2e8f0" : "#1e293b";
            }
            // Special column coloring
            if (colName === "FILTER") {
              ctx.fillStyle = val === "PASS" ? (isDark ? "#34d399" : "#047857") : (isDark ? "#f87171" : "#b91c1c");
            } else if (colName === "QUAL") {
              var q = parseFloat(val);
              ctx.fillStyle = q >= 100 ? (isDark ? "#34d399" : "#047857") :
                              q >= 30 ? (isDark ? "#fbbf24" : "#92400e") :
                              (isDark ? "#f87171" : "#b91c1c");
            } else if (colName === "STRAND" || colName === "strand") {
              ctx.fillStyle = isDark ? "#a78bfa" : "#7c3aed";
            } else if (colName === "FLAG" || colName === "flag") {
              var flg = parseInt(val);
              if (flg & 4) ctx.fillStyle = isDark ? "#f87171" : "#b91c1c"; // unmapped
            }

            // Quality string: render as heatmap bar (matching table view)
            if (colName === "QUAL_STR" || colName === "quality" || type === "qual") {
              var cx = x + padX;
              var barW = 3, barH = 12, barGap = 1;
              var barY = y + (rowH - barH) / 2;
              // Show length label first
              ctx.fillStyle = isDark ? "#8494a9" : "#475569";
              ctx.font = "9px monospace";
              ctx.fillText(val.length + "bp", cx, y + 13);
              cx += tmpCtx.measureText(val.length + "bp").width + 6;
              ctx.font = "11px monospace";
              // Draw quality bars
              var maxBars = Math.min(val.length, Math.floor((colWidths[ci] - cx + x) / (barW + barGap)));
              for (var qi = 0; qi < maxBars; qi++) {
                var qScore = val.charCodeAt(qi) - 33;
                ctx.fillStyle = qScore >= 30 ? "#4ade80" : qScore >= 20 ? "#fbbf24" : "#f87171";
                ctx.fillRect(cx, barY, barW, barH);
                cx += barW + barGap;
              }
            } else {
              var displayVal = val.substring(0, maxCharPerCol);
              ctx.fillText(displayVal, x + padX, y + 13);
              if (val.length > maxCharPerCol) {
                ctx.fillStyle = isDark ? "#8494a9" : "#475569";
                ctx.fillText("...", x + padX + tmpCtx.measureText(displayVal).width + 2, y + 13);
              }
            }
          }

          ctx.restore();
          x += colWidths[ci];
        }

        // Row border
        ctx.fillStyle = isDark ? "#1e293b" : "#e2e8f0";
        ctx.fillRect(12, y + rowH - 0.5, totalW - 24, 0.5);
        y += rowH;
      }

      // "N more rows" footer
      var totalFiltered = rows.length;
      if (totalFiltered > displayRows.length) {
        y += 6;
        ctx.fillStyle = isDark ? "#8494a9" : "#475569";
        ctx.font = "10px system-ui";
        var moreLabel = totalFiltered > pageSize
          ? "Page " + (currentPage + 1) + " — showing " + displayRows.length + " of " + totalFiltered.toLocaleString() + " rows"
          : "... and " + (totalFiltered - displayRows.length).toLocaleString() + " more rows";
        ctx.fillText(moreLabel, 20, y + 10);
      }

      // Watermark
      ctx.fillStyle = isDark ? "#1e293b" : "#e2e8f0";
      ctx.font = "9px system-ui";
      ctx.fillText("BioPeek — biolang.dev", canvasW - 140, canvasH - 8);
    }

    deliverScreenshot(canvas, f);
  }

  function deliverScreenshot(canvas, f) {
    canvas.toBlob(function(blob) {
      // Download as PNG file
      var fileName = f.name.replace(/\.[^.]+$/, "") + "-screenshot.png";
      downloadBlob(blob, fileName);
      // Also copy to clipboard if supported (bonus — user gets both)
      if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
        navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]).then(function() {
          showToast("Screenshot downloaded & copied to clipboard");
        }).catch(function() {
          showToast("Screenshot downloaded");
        });
      } else {
        showToast("Screenshot downloaded");
      }
    });
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
  }

  // Place a popup next to its button (a DOMRect) or the cursor ({x, y}):
  // as wide as its content up to maxWidth, flipped left or up when it
  // would leave the window, and scrolling when taller than the room left.
  // Call after it is in the page, so it can be measured.
  function placePopup(el, at, opts) {
    opts = opts || {};
    var gap = 8, vw = window.innerWidth, vh = window.innerHeight;
    el.style.position = "fixed";
    el.style.right = "auto";
    el.style.width = "max-content";
    el.style.maxWidth = Math.min(opts.maxWidth || 360, vw - 2 * gap) + "px";
    el.style.boxSizing = "border-box";
    var isPoint = at.x !== undefined && at.left === undefined;
    var aLeft = isPoint ? at.x : at.left, aRight = isPoint ? at.x : at.right;
    var aTop = isPoint ? at.y : at.top, aBottom = isPoint ? at.y : at.bottom + 4;
    el.style.left = "0px"; el.style.top = "0px";
    var w = el.offsetWidth, h = el.scrollHeight;
    var left = opts.align === "right" ? aRight - w : aLeft;
    if (left + w > vw - gap) left = aRight - w;
    left = Math.max(gap, Math.min(left, vw - w - gap));
    var below = vh - aBottom - gap, above = aTop - 4 - gap;
    var top, room;
    if (h <= below || below >= above) { top = aBottom; room = below; }
    else { room = above; top = Math.max(gap, aTop - 4 - Math.min(h, room)); }
    var cssMax = parseFloat(getComputedStyle(el).maxHeight);
    el.style.maxHeight = Math.max(80, isNaN(cssMax) ? room : Math.min(cssMax, room)) + "px";
    el.style.overflowY = "auto";
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  function showToast(msg) {
    var toast = document.createElement("div");
    toast.style.cssText = "position:fixed;bottom:60px;left:50%;transform:translateX(-50%);z-index:400;background:var(--vw-accent);color:white;padding:8px 20px;border-radius:8px;font-family:var(--vw-sans);font-size:13px;box-shadow:0 4px 16px rgba(0,0,0,0.3);animation:fadeIn 0.2s;";
    toast.textContent = msg;
    toast.setAttribute("role", "status"); // read out by screen readers
    document.body.appendChild(toast);
    setTimeout(function() { toast.style.opacity = "0"; toast.style.transition = "opacity 0.3s"; }, 2000);
    setTimeout(function() { toast.remove(); }, 2500);
  }

  // A copy the browser refuses (no clipboard permission) says so, rather
  // than doing nothing. Covers every copy action in one place.
  window.addEventListener("unhandledrejection", function(e) {
    var r = e.reason;
    if (r && r.name === "NotAllowedError" && /writeText|clipboard/i.test(String(r.message))) {
      e.preventDefault();
      showToast("Couldn't copy: the browser blocked the clipboard");
    }
  });

  // ── Feature: Shareable Link (10) ─────────────────────────────
  function closeShareOverlay() {
    document.querySelectorAll(".vw-share-overlay, .vw-share-backdrop").forEach(function(el) { el.remove(); });
  }

  function generateShareLink() {
    var f = files[activeTab];
    if (!f) return;
    var text = f.text || f.rawPreview || "";
    if (f.bam && !f.text) {
      tellUser("This file can't go in a link", "BAM files this size can't be put in a link. Use Export instead.");
      return;
    }
    if (text.length > 100 * 1024) {
      tellUser("This file can't go in a link", "A link holds files up to 100 KB, and this one is larger. Use Export instead.");
      return;
    }
    // Detect FASTA — use 2-bit compression for smaller URLs
    var compressed;
    if (f.name && /\.(fa|fasta|fna|fas)$/i.test(f.name)) {
      compressed = "2b:" + compressDNA2bit(text);
    } else {
      compressed = btoa(unescape(encodeURIComponent(text)));
    }
    var base = window.location.origin + window.location.pathname;
    var shareUrl = base + "?name=" + encodeURIComponent(f.bam ? f.name.replace(/\.bam$/i, "") + ".sam" : f.name) + "&data=" + encodeURIComponent(compressed);

    if (shareUrl.length > 32000) {
      tellUser("This file can't go in a link", "The link would be " + Math.round(shareUrl.length / 1024) + " KB, too long for a browser. Use Export, or share a smaller file.");
      return;
    }

    // Show overlay (one at a time: a second one would share the first's ids)
    closeShareOverlay();
    var backdrop = document.createElement("div");
    backdrop.className = "vw-help-backdrop vw-share-backdrop";
    backdrop.addEventListener("click", closeShareOverlay);
    document.body.appendChild(backdrop);

    var overlay = document.createElement("div");
    overlay.className = "vw-share-overlay";
    overlay.innerHTML =
      '<h3 style="font-size:14px;font-weight:700;color:var(--vw-text);margin:0 0 8px">Shareable Link</h3>' +
      '<p style="font-size:12px;color:var(--vw-text-dim);margin:0 0 8px">Copy this URL — anyone who opens it will see this file in BioPeek.</p>' +
      '<textarea readonly id="vw-share-url"></textarea>' +
      '<div style="display:flex;gap:8px;margin-top:8px">' +
        '<button class="vw-tbtn" id="vw-share-copy" style="flex:1">Copy to clipboard</button>' +
        '<button class="vw-tbtn" id="vw-share-close">Close</button>' +
      '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector("#vw-share-close").addEventListener("click", closeShareOverlay);
    overlay.querySelector("#vw-share-url").value = shareUrl;
    var copyBtn = overlay.querySelector("#vw-share-copy");
    copyBtn.addEventListener("click", function() {
      navigator.clipboard.writeText(shareUrl).then(function() {
        copyBtn.textContent = "Copied!";
        setTimeout(function() { copyBtn.textContent = "Copy to clipboard"; }, 2000);
      }, function() { showToast("Couldn't copy: select the link and copy it"); });
    });
  }

  // ── Feature: Row Diff Between Tabs (11) ──────────────────────
  function showDiffView() {
    if (files.length < 2) { tellUser("Open two files to compare", "Compare shows the rows that differ between two open files of the same format. Open another file first."); return false; }

    // Find two files of the same format
    var f1 = files[activeTab];
    var f2 = null;
    for (var i = 0; i < files.length; i++) {
      if (i !== activeTab && files[i].parsed.format === f1.parsed.format) { f2 = files[i]; break; }
    }
    if (!f2) { tellUser("No file to compare with", "Compare needs another open " + f1.parsed.format + " file, and none is open."); return false; }

    // Build row keys for comparison
    function rowKey(r, fmt) {
      if (fmt === "vcf") return r[0] + ":" + r[1] + ":" + r[3] + ">" + r[4];
      if (fmt === "bed") return r[0] + ":" + r[1] + "-" + r[2];
      if (fmt === "fasta" || fmt === "fastq") return r[0];
      return r.join("\t");
    }

    var keys1 = {};
    f1.parsed.rows.forEach(function(r, i) { keys1[rowKey(r, f1.parsed.format)] = i; });
    var keys2 = {};
    f2.parsed.rows.forEach(function(r, i) { keys2[rowKey(r, f2.parsed.format)] = i; });

    var onlyIn1 = [], onlyIn2 = [], shared = 0;
    Object.keys(keys1).forEach(function(k) {
      if (keys2[k] !== undefined) shared++;
      else onlyIn1.push(keys1[k]);
    });
    Object.keys(keys2).forEach(function(k) {
      if (keys1[k] === undefined) onlyIn2.push(keys2[k]);
    });

    // Render diff in content area
    var content = document.getElementById("vw-content");
    content.innerHTML = "";
    var panel = document.createElement("div");
    panel.className = "vw-diff-panel";
    panel.innerHTML =
      '<div class="vw-diff-summary">' +
        '<strong>Comparing:</strong> ' + escapeHtml(f1.name) + ' vs ' + escapeHtml(f2.name) + '<br>' +
        '<span style="color:var(--vw-green)">' + shared + ' shared</span> · ' +
        '<span style="color:var(--vw-red)">' + onlyIn1.length + ' only in ' + escapeHtml(f1.name) + '</span> · ' +
        '<span style="color:var(--vw-cyan)">' + onlyIn2.length + ' only in ' + escapeHtml(f2.name) + '</span>' +
      '</div>';

    // Table of differences
    var table = document.createElement("table");
    table.className = "vw-table";
    table.style.fontSize = "11px";
    var thead = '<thead><tr><th>Source</th>';
    f1.parsed.columns.slice(0, 6).forEach(function(c) { thead += '<th>' + escapeHtml(c) + '</th>'; });
    thead += '</tr></thead>';
    table.innerHTML = thead;

    var tbody = document.createElement("tbody");
    var maxShow = 200;

    onlyIn1.slice(0, maxShow).forEach(function(idx) {
      var tr = document.createElement("tr");
      tr.className = "vw-diff-removed";
      var rowHtml = '<td><span class="vw-diff-badge-rm">&#9664; ' + escapeHtml(f1.name.substring(0, 15)) + '</span></td>';
      f1.parsed.rows[idx].slice(0, 6).forEach(function(v) { rowHtml += '<td>' + escapeHtml(String(v || "")) + '</td>'; });
      tr.innerHTML = rowHtml;
      tbody.appendChild(tr);
    });

    onlyIn2.slice(0, maxShow).forEach(function(idx) {
      var tr = document.createElement("tr");
      tr.className = "vw-diff-added";
      var rowHtml = '<td><span class="vw-diff-badge-add">&#9654; ' + escapeHtml(f2.name.substring(0, 15)) + '</span></td>';
      f2.parsed.rows[idx].slice(0, 6).forEach(function(v) { rowHtml += '<td>' + escapeHtml(String(v || "")) + '</td>'; });
      tr.innerHTML = rowHtml;
      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    panel.appendChild(table);

    if (onlyIn1.length + onlyIn2.length > maxShow) {
      panel.innerHTML += '<div style="padding:8px;color:var(--vw-text-muted);font-size:12px">Showing first ' + maxShow + ' of ' + (onlyIn1.length + onlyIn2.length) + ' differences</div>';
    }

    content.appendChild(panel);
  }

  // ── Feature: Regex Capture Groups (12) ───────────────────────
  // At most MAX_CAPTURES + 1 matches (the one past says "more"). A pattern
  // that can match nothing, such as () or (.*), moves on a character
  // after an empty match instead of matching there for ever.
  var MAX_CAPTURES = 10000;
  function searchWithCaptures(f, pattern) {
    try {
      var re = new RegExp(pattern, "g");
      var groups = [];
      var rows = f.parsed.rows;
      for (var ri = 0; ri < rows.length && groups.length <= MAX_CAPTURES; ri++) {
        var row = rows[ri];
        for (var ci = 0; ci < row.length && groups.length <= MAX_CAPTURES; ci++) {
          var s = String(row[ci] == null ? "" : row[ci]);
          var m;
          re.lastIndex = 0;
          while ((m = re.exec(s)) !== null && groups.length <= MAX_CAPTURES) {
            if (m.length > 1) groups.push({ row: ri, col: ci, match: m[0], captures: m.slice(1) });
            if (m[0].length === 0) re.lastIndex++;
          }
        }
      }
      return groups;
    } catch (e) { return []; }
  }

  // ── Wire new toolbar buttons ─────────────────────────────────

  // Summary beside the table (the old "Split View"): a toggle next to the views,
  // also on the S key, remembered between visits.
  var summaryToggle = document.getElementById("vw-split-toggle");
  function setSummaryPanel(on) {
    splitMode = on;
    summaryToggle.setAttribute("aria-pressed", on ? "true" : "false");
    store.set("vw-summary-panel", on ? "1" : "0");
    if (activeTab >= 0) renderView();
  }
  summaryToggle.setAttribute("aria-pressed", splitMode ? "true" : "false");
  summaryToggle.addEventListener("click", function() { setSummaryPanel(!splitMode); });
  document.addEventListener("keydown", function(e) {
    if (e.key !== "s" || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable) return;
    if (activeTab < 0 || currentView !== "table") return;
    e.preventDefault();
    setSummaryPanel(!splitMode);
  });

  // Diff button: on shows the comparison, off goes back to the view it
  // replaced. Any other redraw (a tab, a view, a filter) also ends it.
  var diffBtnEl = document.getElementById("vw-diff-btn");
  diffBtnEl.setAttribute("aria-pressed", "false");
  diffBtnEl.addEventListener("click", function() {
    if (diffMode) { renderView(); return; }
    if (showDiffView() === false) return;
    diffMode = true;
    diffBtnEl.classList.add("vw-view-active");
    diffBtnEl.setAttribute("aria-pressed", "true");
  });

  // Merge button
  document.getElementById("vw-merge-btn").addEventListener("click", function() {
    mergeFiles();
  });

  // Transpose button
  document.getElementById("vw-transpose-btn").addEventListener("click", function() {
    transposeMode = !transposeMode;
    this.classList.toggle("active", transposeMode);
    renderView();
  });

  // Highlight button
  document.getElementById("vw-highlight-btn").addEventListener("click", function() {
    showHighlightDialog();
  });

  // Screenshot button
  document.getElementById("vw-screenshot-btn").addEventListener("click", screenshotView);

  // Share button
  document.getElementById("vw-share-btn").addEventListener("click", generateShareLink);

  // Show diff button when 2+ files open — hook into renderTabs
  var origRenderTabs = typeof renderTabs === "function" ? renderTabs : null;
  // We'll update diff button visibility in updateToolbar instead

  // Column sidebar: intercept double-click on column headers
  // ── Notices ──────────────────────────────────────────────────
  // Short messages (an update, installing, restoring a session) in a box at
  // the bottom right, one at a time, instead of bars that push the page down.
  // opts: id, text, link {label, href}, actions [{label, primary, run}],
  // onClose (on the close button), autoClose (ms; paused while pointed at
  // or focused).
  var noticeQueue = [];
  var noticeOpen = null;
  (function() {
    var st = document.createElement("style");
    st.textContent =
      ".vw-notice{position:fixed;right:16px;bottom:16px;z-index:9000;max-width:min(380px,calc(100vw - 32px));display:flex;align-items:flex-start;gap:10px;" +
      "padding:10px 12px;background:var(--vw-panel);color:var(--vw-text);border:1px solid var(--vw-border);border-left:3px solid var(--vw-accent);" +
      "border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.25);font-family:var(--vw-sans);font-size:13px;line-height:1.45}" +
      ".vw-notice-body{flex:1}.vw-notice-body a{color:var(--vw-accent);text-decoration:underline;text-underline-offset:2px;margin-left:4px}" +
      ".vw-notice-actions{display:flex;gap:8px;margin-top:8px}" +
      ".vw-notice-actions button{font:600 12px var(--vw-sans);padding:4px 12px;border-radius:6px;cursor:pointer;border:1px solid var(--vw-border);background:none;color:var(--vw-text)}" +
      ".vw-notice-actions button.primary{background:var(--vw-accent);border-color:var(--vw-accent);color:var(--vw-bg)}" +
      ".vw-notice-close{background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:18px;line-height:1;padding:0 2px}" +
      ".vw-notice :focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}" +
      "@media print{.vw-notice{display:none}}";
    document.head.appendChild(st);
  })();

  function showNotice(opts) {
    if (noticeOpen) { noticeQueue.push(opts); return null; }
    var box = document.createElement("div");
    box.className = "vw-notice";
    box.setAttribute("role", "status");
    if (opts.id) box.id = opts.id;
    var body = document.createElement("div");
    body.className = "vw-notice-body";
    var span = document.createElement("span");
    span.textContent = opts.text;
    body.appendChild(span);
    if (opts.link) {
      var a = document.createElement("a");
      a.href = opts.link.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = opts.link.label;
      body.appendChild(a);
    }
    var timer = null;
    function close() {
      if (timer) clearTimeout(timer);
      box.remove();
      noticeOpen = null;
      if (noticeQueue.length) showNotice(noticeQueue.shift());
    }
    box._close = close;
    if (opts.actions && opts.actions.length) {
      var row = document.createElement("div");
      row.className = "vw-notice-actions";
      opts.actions.forEach(function(act) {
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = act.label;
        if (act.primary) b.className = "primary";
        b.addEventListener("click", function() { close(); act.run(); });
        row.appendChild(b);
      });
      body.appendChild(row);
    }
    var x = document.createElement("button");
    x.type = "button";
    x.className = "vw-notice-close";
    x.setAttribute("aria-label", "Close");
    x.textContent = "×";
    x.addEventListener("click", function() { close(); if (opts.onClose) opts.onClose(); });
    box.appendChild(body);
    box.appendChild(x);
    document.body.appendChild(box);
    noticeOpen = box;
    if (opts.autoClose) {
      var start = function() { timer = setTimeout(close, opts.autoClose); };
      var stop = function() { if (timer) { clearTimeout(timer); timer = null; } };
      box.addEventListener("mouseenter", stop);
      box.addEventListener("mouseleave", start);
      box.addEventListener("focusin", stop);
      box.addEventListener("focusout", start);
      start();
    }
    return box;
  }

  // Close a notice, or drop it from the queue if it is not showing yet.
  function closeNotice(id) {
    var n = document.getElementById(id);
    if (n && n._close) n._close();
    noticeQueue = noticeQueue.filter(function(o) { return o.id !== id; });
  }

  // ── PWA Install (with persistent dismissal) ───────────────────
  var deferredPrompt = null;
  var installOffered = false;
  window.addEventListener("beforeinstallprompt", function(e) {
    e.preventDefault();
    deferredPrompt = e;
    if (!store.get("vw-install-dismissed") && !installOffered) {
      installOffered = true;
      showNotice({
        id: "vw-install-notice",
        text: "Install BioPeek to open files without an internet connection.",
        actions: [{ label: "Install", primary: true, run: installApp }],
        onClose: function() { store.set("vw-install-dismissed", "1"); }
      });
    }
  });

  // Also run from Help > Install BioPeek, which stays available after the
  // notice is closed, for as long as the browser offers to install.
  function installApp() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      deferredPrompt.userChoice.then(function() { deferredPrompt = null; });
    }
    closeNotice("vw-install-notice");
    store.set("vw-install-dismissed", "1");
  }

  window.addEventListener("appinstalled", function() {
    closeNotice("vw-install-notice");
    store.set("vw-install-dismissed", "1");
    deferredPrompt = null;
  });

  // ── Version update banner ─────────────────────────────────────
  var CURRENT_VERSION = "1.6.5";
  var lastSeenVersion = store.get("vw-last-version");
  var isReturningUser = store.get("vw-install-dismissed") || store.get("theme") || store.get("vw-row-detail");
  if (lastSeenVersion !== CURRENT_VERSION && isReturningUser) {
    showNotice({
      id: "vw-update-notice",
      text: "BioPeek was updated to v" + CURRENT_VERSION + ".",
      link: { label: "What\u2019s new", href: guideUrl("#recent-changes") },
      autoClose: 15000
    });
  }
  store.set("vw-last-version", CURRENT_VERSION);

  // ── Event wiring ───────────────────────────────────────────────

  // Drag and drop
  // Global keyboard shortcuts
  document.addEventListener("keydown", function(e) {
    if (e.key === "Escape") {
      closeDetailPanel(); closeHelpOverlay(); closeContextMenu(); closeShareOverlay();
      ["vw-colsearch", "vw-fastq-qc-panel", "vw-vcf-density-panel", "vw-vcf-filter-panel"].forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.remove();
      });
    }
    if (e.key === "?" && e.target.tagName !== "INPUT" && e.target.tagName !== "TEXTAREA") {
      e.preventDefault();
      showHelpOverlay();
    }
    // Ctrl+Shift+F: column search
    if (e.key === "F" && e.ctrlKey && e.shiftKey && activeTab >= 0) {
      e.preventDefault();
      showColumnSearch();
    }
    // Ctrl+T: transpose toggle
    if (e.key === "t" && e.ctrlKey && !e.shiftKey && activeTab >= 0 && e.target.tagName !== "INPUT") {
      e.preventDefault();
      transposeMode = !transposeMode;
      renderView();
    }
  });

  document.addEventListener("dragover", function(e) { e.preventDefault(); });
  document.addEventListener("drop", function(e) {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    diskHandles.fromDrop(e.dataTransfer);
    if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files);
  });
  dropZone.addEventListener("dragenter", function() { dropZone.classList.add("drag-over"); });
  dropZone.addEventListener("dragleave", function(e) {
    if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove("drag-over");
  });

  // File input
  openBtn.addEventListener("click", function() { fileInput.click(); });
  addTabBtn.addEventListener("click", function() { fileInput.click(); });
  fileInput.addEventListener("change", function() {
    if (fileInput.files.length) loadFiles(fileInput.files);
    fileInput.value = "";
  });

  // ── URL input loading ───────────────────────────────────────────
  (function() {
    var urlInput = document.getElementById("vw-url-input");
    var urlLoadBtn = document.getElementById("vw-url-load");
    if (!urlInput || !urlLoadBtn) return;
    function loadFromUrl() {
      var link = core.checkLink(urlInput.value, location.protocol === "https:");
      showProblem(urlInput, link.problem || "");
      if (link.problem) return;
      var url = link.url, name = link.name;
      footerRows.textContent = "Loading " + name + "...";
      urlInput.disabled = true;
      urlLoadBtn.disabled = true;
      urlLoadBtn.textContent = "Loading...";
      loadRemoteFile(url, name, function(text) {
        // The whole file was read (a large one is still shown in part, and
        // addFile says so then)
        addFile(name, text.length, text, false);
        urlInput.value = "";
      }, function() {
        urlInput.disabled = false;
        urlLoadBtn.disabled = false;
        urlLoadBtn.textContent = "Load";
      });
    }
    urlLoadBtn.addEventListener("click", loadFromUrl);
    urlInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter") loadFromUrl();
    });
  })();

  // Search (debounced with progress indicator)
  var searchTimer = 0;
  searchInput.addEventListener("input", function() {
    clearTimeout(searchTimer);
    var val = searchInput.value.trim();
    // Show searching indicator immediately
    if (val !== searchTerm) {
      footerRows.textContent = "Searching...";
      contentEl.style.opacity = "0.5";
      contentEl.style.pointerEvents = "none";
    }
    searchTimer = setTimeout(function() {
      searchTerm = val;
      currentPage = 0;
      contentEl.style.opacity = "";
      contentEl.style.pointerEvents = "";
      if (currentView === "table") renderView();
      else updateFooter(files[activeTab]);
      searchInput.focus();

      // Regex capture groups: show results panel if pattern has capture groups
      var capturePanel = document.getElementById("vw-capture-panel");
      if (capturePanel) capturePanel.remove();
      if (regexSearch && val && val.indexOf("(") !== -1 && activeTab >= 0) {
        try {
          new RegExp(val); // validate
          var f = files[activeTab];
          if (f) {
            var captures = searchWithCaptures(f, val);
            if (captures.length > 0) {
              var panel = document.createElement("div");
              panel.id = "vw-capture-panel";
              panel.style.cssText = "position:fixed;bottom:40px;right:16px;z-index:150;background:var(--vw-panel);" +
                "border:1px solid var(--vw-border);border-radius:10px;padding:12px;box-shadow:0 8px 30px rgba(0,0,0,0.3);" +
                "max-height:300px;max-width:420px;overflow:auto;font-family:var(--vw-mono);font-size:12px;";
              panel.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
                '<span style="font-family:var(--vw-sans);font-weight:600;color:var(--vw-accent)">Capture Groups (' + (captures.length > MAX_CAPTURES ? MAX_CAPTURES.toLocaleString() + "+" : captures.length) + ')</span>' +
                '<button style="background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:14px">&times;</button></div>';
              var tbl = '<table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:2px 6px;color:var(--vw-text-dim)">Row</th><th style="text-align:left;padding:2px 6px;color:var(--vw-text-dim)">Match</th><th style="text-align:left;padding:2px 6px;color:var(--vw-text-dim)">Groups</th></tr></thead><tbody>';
              captures.slice(0, 50).forEach(function(c) {
                tbl += '<tr><td style="padding:2px 6px;color:var(--vw-text-muted)">' + (c.row + 1) + '</td>' +
                  '<td style="padding:2px 6px;color:var(--vw-green)">' + escapeHtml(c.match.substring(0, 30)) + '</td>' +
                  '<td style="padding:2px 6px;color:var(--vw-cyan)">' + c.captures.map(function(g) { return escapeHtml(String(g || "").substring(0, 20)); }).join(", ") + '</td></tr>';
              });
              tbl += '</tbody></table>';
              if (captures.length > 50) tbl += '<div style="color:var(--vw-text-muted);padding:4px 6px">...and ' + (captures.length > MAX_CAPTURES ? 'more than ' + (MAX_CAPTURES - 50).toLocaleString() : (captures.length - 50)) + ' more</div>';
              panel.innerHTML += tbl;
              document.body.appendChild(panel);
              panel.querySelector("button").addEventListener("click", function() { panel.remove(); });
            }
          }
        } catch(e) { /* invalid regex, ignore */ }
      }
    }, 250);
  });

  // View mode buttons (with transition animation - Feature 9)
  ["table", "stats", "raw", "console", "tracks", "structure", "scatter", "trace", "compare", "align", "tree"].forEach(function(v) {
    document.getElementById("vw-view-" + v).addEventListener("click", function() {
      if (currentView === v && !diffMode) return;
      applyView(v);
      animateViewSwitch(function() { renderView(); });
    });
  });

  // ── NCBI Fetch ────────────────────────────────────────────────
  function fetchWithTimeout(url, ms) {
    var controller = new AbortController();
    var timer = setTimeout(function() { controller.abort(); }, ms || 15000);
    return fetch(url, { signal: controller.signal }).finally(function() { clearTimeout(timer); });
  }

  // Says under a text box what is wrong with what it holds, until it changes
  function showProblem(input, text) {
    var id = input.id + "-problem", note = document.getElementById(id);
    if (!note) {
      note = document.createElement("div");
      note.id = id;
      note.className = "vw-problem";
      note.setAttribute("role", "alert");
      var row = input.parentNode.querySelector("button") && getComputedStyle(input.parentNode).display === "flex" ? input.parentNode : input;
      row.parentNode.insertBefore(note, row.nextSibling);
      input.addEventListener("input", function() { showProblem(input, ""); });
    }
    note.textContent = text;
    note.hidden = !text;
    if (text) {
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", id);
      input.focus();
    } else {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
  }

  var NOT_FOUND = "not found";

  // The answer to one request as FASTA. NCBI says "not found" with HTTP 400, or
  // with HTTP 200 and an error in the text, so only FASTA counts as an answer.
  function askForFasta(service, url, again) {
    return fetchWithTimeout(url, 15000).then(function(resp) {
      if (resp.status === 429 && !again) {
        return new Promise(function(go) { setTimeout(go, 1500); }).then(function() { return askForFasta(service, url, true); });
      }
      if (resp.status === 429) throw new Error(service + " is busy. Try again in a minute.");
      if (resp.status >= 500) throw new Error(service + " answered HTTP " + resp.status + ". Try again later.");
      return resp.text().then(function(text) {
        if (!resp.ok || !/^\s*>/.test(text)) throw new Error(NOT_FOUND);
        return text.trim() + "\n";
      });
    }, function(err) {
      throw new Error(err && err.name === "AbortError" ? service + " did not answer within 15 seconds. Try again." : service + " could not be reached. Check the connection.");
    });
  }

  function fetchSequence(one) {
    function ncbi(db) {
      return askForFasta("NCBI", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=" + db + "&rettype=fasta&retmode=text&id=" + encodeURIComponent(one.id));
    }
    if (one.db !== "uniprot") return ncbi(one.db);
    return askForFasta("UniProt", "https://rest.uniprot.org/uniprotkb/" + encodeURIComponent(one.id) + ".fasta")
      .catch(function() { return ncbi("protein"); }); // NCBI has UniProt's reviewed proteins too
  }

  // One after the other, as NCBI allows three requests a second
  function fetchAccessions(wanted) {
    var total = wanted.length, texts = [], missing = [], trouble = "";
    showLoadingOverlay(total === 1 ? wanted[0].id : total + " sequences", 0);
    function finish() {
      hideLoadingOverlay();
      if (texts.length) {
        var text = texts.join("");
        addFile(total === 1 ? wanted[0].id + ".fasta" : "batch_" + texts.length + "_sequences.fasta", text.length, text, false, null);
      }
      var got = "Loaded " + (total === 1 ? wanted[0].id : texts.length + " of " + total + " sequences");
      if (texts.length === total) { showToast(got); return; }
      var why = [];
      if (missing.length) why.push("No sequence has the accession " + missing.join(", ") + ". Check for a typing error; a withdrawn record is not served either.");
      if (trouble) why.push(trouble);
      showFileError(total === 1 ? wanted[0].id : total + " accessions", texts.length ? got : "Nothing was fetched", why.join("\n\n"));
    }
    function next(i) {
      if (i >= total) { finish(); return; }
      var one = wanted[i];
      updateLoadingOverlay("Fetching " + one.id + " from " + (one.db === "uniprot" ? "UniProt" : "NCBI") + (total > 1 ? " (" + (i + 1) + " of " + total + ")" : "") + "...", Math.round((i + 0.3) / total * 100));
      fetchSequence(one).then(function(text) { texts.push(text); return true; }, function(err) {
        if (err.message === NOT_FOUND) { missing.push(one.id); return true; }
        trouble = err.message + (total - i > 1 ? " Not fetched: " + wanted.slice(i).map(function(w) { return w.id; }).join(", ") + "." : "");
        return false; // the next would fail the same way
      }).then(function(goOn) {
        if (!goOn || i + 1 === total) finish(); else setTimeout(function() { next(i + 1); }, 350);
      });
    }
    next(0);
  }

  // Fetches what a box holds, or says what is wrong with it. True when it began.
  function fetchFromBox(input) {
    var asked = core.checkAccessions(input.value);
    showProblem(input, asked.problem || "");
    if (asked.problem) return false;
    fetchAccessions(asked.wanted);
    return true;
  }

  // Drop zone NCBI fetch button
  var ncbiFetchBtn = document.getElementById("vw-ncbi-fetch-btn");
  var ncbiInput = document.getElementById("vw-ncbi-input");
  if (ncbiFetchBtn && ncbiInput) {
    function handleNcbiInput() { fetchFromBox(ncbiInput); }
    ncbiFetchBtn.addEventListener("click", handleNcbiInput);
    ncbiInput.addEventListener("keydown", function(e) { if (e.key === "Enter") handleNcbiInput(); });
  }

  // Toolbar NCBI button — shows modal dialog
  var ncbiToolbarBtn = document.getElementById("vw-ncbi-toolbar-btn");
  if (ncbiToolbarBtn) {
    ncbiToolbarBtn.addEventListener("click", function() {
      var existing = document.getElementById("vw-ncbi-modal");
      if (existing) { existing.remove(); return; }

      var overlay = document.createElement("div");
      overlay.id = "vw-ncbi-modal";
      overlay.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:500;display:flex;align-items:center;justify-content:center;";

      var modal = document.createElement("div");
      modal.style.cssText = "background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:20px 24px;width:380px;max-width:90%;box-shadow:0 12px 40px rgba(0,0,0,0.5);font-family:var(--vw-sans);";

      modal.innerHTML =
        '<div style="font-size:14px;font-weight:600;color:var(--vw-accent);margin-bottom:4px">Fetch from NCBI</div>' +
        '<div style="font-size:12px;color:var(--vw-text-muted);margin-bottom:12px">Accessions from GenBank, RefSeq or UniProt, with commas or spaces between them.</div>' +
        '<input id="vw-ncbi-modal-input" type="text" placeholder="NM_007294, NP_009225, P38398" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--vw-border);background:var(--vw-bg);color:var(--vw-text);font-size:13px;font-family:var(--vw-mono);outline:none;box-sizing:border-box;margin-bottom:12px" />' +
        '<div style="display:flex;gap:8px;justify-content:flex-end">' +
          '<button id="vw-ncbi-modal-cancel" style="padding:6px 14px;border-radius:6px;border:1px solid var(--vw-border);background:transparent;color:var(--vw-text-dim);cursor:pointer;font-size:12px">Cancel</button>' +
          '<button id="vw-ncbi-modal-fetch" style="padding:6px 14px;border-radius:6px;border:none;background:var(--vw-accent);color:var(--vw-bg);cursor:pointer;font-size:12px;font-weight:600">Fetch</button>' +
        '</div>';

      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      var input = document.getElementById("vw-ncbi-modal-input");
      input.focus();

      function close() { overlay.remove(); }
      function submit() {
        if (fetchFromBox(input)) close();
      }

      document.getElementById("vw-ncbi-modal-cancel").addEventListener("click", close);
      document.getElementById("vw-ncbi-modal-fetch").addEventListener("click", submit);
      input.addEventListener("keydown", function(e) {
        if (e.key === "Enter") submit();
        if (e.key === "Escape") close();
      });
      overlay.addEventListener("click", function(e) { if (e.target === overlay) close(); });
    });
  }

  // Number keys to switch views
  document.addEventListener("keydown", function(e) {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
    var viewMap = { "1": "table", "2": "stats", "3": "raw", "4": "console", "5": "tracks", "6": "structure", "7": "scatter", "8": "trace", "9": "compare", "0": "align" };
    if (viewMap[e.key] && activeTab >= 0 && document.getElementById("vw-view-" + viewMap[e.key]).style.display !== "none") {
      var v = viewMap[e.key];
      if (currentView === v && !diffMode) return;
      applyView(v);
      animateViewSwitch(function() { renderView(); });
    }
  });

  // Colour-blind safe bases: a class on <html> swaps the base colours for
  // Okabe-Ito hues, which differ in hue and lightness (red-green safe).
  var cbBases = store.get("vw-cb-bases") === "1";
  (function() {
    var st = document.createElement("style");
    st.textContent =
      "html.vw-cb-bases.dark .nt-A{color:#56b4e9}html.vw-cb-bases.dark .nt-C{color:#f0e442}" +
      "html.vw-cb-bases.dark .nt-G{color:#e08bc0}html.vw-cb-bases.dark .nt-T{color:#ff8c4a}" +
      "html.vw-cb-bases:not(.dark) .nt-A{color:#005f96}html.vw-cb-bases:not(.dark) .nt-C{color:#6b5500}" +
      "html.vw-cb-bases:not(.dark) .nt-G{color:#9a3d74}html.vw-cb-bases:not(.dark) .nt-T{color:#a63a00}";
    document.head.appendChild(st);
  })();
  document.documentElement.classList.toggle("vw-cb-bases", cbBases);
  var cbBasesBtn = document.getElementById("vw-cb-bases-toggle");
  if (cbBasesBtn) {
    cbBasesBtn.addEventListener("click", function() {
      cbBases = !cbBases;
      store.set("vw-cb-bases", cbBases ? "1" : "0");
      document.documentElement.classList.toggle("vw-cb-bases", cbBases);
      updateViewChecks();
    });
  }

  // Sequence color toggle
  var colorToggleBtn = document.getElementById("vw-color-toggle");
  if (colorToggleBtn) {
    colorToggleBtn.addEventListener("click", function() {
      seqColorEnabled = !seqColorEnabled;
      store.set("vw-seq-color", seqColorEnabled ? "1" : "0");
      updateViewChecks();
      renderView();
    });
  }

  // View dropdown menu
  var viewMenuBtn = document.getElementById("vw-view-menu-btn");
  var viewMenu = document.getElementById("vw-view-menu");
  if (viewMenuBtn && viewMenu) {
    viewMenuBtn.addEventListener("click", function(e) {
      e.stopPropagation();
      viewMenu.style.display = viewMenu.style.display === "none" ? "" : "none";
    });
    document.addEventListener("click", function() { if (viewMenu) viewMenu.style.display = "none"; });
    viewMenu.addEventListener("click", function(e) { e.stopPropagation(); });
  }

  function updateViewChecks() {
    var toggleMap = {
      "vw-color-toggle": seqColorEnabled,
      "vw-heatmap-toggle": heatmapGlobal,
      "vw-detail-toggle": rowDetailEnabled,
      "vw-bookmark-toggle": bookmarkMode,
      "vw-pin-toggle": pinColumnsMode
    };
    var checkMap = {
      "vw-vi-color": seqColorEnabled,
      "vw-vi-cb-bases": cbBases,
      "vw-vi-heatmap": heatmapGlobal,
      "vw-vi-detail": rowDetailEnabled,
      "vw-vi-bookmark": bookmarkMode,
      "vw-vi-pin": pinColumnsMode
    };
    // Update checkmarks (dropdown mode)
    for (var id in checkMap) {
      var el = document.getElementById(id);
      if (el) el.classList.toggle("on", !!checkMap[id]);
    }
    // Update button amber border (inline mode on wide screens)
    for (var btnId in toggleMap) {
      var btn = document.getElementById(btnId);
      if (btn) {
        btn.classList.toggle("vw-view-active", !!toggleMap[btnId]);
      }
    }
  }
  updateViewChecks();

  // Heatmap toggle
  var heatmapToggleBtn = document.getElementById("vw-heatmap-toggle");
  if (heatmapToggleBtn) {
    heatmapToggleBtn.addEventListener("click", function() {
      heatmapGlobal = !heatmapGlobal;
      store.set("vw-heatmap", heatmapGlobal ? "1" : "0");
      // Always clear — renderTableView auto-computes when heatmapGlobal is on
      heatmapCols = {};
      updateViewChecks();
      renderView();
    });
  }

  // Pin columns toggle
  var pinToggleBtn = document.getElementById("vw-pin-toggle");
  if (pinToggleBtn) pinToggleBtn.addEventListener("click", function() {
    pinColumnsMode = !pinColumnsMode;
    updateViewChecks();
    if (currentView === "table") renderView();
  });

  // Bookmark toggle
  var bmToggleBtn = document.getElementById("vw-bookmark-toggle");
  if (bmToggleBtn) bmToggleBtn.addEventListener("click", function() {
    bookmarkMode = !bookmarkMode;
    updateViewChecks();
    if (currentView === "table") renderView();
  });

  // Motif search input (debounced)
  var motifTimer = 0;
  var motifInput = document.getElementById("vw-motif-input");
  motifInput.addEventListener("input", function() {
    clearTimeout(motifTimer);
    var val = this.value.trim();
    // Show searching indicator immediately
    if (val !== motifTerm) {
      footerRows.textContent = "Highlighting motifs...";
      contentEl.style.opacity = "0.5";
      contentEl.style.pointerEvents = "none";
    }
    motifTimer = setTimeout(function() {
      motifTerm = expandIUPAC(val);
      contentEl.style.opacity = "";
      contentEl.style.pointerEvents = "";
      if (currentView === "table") renderView();
      else updateFooter(files[activeTab]);
      motifInput.focus();
    }, 350);
  });

  // ── Command palette (Ctrl+K) ──────────────────────────────────
  // What the toolbar offers now, by name, gathered when it opens from the
  // buttons shown, so it never offers what this file cannot do. What is
  // typed searches the table first.
  function paletteCommands(query) {
    var list = [], seen = {};
    var add = function(label, hint, run) {
      if (!label || seen[label]) return;
      seen[label] = true;
      list.push({ label: label, hint: hint || "", run: run });
    };
    var plain = function(b) {
      var c = b.cloneNode(true);
      c.querySelectorAll(".vw-vi-icon, .vw-vi-check, svg").forEach(function(x) { x.remove(); });
      return (c.textContent || "").replace(/[\u25be\u25bc]/g, "").replace(/[\u2190-\u2bff]|[\ud83c-\udbff][\udc00-\udfff]/g, "").replace(/\s+/g, " ").trim();
    };
    var on = function(b) { return b && b.style.display !== "none" && !b.hidden && !b.disabled; };
    var f = files[activeTab], search = document.getElementById("vw-search");
    if (f && search && on(search)) {
      add(query ? "Search the table for \u201c" + query + "\u201d" : "Search the table", "Ctrl+K, then type", function() {
        if (currentView !== "table") { applyView("table"); renderView(); }
        // On a phone the search box waits behind Find
        var findBtn = document.getElementById("vw-find-btn");
        if (search.offsetParent === null && findBtn && findBtn.offsetParent) findBtn.click();
        search.focus();
        if (query) { search.value = query; search.dispatchEvent(new Event("input", { bubbles: true })); }
      });
    }
    if (f) {
      document.querySelectorAll(".vw-tbtn[data-view]").forEach(function(b) { if (on(b)) add("Show " + plain(b), b.title, function() { b.click(); }); });
      ["vw-biolang-btn", "vw-views-btn", "vw-split-toggle", "vw-ncbi-toolbar-btn", "vw-browser-btn", "vw-diff-btn", "vw-merge-btn", "vw-screenshot-btn", "vw-share-btn"].forEach(function(id) {
        var b = document.getElementById(id);
        if (on(b)) add(b.title && b.title.length < 60 ? b.title : plain(b), b.title && b.title.length < 60 ? plain(b) || b.getAttribute("aria-label") : b.title, function() { b.click(); });
      });
      document.querySelectorAll("#vw-view-menu .vw-view-item").forEach(function(b) {
        if (on(b) && plain(b)) add("Display: " + plain(b), b.title, function() { b.click(); });
      });
      var formats = [["csv", "CSV"], ["tsv", "TSV"]];
      if (["bed", "vcf", "sam"].indexOf(f.parsed.format) !== -1) formats.push([f.parsed.format, f.parsed.format.toUpperCase()]);
      formats.forEach(function(x) { add("Export as " + x[1], "The rows shown, with the table's filters", function() { exportData(x[0]); }); });
      if (["vcf", "csv", "tsv", "fasta", "fastq", "bed", "gff", "sam"].indexOf(f.parsed.format) !== -1 && !f.bam) add("Save as a BioLang notebook (.bln)", "Reads the file, gives the records shown, works out and charts the figures again", function() { saveNotebook(f); });
      add("Close this tab", f.name, function() { closeTab(activeTab); });
      if (files.filter(Boolean).length > 1) {
        add("Next tab", "", function() { cycleTab(1); });
        add("Previous tab", "", function() { cycleTab(-1); });
      }
    }
    if (f) add("Save this session\u2026", "The open files, each with its view, filters and sort, to open again later", saveSessionAs);
    var kept = savedSessions();
    Object.keys(kept).forEach(function(name) { add("Open session: " + name, kept[name].tabs.map(function(t) { return t.name; }).join(", "), function() { openSession(kept[name]); }); });
    add("Open files\u2026", "From this computer", function() { var input = document.getElementById("vw-file-input"); if (input) input.click(); });
    var theme = document.getElementById("vw-theme-toggle");
    if (theme) add("Switch theme", "Light or dark", function() { theme.click(); });
    add("Keyboard shortcuts", "?", showHelpOverlay);
    add("User guide", "Opens in a new tab", function() { window.open(guideUrl(), "_blank", "noopener"); });
    // Words typed narrow the list (the search entry stays first)
    var words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return list;
    var first = list.length && /^Search the table/.test(list[0].label) ? [list.shift()] : [];
    return first.concat(list.map(function(c) {
      var l = c.label.toLowerCase(), h = c.hint.toLowerCase(), score = 0;
      for (var i = 0; i < words.length; i++) {
        var w = words[i], at = l.indexOf(w);
        if (at === 0 || l.indexOf(" " + w) !== -1) score += 3; else if (at !== -1) score += 2; else if (h.indexOf(w) !== -1) score += 1; else return null;
      }
      return { c: c, score: score };
    }).filter(Boolean).sort(function(a, b) { return b.score - a.score; }).map(function(x) { return x.c; }));
  }
  function cycleTab(step) {
    var open = [];
    files.forEach(function(x, i) { if (x) open.push(i); });
    var k = open.indexOf(activeTab);
    if (open.length > 1) switchTab(open[(k + step + open.length) % open.length]);
  }
  function openPalette() {
    var old = document.querySelector(".vw-palette");
    if (old) { old.close(); return; }
    var d = document.createElement("dialog");
    d.className = "vw-palette";
    d.setAttribute("aria-label", "Commands");
    var input = document.createElement("input");
    input.type = "text";
    input.className = "vw-palette-input";
    input.placeholder = files[activeTab] ? "Search the table, or type a command" : "Type a command";
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-expanded", "true");
    input.setAttribute("aria-controls", "vw-palette-list");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-label", "Search the table, or type a command");
    var ul = document.createElement("ul");
    ul.id = "vw-palette-list";
    ul.className = "vw-palette-list";
    ul.setAttribute("role", "listbox");
    ul.setAttribute("aria-label", "Commands");
    d.appendChild(input);
    d.appendChild(ul);
    var shown = [], at = 0;
    var mark = function(k) {
      at = k;
      Array.prototype.forEach.call(ul.children, function(li, i) { li.setAttribute("aria-selected", i === k ? "true" : "false"); });
      var li = ul.children[k];
      if (li && k >= 0) { input.setAttribute("aria-activedescendant", li.id); li.scrollIntoView({ block: "nearest" }); } else input.removeAttribute("aria-activedescendant");
    };
    var run = function(k) {
      var c = shown[k];
      if (!c) return;
      d.close();
      c.run();
    };
    var fill = function() {
      shown = paletteCommands(input.value.trim());
      ul.textContent = "";
      shown.forEach(function(c, i) {
        var li = document.createElement("li");
        li.id = "vw-palette-" + i;
        li.setAttribute("role", "option");
        var name = document.createElement("span");
        name.className = "vw-palette-name";
        name.textContent = c.label;
        li.appendChild(name);
        if (c.hint) { var h = document.createElement("span"); h.className = "vw-palette-hint"; h.textContent = c.hint; li.appendChild(h); }
        li.addEventListener("mousedown", function(e) { e.preventDefault(); });
        li.addEventListener("click", function() { run(i); });
        ul.appendChild(li);
      });
      if (!shown.length) { var none = document.createElement("li"); none.className = "vw-palette-none"; none.textContent = "No command has those words"; ul.appendChild(none); }
      mark(shown.length ? 0 : -1);
    };
    input.addEventListener("input", fill);
    input.addEventListener("keydown", function(e) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (shown.length) mark((at + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length); }
      else if (e.key === "PageUp") { e.preventDefault(); if (shown.length) mark(0); }
      else if (e.key === "PageDown") { e.preventDefault(); if (shown.length) mark(shown.length - 1); }
      else if (e.key === "Enter") { e.preventDefault(); run(at); }
    });
    d.addEventListener("click", function(e) { if (e.target === d) d.close(); });
    d.addEventListener("close", function() { d.remove(); });
    document.body.appendChild(d);
    fill();
    d.showModal();
    input.focus();
  }

  // Global Ctrl+K — the command palette (its first entry searches)
  // Global Ctrl+Shift+G — Jump to coordinate (focus the coordinate input)
  // Global Ctrl+E — Export current view
  document.addEventListener("keydown", function(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === "k" && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      openPalette();
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "G") {
      e.preventDefault();
      var jumpInput = document.getElementById("vw-coord-input");
      if (jumpInput) jumpInput.focus();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "e") {
      e.preventDefault();
      var exportBtn = document.getElementById("vw-export-btn");
      if (exportBtn) exportBtn.click();
    }
  });

  // Global Ctrl+G for go-to-row
  document.addEventListener("keydown", function(e) {
    if (e.ctrlKey && e.key === "g" && currentView === "table" && activeTab >= 0) {
      e.preventDefault();
      var f = files[activeTab];
      if (!f) return;
      var rows = getFilteredRows(f);
      showGotoRow(rows, function(idx) {
        // The row's page, then the row on it
        var page = Math.floor(idx / pageSize);
        if (page !== currentPage) { currentPage = page; renderView(); updateFooter(f); }
        var trs = contentEl.querySelectorAll(".vw-table tbody tr:not(.vw-group-row)");
        var tr = trs[idx - page * pageSize];
        if (tr) {
          tr.style.outline = "1px solid var(--vw-accent)";
          tr.scrollIntoView({ block: "center" });
        }
      });
    }
  });

  // Row detail toggle
  var detailToggleBtn = document.getElementById("vw-detail-toggle");
  if (detailToggleBtn) detailToggleBtn.addEventListener("click", function() {
    rowDetailEnabled = !rowDetailEnabled;
    store.set("vw-row-detail", rowDetailEnabled ? "1" : "0");
    updateViewChecks();
    if (!rowDetailEnabled) closeDetailPanel();
  });

  // Export
  document.getElementById("vw-export-btn").addEventListener("click", function(e) {
    // Show export format picker
    var existing = document.getElementById("vw-export-menu");
    if (existing) { existing.remove(); return; }
    var f = files[activeTab];
    if (!f) return;

    var menu = document.createElement("div");
    menu.id = "vw-export-menu";
    menu.style.cssText = "position:fixed;z-index:200;background:var(--vw-panel);border:1px solid var(--vw-border);" +
      "border-radius:8px;padding:4px;box-shadow:0 8px 20px rgba(0,0,0,0.3);font-family:var(--vw-sans);font-size:12px;";

    // Streaming warning
    if (f.parsed._streaming) {
      var warn = document.createElement("div");
      warn.style.cssText = "padding:6px 10px;font-size:12px;color:var(--vw-amber);border-bottom:1px solid var(--vw-border);margin-bottom:4px;";
      warn.textContent = "Preview mode: exporting " + f.parsed.rows.length.toLocaleString() + " of " + (f.parsed._totalRecords || "?").toLocaleString() + " records. Load All Records first for full export.";
      menu.appendChild(warn);
    } else if (f.bam && f.truncated) {
      var bamWarn = document.createElement("div");
      bamWarn.style.cssText = "padding:6px 10px;font-size:12px;color:var(--vw-amber);border-bottom:1px solid var(--vw-border);margin-bottom:4px;";
      bamWarn.textContent = "Exports the " + f.parsed.rows.length.toLocaleString() + " loaded reads, not the whole file.";
      menu.appendChild(bamWarn);
    }

    var formats = [{ label: "CSV", fmt: "csv" }, { label: "TSV", fmt: "tsv" }];
    if (f.parsed.format === "bed") formats.push({ label: "BED", fmt: "bed" });
    if (f.parsed.format === "vcf") formats.push({ label: "VCF", fmt: "vcf" });
    if (f.parsed.format === "sam") formats.push({ label: "SAM", fmt: "sam" });

    // Subset export options
    if (selectedRows.size > 0) formats.push({ label: "Export selected (" + selectedRows.size + " rows)", fmt: "csv:selected" });
    formats.push({ label: "Export current page", fmt: "csv:page" });

    // Format conversion options
    if (f.parsed.format === "vcf") formats.push({ label: "Convert to BED", fmt: "convert:bed" });
    if (f.parsed.format === "gff") formats.push({ label: "Convert to BED", fmt: "convert:bed" });
    if (f.parsed.format === "fasta" && f.parsed.seqType !== "protein") formats.push({ label: "Reverse complement FASTA", fmt: "convert:fasta-rc" });
    if (f.parsed.format === "genbank" && (f.parsed.records || []).some(function(r) { return r.sequence; })) formats.push({ label: "Sequence as FASTA", fmt: "convert:fasta" });
    if (f.parsed.format === "genbank") formats.push({ label: "Features as GFF3", fmt: "convert:gff" });
    if (f.parsed.format === "alignment") formats.push({ label: "Alignment as FASTA (gaps kept)", fmt: "convert:fasta" });
    if (f.parsed.format === "tree") formats.push({ label: "Trees as Newick", fmt: "convert:newick" });

    formats.forEach(function(item) {
      var btn = document.createElement("div");
      btn.style.cssText = "padding:6px 16px;cursor:pointer;border-radius:4px;color:var(--vw-text);";
      btn.textContent = item.fmt.startsWith("convert:") || item.fmt.indexOf(":") !== -1 ? item.label : "Export as " + item.label;
      if (item.fmt.startsWith("convert:")) btn.style.color = "var(--vw-cyan)";
      if (item.fmt.indexOf(":selected") !== -1 || item.fmt.indexOf(":page") !== -1) btn.style.color = "var(--vw-accent)";
      btn.addEventListener("mouseenter", function() { btn.style.background = "var(--vw-row-hover)"; });
      btn.addEventListener("mouseleave", function() { btn.style.background = ""; });
      btn.addEventListener("click", function() {
        if (item.fmt.startsWith("convert:")) {
          var target = item.fmt.split(":")[1];
          var converted = convertFormat(f, target);
          if (converted) {
            var ext = target === "fasta-rc" ? ".rc.fa" : target === "fasta" ? ".fa" : target === "gff" ? ".gff3" : target === "newick" ? ".nwk" : "." + target;
            var blob = new Blob([converted], { type: "text/plain" });
            var url = URL.createObjectURL(blob);
            var a = document.createElement("a");
            a.href = url;
            a.download = f.name.replace(/\.[^.]+$/, "") + ext;
            a.click();
            URL.revokeObjectURL(url);
          }
        } else {
          exportData(item.fmt);
        }
        menu.remove();
      });
      menu.appendChild(btn);
    });

    var rect = e.target.closest("button").getBoundingClientRect();
    document.body.appendChild(menu);
    placePopup(menu, rect);

    function closeMenu(ev) {
      if (!menu.contains(ev.target) && ev.target !== e.target) {
        menu.remove();
        document.removeEventListener("mousedown", closeMenu);
      }
    }
    setTimeout(function() { document.addEventListener("mousedown", closeMenu); }, 0);
  });

  // Open in BioBrowser — pass file text via sessionStorage
  browserBtn.addEventListener("click", function() {
    var f = files[activeTab];
    if (!f || !BROWSER_FORMATS[f.parsed.format]) return;
    if (!f.text) {
      tellUser("Drop the file in BioBrowser", "This file (" + formatBytes(f.size) + ") is too large to pass along. BioBrowser opens in a new tab: drop the file there.");
      window.open("browser.html", "_blank", "noopener");
      return;
    }
    try {
      // Store file data for BioBrowser to pick up
      tabStore.set("biobrowser_file", JSON.stringify({
        name: f.name,
        text: f.text,
        format: f.parsed.format
      }));
      window.open("browser.html", "_blank", "noopener");
    } catch (e) {
      // sessionStorage may fail for very large files (>5MB quota)
      if (e.name === "QuotaExceededError") {
        // Fallback: open browser and let user re-drop
        tellUser("Drop the file in BioBrowser", "This file (" + formatBytes(f.size) + ") is too large to pass along. BioBrowser opens in a new tab: drop the file there.");
        window.open("browser.html", "_blank", "noopener");
      }
    }
  });

  // Register service worker
  // Web only: the extension's pages have no worker to register.
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    // One worker for the whole app (sw.js beside this page).
    var swTest = /[?&]offline-test(?:&|$)/.test(location.search) ? "?offline-test" : "";
    navigator.serviceWorker.register("sw.js" + swTest).catch(function() {});
    navigator.serviceWorker.ready.then(function(registration) {
      // Keep the interpreter for offline use: this page loads it only when asked.
      if (registration.active) registration.active.postMessage({ type: "cache-tools" });
    }).catch(function() {});
  }

  // Handle files opened via PWA file_handlers
  if ("launchQueue" in window) {
    window.launchQueue.setConsumer(function(params) {
      // All at once, as a drop does: a BAM opened with its .bai is then
      // paired, and a .gz goes through the same streaming path
      if (!params.files || !params.files.length) return;
      params.files.forEach(function(handle) { diskHandles.note(handle.name, handle); });
      Promise.all(params.files.map(function(handle) { return handle.getFile(); })).then(function(list) {
        loadFiles(list);
      });
    });
  }

  // ── URL parameter loading ──────────────────────────────────────
  // Support ?url=https://... to load files from public URLs
  // Also handles web+bioview: protocol (Feature 3)
  (function() {
    var params = new URLSearchParams(window.location.search);

    function loadFromAddress(address) {
      var link = core.checkLink(address, location.protocol === "https:");
      if (link.problem) { showFileError(address.slice(0, 80), "This link cannot be loaded", link.problem); return; }
      footerRows.textContent = "Loading " + link.name + "...";
      dropZone.querySelector(".vw-drop-title").textContent = "Loading remote file...";
      dropZone.querySelector(".vw-drop-sub").textContent = link.url;
      loadRemoteFile(link.url, link.name, function(text) { addFile(link.name, text.length, text, false); });
    }

    // web+bioview: protocol handler — arrives as ?bioview=<encoded-url>
    var bioview = params.get("bioview");
    if (bioview) {
      // Strip protocol prefix if present
      var fileUrl = bioview.replace(/^web\+bioview:/, "");
      if (/^https?:\/\//i.test(fileUrl)) { loadFromAddress(fileUrl); return; }
    }

    // Share link decoder: ?data=<base64>&name=<filename>
    var shareData = params.get("data");
    if (shareData) {
      try {
        var raw = decodeURIComponent(shareData);
        var decoded;
        if (raw.indexOf("2b:") === 0) {
          decoded = decompressDNA2bit(raw.substring(3));
        } else {
          decoded = decodeURIComponent(escape(atob(raw)));
        }
        var shareName = params.get("name") || "shared-file.txt";
        addFile(shareName, decoded.length, decoded, false);
      } catch (e) {
        console.warn("Failed to decode shared link:", e);
      }
      return;
    }

    // BioGist opens the web viewer with the link after the # (#url=...),
    // which the browser keeps to itself instead of sending it to the server.
    var hashUrl = new URLSearchParams(window.location.hash.slice(1)).get("url");
    if (hashUrl && !/^https?:\/\//i.test(hashUrl)) hashUrl = null;
    var url = params.get("url") || hashUrl;
    if (url) loadFromAddress(url);
  })();

  // BioGist hands files over by sending their URL to the BioPeek extension
  // (see the BioGist hand-off in background.js), not by posting file content
  // to this page. The only file taken from a message is one from BioLang
  // Studio, in the web app alone: receive-file.js, which the extensions do
  // not have, checks that it comes from the window that opened this page and
  // from Studio's own address. From there it is a dropped file like any other.
  if (window.BioPeekReceive) {
    window.BioPeekReceive.listen(window, function(file) {
      return new Promise(function(resolve, reject) {
        if (/\.bai$/i.test(file.name)) throw new Error("This is a BAM file's index. Send the BAM file itself.");
        function broke() { settled("BioPeek could not read this file."); hideLoadingOverlay(); }
        window.addEventListener("error", broke);
        onSettled = function(problem) {
          window.removeEventListener("error", broke);
          if (problem === null) resolve(); else reject(new Error(problem));
        };
        loadFiles([file]);
      });
    }, function(result, why) {
      if (result === "missing") showToast("No file came with this page. Open one here instead.");
      else if (result === "refused") showFileError("File from BioLang Studio", "The file was not opened", why);
    });
  }

  // ── Recent Files (Feature 4) ─────────────────────────────────
  function formatTimeAgo(ts) {
    var diff = Date.now() - ts;
    var mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + "m ago";
    var hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    var days = Math.floor(hrs / 24);
    if (days < 30) return days + "d ago";
    return new Date(ts).toLocaleDateString();
  }

  function renderRecentFiles() {
    var panel = document.getElementById("vw-recent-panel");
    var list = document.getElementById("vw-recent-list");
    if (!panel || !list) return;

    HistoryDB.getAll().then(function(all) {
      // Earlier versions kept an entry for every time a file was opened
      var entries = [];
      all.forEach(function(entry) {
        if (entries.some(function(kept) { return core.sameRecent(kept, entry); })) HistoryDB.remove(entry.id).catch(function() {});
        else entries.push(entry);
      });
      if (entries.length === 0) {
        panel.style.display = "none";
        return;
      }
      list.innerHTML = "";
      entries.forEach(function(entry) {
        var item = document.createElement("div");
        item.className = "vw-recent-item";

        var badge = '<span class="vw-recent-badge">' + escapeHtml(entry.format) + '</span>';
        var big = entry.size > HistoryDB.SESSION_LIMIT, why = big ? "Over 5 MB, so not kept in this browser" : "Not kept in this browser";
        var cached = entry.content ? '<span class="vw-recent-cached" title="Kept in this browser: opens at once"></span>'
          : '<span class="vw-recent-large" title="' + why + (entry.handle ? ": it opens from disk again, once you allow it" : ": you choose the file again") + '">'
            + (big ? "Large" : "Not kept") + (entry.handle ? ", from disk" : ", choose again") + '</span>';
        var name = '<span class="vw-recent-name">' + escapeHtml(entry.name) + '</span>';
        var meta = '<span class="vw-recent-meta">' + formatBytes(entry.size) + ' · ' + (entry.rowCount || 0) + ' rows · ' + formatTimeAgo(entry.date) + '</span>';
        var removeBtn = '<button class="vw-recent-remove" title="Remove from history">&times;</button>';

        item.innerHTML = badge + cached + name + meta + removeBtn;

        // Click to restore
        item.addEventListener("click", function(e) {
          if (e.target.classList.contains("vw-recent-remove")) return;
          if (entry.content) addFile(entry.name, entry.size, entry.content, false);
          else openLargeAgain(entry);
        });

        // Remove button
        item.querySelector(".vw-recent-remove").addEventListener("click", function(e) {
          e.stopPropagation();
          HistoryDB.remove(entry.id).then(function() {
            item.remove();
            // Hide panel if empty
            if (!list.querySelector(".vw-recent-item")) panel.style.display = "none";
          });
        });

        list.appendChild(item);
      });
      panel.style.display = "";
    }).catch(function() {
      panel.style.display = "none";
    });
  }

  // A recent file from disk, with the files it opens with (a BAM's index; a
  // CRAM's .crai and reference)
  function reopenFiles(entry) {
    return diskHandles.reopen(entry.handle).then(function(file) {
      diskHandles.note(file.name, entry.handle);
      var more = entry.companionHandles && entry.companionHandles.length ? entry.companionHandles : entry.indexHandle ? [entry.indexHandle] : [];
      return Promise.all(more.map(function(h) {
        return diskHandles.reopen(h).then(function(c) { diskHandles.note(c.name, h); return c; }, function() { return null; });
      })).then(function(cs) { return [file].concat(cs.filter(Boolean)); });
    });
  }

  // The name of a recent file as it is on disk, for "choose it again"
  function diskNameOf(entry) { return entry && entry.diskName || entry && entry.name; }

  // A recent file that was not kept: from disk when BioPeek knows where it is
  // and may read it, otherwise the person chooses it again. The picker opens
  // from the click itself, as browsers want.
  function openLargeAgain(entry) {
    var choose = function(why) {
      showToast(why + " Choose " + diskNameOf(entry) + " again to open it.");
      document.getElementById("vw-file-input").click();
    };
    if (!entry.handle) {
      choose(entry.size > HistoryDB.SESSION_LIMIT ? entry.name + " (" + formatBytes(entry.size) + ") is over the 5 MB BioPeek keeps in this browser." : entry.name + " is not kept in this browser.");
      return;
    }
    reopenFiles(entry).then(function(list) { loadFiles(list); }, function(err) {
      if (err && err.message === "denied") showToast("BioPeek was not allowed to read " + diskNameOf(entry) + ". Choose it again, or allow reading it when asked.");
      else choose(diskNameOf(entry) + " is not where it was: it may have been moved, renamed or deleted.");
    });
  }

  // Clear history button
  var clearHistBtn = document.getElementById("vw-clear-history");
  if (clearHistBtn) {
    clearHistBtn.addEventListener("click", function() {
      HistoryDB.clearAll().then(function() {
        var panel = document.getElementById("vw-recent-panel");
        if (panel) panel.style.display = "none";
        store.remove("vw-last-session");
      });
    });
  }

  // ── Session Restore (Feature 5) ──────────────────────────────
  function checkSessionRestore() {
    var last = null;
    try { last = JSON.parse(store.get("vw-session") || "null"); } catch (e) { last = null; }
    if (last && last.tabs && last.tabs.length > 1 && files.length === 0) {
      showNotice({
        id: "vw-restore-notice",
        text: "Open your last session again? " + last.tabs.length + " files: " + last.tabs.map(function(t) { return t.name; }).slice(0, 4).join(", ") + (last.tabs.length > 4 ? ", \u2026" : "") + ", each as you left it",
        actions: [{ label: "Restore", primary: true, run: function() { openSession(last); } }],
        onClose: function() { store.remove("vw-session"); }
      });
      return;
    }
    var lastId = store.get("vw-last-session");
    if (!lastId) return;
    // Don't show restore if files are already open (e.g. from URL or launchQueue)
    if (files.length > 0) return;

    HistoryDB.getById(lastId).then(function(entry) {
      if (!entry) return;
      var forget = function() { store.remove("vw-last-session"); };
      if (entry.content) {
        showNotice({
          id: "vw-restore-notice",
          text: "Open your last file again? " + entry.name + " (" + formatBytes(entry.size) + ")",
          actions: [{ label: "Restore", primary: true, run: function() { addFile(entry.name, entry.size, entry.content, false); } }],
          onClose: forget
        });
      } else if (entry.handle) {
        showNotice({
          id: "vw-restore-notice",
          text: "Open your last file again? " + entry.name + " (" + formatBytes(entry.size) + ") opens from disk.",
          actions: [{ label: "Open", primary: true, run: function() { openLargeAgain(entry); } }],
          onClose: forget
        });
      } else {
        showNotice({
          id: "vw-restore-notice",
          text: "Open " + entry.name + " (" + formatBytes(entry.size) + ") again? It is not kept in this browser, so choose " + diskNameOf(entry) + ".",
          actions: [{ label: "Choose file", primary: true, run: function() { document.getElementById("vw-file-input").click(); } }],
          onClose: forget
        });
      }
    }).catch(function() {});
  }

  // ── Feature 1: Dark/Light Theme Toggle (enhanced) ─────────────
  // Already handled by vw-theme-toggle button above.
  // Restore theme from localStorage on init
  (function() {
    // "theme" first: the biolang.dev header and theme-init.js use it.
    var storedTheme = store.get("theme") || store.get("vw-theme");
    if (storedTheme === "light") {
      document.documentElement.classList.remove("dark");
    } else if (storedTheme === "dark") {
      document.documentElement.classList.add("dark");
    }
  })();

  // ── Feature 9: Saved Views/Presets ──────────────────────────────
  function saveCurrentView(name) {
    var shown = files[activeTab] || {};
    var view = {
      colOrder: shown.colOrder || null, colWidths: shown.colWidths || {},
      sortCol: sortCol, sortAsc: sortAsc, sortCols: sortCols.slice(),
      pinnedCols: Array.from(pinnedCols),
      groupByCol: groupByCol,
      pageSize: pageSize,
      colFilters: Object.keys(colFilters).reduce(function(acc, k) { acc[k] = Array.from(colFilters[k]); return acc; }, {}),
      hiddenCols: hiddenCols[activeTab] ? Array.from(hiddenCols[activeTab]) : [],
      highlightRule: highlightRule ? JSON.parse(JSON.stringify(highlightRule)) : null
    };
    savedViews[name] = view;
    store.set("vw-saved-views", JSON.stringify(savedViews));
  }

  function restoreView(name) {
    var view = savedViews[name];
    if (!view) return;
    pushUndo();
    sortCol = view.sortCol !== undefined ? view.sortCol : -1;
    sortAsc = view.sortAsc !== undefined ? view.sortAsc : true;
    sortCols = view.sortCols || [];
    pinnedCols = new Set(view.pinnedCols || []);
    groupByCol = view.groupByCol !== undefined ? view.groupByCol : -1;
    if (view.pageSize) pageSize = view.pageSize;
    colFilters = {};
    if (view.colFilters) Object.keys(view.colFilters).forEach(function(k) { colFilters[k] = new Set(view.colFilters[k]); });
    hiddenCols[activeTab] = new Set(view.hiddenCols || []);
    if (files[activeTab]) {
      files[activeTab].colOrder = view.colOrder ? view.colOrder.slice() : null;
      files[activeTab].colWidths = Object.assign({}, view.colWidths);
    }
    highlightRule = view.highlightRule || null;
    renderView();
  }

  function deleteSavedView(name) {
    delete savedViews[name];
    store.set("vw-saved-views", JSON.stringify(savedViews));
  }

  function showViewsDropdown(anchorEl) {
    var existing = document.getElementById("vw-views-menu");
    if (existing) { existing.remove(); return; }

    var menu = document.createElement("div");
    menu.id = "vw-views-menu";
    menu.style.cssText = "position:fixed;z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:8px;padding:6px;box-shadow:0 8px 24px rgba(0,0,0,0.4);font-family:var(--vw-sans);font-size:12px;min-width:180px;";

    // Save current
    var saveItem = document.createElement("div");
    saveItem.className = "vw-ctx-item";
    saveItem.textContent = "+ Save current view";
    saveItem.style.color = "var(--vw-accent)";
    saveItem.addEventListener("click", function() {
      menu.remove();
      askUser({ title: "Save this view", label: "Name", placeholder: "e.g. high-quality reads", hint: "Keeps the filters, sort and columns shown, to come back to later.", ok: "Save" }, function(name) {
        saveCurrentView(name);
        showToast("View saved: " + name);
      });
    });
    menu.appendChild(saveItem);

    // List saved views
    var names = Object.keys(savedViews);
    if (names.length > 0) {
      var sep = document.createElement("div");
      sep.style.cssText = "height:1px;background:var(--vw-border);margin:4px 0;";
      menu.appendChild(sep);
    }
    names.forEach(function(name) {
      var row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;gap:4px;padding:4px 8px;border-radius:4px;cursor:pointer;";
      row.addEventListener("mouseenter", function() { row.style.background = "var(--vw-row-hover)"; });
      row.addEventListener("mouseleave", function() { row.style.background = ""; });
      var label = document.createElement("span");
      label.style.cssText = "flex:1;color:var(--vw-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      label.textContent = name;
      label.addEventListener("click", function() { restoreView(name); menu.remove(); });
      var delBtn = document.createElement("button");
      delBtn.textContent = "\u00d7";
      delBtn.style.cssText = "background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:14px;padding:0 2px;";
      delBtn.addEventListener("click", function(e) { e.stopPropagation(); deleteSavedView(name); row.remove(); });
      row.appendChild(label);
      row.appendChild(delBtn);
      menu.appendChild(row);
    });

    var rect = anchorEl.getBoundingClientRect();
    document.body.appendChild(menu);
    placePopup(menu, rect);
    setTimeout(function() {
      document.addEventListener("mousedown", function handler(ev) {
        if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener("mousedown", handler); }
      });
    }, 0);
  }

  // ── Feature 10: Selection Stats Bar ─────────────────────────────
  function renderSelectionStatsBar(f) {
    var existing = document.getElementById("vw-sel-stats-bar");
    if (existing) existing.remove();
    if (!f || selectedRows.size === 0) return;

    // Find first numeric column
    var numCol = -1;
    for (var ci = 0; ci < f.parsed.colTypes.length; ci++) {
      if (f.parsed.colTypes[ci] === "num") { numCol = ci; break; }
    }
    if (numCol < 0) return;

    var count = 0, sum = 0, mn = Infinity, mx = -Infinity;
    selectedRows.forEach(function(idx) {
      var v = f.parsed.rows[idx] ? f.parsed.rows[idx][numCol] : NaN;
      if (typeof v === "number" && !isNaN(v)) { sum += v; count++; if (v < mn) mn = v; if (v > mx) mx = v; }
    });
    if (count === 0) return;
    var mean = sum / count;

    var bar = document.createElement("div");
    bar.id = "vw-sel-stats-bar";
    bar.style.cssText = "display:flex;align-items:center;gap:16px;padding:6px 12px;background:var(--vw-tab-bg);border-top:1px solid var(--vw-border);font-family:var(--vw-mono);font-size:12px;color:var(--vw-text-dim);flex-shrink:0;";
    var fmt = function(n) { return n.toLocaleString(undefined, {maximumFractionDigits: 2}); };
    bar.innerHTML =
      '<span style="color:var(--vw-accent);font-weight:600">' + escapeHtml(f.parsed.columns[numCol]) + '</span>' +
      '<span>Count: <b style="color:var(--vw-text)">' + count + '</b></span>' +
      '<span>Sum: <b style="color:var(--vw-cyan)">' + fmt(sum) + '</b></span>' +
      '<span>Mean: <b style="color:var(--vw-text)">' + fmt(mean) + '</b></span>' +
      '<span>Min: <b style="color:var(--vw-text)">' + fmt(mn) + '</b></span>' +
      '<span>Max: <b style="color:var(--vw-text)">' + fmt(mx) + '</b></span>';

    // Insert before footer
    var footer = document.querySelector(".vw-footer");
    if (footer) footer.parentNode.insertBefore(bar, footer);
  }

  // Hook selection stats into selection changes
  var origUpdateSelectionSummary = updateSelectionSummary;
  updateSelectionSummary = function(f) {
    origUpdateSelectionSummary(f);
    renderSelectionStatsBar(f);
  };

  // What a column means: the format's definition, or the file's own (a
  // VCF's ##INFO, ##FILTER and ##FORMAT lines, a GFF's sequence regions)
  function headerDefs(f, kind) {
    f._headerDefs = f._headerDefs || {};
    if (f._headerDefs[kind]) return f._headerDefs[kind];
    var tag = "##" + kind + "=<", defs = {};
    String(f.text || f.rawPreview || "").slice(0, 2000000).split("\n").forEach(function(line) {
      if (line.substring(0, tag.length) !== tag) return;
      var re = /([A-Za-z_]+)=("((?:[^"\\]|\\.)*)"|[^,>]*)/g, x, d = {};
      while ((x = re.exec(line.slice(tag.length)))) d[x[1]] = x[3] !== undefined ? x[3].replace(/\\(.)/g, "$1") : x[2];
      if (d.ID) defs[d.ID] = d;
    });
    return (f._headerDefs[kind] = defs);
  }
  function columnMeaning(f, col) {
    f._meanings = f._meanings || {};
    if (Object.prototype.hasOwnProperty.call(f._meanings, col)) return f._meanings[col];
    var cols = f.parsed.columns, text = Metrics && Metrics.aboutColumn ? Metrics.aboutColumn(cols, col) : null;
    var list = function(defs, most) {
      var ids = Object.keys(defs);
      return ids.slice(0, most).map(function(id) { return id + ": " + (defs[id].Description || ""); }).join("\n") + (ids.length > most ? "\n\u2026 and " + (ids.length - most) + " more" : "");
    };
    if (f.parsed.format === "vcf") {
      var m = /^INFO_(.+)$/.exec(col), info = m ? vcfInfoOf(f)[m[1]] : null;
      if (info) text = m[1] + ": " + (info.description || "(no description)") + " (Number " + (info.number || "?") + ", " + (info.type || "?") + "; the file's ##INFO line)";
      if (col === "FILTER" && Object.keys(headerDefs(f, "FILTER")).length) text += "\n\nThis file's filters:\n" + list(headerDefs(f, "FILTER"), 10);
      if (col === "FORMAT" && Object.keys(headerDefs(f, "FORMAT")).length) text += "\n\nThis file's keys:\n" + list(headerDefs(f, "FORMAT"), 10);
      if (col === "INFO" && Object.keys(vcfInfoOf(f)).length) text += "\n\nThe file defines " + Object.keys(vcfInfoOf(f)).length + " INFO keys; Display, then Expand INFO, gives each its column.";
    }
    if (col === "seqid" && text) {
      var src = String(f.text || f.rawPreview || "").slice(0, 200000), regions = src.match(/^##sequence-region[ \t]+\S+[ \t]+\d+[ \t]+\d+/gm) || [], build = /^#!genome-build[ \t]+(.+)$/m.exec(src);
      if (build) text += "\n\nGenome build (the file's #!genome-build): " + build[1].trim();
      if (regions.length) text += "\n\nSequence regions the file declares: " + regions.slice(0, 6).map(function(r) { var p = r.split(/[ \t]+/); return p[1] + " " + Number(p[2]).toLocaleString() + "\u2013" + Number(p[3]).toLocaleString(); }).join("; ") + (regions.length > 6 ? "; \u2026 " + (regions.length - 6) + " more" : "");
    }
    return (f._meanings[col] = text || null);
  }

  // ── Feature 11: VCF INFO Field Parser ──────────────────────────
  // The header's INFO definitions: from the parse, or read again from the
  // start of the text for files read another way (streamed, paged)
  function vcfInfoOf(f) {
    if (f.parsed.vcfInfo) return f.parsed.vcfInfo;
    var lines = String(f.text || f.rawPreview || "").slice(0, 2000000).split("\n").filter(function(l) { return l.substring(0, 7) === "##INFO="; });
    return (f.parsed.vcfInfo = core.vcfInfoDefs(lines));
  }

  // INFO's keys as columns, typed as the header declares them (a value
  // that is not a number, such as . or a list for each allele, stays as
  // written). VEP's CSQ and SnpEff's ANN become the most severe
  // annotation's gene, consequence, impact and HGVS; their raw text stays
  // in INFO.
  function expandVcfInfo(f) {
    if (f.parsed.format !== "vcf") return;
    var infoIdx = f.parsed.columns.indexOf("INFO");
    if (infoIdx < 0) { showToast("No INFO column found"); return; }
    if (f.parsed._infoExpanded) { showToast("INFO is already in columns"); return; }
    var defs = vcfInfoOf(f), formats = core.vcfAnnotationFormat(defs);
    var annotated = {};
    formats.forEach(function(fm) { annotated[fm.id] = fm; });

    var keys = {}, n = f.parsed.rows.length;
    for (var i = 0; i < n; i++) {
      var pairs = parseInfoField(f.parsed.rows[i][infoIdx]);
      for (var j = 0; j < pairs.length; j++) if (!annotated[pairs[j].key]) keys[pairs[j].key] = 1;
    }
    var keyList = Object.keys(keys);
    if (!keyList.length && !formats.length) { showToast("No INFO fields found"); return; }

    pushUndo();
    var single = function(v) { return v !== "" && v !== "." && String(Number(v)) === String(v).trim() ? Number(v) : v; };
    var types = keyList.map(function(key) {
      var d = defs[key];
      if (d) return d.number === "1" && (d.type === "Integer" || d.type === "Float") ? "num" : "str";
      for (var ri = 0; ri < Math.min(n, 200); ri++) {
        var v = core.infoValue(f.parsed.rows[ri][infoIdx], key);
        if (typeof v === "string" && v !== "." && typeof single(v) !== "number") return "str";
      }
      return "num";
    });
    var annCols = ["Gene", "Consequence", "Impact", "HGVS.c", "HGVS.p", "Annotations"];
    keyList.forEach(function(key, k) { f.parsed.columns.push("INFO_" + key); f.parsed.colTypes.push(types[k]); });
    formats.forEach(function(fm) {
      annCols.forEach(function(c) {
        f.parsed.columns.push(formats.length > 1 ? fm.id + " " + c : c);
        f.parsed.colTypes.push(c === "Annotations" ? "num" : "str");
      });
    });

    for (var ri = 0; ri < n; ri++) {
      var row = f.parsed.rows[ri], info = row[infoIdx], map = {};
      parseInfoField(info).forEach(function(p) { map[p.key] = p.value; });
      keyList.forEach(function(key, k) {
        var val = map[key];
        if (val === undefined) row.push("");
        else if (val === "true" && defs[key] && defs[key].type === "Flag") row.push("yes");
        else row.push(types[k] === "num" ? single(val) : val);
      });
      formats.forEach(function(fm) {
        var a = core.vcfWorstAnnotation(map[fm.id], fm);
        if (!a) { annCols.forEach(function(c) { row.push(c === "Annotations" ? 0 : ""); }); return; }
        row.push(a.gene, a.consequence, a.impact, a.hgvsc, a.hgvsp, a.count);
      });
    }
    f.parsed._infoExpanded = true;

    f.parsed._colHints = null;
    f.parsed._summaryCache = null;
    f.parsed._anomalyCache = null;
    _cachedFile = null;
    _filterCache = null;
    showToast("Expanded " + keyList.length + " INFO fields" + (formats.length ? " and the " + formats.map(function(fm) { return fm.id; }).join(" and ") + " annotations" : ""));
    renderView();
  }

  // ── VCF quick filters ──────────────────────────────────────────
  // Chips above a VCF's table: PASS, QUAL 30 or more, SNPs, indels, high
  // impact (with VEP or SnpEff annotations), pathogenic (with ClinVar's
  // CLNSIG), and a sample's genotype. Each one narrows the rows; together
  // they all apply.
  function vcfQuickBar(f) {
    var bar = document.createElement("div"), quick = f.quick || [];
    bar.className = "vw-quick-bar";
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Quick filters");
    var defs = vcfInfoOf(f), hasAnn = core.vcfAnnotationFormat(defs).length > 0;
    var some = function(test) { for (var i = 0; i < Math.min(f.parsed.rows.length, 5000); i++) if (test(f.parsed.rows[i])) return true; return false; };
    var hasClin = !!defs.CLNSIG || some(function(r) { return /(^|;)CLNSIG=/.test(String(r[7])); });
    var chips = [["pass", "PASS"], ["qual30", "QUAL \u2265 30"], ["snp", "SNPs"], ["indel", "Indels"]];
    if (hasAnn) chips.push(["high", "High impact"]);
    if (hasClin) chips.push(["pathogenic", "Pathogenic"]);
    var set = function(next) { f.quick = next; _filterCache = null; currentPage = 0; renderView(); updateFooter(f); };
    chips.forEach(function(c) {
      var on = quick.some(function(q) { return q.id === c[0]; });
      var b = document.createElement("button");
      b.type = "button";
      b.className = "vw-chip";
      b.textContent = c[1];
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.addEventListener("click", function() {
        set(on ? quick.filter(function(q) { return q.id !== c[0]; }) : quick.concat([{ id: c[0] }]));
      });
      bar.appendChild(b);
    });
    var samples = f.parsed.vcfSamples || [];
    if (samples.length) {
      var gt = quick.filter(function(q) { return q.id === "gt"; })[0];
      var who = document.createElement("select"), what = document.createElement("select");
      who.setAttribute("aria-label", "Sample");
      what.setAttribute("aria-label", "Genotype");
      [["", "Any sample"]].concat(samples.slice(0, 5000).map(function(s, i) { return [String(9 + i), s]; })).forEach(function(o) {
        var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; who.appendChild(op);
      });
      [["het", "het"], ["hom-alt", "hom-alt"], ["hom-ref", "hom-ref"]].forEach(function(o) {
        var op = document.createElement("option"); op.value = o[0]; op.textContent = o[1]; what.appendChild(op);
      });
      if (gt) { who.value = String(gt.col); what.value = gt.want; }
      var pick = function() {
        var rest = quick.filter(function(q) { return q.id !== "gt"; });
        set(who.value ? rest.concat([{ id: "gt", col: Number(who.value), want: what.value }]) : rest);
      };
      who.addEventListener("change", pick);
      what.addEventListener("change", pick);
      var label = document.createElement("span");
      label.textContent = "Genotype";
      bar.appendChild(label);
      bar.appendChild(who);
      bar.appendChild(what);
    }
    if (quick.length) {
      var clear = document.createElement("button");
      clear.type = "button";
      clear.className = "vw-chip vw-chip-clear";
      clear.textContent = "Clear";
      clear.addEventListener("click", function() { set([]); });
      bar.appendChild(clear);
    }
    return bar;
  }

  // ── Feature 13: GC% Auto-Offer ─────────────────────────────────
  function showGcOffer(f) {
    if (f.parsed.format !== "fasta" && f.parsed.format !== "fastq") return;
    // Don't offer GC% for protein sequences
    if (f.parsed.seqType === "protein") return;
    // Check if GC% column already exists (parser adds "gc_pct", computed adds "GC%")
    if (f.parsed.columns.indexOf("GC%") >= 0 || f.parsed.columns.indexOf("gc_pct") >= 0) return;

    // one offer at a time: the file opened last
    var old = document.getElementById("vw-gc-offer");
    if (old) old.remove();
    var bar = document.createElement("div");
    bar.id = "vw-gc-offer";
    bar.style.cssText = "display:flex;align-items:center;gap:12px;padding:8px 16px;background:linear-gradient(90deg,rgba(52,211,153,0.1),rgba(34,211,238,0.08));border-bottom:1px solid rgba(52,211,153,0.25);font-family:var(--vw-sans);font-size:13px;color:var(--vw-green);flex-shrink:0;";
    bar.innerHTML = '<span>Add GC% column?</span>';
    var yesBtn = document.createElement("button");
    yesBtn.textContent = "Yes";
    yesBtn.style.cssText = "background:var(--vw-green);color:var(--vw-bg);border:none;border-radius:6px;padding:4px 14px;cursor:pointer;font-size:12px;font-weight:600;";
    yesBtn.addEventListener("click", function() {
      var seqCol = f.parsed.colTypes.indexOf("seq");
      if (seqCol >= 0) { pushUndo(); addComputedColumn(f, "gc", seqCol); }
      bar.remove();
    });
    var noBtn = document.createElement("button");
    noBtn.textContent = "No";
    noBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:6px;padding:4px 14px;cursor:pointer;font-size:12px;color:var(--vw-text-dim);";
    noBtn.addEventListener("click", function() { bar.remove(); });
    bar.appendChild(yesBtn);
    bar.appendChild(noBtn);

    // Insert after toolbar
    var toolbar = document.getElementById("vw-toolbar");
    if (toolbar && toolbar.nextSibling) toolbar.parentNode.insertBefore(bar, toolbar.nextSibling);
    else if (toolbar) toolbar.parentNode.appendChild(bar);
  }

  // ── Feature 14: Genomic Coordinate Jump ──────────────────────────
  // The sequence names a table's rows are on, in order of appearance.
  function sequenceNames(f) {
    if (f.parsed._seqNames && f.parsed._seqNamesFor === f.parsed.rows.length) return f.parsed._seqNames;
    var col = f.parsed.format === "sam" ? 2 : 0, seen = new Set();
    f.parsed.rows.forEach(function(r) { if (r[col] && r[col] !== "*") seen.add(String(r[col])); });
    f.parsed._seqNamesFor = f.parsed.rows.length;
    return (f.parsed._seqNames = Array.from(seen));
  }

  function setupCoordJump() {
    var existing = document.getElementById("vw-coord-input");
    if (existing) existing.remove();
    var f = files[activeTab];
    if (!f) return;
    var coordFormats = { vcf: 1, bed: 1, gff: 1, sam: 1 };
    if (!coordFormats[f.parsed.format]) return;

    var input = document.createElement("input");
    input.id = "vw-coord-input";
    input.type = "text";
    input.placeholder = "chr1:12345 or chr1:1k-5k";
    input.title = "Jump to coordinate (chr1:12345) or filter range (chr1:1000-5000). Empty it and press Enter to see every row";
    input.setAttribute("aria-label", "Go to a place or region");
    var shownRegion = f.bam && f.bam.region ? f.bam.region.label : f.tabix && f.tabix.region ? f.tabix.region.label : f.bbi && f.bbi.region ? f.bbi.region.label : activeRegionFilter() ? regionFilter.text : "";
    input.value = shownRegion;
    input.style.cssText = "font-family:var(--vw-mono);font-size:12px;padding:3px 8px;border-radius:5px;border:1px solid var(--vw-border);background:var(--vw-tab-bg);color:var(--vw-text);outline:none;width:170px;";
    input.addEventListener("keydown", function(e) {
      if (e.key === "Enter") {
        var val = input.value.trim();
        if (!val) { // cleared: every row again
          if (f.bam && f.bam.region) backToBamStart(f);
          else if (f.tabix && f.tabix.region) backToTabixStart(f);
          else if (f.bbi && f.bbi.region) backToBbiStart(f);
          else if (activeRegionFilter()) { delete colFilters[regionFilter.col]; regionFilter = null; currentPage = 0; renderView(); }
          return;
        }
        var names = f.bam ? f.bam.head.refs.map(function(r) { return r.name; }) : f.tabix ? f.tabix.index.names : f.bbi ? f.bbi.reader.chroms.map(function(c) { return c.name; }) : sequenceNames(f);
        var place = core.parseRegion(val, names);
        if (!place) { showToast("Use chr1:12345 or chr1:1000-5000"); return; }
        if (names.length && names.indexOf(place.name) === -1) { showToast("This file has no sequence named " + place.name); return; }
        // A BAM with its index: read that part of the file
        if (f.bam && f.bam.index) { showBamRegion(f, place); return; }
        // A CRAM with its .crai: the same, through BioLang. Without one,
        // only the reads loaded are searched, and the page says so
        if (f.shared && f.shared.label === "CRAM") {
          if (f.shared.crai) { showCramRegion(f, val.replace(/,/g, "")); return; }
          if (f.truncated) showToast("Only the reads loaded were searched: " + f.name + " was opened without its .crai index. Open it together with " + f.name + ".crai to read any region.");
        }
        // A bgzipped file with its tabix or CSI index: the same
        if (f.tabix) { showTabixRegion(f, place); return; }
        // A bigWig or bigBed: its own index
        if (f.bbi) { showBbiRegion(f, place); return; }
        var posMatch = place.start !== null && place.end === null;
        // Find chrom and position columns
        var chromCol = -1, posCol = -1;
        f.parsed.columns.forEach(function(c, i) {
          if (/^(chrom|#chrom|chr|seqid|rname)/i.test(c)) chromCol = i;
          if (/^(pos|start|chromstart)/i.test(c)) posCol = i;
        });
        if (chromCol < 0 || posCol < 0) { showToast("No chrom/pos columns found"); return; }

        if (posMatch) {
          // Single-position jump: scroll to first row at or after this position
          var jumpChrom = place.name, jumpPos = place.start;
          var rows = f.parsed.rows;
          var bestIdx = -1, bestDist = Infinity;
          for (var ri = 0; ri < rows.length; ri++) {
            if (String(rows[ri][chromCol]).toLowerCase() === jumpChrom.toLowerCase()) {
              var rp = parseInt(rows[ri][posCol]);
              if (!isNaN(rp) && rp >= jumpPos && (rp - jumpPos) < bestDist) {
                bestDist = rp - jumpPos;
                bestIdx = ri;
                if (bestDist === 0) break;
              }
            }
          }
          if (bestIdx < 0) { showToast("No rows found at " + jumpChrom + ":" + jumpPos); return; }
          // Clear any active filters and jump to the page
          colFilters = {};
          _filterCache = null;
          currentPage = Math.floor(bestIdx / pageSize);
          renderView();
          setTimeout(function() {
            var rowInPage = bestIdx % pageSize;
            var tbody = document.querySelector(".vw-table tbody");
            if (tbody) {
              var trs = tbody.querySelectorAll("tr:not(.vw-group-row)");
              if (trs[rowInPage]) {
                trs[rowInPage].classList.add("vw-row-flash");
                trs[rowInPage].scrollIntoView({ block: "center" });
              }
            }
          }, 50);
          showToast("Jumped to " + jumpChrom + ":" + rows[bestIdx][posCol]);
        } else {
          // Rows overlapping the region, or the whole sequence
          var chrom = place.name, startPos = place.start === null ? 1 : place.start, endPos = place.start === null ? Infinity : place.end;
          colFilters = {};
          colFilters[chromCol] = new Set([chrom]);
          regionFilter = { col: chromCol, name: chrom, start: startPos, end: endPos, text: val };
          currentPage = 0;
          _filterCache = null;
          renderView();
          var found = getFilteredRows(f).length;
          showToast(found.toLocaleString() + (found === 1 ? " row" : " rows") + " in " + val +
            (f.bam && f.truncated ? ". Only the loaded reads are searched; add the .bai index to search the file." : ""));
        }
      }
    });

    // Insert into toolbar
    var toolbar = document.getElementById("vw-toolbar");
    var sep = document.createElement("div");
    sep.className = "vw-toolbar-sep";
    sep.id = "vw-coord-sep";
    var searchEl = document.getElementById("vw-search");
    if (searchEl && searchEl.parentNode) {
      searchEl.parentNode.insertBefore(sep, searchEl.nextSibling);
      sep.parentNode.insertBefore(input, sep.nextSibling);
    }
  }

  // ── Feature 15: Enhanced Keyboard Shortcuts Help ────────────────
  // Already has showHelpOverlay — extend it with more shortcuts
  var origShowHelpOverlay = showHelpOverlay;
  showHelpOverlay = function() {
    if (document.querySelector(".vw-help-overlay")) { closeHelpOverlay(); return; }
    var backdrop = document.createElement("div");
    backdrop.className = "vw-help-backdrop";
    backdrop.addEventListener("click", closeHelpOverlay);
    document.body.appendChild(backdrop);

    var overlay = document.createElement("div");
    overlay.className = "vw-help-overlay";
    overlay.innerHTML =
      '<button class="vw-help-close">&times;</button>' +
      '<h3>Keyboard Shortcuts</h3>' +
      '<table>' +
      '<tr><td>?</td><td>Show/hide this help</td></tr>' +
      '<tr><td>j / &darr;</td><td>Next row</td></tr>' +
      '<tr><td>k / &uarr;</td><td>Previous row</td></tr>' +
      '<tr><td>h / &larr;</td><td>Previous column</td></tr>' +
      '<tr><td>l / &rarr;</td><td>Next column</td></tr>' +
      '<tr><td>g</td><td>Jump to first row</td></tr>' +
      '<tr><td>G</td><td>Jump to last row</td></tr>' +
      '<tr><td>Ctrl+G</td><td>Go to row number</td></tr>' +
      '<tr><td>Ctrl+T</td><td>Toggle transpose view</td></tr>' +
      '<tr><td>s</td><td>Show/hide the summary beside the table</td></tr>' +
      '<tr><td>Ctrl+Shift+F</td><td>Find column by name</td></tr>' +
      '<tr><td>Ctrl+K</td><td>Commands, and search</td></tr>' +
      '<tr><td>Ctrl+Shift+G</td><td>Jump to coordinate</td></tr>' +
      '<tr><td>Ctrl+E</td><td>Export menu</td></tr>' +
      '<tr><td>Ctrl+Z</td><td>Undo last action</td></tr>' +
      '<tr><td>Enter</td><td>Copy cell value / confirm</td></tr>' +
      '<tr><td>/</td><td>Focus search box</td></tr>' +
      '<tr><td>Esc</td><td>Close panel / overlay</td></tr>' +
      '<tr><td>1-7</td><td>Switch view (Table/Stats/Raw/BioLang/Tracks/3D/Scatter)</td></tr>' +
      '<tr><td>Space</td><td>Toggle row selection (with focus)</td></tr>' +
      '<tr><td>Tab</td><td>Next tab (in table navigation)</td></tr>' +
      '</table>' +
      '<h3 style="margin-top:14px">Mouse</h3>' +
      '<table>' +
      '<tr><td>Click header</td><td>Sort: asc &rarr; desc &rarr; default</td></tr>' +
      '<tr><td>Shift+Click hdr</td><td>Add secondary sort column</td></tr>' +
      '<tr><td>Right-click hdr</td><td>Column filter / pin / type</td></tr>' +
      '<tr><td>Right-click cell</td><td>Copy / BLAST / rev complement</td></tr>' +
      '<tr><td>Drag header</td><td>Reorder columns</td></tr>' +
      '<tr><td>Drag header edge</td><td>Resize column width</td></tr>' +
      '<tr><td>Ctrl+click row</td><td>Multi-select (stats in footer)</td></tr>' +
      '<tr><td>Double-click hdr</td><td>Column histogram sidebar</td></tr>' +
      '<tr><td>Double-click cell</td><td>Edit cell value in-place</td></tr>' +
      '</table>' +
      '<h3 style="margin-top:14px">Toolbar</h3>' +
      '<table>' +
      '<tr><td>&#9734; Bookmarks</td><td>Toggle bookmark column</td></tr>' +
      '<tr><td>&#128204; Pin Cols</td><td>Freeze first 2 columns</td></tr>' +
      '<tr><td>&#8597; Detail</td><td>Toggle row click detail panel</td></tr>' +
      '<tr><td>&#9788; Theme</td><td>Toggle light/dark mode</td></tr>' +
      '<tr><td>&#128194; Views</td><td>Save/restore view presets</td></tr>' +
      '</table>';
    document.body.appendChild(overlay);
    overlay.querySelector(".vw-help-close").addEventListener("click", closeHelpOverlay);
  };

  // ── Feature 17: Drag Column Header to Group ─────────────────────
  var groupDropZone = null;

  function showGroupDropZone() {
    if (groupDropZone) return;
    groupDropZone = document.createElement("div");
    groupDropZone.id = "vw-group-dropzone";
    groupDropZone.style.cssText = "display:flex;align-items:center;justify-content:center;gap:8px;padding:6px 12px;background:rgba(124,58,237,0.08);border:2px dashed var(--vw-accent);border-radius:6px;margin:0 12px;font-family:var(--vw-sans);font-size:12px;color:var(--vw-accent);min-height:28px;flex-shrink:0;";
    groupDropZone.textContent = "Drop column here to group by";
    groupDropZone.addEventListener("dragover", function(e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      groupDropZone.style.background = "rgba(124,58,237,0.15)";
    });
    groupDropZone.addEventListener("dragleave", function() {
      groupDropZone.style.background = "rgba(124,58,237,0.08)";
    });
    groupDropZone.addEventListener("drop", function(e) {
      e.preventDefault();
      var colIdx = parseInt(e.dataTransfer.getData("text/plain"));
      if (!isNaN(colIdx) && colIdx >= 0) {
        groupByCol = colIdx;
        currentPage = 0;
        renderView();
      }
      hideGroupDropZone();
    });
    var content = document.getElementById("vw-content");
    if (content) content.parentNode.insertBefore(groupDropZone, content);
  }

  function hideGroupDropZone() {
    if (groupDropZone) { groupDropZone.remove(); groupDropZone = null; }
  }

  // Listen for drag events on th to show/hide group drop zone
  document.addEventListener("dragstart", function(e) {
    var th = e.target.closest && e.target.closest(".vw-table th");
    if (th) showGroupDropZone();
  });
  document.addEventListener("dragend", function() {
    setTimeout(hideGroupDropZone, 100);
  });

  // ── Feature 18: Cell Editing ──────────────────────────────────
  document.addEventListener("dblclick", function(e) {
    if (diffMode) return; // a Diff cell is not a cell of the open file
    var td = e.target.closest && e.target.closest(".vw-table td");
    if (!td) return;
    var th = e.target.closest && e.target.closest(".vw-table th");
    if (th) return; // don't edit headers

    var f = files[activeTab];
    if (!f) return;

    var tr = td.closest("tr");
    if (!tr || tr.classList.contains("vw-summary-row") || tr.classList.contains("vw-group-row")) return;

    // Get row and col index
    var tbody = td.closest("tbody");
    if (!tbody) return;
    var trs = Array.prototype.slice.call(tbody.querySelectorAll("tr:not(.vw-group-row)"));
    var rowVisIdx = trs.indexOf(tr);
    if (rowVisIdx < 0) return;

    var colIdx = columnOf(td);
    if (colIdx < 0 || colIdx >= f.parsed.columns.length) return;

    // Get actual row index from filtered/sorted/paged rows
    var rows = core.sortView(describeView(f), getFilteredRows(f));
    var pageStart = currentPage * pageSize;
    var actualIdx = pageStart + rowVisIdx;
    if (actualIdx >= rows.length) return;
    var rowIdx = rows[actualIdx].idx;

    var oldValue = String(f.parsed.rows[rowIdx][colIdx] || "");
    var rect = td.getBoundingClientRect();

    var input = document.createElement("input");
    input.type = "text";
    input.value = oldValue;
    input.style.cssText = "position:fixed;z-index:400;left:" + rect.left + "px;top:" + rect.top + "px;width:" + Math.max(rect.width, 60) + "px;height:" + rect.height + "px;font-family:var(--vw-mono);font-size:12px;padding:2px 6px;border:2px solid var(--vw-accent);background:var(--vw-panel);color:var(--vw-text);outline:none;box-sizing:border-box;";
    document.body.appendChild(input);
    input.focus();
    input.select();

    function commitEdit() {
      var newValue = input.value;
      if (newValue !== oldValue) {
        var colType = f.parsed.colTypes[colIdx];
        if (colType === "num") {
          var num = parseFloat(newValue);
          f.parsed.rows[rowIdx][colIdx] = isNaN(num) ? newValue : num;
        } else {
          f.parsed.rows[rowIdx][colIdx] = newValue;
        }
        modifiedCells.add(rowIdx + ":" + colIdx);
        f.parsed._summaryCache = null;
        _cachedFile = null;
        _filterCache = null;
        td.style.borderLeft = "3px solid var(--vw-amber)";
      }
      input.remove();
      // Update the cell text without full re-render
      if (newValue !== oldValue) {
        td.textContent = newValue;
      }
    }

    input.addEventListener("blur", commitEdit);
    input.addEventListener("keydown", function(ev) {
      if (ev.key === "Enter") { ev.preventDefault(); commitEdit(); }
      else if (ev.key === "Escape") { input.remove(); }
    });
  });

  // ── Theme and help buttons (toolbar end and start screen) ──
  (function() {
    function syncThemeButtons() {
      var label = document.documentElement.classList.contains("dark") ? "Switch to light theme" : "Switch to dark theme";
      document.querySelectorAll(".vw-theme-btn").forEach(function(b) { b.setAttribute("aria-label", label); b.title = label; });
    }
    document.querySelectorAll(".vw-theme-btn").forEach(function(btn) {
      btn.addEventListener("click", function() {
        var theme = document.documentElement.classList.toggle("dark") ? "dark" : "light";
        store.set("vw-theme", theme);
        store.set("theme", theme);
        syncThemeButtons();
      });
    });
    syncThemeButtons();
    document.querySelectorAll(".vw-help-btn").forEach(function(btn) {
      btn.addEventListener("click", function() {
        if (helpMenu && helpMenuButton === btn) closeHelpMenu(false); else openHelpMenu(btn);
      });
    });
  })();

  // ── Help menu and About ──
  var helpMenu = null, helpMenuButton = null;

  function productVersion() {
    try {
      if (window.chrome && chrome.runtime && chrome.runtime.getManifest) return chrome.runtime.getManifest().version;
    } catch (e) {}
    return CURRENT_VERSION;
  }

  // The guide, help.html, sits beside the viewer in the extension and in
  // the web app alike, so its version history matches the running version.
  function guideUrl(hash) {
    return "help.html" + (hash || "");
  }

  function onPointerOutsideHelpMenu(e) {
    if (helpMenu && !helpMenu.contains(e.target) && !helpMenuButton.contains(e.target)) closeHelpMenu(false);
  }

  function closeHelpMenu(returnFocus) {
    if (!helpMenu) return;
    helpMenu.remove();
    helpMenu = null;
    document.removeEventListener("mousedown", onPointerOutsideHelpMenu, true);
    helpMenuButton.setAttribute("aria-expanded", "false");
    if (returnFocus) helpMenuButton.focus();
  }

  function openHelpMenu(btn) {
    closeHelpMenu(false);
    helpMenuButton = btn;
    var menu = document.createElement("div");
    menu.className = "vw-help-menu";
    menu.id = "vw-help-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "Help");
    [
      { label: "Keyboard shortcuts", key: "?", run: function() { showHelpOverlay(); } },
      { label: "User guide", href: guideUrl() },
      { label: "What\u2019s new in v" + productVersion(), href: guideUrl("#recent-changes") },
      { label: "Report a problem", href: "https://github.com/oriclabs/biopeek/issues" },
      deferredPrompt ? { label: "Install BioPeek", run: installApp } : false,
      null,
      { label: "About BioPeek", run: showAbout }
    ].filter(function(item) { return item !== false; }).forEach(function(item) {
      if (!item) {
        var sep = document.createElement("div");
        sep.className = "vw-help-sep";
        sep.setAttribute("role", "separator");
        menu.appendChild(sep);
        return;
      }
      var el = document.createElement(item.href ? "a" : "button");
      el.className = "vw-help-item";
      el.setAttribute("role", "menuitem");
      el.tabIndex = -1;
      el.textContent = item.label;
      if (item.key) {
        var k = document.createElement("kbd");
        k.textContent = item.key;
        k.setAttribute("aria-hidden", "true");
        el.appendChild(k);
      }
      if (item.href) {
        el.href = item.href;
        el.target = "_blank";
        el.rel = "noopener noreferrer";
        el.addEventListener("click", function() { closeHelpMenu(false); });
      } else {
        el.type = "button";
        el.addEventListener("click", function() { closeHelpMenu(false); item.run(); });
      }
      menu.appendChild(el);
    });
    menu.addEventListener("keydown", function(e) {
      var items = Array.prototype.slice.call(menu.querySelectorAll(".vw-help-item"));
      var i = items.indexOf(document.activeElement);
      var go = { ArrowDown: i + 1, ArrowUp: i - 1 + items.length, Home: 0, End: items.length - 1 }[e.key];
      if (go !== undefined) { e.preventDefault(); items[go % items.length].focus(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeHelpMenu(true); }
      else if (e.key === "Tab") closeHelpMenu(false);
    });
    document.body.appendChild(menu);
    helpMenu = menu;
    placePopup(menu, btn.getBoundingClientRect(), { align: "right" });
    btn.setAttribute("aria-expanded", "true");
    document.addEventListener("mousedown", onPointerOutsideHelpMenu, true);
    menu.querySelector(".vw-help-item").focus();
  }

  function showAbout() {
    var d = document.createElement("dialog");
    d.className = "vw-about";
    d.setAttribute("aria-labelledby", "vw-about-title");
    d.innerHTML =
      '<h2 id="vw-about-title">BioPeek<span class="vw-about-version">v' + escapeHtml(productVersion()) + '</span></h2>' +
      '<p>View sequence, variant, interval and table files in your browser.</p>' +
      '<p><strong>Your files stay on your computer.</strong> BioPeek reads them in this browser and uploads nothing.</p>' +
      '<p>Data leaves only when you ask. Fetching an accession asks NCBI or UniProt for it. BLAST and the UCSC, Ensembl and GeneCards links send the sequence, region or gene you chose to that site. A link you open is fetched from its own server, and goes through the AllOrigins proxy only if you choose <em>Load through AllOrigins</em>.</p>' +
      '<p class="vw-about-links">' +
        '<a href="https://github.com/oriclabs/biopeek" target="_blank" rel="noopener noreferrer">Source code</a>' +
        '<a href="https://github.com/oriclabs/biopeek/issues" target="_blank" rel="noopener noreferrer">Report a problem</a>' +
        '<a href="https://github.com/oriclabs/biopeek/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT licence</a>' +
        '<a href="https://biolang.dev" target="_blank" rel="noopener noreferrer">biolang.dev</a>' +
      '</p>' +
      '<p>Made by Oric Labs.</p>' +
      '<form method="dialog"><button class="vw-tbtn" autofocus>Close</button></form>';
    d.addEventListener("close", function() {
      d.remove();
      if (helpMenuButton) helpMenuButton.focus();
    });
    d.addEventListener("click", function(e) { if (e.target === d) d.close(); });
    document.body.appendChild(d);
    d.showModal();
  }

  // ── Feature 9 & 11 & 14: Add toolbar buttons ──────────────────
  (function() {
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (!rightGroup) return;

    // Feature 9: Views button
    var viewsBtn = document.createElement("button");
    viewsBtn.className = "vw-tbtn";
    viewsBtn.innerHTML = "&#128194; Views";
    viewsBtn.title = "Save/restore view presets";
    viewsBtn.id = "vw-views-btn";
    viewsBtn.addEventListener("click", function() { showViewsDropdown(viewsBtn); });
    rightGroup.insertBefore(viewsBtn, rightGroup.firstChild);

    // Feature 11: VCF INFO expand button
    var infoBtn = document.createElement("button");
    infoBtn.className = "vw-tbtn";
    infoBtn.innerHTML = "&#9776; Expand INFO";
    infoBtn.title = "Parse VCF INFO column into separate columns";
    infoBtn.id = "vw-info-btn";
    infoBtn.style.display = "none";
    infoBtn.addEventListener("click", function() {
      var f = files[activeTab];
      if (f) expandVcfInfo(f);
    });
    rightGroup.insertBefore(infoBtn, rightGroup.firstChild);
  })();

  // Show/hide INFO button based on format
  var origUpdateToolbar = updateToolbar;
  updateToolbar = function() {
    origUpdateToolbar();
    var f = files[activeTab];
    if (!f) return;
    var infoBtn = document.getElementById("vw-info-btn");
    if (infoBtn) infoBtn.style.display = f.parsed.format === "vcf" ? "" : "none";

    // Feature 14: Coordinate jump input
    var existingCoord = document.getElementById("vw-coord-input");
    var existingSep = document.getElementById("vw-coord-sep");
    if (existingCoord) existingCoord.remove();
    if (existingSep) existingSep.remove();
    var coordFormats = { vcf: 1, bed: 1, gff: 1, sam: 1 };
    if (coordFormats[f.parsed.format]) setupCoordJump();
  };

  // ── Feature 13: Auto-offer GC% on file load ────────────────────
  var origAddFile = addFile;
  addFile = function(name, size, text, truncated, fileRef) {
    origAddFile(name, size, text, truncated, fileRef);
    var f = files[files.length - 1];
    if (f && (f.parsed.format === "fasta" || f.parsed.format === "fastq")) {
      setTimeout(function() { showGcOffer(f); }, 300);
    }
  };

  // ── Feature 5: Full-Screen Mode ──────────────────────────────
  (function() {
    var fsBtn = document.createElement("button");
    fsBtn.className = "vw-tbtn";
    fsBtn.innerHTML = "\u26F6 Fullscreen";
    fsBtn.title = "Toggle fullscreen (F11)";
    fsBtn.id = "vw-fullscreen-btn";
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(fsBtn, rightGroup.firstChild);

    var exitFsBtn = document.createElement("button");
    exitFsBtn.textContent = "Exit fullscreen";
    exitFsBtn.style.cssText = "position:fixed;top:8px;right:8px;z-index:10001;display:none;padding:4px 12px;border-radius:6px;border:1px solid var(--vw-border);background:var(--vw-panel);color:var(--vw-text);cursor:pointer;font-size:12px;font-family:var(--vw-sans);opacity:0.7;";
    exitFsBtn.id = "vw-exit-fs-btn";
    document.body.appendChild(exitFsBtn);

    function toggleFullscreen() {
      isFullscreen = !isFullscreen;
      if (isFullscreen) {
        workspace.classList.add("vw-fullscreen");
        exitFsBtn.style.display = "";
        fsBtn.classList.add("active");
      } else {
        workspace.classList.remove("vw-fullscreen");
        exitFsBtn.style.display = "none";
        fsBtn.classList.remove("active");
      }
    }

    fsBtn.addEventListener("click", toggleFullscreen);
    exitFsBtn.addEventListener("click", toggleFullscreen);

    document.addEventListener("keydown", function(e) {
      if (e.key === "F11" && activeTab >= 0) {
        e.preventDefault();
        toggleFullscreen();
      }
    });

    // Inject fullscreen CSS
    var fsStyle = document.createElement("style");
    fsStyle.textContent =
      ".vw-fullscreen { position:fixed!important;top:0!important;left:0!important;right:0!important;bottom:0!important;z-index:10000!important;margin:0!important;border-radius:0!important; }" +
      ".vw-fullscreen #vw-toolbar,.vw-fullscreen .vw-footer { display:none!important; }" +
      ".vw-fullscreen #vw-content { height:calc(100dvh - 40px)!important; }";
    document.head.appendChild(fsStyle);
  })();

  // ── Feature 6: Row Number Toggle Button ────────────────────────
  (function() {
    var btn = document.createElement("button");
    btn.className = "vw-tbtn" + (showRowNumbers ? " active" : "");
    btn.innerHTML = "# Rows";
    btn.title = "Toggle row numbers";
    btn.id = "vw-rownum-toggle";
    btn.addEventListener("click", function() {
      showRowNumbers = !showRowNumbers;
      btn.classList.toggle("active", showRowNumbers);
      if (currentView === "table") renderView();
    });
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(btn, rightGroup.firstChild);
  })();

  // ── Feature 8: Unique Values Popup ─────────────────────────────
  function showUniqueValuesPopup(f, colIndex, colName) {
    var existing = document.getElementById("vw-unique-popup");
    if (existing) existing.remove();

    var filtered = getFilteredRows(f);
    var counts = new Map();
    filtered.forEach(function(item) {
      var v = String(item.row[colIndex]);
      counts.set(v, (counts.get(v) || 0) + 1);
    });

    var sorted = Array.from(counts.entries()).sort(function(a, b) { return b[1] - a[1]; });
    var top50 = sorted.slice(0, 50);

    var overlay = document.createElement("div");
    overlay.id = "vw-unique-popup";
    overlay.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:360px;max-height:500px;overflow-y:auto;font-family:var(--vw-sans);";

    overlay.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
        '<span style="font-weight:600;color:var(--vw-accent);font-size:13px">' + escapeHtml(colName) + ' — ' + counts.size + ' unique values</span>' +
        '<span style="cursor:pointer;color:var(--vw-text-dim);font-size:16px" id="vw-unique-close">&times;</span>' +
      '</div>';

    var list = document.createElement("div");
    top50.forEach(function(entry) {
      var row = document.createElement("div");
      row.style.cssText = "display:flex;justify-content:space-between;padding:3px 6px;font-size:12px;border-bottom:1px solid var(--vw-border);";
      row.innerHTML = '<span style="color:var(--vw-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:250px" title="' + escapeHtml(entry[0]) + '">' + escapeHtml(entry[0]) + '</span>' +
        '<span style="color:var(--vw-text-muted);flex-shrink:0;margin-left:8px">' + entry[1].toLocaleString() + '</span>';
      list.appendChild(row);
    });
    if (sorted.length > 50) {
      var more = document.createElement("div");
      more.style.cssText = "padding:6px;font-size:12px;color:var(--vw-text-dim);text-align:center;";
      more.textContent = "... and " + (sorted.length - 50) + " more";
      list.appendChild(more);
    }
    overlay.appendChild(list);
    document.body.appendChild(overlay);

    document.getElementById("vw-unique-close").addEventListener("click", function() { overlay.remove(); });
    function closeOverlay(ev) {
      if (!overlay.contains(ev.target)) { overlay.remove(); document.removeEventListener("mousedown", closeOverlay); }
    }
    setTimeout(function() { document.addEventListener("mousedown", closeOverlay); }, 0);
  }

  // ── Feature 9: Column Auto-Fit on double-click resizer ─────────
  (function() {
    // Inject handler via event delegation on table headers
    document.addEventListener("dblclick", function(e) {
      if (!e.target.classList.contains("col-resizer")) return;
      var th = e.target.closest("th");
      if (!th) return;
      var f = files[activeTab];
      if (!f) return;

      e.stopPropagation();
      var ci = columnOf(th);
      if (ci >= 0) fitColumn(f, ci, th.closest("table"));
    });
  })();

  // ── Feature 10: Text Wrap Toggle Button ────────────────────────
  (function() {
    var btn = document.createElement("button");
    btn.className = "vw-tbtn";
    btn.innerHTML = "Wrap";
    btn.title = "Toggle text wrapping in cells";
    btn.id = "vw-wrap-toggle";
    btn.addEventListener("click", function() {
      textWrap = !textWrap;
      btn.classList.toggle("active", textWrap);
      if (currentView === "table") renderView();
    });
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(btn, rightGroup.firstChild);
  })();

  // ── Feature 11: Numeric Formatting Toggle Button ────────────────
  (function() {
    var btn = document.createElement("button");
    btn.className = "vw-tbtn";
    btn.innerHTML = "1,234";
    btn.title = "Numbers with separators (1,234) or as in the file (1234)";
    btn.id = "vw-numfmt-toggle";
    btn.classList.toggle("active", formatNumbers);
    btn.addEventListener("click", function() {
      formatNumbers = !formatNumbers;
      btn.classList.toggle("active", formatNumbers);
      if (currentView === "table") renderView();
    });
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(btn, rightGroup.firstChild);
  })();

  // ── Feature 16: Regex Search Toggle ─────────────────────────────
  (function() {
    var btn = document.createElement("button");
    btn.className = "vw-tbtn";
    btn.innerHTML = ".*";
    btn.title = "Toggle regex search mode";
    btn.id = "vw-regex-toggle";
    btn.style.cssText += "font-family:var(--vw-mono);font-size:12px;padding:2px 6px;min-width:unset;";

    btn.addEventListener("click", function() {
      regexSearch = !regexSearch;
      btn.classList.toggle("active", regexSearch);
      // Validate current search term as regex
      if (regexSearch && searchTerm) {
        try {
          new RegExp(searchTerm, "i");
          searchInput.style.borderColor = "";
        } catch (e) {
          searchInput.style.borderColor = "var(--vw-red)";
        }
      } else {
        searchInput.style.borderColor = "";
      }
      _filterCache = null;
      if (activeTab >= 0) renderView();
    });

    // Insert next to search input
    var searchWrap = searchInput.parentNode;
    if (searchWrap) searchWrap.insertBefore(btn, searchInput.nextSibling);
    else {
      var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
      if (rightGroup) rightGroup.insertBefore(btn, rightGroup.firstChild);
    }

    // Validate regex on input
    searchInput.addEventListener("input", function() {
      if (regexSearch && searchInput.value) {
        try {
          new RegExp(searchInput.value, "i");
          searchInput.style.borderColor = "";
        } catch (e) {
          searchInput.style.borderColor = "var(--vw-red)";
        }
      } else {
        searchInput.style.borderColor = "";
      }
    });
  })();

  // ── Feature 17: Bookmark Filter Toggle ──────────────────────────
  (function() {
    var btn = document.createElement("button");
    btn.className = "vw-tbtn";
    btn.innerHTML = "\u2605 Starred only";
    btn.title = "Show only bookmarked/starred rows";
    btn.id = "vw-bookmark-filter";
    btn.style.display = "none"; // show only when bookmarks exist
    btn.addEventListener("click", function() {
      bookmarkFilterActive = !bookmarkFilterActive;
      btn.classList.toggle("active", bookmarkFilterActive);
      _filterCache = null;
      currentPage = 0;
      if (activeTab >= 0) renderView();
    });
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(btn, rightGroup.firstChild);

    // Show/hide based on bookmark existence - patch into renderView
    var origRenderView = renderView;
    renderView = function() {
      origRenderView();
      var bms = bookmarkedRows[activeTab];
      btn.style.display = (bms && bms.size > 0) ? "" : "none";
    };
  })();

  // ── Feature 18: Export as HTML ─────────────────────────────────
  // Inject into export menu by patching the export button handler
  (function() {
    var origHandler = document.getElementById("vw-export-btn");
    if (!origHandler) return;
    // We'll add "Export as HTML" item to the export menu by monkey-patching
    var origClick = origHandler.onclick; // may be null, event listener used instead
    // Add via MutationObserver on the export menu creation
    var observer = new MutationObserver(function(mutations) {
      mutations.forEach(function(m) {
        m.addedNodes.forEach(function(node) {
          if (node.id === "vw-export-menu" && !node.dataset.htmlAdded) {
            node.dataset.htmlAdded = "1";
            var htmlItem = document.createElement("div");
            htmlItem.style.cssText = "padding:6px 16px;cursor:pointer;border-radius:4px;color:var(--vw-accent);";
            htmlItem.textContent = "Export as HTML";
            htmlItem.addEventListener("mouseenter", function() { htmlItem.style.background = "var(--vw-row-hover)"; });
            htmlItem.addEventListener("mouseleave", function() { htmlItem.style.background = ""; });
            htmlItem.addEventListener("click", function() {
              exportAsHtml();
              node.remove();
            });
            node.appendChild(htmlItem);
            var xlsxItem = document.createElement("div");
            xlsxItem.style.cssText = htmlItem.style.cssText;
            xlsxItem.textContent = files.length > 1 ? "Excel report, all " + files.length + " tabs (.xlsx)" : "Excel report (.xlsx)";
            xlsxItem.title = "A sheet per open tab, with Stats and About sheets. Text stays text, so gene names aren't turned into dates.";
            xlsxItem.addEventListener("mouseenter", function() { xlsxItem.style.background = "var(--vw-row-hover)"; });
            xlsxItem.addEventListener("mouseleave", function() { xlsxItem.style.background = ""; });
            xlsxItem.addEventListener("click", function() {
              exportAsXlsx();
              node.remove();
            });
            node.appendChild(xlsxItem);
            var nbItem = document.createElement("div");
            nbItem.style.cssText = htmlItem.style.cssText;
            nbItem.textContent = "BioLang notebook (.bln)";
            nbItem.title = "A notebook that reads this file, gives the records shown, and works out and charts the figures again";
            nbItem.addEventListener("mouseenter", function() { nbItem.style.background = "var(--vw-row-hover)"; });
            nbItem.addEventListener("mouseleave", function() { nbItem.style.background = ""; });
            nbItem.addEventListener("click", function() {
              var f = files[activeTab];
              if (f) saveNotebook(f);
              node.remove();
            });
            node.appendChild(nbItem);
            // Placed again: these two items arrive after the menu was placed.
            var exportBtn = document.getElementById("vw-export-btn");
            if (exportBtn) placePopup(node, exportBtn.getBoundingClientRect());
          }
        });
      });
    });
    observer.observe(document.body, { childList: true });
  })();

  // ── Excel report (.xlsx) ─────────────────────────────────────
  // An .xlsx is a zip of XML parts. Sheets: About (what was exported),
  // Stats (each file's summary, column stats and common values), then the
  // rows of each open tab. Text stays text, so Excel can't turn gene names
  // like SEPT1 or MARCH1 into dates; numbers are numbers.
  var XLSX_MAX_ROWS = 1048575; // Excel's limit, less the header row

  var CRC_TABLE = (function() {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32Update(crc, bytes) {
    for (var i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return crc;
  }

  // Zip entries given as arrays of strings; deflated where the browser
  // can (CompressionStream), stored otherwise.
  function buildZip(entries) {
    var enc = new TextEncoder();
    var canDeflate = typeof CompressionStream === "function";
    return Promise.all(entries.map(function(e) {
      var parts = e.parts.map(function(s) { return enc.encode(s); });
      var crc = 0xFFFFFFFF, size = 0;
      parts.forEach(function(p) { crc = crc32Update(crc, p); size += p.length; });
      crc = (crc ^ 0xFFFFFFFF) >>> 0;
      var blob = new Blob(parts);
      var data = canDeflate
        ? new Response(blob.stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()
        : blob.arrayBuffer();
      return data.then(function(buf) {
        return { name: enc.encode(e.name), crc: crc, size: size, data: new Uint8Array(buf), method: canDeflate ? 8 : 0 };
      });
    })).then(function(files) {
      var out = [], offset = 0, central = [];
      var d = new Date();
      var dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
      var dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
      files.forEach(function(f) {
        var h = new DataView(new ArrayBuffer(30));
        h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
        h.setUint16(8, f.method, true); h.setUint16(10, dosTime, true); h.setUint16(12, dosDate, true);
        h.setUint32(14, f.crc, true); h.setUint32(18, f.data.length, true); h.setUint32(22, f.size, true);
        h.setUint16(26, f.name.length, true); h.setUint16(28, 0, true);
        var c = new DataView(new ArrayBuffer(46));
        c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
        c.setUint16(10, f.method, true); c.setUint16(12, dosTime, true); c.setUint16(14, dosDate, true);
        c.setUint32(16, f.crc, true); c.setUint32(20, f.data.length, true); c.setUint32(24, f.size, true);
        c.setUint16(28, f.name.length, true); c.setUint32(42, offset, true);
        out.push(h.buffer, f.name, f.data);
        central.push(c.buffer, f.name);
        offset += 30 + f.name.length + f.data.length;
      });
      var cdSize = central.reduce(function(n, b) { return n + (b.byteLength !== undefined ? b.byteLength : b.length); }, 0);
      var end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
      end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
      return new Blob(out.concat(central, [end.buffer]), { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    });
  }

  function xlsxEsc(v) {
    var s = String(v);
    if (s.length > 32767) s = s.substring(0, 32767); // Excel's cell limit
    return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function xlsxCol(i) {
    var s = "";
    for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
    return s;
  }
  // A cell: numbers as numbers (when asked), everything else as text.
  function xlsxCell(ref, v, asNum, style) {
    var st = style ? ' s="' + style + '"' : "";
    if (v === null || v === undefined || v === "") return "";
    if (asNum) {
      var n = typeof v === "number" ? v : Number(v);
      if (isFinite(n) && String(v).trim() !== "") return '<c r="' + ref + '"' + st + "><v>" + n + "</v></c>";
    }
    return '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + xlsxEsc(v) + "</t></is></c>";
  }

  // A worksheet from rows of cells: each row is an array of
  // { v, num, s } (or a plain value). Options: header (freeze row 1 and add
  // filters), widths.
  function xlsxSheet(rows, opts) {
    opts = opts || {};
    var parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
    if (opts.header) parts.push('<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>');
    if (opts.widths && opts.widths.length) {
      parts.push("<cols>" + opts.widths.map(function(w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join("") + "</cols>");
    }
    parts.push("<sheetData>");
    var buf = [];
    rows.forEach(function(row, ri) {
      var r = ri + 1, cells = "";
      for (var ci = 0; ci < row.length; ci++) {
        var c = row[ci];
        if (c === null || c === undefined) continue;
        if (typeof c !== "object") c = { v: c, num: typeof c === "number" };
        cells += xlsxCell(xlsxCol(ci) + r, c.v, c.num, c.s);
      }
      buf.push('<row r="' + r + '">' + cells + "</row>");
      if (buf.length >= 2000) { parts.push(buf.join("")); buf = []; }
    });
    if (buf.length) parts.push(buf.join(""));
    parts.push("</sheetData>");
    if (opts.header && rows.length && opts.ncols) parts.push('<autoFilter ref="A1:' + xlsxCol(opts.ncols - 1) + rows.length + '"/>');
    parts.push("</worksheet>");
    return parts;
  }

  function xlsxSheetName(name, used) {
    var base = String(name).replace(/[\[\]:*?\/\\]/g, "_").replace(/^'+|'+$/g, "").substring(0, 31) || "Sheet";
    var n = base, k = 2;
    while (used[n.toLowerCase()]) { var suf = " (" + k++ + ")"; n = base.substring(0, 31 - suf.length) + suf; }
    used[n.toLowerCase()] = true;
    return n;
  }

  function exportAsXlsx() {
    if (!files.length) return;
    showToast("Building the Excel report…");
    var used = { about: true, stats: true };
    var sheets = [], aboutRows = [], statsRows = [];
    var H = function(v) { return { v: v, s: 1 }; }, B = function(v) { return { v: v, s: 2 }; };
    var N = function(v) { return { v: v, num: true }; };

    aboutRows.push([B("BioPeek report")]);
    aboutRows.push(["Exported", new Date().toLocaleString()]);
    aboutRows.push(["BioPeek version", CURRENT_VERSION]);
    aboutRows.push([]);
    aboutRows.push([H("Sheet"), H("File"), H("Format"), H("Size (bytes)"), H("Rows exported"), H("Rows in file"), H("Note")]);

    files.forEach(function(f, ti) {
      var name = f.displayName || f.name;
      var fmt = f.parsed.label || f.parsed.format.toUpperCase();
      // A tab a session is still checking: named, with no sheet and no rows
      if (f._checking) {
        aboutRows.push(["", name, fmt, N(f.size || 0), { v: "" }, { v: "" }, "Verification pending: BioPeek is checking this is the file the session was saved with, so nothing of it is exported"]);
        return;
      }
      var cols = f.parsed.columns, types = f.parsed.colTypes || [];
      // The open tab as shown (filters and search); others in full
      var rows = ti === activeTab ? core.sortView(describeView(f), getFilteredRows(f)).map(function(it) { return it.row; }) : f.parsed.rows;
      var allRows = f.parsed.rows;
      var notes = [];
      if (ti === activeTab && rows.length !== f.parsed.rows.length) notes.push("filtered as shown");
      if (rows.length > XLSX_MAX_ROWS) { notes.push("first " + XLSX_MAX_ROWS.toLocaleString() + " rows (Excel's limit)"); rows = rows.slice(0, XLSX_MAX_ROWS); }
      if (f.colOrder) {
        var order = shownOrder(f), asShown = function(row) { return order.map(function(c) { return row[c]; }); };
        cols = asShown(cols);
        types = asShown(types);
        rows = rows.map(asShown);
        allRows = allRows.map(asShown); // the column stats follow the same order
      }
      var total = f.parsed._totalRecords || f.parsed.rows.length;
      if (f.truncated) notes.push("preview: load all records in BioPeek to export the whole file");

      var sheetName = xlsxSheetName(name.replace(/\.[^.]+$/, ""), used);
      var data = [cols.map(H)];
      rows.forEach(function(r) {
        data.push(r.map(function(v, ci) { return types[ci] === "num" ? N(v) : { v: v }; }));
      });
      var widths = cols.map(function(c, ci) {
        var w = String(c).length;
        for (var i = 0; i < Math.min(rows.length, 200); i++) w = Math.max(w, String(rows[i][ci] == null ? "" : rows[i][ci]).length);
        return Math.min(60, Math.max(8, w + 2));
      });
      sheets.push({ name: sheetName, parts: xlsxSheet(data, { header: true, ncols: cols.length, widths: widths }), filter: cols.length, rowsCount: data.length });

      aboutRows.push([sheetName, name, fmt, N(f.size || 0), N(rows.length), N(total), notes.join("; ")]);

      // Stats: the summary, column stats, then common values
      statsRows.push([B(name + " — " + fmt)]);
      var shown = shownStats(f);
      Object.keys(shown).forEach(function(k) {
        var v = shown[k];
        statsRows.push([k, typeof v === "number" ? N(v) : { v: v }]);
      });
      var cs = columnStatsFromRows({ parsed: { rows: allRows, columns: cols, colTypes: types }, size: f.size });
      statsRows.push([]);
      statsRows.push([H("Column"), H("Type"), H("Values"), H("Distinct"), H("Min"), H("Max"), H("Mean"), H("Median"), H("SD (population)")]);
      cs.columns.forEach(function(c) {
        statsRows.push([c.name, c.type || "", N(c.count), typeof c.unique === "number" ? N(c.unique) : { v: c.unique },
          c.numCount ? N(c.min) : "", c.numCount ? N(c.max) : "", c.numCount ? N(+c.mean.toPrecision(6)) : "",
          c.numCount ? N(c.median) : "", c.numCount ? N(+c.stdev.toPrecision(6)) : ""]);
      });
      // Text columns with a few distinct values (chromosome, type, FILTER...)
      var common = [];
      cs.columns.forEach(function(c, ci) {
        if (c.type === "num" || typeof c.unique !== "number" || c.unique < 2 || c.unique > 50) return;
        var counts = {};
        f.parsed.rows.forEach(function(r) { var v = r[ci]; if (v !== "" && v != null) counts[v] = (counts[v] || 0) + 1; });
        Object.keys(counts).sort(function(a, b) { return counts[b] - counts[a]; }).slice(0, 15).forEach(function(v) {
          common.push([c.name, v, N(counts[v])]);
        });
      });
      if (common.length) {
        statsRows.push([]);
        statsRows.push([H("Column"), H("Value"), H("Rows")]);
        statsRows = statsRows.concat(common);
      }
      statsRows.push([]);
      statsRows.push([]);
    });

    var all = [
      { name: "About", parts: xlsxSheet(aboutRows, { widths: [28, 36, 12, 14, 14, 14, 50] }) },
      { name: "Stats", parts: xlsxSheet(statsRows, { widths: [28, 22, 12, 12, 14, 14, 14, 14, 14] }) }
    ].concat(sheets);

    var main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    var rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    var qn = function(n) { return "'" + n.replace(/'/g, "''") + "'"; };
    var workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="' + main + '" xmlns:r="' + rel + '"><sheets>' +
      all.map(function(s, i) { return '<sheet name="' + xlsxEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join("") +
      "</sheets>" +
      // The hidden name Excel keeps for each sheet's filter range
      (sheets.length ? "<definedNames>" + all.map(function(s, i) {
        if (!s.filter) return "";
        return '<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">' +
          xlsxEsc(qn(s.name)) + "!$A$1:$" + xlsxCol(s.filter - 1) + "$" + s.rowsCount + "</definedName>";
      }).join("") + "</definedNames>" : "") +
      "</workbook>";
    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      all.map(function(s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join("") +
      '<Relationship Id="rId' + (all.length + 1) + '" Type="' + rel + '/styles" Target="styles.xml"/></Relationships>';
    var types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      all.map(function(s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join("") +
      "</Types>";
    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="' + rel + '/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="' + main + '">' +
      '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFEDE9FE"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
      '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>';

    var entries = [
      { name: "[Content_Types].xml", parts: [types] },
      { name: "_rels/.rels", parts: [rootRels] },
      { name: "xl/workbook.xml", parts: [workbook] },
      { name: "xl/_rels/workbook.xml.rels", parts: [wbRels] },
      { name: "xl/styles.xml", parts: [styles] }
    ].concat(all.map(function(s, i) { return { name: "xl/worksheets/sheet" + (i + 1) + ".xml", parts: s.parts }; }));

    var base = files.length === 1 ? (files[0].displayName || files[0].name).replace(/\.[^.]+$/, "") : "biopeek-report";
    return buildZip(entries).then(function(blob) {
      downloadBlob(blob, base + ".xlsx");
      // Tabs a session is still checking are named in it, not exported
      var pending = files.filter(function(f) { return f._checking; }).length, done = files.length - pending;
      showToast("Exported " + done + (done === 1 ? " file" : " files") + " as an Excel report" +
        (pending ? "; " + pending + (pending === 1 ? " file is" : " files are") + " still being checked, so " + (pending === 1 ? "it is" : "they are") + " listed but not exported" : ""));
    }, function(err) {
      showToast("Couldn't build the Excel report: " + (err && err.message || err));
    });
  }

  function exportAsHtml() {
    var f = files[activeTab];
    if (!f) return;
    var rows = getFilteredRows(f);
    var HTML_EXPORT_MAX = 10000;
    var pageRows = rows.length > HTML_EXPORT_MAX ? rows.slice(0, HTML_EXPORT_MAX) : rows;
    var truncatedHtml = rows.length > HTML_EXPORT_MAX;

    var html = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + escapeHtml(f.displayName || f.name) + '</title>';
    // Light by default, dark when the reader's system is dark, light when
    // printed. Bases use the colour-blind palette if that is on.
    var cb = document.documentElement.classList.contains("vw-cb-bases");
    var ntLight = cb ? ["#005f96", "#a63a00", "#6b5500", "#9a3d74"] : ["#047857", "#b91c1c", "#1d4ed8", "#a16207"];
    var ntDark = cb ? ["#56b4e9", "#ff8c4a", "#f0e442", "#e08bc0"] : ["#34d399", "#f87171", "#60a5fa", "#fbbf24"];
    var ntCss = function(c, n) { return ".nt-A{color:" + c[0] + "}.nt-T{color:" + c[1] + "}.nt-C{color:" + c[2] + "}.nt-G{color:" + c[3] + "}.nt-N{color:" + n + "}"; };
    html += '<meta name="color-scheme" content="light dark"><style>';
    html += 'body{font-family:system-ui,sans-serif;background:#fff;color:#1f2937;margin:20px}';
    html += 'table{border-collapse:collapse;width:100%;font-size:12px}';
    html += 'th{background:#f3f4f6;padding:6px 10px;text-align:left;border-bottom:2px solid #d1d5db;font-weight:600}';
    html += 'td{padding:4px 10px;border-bottom:1px solid #e5e7eb}';
    html += 'tr:hover{background:#f9fafb}';
    html += ntCss(ntLight, "#6b7280");
    html += '.num-cell{text-align:right;font-family:monospace}';
    html += 'h2{color:#6d28d9;font-size:16px;margin:0 0 12px}';
    html += '.note{color:#4b5563;font-size:12px}';
    html += '@media screen and (prefers-color-scheme: dark){';
    html += 'body{background:#1a1b26;color:#c0caf5}';
    html += 'th{background:#24283b;border-bottom-color:#414868}';
    html += 'td{border-bottom-color:#2a2e3f}';
    html += 'tr:hover{background:#292e42}';
    html += ntCss(ntDark, "#9ca3af");
    html += 'h2{color:#a78bfa}';
    html += '.note{color:#9aa5ce}';
    html += '}';
    html += '</style></head><body>';
    html += '<h2>' + escapeHtml(f.displayName || f.name) + ' — ' + f.parsed.format.toUpperCase() + '</h2>';
    html += '<p class="note">' + rows.length.toLocaleString() + ' total rows, showing ' + pageRows.length.toLocaleString() + ' rows' + (truncatedHtml ? ' (HTML export capped at ' + HTML_EXPORT_MAX.toLocaleString() + ' — use CSV for full export)' : '') + '</p>';
    html += '<table><thead><tr>';
    html += '<th>#</th>';
    shownOrder(f).forEach(function(ci) { html += '<th>' + escapeHtml(f.parsed.columns[ci]) + '</th>'; });
    html += '</tr></thead><tbody>';
    pageRows.forEach(function(item) {
      html += '<tr><td class="num-cell">' + (item.idx + 1) + '</td>';
      shownOrder(f).forEach(function(ci) {
        var val = item.row[ci];
        var colType = f.parsed.colTypes[ci];
        if (colType === "seq") {
          html += '<td>';
          var seq = String(val).substring(0, 120);
          for (var si = 0; si < seq.length; si++) {
            var ch = seq.charAt(si).toUpperCase();
            if ("ATCGUN".indexOf(ch) >= 0) html += '<span class="nt-' + (ch === "U" ? "T" : ch) + '">' + seq.charAt(si) + '</span>';
            else html += seq.charAt(si);
          }
          html += '</td>';
        } else if (colType === "num") {
          html += '<td class="num-cell">' + escapeHtml(String(val)) + '</td>';
        } else {
          html += '<td>' + escapeHtml(String(val).substring(0, 200)) + '</td>';
        }
      });
      html += '</tr>';
    });
    html += '</tbody></table>';
    html += '<p class="note" style="margin-top:16px">Generated by BioPeek</p>';
    html += '</body></html>';

    var blob = new Blob([html], { type: "text/html" });
    downloadBlob(blob, (f.displayName || f.name).replace(/\.[^.]+$/, "") + ".html");
    showToast("Exported " + pageRows.length + " rows as HTML");
  }

  // Feature 19 split view uses the existing splitMode button — no duplicate needed.

  // Patch renderView for split view (Feature 19)
  var _origRenderViewForSplit = renderView;
  renderView = function() {
    if (!splitViewMode || currentView !== "table" || files.length < 2 || activeTab < 0) {
      _origRenderViewForSplit();
      return;
    }

    // Split view: two panes side by side
    contentEl.innerHTML = "";
    selectedRows.clear();
    var f = files[activeTab];
    if (!f) return;

    var container = document.createElement("div");
    container.style.cssText = "display:flex;height:100%;gap:2px;";

    // Left pane — current tab
    var leftPane = document.createElement("div");
    leftPane.style.cssText = "flex:1;overflow:auto;border-right:2px solid var(--vw-border);";

    // Right pane — selected tab
    var rightPane = document.createElement("div");
    rightPane.style.cssText = "flex:1;overflow:auto;";

    container.appendChild(leftPane);
    container.appendChild(rightPane);
    contentEl.appendChild(container);

    // Tab selector for right pane
    var selector = document.createElement("select");
    selector.style.cssText = "position:absolute;top:4px;right:8px;z-index:10;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:4px;padding:2px 6px;color:var(--vw-text);font-size:12px;font-family:var(--vw-sans);";
    files.forEach(function(file, idx) {
      var opt = document.createElement("option");
      opt.value = idx;
      opt.textContent = file.displayName || file.name;
      if (idx === splitViewTab) opt.selected = true;
      selector.appendChild(opt);
    });
    selector.addEventListener("change", function() {
      splitViewTab = parseInt(this.value);
      renderView();
    });
    rightPane.style.position = "relative";
    rightPane.appendChild(selector);

    // Render left pane
    var origContentEl = contentEl;
    contentEl = leftPane;
    renderTableView(f);
    contentEl = origContentEl;

    // Render right pane
    if (splitViewTab >= 0 && splitViewTab < files.length) {
      var f2 = files[splitViewTab];
      var rightContent = document.createElement("div");
      rightContent.style.cssText = "margin-top:28px;";
      rightPane.appendChild(rightContent);

      contentEl = rightContent;
      // Save/restore state for right pane
      var savedSort = sortCol, savedAsc = sortAsc, savedSortCols = sortCols.slice();
      var savedPage = currentPage, savedActive = activeTab;
      sortCol = -1; sortAsc = true; sortCols = []; currentPage = 0;
      renderTableView(f2);
      sortCol = savedSort; sortAsc = savedAsc; sortCols = savedSortCols;
      currentPage = savedPage; activeTab = savedActive;
      contentEl = origContentEl;
    }

    updateFooter(f);
  };

  // ── Feature 20: Goto Row Input near pagination ──────────────────
  // Inject CSS for row highlight animation
  (function() {
    var style = document.createElement("style");
    style.textContent = "@keyframes vw-row-flash{0%{background:rgba(139,92,246,0.3)}100%{background:transparent}}.vw-row-flash{animation:vw-row-flash 1.5s ease-out}";
    document.head.appendChild(style);
  })();

  // Patch renderTableView to add goto-row input in pagination
  var _origRenderTableView = renderTableView;
  renderTableView = function(f) {
    _origRenderTableView(f);

    // Find pagination bar and add goto-row input
    var pagBar = contentEl.querySelector(".vw-pagination");
    if (!pagBar) return;

    var gotoLabel = document.createElement("span");
    gotoLabel.className = "vw-pg-wide";
    gotoLabel.textContent = "Row:";
    gotoLabel.style.cssText = "margin-left:12px;color:var(--vw-text-dim);font-size:12px;";
    pagBar.appendChild(gotoLabel);

    var gotoInput = document.createElement("input");
    gotoInput.type = "number";
    gotoInput.min = 1;
    gotoInput.max = f.parsed.rows.length;
    gotoInput.placeholder = "Go to row...";
    gotoInput.style.cssText = "width:80px;background:var(--vw-tab-bg);border:1px solid var(--vw-border);border-radius:4px;padding:2px 4px;color:var(--vw-text);font-size:12px;text-align:center;";
    gotoInput.addEventListener("keydown", function(e) {
      if (e.key === "Enter") {
        var rowNum = parseInt(gotoInput.value);
        if (isNaN(rowNum) || rowNum < 1 || rowNum > f.parsed.rows.length) {
          showToast("Invalid row number (1-" + f.parsed.rows.length + ")");
          return;
        }
        // Find the page containing this row
        var targetPage = Math.floor((rowNum - 1) / pageSize);
        if (targetPage !== currentPage) {
          currentPage = targetPage;
          renderView();
          // After re-render, flash the row
          setTimeout(function() {
            var rowInPage = (rowNum - 1) % pageSize;
            var tbody = document.querySelector(".vw-table tbody");
            if (tbody) {
              var trs = tbody.querySelectorAll("tr:not(.vw-group-row)");
              if (trs[rowInPage]) {
                trs[rowInPage].classList.add("vw-row-flash");
                trs[rowInPage].scrollIntoView({ block: "center" });
              }
            }
          }, 50);
        } else {
          // Same page, just flash
          var rowInPage = (rowNum - 1) % pageSize;
          var tbody = document.querySelector(".vw-table tbody");
          if (tbody) {
            var trs = tbody.querySelectorAll("tr:not(.vw-group-row)");
            if (trs[rowInPage]) {
              trs[rowInPage].classList.add("vw-row-flash");
              trs[rowInPage].scrollIntoView({ block: "center" });
            }
          }
        }
      }
    });
    pagBar.appendChild(gotoInput);
  };

  // Initialize history + session restore on load
  renderRecentFiles();
  renderSessions();
  // Delay session restore check to let URL/launchQueue load first
  setTimeout(checkSessionRestore, 500);

  // ══════════════════════════════════════════════════════════════════
  // New Features (lazy, IIFE-wrapped, zero load-time impact)
  // ══════════════════════════════════════════════════════════════════

  // ── Feature N1: Conditional Formatting (cell color rules) ──────
  (function() {
    var COND_COLORS = {
      red: "rgba(248,113,113,0.3)",
      green: "rgba(52,211,153,0.3)",
      blue: "rgba(96,165,250,0.3)",
      amber: "rgba(251,191,36,0.3)",
      purple: "rgba(167,139,250,0.3)"
    };

    // Inject "Conditional Format" button into showColumnFilter
    var _origShowColumnFilter = showColumnFilter;
    showColumnFilter = function(f, colIndex, colName, anchorEl) {
      _origShowColumnFilter(f, colIndex, colName, anchorEl);
      var drop = document.getElementById("vw-col-filter");
      if (!drop) return;
      // Find the actions div (second child with flex layout)
      var actionsDiv = drop.querySelectorAll("div")[1];
      if (!actionsDiv || actionsDiv.querySelector(".vw-cond-fmt-btn")) return;

      var cfBtn = document.createElement("button");
      cfBtn.className = "vw-cond-fmt-btn";
      cfBtn.textContent = "Conditional Format";
      cfBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-amber);cursor:pointer;font-size:12px;";
      cfBtn.addEventListener("click", function() {
        drop.remove();
        showConditionalFormatDialog(f, colIndex, colName);
      });
      actionsDiv.appendChild(cfBtn);
    };

    function showConditionalFormatDialog(f, colIndex, colName) {
      var existing = document.getElementById("vw-cond-fmt-dlg");
      if (existing) existing.remove();

      if (!f.conditionalRules) f.conditionalRules = [];

      var dlg = document.createElement("div");
      dlg.id = "vw-cond-fmt-dlg";
      dlg.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:360px;font-family:var(--vw-sans);font-size:13px;";

      dlg.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
        '<span style="font-weight:600;color:var(--vw-accent)">Conditional Format: ' + escapeHtml(colName) + '</span>' +
        '<button id="vw-cond-close" style="background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:18px">&times;</button></div>' +
        '<div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">' +
        '<select id="vw-cond-op" style="background:var(--vw-bg);border:1px solid var(--vw-border);border-radius:4px;padding:4px 8px;color:var(--vw-text);font-size:12px">' +
        '<option value="gt">&gt;</option><option value="lt">&lt;</option><option value="eq">==</option><option value="neq">!=</option><option value="gte">&gt;=</option><option value="lte">&lt;=</option><option value="contains">contains</option><option value="startsWith">starts with</option><option value="empty">is empty</option></select>' +
        '<input id="vw-cond-val" placeholder="value" style="flex:1;background:var(--vw-bg);border:1px solid var(--vw-border);border-radius:4px;padding:4px 8px;color:var(--vw-text);font-size:12px;min-width:80px">' +
        '</div>' +
        '<div style="display:flex;gap:6px;margin-bottom:12px">' +
        Object.keys(COND_COLORS).map(function(c) {
          return '<button class="vw-cond-color-btn" data-color="' + c + '" style="width:28px;height:28px;border-radius:50%;border:2px solid transparent;cursor:pointer;background:' + COND_COLORS[c].replace("0.3", "0.8") + '"></button>';
        }).join("") +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
        '<button id="vw-cond-add" style="flex:1;background:var(--vw-accent);color:white;border:none;border-radius:6px;padding:6px;cursor:pointer;font-size:12px">Add Rule</button>' +
        '<button id="vw-cond-clear" style="background:none;border:1px solid var(--vw-border);border-radius:6px;padding:6px 12px;color:var(--vw-text-dim);cursor:pointer;font-size:12px">Clear All</button>' +
        '</div>' +
        '<div id="vw-cond-rules-list" style="margin-top:10px;max-height:120px;overflow:auto"></div>';

      document.body.appendChild(dlg);

      var selectedColor = "red";
      dlg.querySelectorAll(".vw-cond-color-btn").forEach(function(btn) {
        btn.addEventListener("click", function() {
          dlg.querySelectorAll(".vw-cond-color-btn").forEach(function(b) { b.style.borderColor = "transparent"; });
          btn.style.borderColor = "var(--vw-text)";
          selectedColor = btn.getAttribute("data-color");
        });
      });
      // Default first selected
      dlg.querySelector('.vw-cond-color-btn[data-color="red"]').style.borderColor = "var(--vw-text)";

      function refreshRulesList() {
        var list = document.getElementById("vw-cond-rules-list");
        if (!list) return;
        var rules = (f.conditionalRules || []).filter(function(r) { return r.col === colIndex; });
        if (rules.length === 0) { list.innerHTML = '<span style="color:var(--vw-text-muted);font-size:12px">No rules set</span>'; return; }
        list.innerHTML = rules.map(function(r, i) {
          return '<div style="display:flex;align-items:center;gap:6px;padding:3px 0;font-size:12px;color:var(--vw-text-dim)">' +
            '<span style="width:10px;height:10px;border-radius:50%;background:' + (COND_COLORS[r.color] || COND_COLORS.red) + ';display:inline-block"></span>' +
            '<span>' + escapeHtml(colName) + ' ' + r.op + ' ' + escapeHtml(String(r.value)) + '</span></div>';
        }).join("");
      }
      refreshRulesList();

      document.getElementById("vw-cond-close").addEventListener("click", function() { dlg.remove(); });
      document.getElementById("vw-cond-add").addEventListener("click", function() {
        var op = document.getElementById("vw-cond-op").value;
        var val = document.getElementById("vw-cond-val").value;
        if (!f.conditionalRules) f.conditionalRules = [];
        f.conditionalRules.push({ col: colIndex, op: op, value: val, color: selectedColor });
        f.parsed._summaryCache = null;
        refreshRulesList();
        renderView();
      });
      document.getElementById("vw-cond-clear").addEventListener("click", function() {
        f.conditionalRules = (f.conditionalRules || []).filter(function(r) { return r.col !== colIndex; });
        f.parsed._summaryCache = null;
        refreshRulesList();
        renderView();
      });

      // Close on Escape
      document.addEventListener("keydown", function handler(e) {
        if (e.key === "Escape") { dlg.remove(); document.removeEventListener("keydown", handler); }
      });
    }

    // Patch renderTableView to apply conditional formatting to cells
    var _origRenderTableView = renderTableView;
    renderTableView = function(f) {
      _origRenderTableView(f);
      if (!f.conditionalRules || f.conditionalRules.length === 0) return;
      // Apply rules to visible cells via DOM traversal (lazy — only on rendered cells)
      var tbody = contentEl.querySelector(".vw-table tbody");
      if (!tbody) return;
      var trs = tbody.querySelectorAll("tr:not(.vw-group-row)");
      trs.forEach(function(tr) {
        var tds = tr.querySelectorAll("td");
        // Offset: bookmark col + row number col
        var offset = (bookmarkMode ? 1 : 0) + 1;
        f.conditionalRules.forEach(function(rule) {
          var tdIdx = rule.col + offset;
          var td = tds[tdIdx];
          if (!td) return;
          // A number cell's own value, not its text with separators
          var cellText = td.dataset.value !== undefined ? td.dataset.value : td.textContent;
          var cellNum = parseFloat(cellText);
          var match = false;
          switch (rule.op) {
            case "gt": match = !isNaN(cellNum) && cellNum > parseFloat(rule.value); break;
            case "lt": match = !isNaN(cellNum) && cellNum < parseFloat(rule.value); break;
            case "eq": match = cellText === rule.value || (!isNaN(cellNum) && cellNum === parseFloat(rule.value)); break;
            case "neq": match = cellText !== rule.value; break;
            case "gte": match = !isNaN(cellNum) && cellNum >= parseFloat(rule.value); break;
            case "lte": match = !isNaN(cellNum) && cellNum <= parseFloat(rule.value); break;
            case "contains": match = cellText.toLowerCase().indexOf(rule.value.toLowerCase()) !== -1; break;
            case "startsWith": match = cellText.toLowerCase().indexOf(rule.value.toLowerCase()) === 0; break;
            case "empty": match = cellText.trim() === ""; break;
          }
          if (match) {
            td.style.background = COND_COLORS[rule.color] || COND_COLORS.red;
          }
        });
      });
    };
  })();

  // ── Feature N2: Find & Replace ─────────────────────────────────
  (function() {
    var replaceVisible = false;
    var replaceWrap = null;

    function ensureReplaceUI() {
      if (replaceWrap) return;
      // Find the search input parent
      var searchParent = searchInput.parentElement;
      if (!searchParent) return;

      // Toggle button next to search
      var toggleBtn = document.createElement("button");
      toggleBtn.id = "vw-replace-toggle";
      toggleBtn.textContent = "Replace";
      toggleBtn.title = "Toggle Find & Replace";
      toggleBtn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text-dim);cursor:pointer;font-size:12px;margin-left:4px;";
      searchParent.appendChild(toggleBtn);

      replaceWrap = document.createElement("div");
      replaceWrap.id = "vw-replace-bar";
      replaceWrap.style.cssText = "display:none;align-items:center;gap:6px;padding:4px 12px;background:var(--vw-tab-bg);border-bottom:1px solid var(--vw-border);font-family:var(--vw-sans);font-size:12px;";
      replaceWrap.innerHTML =
        '<input id="vw-replace-input" placeholder="Replace with..." style="background:var(--vw-bg);border:1px solid var(--vw-border);border-radius:4px;padding:4px 8px;color:var(--vw-text);font-size:12px;width:180px">' +
        '<button id="vw-replace-one" style="background:none;border:1px solid var(--vw-border);border-radius:4px;padding:3px 10px;color:var(--vw-text);cursor:pointer;font-size:12px">Replace</button>' +
        '<button id="vw-replace-all" style="background:none;border:1px solid var(--vw-border);border-radius:4px;padding:3px 10px;color:var(--vw-accent);cursor:pointer;font-size:12px">Replace All</button>';
      searchParent.parentElement.insertBefore(replaceWrap, searchParent.nextSibling);

      toggleBtn.addEventListener("click", function() {
        replaceVisible = !replaceVisible;
        replaceWrap.style.display = replaceVisible ? "flex" : "none";
        toggleBtn.style.color = replaceVisible ? "var(--vw-accent)" : "var(--vw-text-dim)";
        if (replaceVisible) document.getElementById("vw-replace-input").focus();
      });

      document.getElementById("vw-replace-one").addEventListener("click", function() {
        doReplace(false);
      });
      document.getElementById("vw-replace-all").addEventListener("click", function() {
        doReplace(true);
      });
    }

    function doReplace(all) {
      var f = files[activeTab];
      if (!f || !f.parsed) return;
      var find = searchInput.value.trim();
      var replaceVal = document.getElementById("vw-replace-input").value;
      if (!find) { showToast("Enter a search term first"); return; }

      pushUndo();
      var count = 0;
      var firstFound = false;
      for (var ri = 0; ri < f.parsed.rows.length; ri++) {
        for (var ci = 0; ci < f.parsed.columns.length; ci++) {
          if (isSeqType(f.parsed.colTypes[ci]) || f.parsed.colTypes[ci] === "qual") continue; // skip sequence/quality
          var val = String(f.parsed.rows[ri][ci]);
          if (val.indexOf(find) !== -1) {
            if (!all && firstFound) continue;
            var newVal = val.split(find).join(replaceVal);
            f.parsed.rows[ri][ci] = f.parsed.colTypes[ci] === "num" ? (isNaN(parseFloat(newVal)) ? newVal : parseFloat(newVal)) : newVal;
            count++;
            if (!all) { firstFound = true; break; }
          }
        }
        if (!all && firstFound) break;
      }

      if (count > 0) {
        f.parsed._summaryCache = null;
        f.parsed._colHints = null;
        _filterCache = null;
        renderView();
        showToast("Replaced " + count + " occurrence" + (count > 1 ? "s" : ""));
      } else {
        showToast("No matches found for \"" + find + "\"");
      }
    }

    // Lazily create UI on first search focus
    searchInput.addEventListener("focus", function onFirstFocus() {
      ensureReplaceUI();
      searchInput.removeEventListener("focus", onFirstFocus);
    });
  })();

  // ── Feature N3 + N11: Header Sparklines (tiny SVG bars in numeric column headers) ──
  (function() {
    // Patch renderTableView to inject sparklines after rendering
    var _origRenderTV3 = renderTableView;
    renderTableView = function(f) {
      _origRenderTV3(f);
      if (!f.parsed || !f.parsed.columns) return;

      // Lazily compute sparkline data
      if (!f.parsed._sparklines) {
        f.parsed._sparklines = {};
        f.parsed.columns.forEach(function(col, ci) {
          if (f.parsed.colTypes[ci] !== "num") return;
          var vals = [];
          var step = Math.max(1, Math.floor(f.parsed.rows.length / 1000));
          for (var ri = 0; ri < f.parsed.rows.length; ri += step) {
            var v = f.parsed.rows[ri][ci];
            if (typeof v === "number" && !isNaN(v)) vals.push(v);
          }
          if (vals.length < 3) return;

          // Compute 10-bin histogram
          var mn = Infinity, mx = -Infinity;
          for (var i = 0; i < vals.length; i++) { if (vals[i] < mn) mn = vals[i]; if (vals[i] > mx) mx = vals[i]; }
          if (mn === mx) return;
          var bins = new Array(10).fill(0);
          var binW = (mx - mn) / 10;
          for (var i = 0; i < vals.length; i++) {
            var b = Math.min(9, Math.floor((vals[i] - mn) / binW));
            bins[b]++;
          }
          f.parsed._sparklines[ci] = bins;
        });
      }

      // Inject SVG sparklines into th elements
      var ths = contentEl.querySelectorAll(".vw-table thead tr:first-child th");
      var offset = (bookmarkMode ? 1 : 0) + 1; // bookmark + row number cols
      f.parsed.columns.forEach(function(col, ci) {
        var bins = f.parsed._sparklines[ci];
        if (!bins) return;
        var th = ths[ci + offset];
        if (!th || th.querySelector(".vw-sparkline")) return;
        var maxBin = safeMax(bins);
        if (maxBin === 0) return;

        var svg = '<svg class="vw-sparkline" width="50" height="16" style="display:inline-block;vertical-align:middle;margin-left:4px;opacity:0.7">';
        for (var i = 0; i < 10; i++) {
          var h = Math.round((bins[i] / maxBin) * 14) + 1;
          svg += '<rect x="' + (i * 5) + '" y="' + (16 - h) + '" width="4" height="' + h + '" fill="var(--vw-accent)" opacity="0.4" rx="0.5"/>';
        }
        svg += '</svg>';
        th.insertAdjacentHTML("beforeend", svg);
      });
    };
  })();

  // ── Feature N4: Diff Two Rows ──────────────────────────────────
  (function() {
    // Patch updateSelectionSummary to show Diff button when 2 rows selected
    var _origSelSum4 = updateSelectionSummary;
    updateSelectionSummary = function(f) {
      _origSelSum4(f);
      var existingDiff = document.getElementById("vw-row-diff-btn");
      if (existingDiff) existingDiff.remove();
      if (selectedRows.size !== 2) return;

      var selEl = document.getElementById("vw-footer-selection");
      if (!selEl) return;
      var btn = document.createElement("button");
      btn.id = "vw-row-diff-btn";
      btn.textContent = "Diff Rows";
      btn.style.cssText = "background:var(--vw-accent);color:var(--vw-bg);border:none;border-radius:4px;padding:3px 10px;cursor:pointer;font-size:12px;margin-left:8px;";
      btn.addEventListener("click", function() { showRowDiff(f); });
      selEl.appendChild(btn);
    };

    function showRowDiff(f) {
      var indices = Array.from(selectedRows);
      if (indices.length !== 2) return;
      var rowA = f.parsed.rows[indices[0]];
      var rowB = f.parsed.rows[indices[1]];
      if (!rowA || !rowB) return;

      var existing = document.getElementById("vw-diff-overlay");
      if (existing) existing.remove();

      var overlay = document.createElement("div");
      overlay.id = "vw-diff-overlay";
      overlay.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;z-index:350;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;";

      var panel = document.createElement("div");
      panel.style.cssText = "background:var(--vw-panel);border-radius:12px;padding:20px;max-width:700px;width:90%;max-height:80vh;overflow:auto;box-shadow:0 12px 40px rgba(0,0,0,0.5);font-family:var(--vw-sans);";

      var html = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
        '<span style="font-weight:600;color:var(--vw-accent);font-size:14px">Row Diff: #' + (indices[0] + 1) + ' vs #' + (indices[1] + 1) + '</span>' +
        '<button id="vw-diff-close" style="background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:20px">&times;</button></div>' +
        '<table style="width:100%;border-collapse:collapse;font-size:12px">' +
        '<thead><tr><th style="text-align:left;padding:6px 8px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">Column</th>' +
        '<th style="text-align:left;padding:6px 8px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">Row #' + (indices[0] + 1) + '</th>' +
        '<th style="text-align:left;padding:6px 8px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border)">Row #' + (indices[1] + 1) + '</th></tr></thead><tbody>';

      f.parsed.columns.forEach(function(col, ci) {
        var vA = String(rowA[ci] != null ? rowA[ci] : "");
        var vB = String(rowB[ci] != null ? rowB[ci] : "");
        var differs = vA !== vB;
        var bgStyle = differs ? "background:rgba(251,191,36,0.15)" : "";
        var colorA = differs ? "color:var(--vw-red)" : "color:var(--vw-text)";
        var colorB = differs ? "color:var(--vw-green)" : "color:var(--vw-text)";
        html += '<tr style="' + bgStyle + '">' +
          '<td style="padding:5px 8px;font-weight:600;color:var(--vw-accent);border-bottom:1px solid var(--vw-border);white-space:nowrap">' + escapeHtml(col) + '</td>' +
          '<td style="padding:5px 8px;font-family:var(--vw-mono);font-size:12px;border-bottom:1px solid var(--vw-border);max-width:250px;overflow:hidden;text-overflow:ellipsis;' + colorA + '" title="' + escapeHtml(vA) + '">' + escapeHtml(vA.substring(0, 100)) + '</td>' +
          '<td style="padding:5px 8px;font-family:var(--vw-mono);font-size:12px;border-bottom:1px solid var(--vw-border);max-width:250px;overflow:hidden;text-overflow:ellipsis;' + colorB + '" title="' + escapeHtml(vB) + '">' + escapeHtml(vB.substring(0, 100)) + '</td></tr>';
      });
      html += '</tbody></table>';
      panel.innerHTML = html;
      overlay.appendChild(panel);
      document.body.appendChild(overlay);

      overlay.addEventListener("click", function(e) { if (e.target === overlay) overlay.remove(); });
      document.getElementById("vw-diff-close").addEventListener("click", function() { overlay.remove(); });
      document.addEventListener("keydown", function handler(e) {
        if (e.key === "Escape") { overlay.remove(); document.removeEventListener("keydown", handler); }
      });
    }
  })();

  // ── Feature N5: Enhanced Selection Stats in Footer ─────────────
  // (Already partially implemented above at line ~6033. This extends it to show
  //  stats for ALL numeric columns in the selection, not just the first one.)
  (function() {
    var _origRenderSelStats = renderSelectionStatsBar;
    renderSelectionStatsBar = function(f) {
      var existing = document.getElementById("vw-sel-stats-bar");
      if (existing) existing.remove();
      if (!f || selectedRows.size === 0) return;

      var numCols = [];
      for (var ci = 0; ci < f.parsed.colTypes.length; ci++) {
        if (f.parsed.colTypes[ci] === "num") numCols.push(ci);
      }
      if (numCols.length === 0) return;

      var bar = document.createElement("div");
      bar.id = "vw-sel-stats-bar";
      bar.style.cssText = "display:flex;align-items:center;gap:12px;padding:6px 12px;background:var(--vw-tab-bg);border-top:1px solid var(--vw-border);font-family:var(--vw-mono);font-size:12px;color:var(--vw-text-dim);flex-shrink:0;flex-wrap:wrap;";
      var fmt = function(n) { return n.toLocaleString(undefined, {maximumFractionDigits: 2}); };

      // Show stats for up to 5 numeric columns
      numCols.slice(0, 5).forEach(function(ci) {
        var count = 0, sum = 0, mn = Infinity, mx = -Infinity;
        selectedRows.forEach(function(idx) {
          var v = f.parsed.rows[idx] ? f.parsed.rows[idx][ci] : NaN;
          if (typeof v === "number" && !isNaN(v)) { sum += v; count++; if (v < mn) mn = v; if (v > mx) mx = v; }
        });
        if (count === 0) return;
        bar.innerHTML +=
          '<span style="color:var(--vw-accent);font-weight:600">' + escapeHtml(f.parsed.columns[ci]) + ':</span>' +
          '<span>n=' + count + '</span>' +
          '<span>\u03a3=' + fmt(sum) + '</span>' +
          '<span>\u03bc=' + fmt(sum / count) + '</span>' +
          '<span>[' + fmt(mn) + '\u2013' + fmt(mx) + ']</span>' +
          '<span style="margin-right:8px">|</span>';
      });

      var footer = document.querySelector(".vw-footer");
      if (footer) footer.parentNode.insertBefore(bar, footer);
    };
  })();

  // ── Feature N6: JSON Cell Expander ─────────────────────────────
  (function() {
    function isJsonLike(val) {
      var s = String(val).trim();
      return (s.charAt(0) === "{" || s.charAt(0) === "[") && s.length > 2;
    }

    function tryParseJson(val) {
      try { return JSON.parse(String(val)); } catch(e) { return null; }
    }

    function syntaxHighlight(json) {
      var str = JSON.stringify(json, null, 2);
      return escapeHtml(str)
        .replace(/"([^"]+)":/g, '<span style="color:var(--vw-cyan)">"$1"</span>:')
        .replace(/: "([^"]*)"/g, ': <span style="color:var(--vw-green)">"$1"</span>')
        .replace(/: (\d+\.?\d*)/g, ': <span style="color:var(--vw-amber)">$1</span>')
        .replace(/: (true|false|null)/g, ': <span style="color:var(--vw-accent)">$1</span>');
    }

    function showJsonPopup(x, y, jsonObj) {
      var existing = document.getElementById("vw-json-popup");
      if (existing) existing.remove();

      var popup = document.createElement("div");
      popup.id = "vw-json-popup";
      popup.style.cssText = "position:fixed;z-index:350;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:10px;padding:12px;box-shadow:0 8px 30px rgba(0,0,0,0.4);max-width:500px;max-height:400px;overflow:auto;font-family:var(--vw-mono);font-size:12px;line-height:1.5;";

      popup.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
        '<span style="font-family:var(--vw-sans);font-weight:600;color:var(--vw-accent);font-size:12px">JSON Cell</span>' +
        '<div><button id="vw-json-copy" style="background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:12px;margin-right:6px" title="Copy JSON">Copy</button>' +
        '<button id="vw-json-close" style="background:none;border:none;color:var(--vw-text-muted);cursor:pointer;font-size:16px">&times;</button></div></div>' +
        '<pre style="margin:0;white-space:pre-wrap;word-break:break-all;color:var(--vw-text)">' + syntaxHighlight(jsonObj) + '</pre>';

      document.body.appendChild(popup);
      placePopup(popup, { x: x, y: y }, { maxWidth: 500 });

      document.getElementById("vw-json-close").addEventListener("click", function() { popup.remove(); });
      document.getElementById("vw-json-copy").addEventListener("click", function() {
        navigator.clipboard.writeText(JSON.stringify(jsonObj, null, 2));
        showToast("JSON copied to clipboard");
      });

      // Close on outside click
      setTimeout(function() {
        document.addEventListener("mousedown", function handler(ev) {
          if (!popup.contains(ev.target)) { popup.remove(); document.removeEventListener("mousedown", handler); }
        });
      }, 0);
      document.addEventListener("keydown", function handler(e) {
        if (e.key === "Escape") { popup.remove(); document.removeEventListener("keydown", handler); }
      });
    }

    // Listen for double-click on table cells
    document.addEventListener("dblclick", function(e) {
      if (diffMode) return;
      var td = e.target.closest && e.target.closest("td");
      if (!td) return;
      var table = td.closest(".vw-table");
      if (!table) return;
      var text = td.textContent;
      if (!isJsonLike(text)) return;
      var json = tryParseJson(text);
      if (!json) return;
      e.preventDefault();
      e.stopPropagation();
      showJsonPopup(e.clientX, e.clientY, json);
    });
  })();

  // ── Feature N7: Copy Column Name ───────────────────────────────
  (function() {
    // Add "Copy column name" to the column filter dropdown
    var _origShowColumnFilter7 = showColumnFilter;
    showColumnFilter = function(f, colIndex, colName, anchorEl) {
      _origShowColumnFilter7(f, colIndex, colName, anchorEl);
      var drop = document.getElementById("vw-col-filter");
      if (!drop) return;
      var actionsDiv = drop.querySelectorAll("div")[1];
      if (!actionsDiv || actionsDiv.querySelector(".vw-copy-colname-btn")) return;

      var btn = document.createElement("button");
      btn.className = "vw-copy-colname-btn";
      btn.textContent = "Copy column name";
      btn.style.cssText = "background:none;border:1px solid var(--vw-border);border-radius:4px;padding:2px 8px;color:var(--vw-text);cursor:pointer;font-size:12px;";
      btn.addEventListener("click", function() {
        navigator.clipboard.writeText(colName);
        showToast("Copied: " + colName);
        drop.remove();
      });
      actionsDiv.appendChild(btn);
    };
  })();

  // ── Feature N8: Paste to Filter ────────────────────────────────
  (function() {
    var lastClickedCol = -1;

    // Track last clicked column header or cell
    document.addEventListener("click", function(e) {
      var th = e.target.closest && e.target.closest("th");
      if (th) {
        lastClickedCol = columnOf(th);
        return;
      }
      var td = e.target.closest && e.target.closest("td");
      if (td && td.closest(".vw-table")) {
        lastClickedCol = columnOf(td);
      }
    });

    document.addEventListener("paste", function(e) {
      // Only handle if focus is on table area (not in inputs)
      var active = document.activeElement;
      if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT")) return;

      var f = files[activeTab];
      if (!f || !f.parsed) return;

      var pastedText = (e.clipboardData || window.clipboardData).getData("text");
      if (!pastedText || pastedText.trim().length === 0) return;

      e.preventDefault();
      var col = lastClickedCol >= 0 && lastClickedCol < f.parsed.columns.length ? lastClickedCol : 0;
      var colName = f.parsed.columns[col];

      // Parse values (newline or comma separated)
      var values = pastedText.split(/[\n,]/).map(function(v) { return v.trim(); }).filter(function(v) { return v.length > 0; });
      if (values.length === 0) return;

      // Show confirmation dialog
      var existing = document.getElementById("vw-paste-filter-dlg");
      if (existing) existing.remove();

      var dlg = document.createElement("div");
      dlg.id = "vw-paste-filter-dlg";
      dlg.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:20px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:320px;font-family:var(--vw-sans);font-size:13px;";
      dlg.innerHTML =
        '<div style="font-weight:600;color:var(--vw-accent);margin-bottom:8px">Filter by Pasted Values</div>' +
        '<div style="color:var(--vw-text-dim);font-size:12px;margin-bottom:12px">' +
        'Filter column <b style="color:var(--vw-text)">' + escapeHtml(colName) + '</b> by ' + values.length + ' pasted value' + (values.length > 1 ? 's' : '') + ':</div>' +
        '<div style="max-height:100px;overflow:auto;background:var(--vw-bg);border-radius:6px;padding:6px 8px;font-family:var(--vw-mono);font-size:12px;color:var(--vw-text-dim);margin-bottom:12px">' +
        values.slice(0, 20).map(function(v) { return escapeHtml(v); }).join("<br>") +
        (values.length > 20 ? '<br><span style="color:var(--vw-text-muted)">...and ' + (values.length - 20) + ' more</span>' : '') +
        '</div>' +
        '<div style="display:flex;gap:8px">' +
        '<button id="vw-paste-apply" style="flex:1;background:var(--vw-accent);color:white;border:none;border-radius:6px;padding:6px;cursor:pointer;font-size:12px">Apply Filter</button>' +
        '<button id="vw-paste-cancel" style="background:none;border:1px solid var(--vw-border);border-radius:6px;padding:6px 12px;color:var(--vw-text-dim);cursor:pointer;font-size:12px">Cancel</button></div>';
      document.body.appendChild(dlg);

      document.getElementById("vw-paste-apply").addEventListener("click", function() {
        pushUndo();
        colFilters[col] = new Set(values);
        currentPage = 0;
        _filterCache = null;
        dlg.remove();
        renderView();
        showToast("Filtered " + colName + " by " + values.length + " values");
      });
      document.getElementById("vw-paste-cancel").addEventListener("click", function() { dlg.remove(); });
      document.addEventListener("keydown", function handler(e) {
        if (e.key === "Escape") { dlg.remove(); document.removeEventListener("keydown", handler); }
      });
    });
  })();

  // ── Feature N9: Undo Toast ─────────────────────────────────────
  (function() {
    // Patch popUndo to show toast
    var _origPopUndo = popUndo;
    popUndo = function() {
      if (undoStack.length === 0) {
        showToast("Nothing to undo");
        return;
      }
      _origPopUndo();
      showToast("Undo: restored previous state");
    };

    // Patch pushUndo to show subtle hint (only after user edits, not sort/filter)
    var _origPushUndo = pushUndo;
    var pushCount = 0;
    pushUndo = function() {
      _origPushUndo();
      pushCount++;
      // Only show hint on first few pushes to avoid noise
      if (pushCount <= 3) {
        // Don't show toast for pushUndo to avoid clutter; just let the undo toast be informative
      }
    };
  })();

  // ── Feature N10: Data Quality Badge (all formats) ──────────────
  (function() {
    function computeQuality(f) {
      if (f._qualityBadge) return f._qualityBadge;
      if (!f.parsed || !f.parsed.rows || f.parsed.rows.length === 0) {
        f._qualityBadge = { score: 0, label: "N/A", color: "var(--vw-text-muted)" };
        return f._qualityBadge;
      }

      var totalCells = 0, nonEmpty = 0, validNums = 0, numCells = 0;
      var sampleSize = Math.min(f.parsed.rows.length, 5000);
      var idCols = []; // columns that might be IDs (first text column)

      f.parsed.columns.forEach(function(col, ci) {
        if (f.parsed.colTypes[ci] === "str" && /^(id|name|sample|accession)/i.test(col)) idCols.push(ci);
      });

      for (var ri = 0; ri < sampleSize; ri++) {
        for (var ci = 0; ci < f.parsed.columns.length; ci++) {
          totalCells++;
          var val = f.parsed.rows[ri][ci];
          var s = String(val != null ? val : "").trim();
          if (s !== "" && s !== "." && s !== "NA" && s !== "N/A") nonEmpty++;
          if (f.parsed.colTypes[ci] === "num") {
            numCells++;
            if (typeof val === "number" && !isNaN(val)) validNums++;
          }
        }
      }

      var completeness = totalCells > 0 ? nonEmpty / totalCells : 0;
      var validity = numCells > 0 ? validNums / numCells : 1;

      // Uniqueness of ID columns
      var uniqueness = 1;
      if (idCols.length > 0) {
        var idCol = idCols[0];
        var seen = new Set();
        var total = 0;
        for (var ri = 0; ri < sampleSize; ri++) {
          seen.add(String(f.parsed.rows[ri][idCol]));
          total++;
        }
        uniqueness = total > 0 ? seen.size / total : 1;
      }

      var score = Math.round((completeness * 0.4 + validity * 0.35 + uniqueness * 0.25) * 100);
      var label, color;
      if (score >= 90) { label = "Excellent"; color = "var(--vw-green)"; }
      else if (score >= 75) { label = "Good"; color = "var(--vw-cyan)"; }
      else if (score >= 50) { label = "Fair"; color = "var(--vw-amber)"; }
      else { label = "Poor"; color = "var(--vw-red, #f87171)"; }

      f._qualityBadge = {
        score: score, label: label, color: color,
        detail: "Completeness: " + Math.round(completeness * 100) + "%, Validity: " + Math.round(validity * 100) + "%, Uniqueness: " + Math.round(uniqueness * 100) + "%"
      };
      return f._qualityBadge;
    }

    // Add quality badge to tab tooltips on hover
    document.addEventListener("mouseover", function(e) {
      var tab = e.target.closest && e.target.closest(".vw-tab");
      if (!tab) return;
      var tabIdx = Array.from(tab.parentElement.children).indexOf(tab);
      // Adjust for add-tab button
      var adjustedIdx = tabIdx;
      if (adjustedIdx < 0 || adjustedIdx >= files.length) return;
      var f = files[adjustedIdx];
      if (!f || !f.parsed) return;

      var q = computeQuality(f);
      if (tab.title && tab.title.indexOf("Quality:") !== -1) return; // already has badge
      var existing = tab.title || "";
      tab.title = existing + (existing ? "\n" : "") + "Quality: " + q.score + "% (" + q.label + ") \u2014 " + q.detail;
    });
  })();

  // ── Feature: Copy as BioLang Button ─────────────────────────────
  (function() {
    // The code comes from the same description of the view as the table.
    function generateBioLangSnippet(f) {
      return core.bioLangFromView(describeView(f));
    }

    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (!rightGroup) return;

    var blBtn = document.createElement("button");
    blBtn.className = "vw-tbtn";
    // "BioLang" is the console view; this copies code for the view shown
    blBtn.textContent = "Copy .bl";
    blBtn.title = "Copy BioLang code that gives the records shown";
    blBtn.id = "vw-biolang-btn";
    blBtn.addEventListener("click", function() {
      var f = files[activeTab];
      if (!f) { showToast("No file open"); return; }
      var made = generateBioLangSnippet(f);
      if (!made.code) { showToast(made.notes[0] || "No BioLang for this file"); return; }
      var said = made.notes.length
        ? "BioLang copied; it does not reproduce: " + made.notes.join("; ")
        : "BioLang copied: it gives the records shown, in this order";
      navigator.clipboard.writeText(made.code).then(function() {
        showToast(said);
      }, function() {
        askUser({ title: "Copy this BioLang code", hint: "The clipboard could not be reached: select the code and copy it.", value: made.code, multiline: true, readonly: true, ok: "Done" }, function() {});
      });
    });
    rightGroup.insertBefore(blBtn, rightGroup.firstChild);
  })();

  // ── Feature: Sequence Motif Search Button ───────────────────────
  (function() {
    function showMotifResults(results, motif, f) {
      var existing = document.getElementById("vw-motif-results");
      if (existing) existing.remove();

      var overlay = document.createElement("div");
      overlay.id = "vw-motif-results";
      overlay.style.cssText = "position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:300;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,0.5);width:420px;max-height:500px;display:flex;flex-direction:column;font-family:var(--vw-sans);";

      // Header
      var header = document.createElement("div");
      header.style.cssText = "display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-shrink:0;";
      header.innerHTML =
        '<span style="font-weight:600;color:var(--vw-accent);font-size:13px">Motif: ' + escapeHtml(motif) + ' \u2014 ' + (results.more ? 'the first ' + results.length.toLocaleString() + ' matches (there are more)' : results.length + ' match' + (results.length !== 1 ? 'es' : '')) + '</span>' +
        '<span style="cursor:pointer;color:var(--vw-text-dim);font-size:16px" id="vw-motif-close">&times;</span>';
      overlay.appendChild(header);

      if (results.length === 0) {
        var empty = document.createElement("div");
        empty.style.cssText = "padding:20px;text-align:center;color:var(--vw-text-dim);font-size:13px;";
        empty.textContent = "No matches found for \"" + motif + "\"";
        overlay.appendChild(empty);
      } else {
        // Column headers
        var colHeader = document.createElement("div");
        colHeader.style.cssText = "display:flex;padding:4px 6px;font-size:12px;color:var(--vw-text-dim);border-bottom:1px solid var(--vw-border);flex-shrink:0;font-weight:600;";
        colHeader.innerHTML =
          '<span style="width:50px">Row</span>' +
          '<span style="width:70px">Position</span>' +
          '<span style="flex:1">Match</span>' +
          '<span style="width:120px;text-align:right">Context</span>';
        overlay.appendChild(colHeader);

        // Scrollable list
        var list = document.createElement("div");
        list.style.cssText = "overflow-y:auto;flex:1;";

        var nameCol = -1;
        var idCols = ["id", "name", "header", "ID"];
        for (var ic = 0; ic < idCols.length; ic++) {
          var idx = f.parsed.columns.indexOf(idCols[ic]);
          if (idx >= 0) { nameCol = idx; break; }
        }

        var maxShow = Math.min(results.length, 200);
        for (var ri = 0; ri < maxShow; ri++) {
          var r = results[ri];
          var row = document.createElement("div");
          row.style.cssText = "display:flex;padding:4px 6px;font-size:12px;border-bottom:1px solid var(--vw-border);cursor:pointer;align-items:center;";
          row.dataset.rowIdx = r.row;

          var rowLabel = nameCol >= 0 ? String(f.parsed.rows[r.row][nameCol]).substring(0, 15) : String(r.row + 1);
          var seqStr = String(f.parsed.rows[r.row][r.seqCol]);
          var ctxStart = Math.max(0, r.position - 5);
          var ctxEnd = Math.min(seqStr.length, r.position + r.match.length + 5);
          var context = (ctxStart > 0 ? "\u2026" : "") +
            escapeHtml(seqStr.substring(ctxStart, r.position)) +
            '<span style="color:var(--vw-accent);font-weight:700">' + escapeHtml(r.match) + '</span>' +
            escapeHtml(seqStr.substring(r.position + r.match.length, ctxEnd)) +
            (ctxEnd < seqStr.length ? "\u2026" : "");

          row.innerHTML =
            '<span style="width:50px;color:var(--vw-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="Row ' + (r.row + 1) + '">' + escapeHtml(rowLabel) + '</span>' +
            '<span style="width:70px;color:var(--vw-text-muted);font-family:var(--vw-mono);font-size:12px">' + (r.position + 1) + '</span>' +
            '<span style="flex:1;font-family:var(--vw-mono);font-size:12px;color:var(--vw-text)">' + escapeHtml(r.match) + '</span>' +
            '<span style="width:120px;text-align:right;font-family:var(--vw-mono);font-size:12px;color:var(--vw-text-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + context + '</span>';

          row.addEventListener("mouseenter", function() { this.style.background = "var(--vw-row-hover)"; });
          row.addEventListener("mouseleave", function() { this.style.background = ""; });

          (function(rowIdx) {
            row.addEventListener("click", function() {
              overlay.remove();
              // Navigate to the row's page and highlight it
              var filtered = getFilteredRows(f);
              for (var fi = 0; fi < filtered.length; fi++) {
                if (filtered[fi].idx === rowIdx) {
                  currentPage = Math.floor(fi / pageSize);
                  renderView();
                  setTimeout(function() {
                    var pageRow = fi % pageSize;
                    var trs = contentEl.querySelectorAll(".vw-table tbody tr:not(.vw-group-row)");
                    if (trs[pageRow]) {
                      trs[pageRow].style.outline = "2px solid var(--vw-accent)";
                      trs[pageRow].scrollIntoView({ block: "center" });
                      setTimeout(function() { trs[pageRow].style.outline = ""; }, 3000);
                    }
                  }, 100);
                  break;
                }
              }
            });
          })(r.row);

          list.appendChild(row);
        }

        if (results.length > maxShow) {
          var more = document.createElement("div");
          more.style.cssText = "padding:6px;font-size:12px;color:var(--vw-text-dim);text-align:center;";
          more.textContent = "... and " + (results.length - maxShow) + " more matches";
          list.appendChild(more);
        }

        overlay.appendChild(list);
      }

      // Summary stats
      var summary = document.createElement("div");
      summary.style.cssText = "margin-top:8px;padding-top:8px;border-top:1px solid var(--vw-border);font-size:12px;color:var(--vw-text-dim);flex-shrink:0;";
      var uniqueRows = new Set(results.map(function(r) { return r.row; }));
      summary.textContent = results.length + " matches across " + uniqueRows.size + " sequence" + (uniqueRows.size !== 1 ? "s" : "");
      overlay.appendChild(summary);

      document.body.appendChild(overlay);

      document.getElementById("vw-motif-close").addEventListener("click", function() { overlay.remove(); });
      function closeOverlay(ev) {
        if (!overlay.contains(ev.target)) { overlay.remove(); document.removeEventListener("mousedown", closeOverlay); }
      }
      setTimeout(function() { document.addEventListener("mousedown", closeOverlay); }, 0);
    }

    // Patch updateToolbar to show/hide motif search button
    var prevUpdateToolbar = updateToolbar;
    updateToolbar = function() {
      prevUpdateToolbar();
      var f = files[activeTab];
      var btn = document.getElementById("vw-motif-search-btn");
      if (!btn) return;
      if (f && (f.parsed.format === "fasta" || f.parsed.format === "fastq")) {
        btn.style.display = "";
      } else {
        btn.style.display = "none";
      }
    };

    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (!rightGroup) return;

    var motifSearchBtn = document.createElement("button");
    motifSearchBtn.className = "vw-tbtn";
    motifSearchBtn.textContent = "Motif";
    motifSearchBtn.title = "Search for DNA motif across all sequences";
    motifSearchBtn.id = "vw-motif-search-btn";
    motifSearchBtn.style.display = "none";
    motifSearchBtn.addEventListener("click", function() {
      var f = files[activeTab];
      if (!f) return;
      askUser({
        title: "Search for a motif",
        label: "Motif",
        value: lastMotif,
        placeholder: "GAATTC",
        hint: "Letters, or a pattern such as GA[AT]TTC (A or T in the middle). Case does not matter.",
        ok: "Search",
        check: function(value) {
          try { new RegExp(value); return null; } catch (e) { return "This is not a pattern BioPeek can search for: " + e.message; }
        }
      }, function(motif) {
        lastMotif = motif;
        searchMotif(f, motif);
      });
    });
    var lastMotif = "";
    function searchMotif(f, motif) {

      // Find sequence columns
      var seqCols = [];
      if (f.parsed.colTypes) {
        f.parsed.colTypes.forEach(function(t, i) {
          if (t === "seq" || t === "pseq") seqCols.push(i);
        });
      }
      if (seqCols.length === 0) {
        var seqNames = ["sequence", "seq", "SEQ", "SEQUENCE"];
        for (var si = 0; si < seqNames.length; si++) {
          var idx = f.parsed.columns.indexOf(seqNames[si]);
          if (idx >= 0) { seqCols.push(idx); break; }
        }
      }
      if (seqCols.length === 0) {
        showToast("No sequence column found");
        return;
      }

      // The pattern as typed ("gi" already ignores case; upper-casing it
      // would turn \d into \D). At most MAX_MOTIF_MATCHES are listed: "A" in
      // a chromosome would otherwise make millions.
      var MAX_MOTIF_MATCHES = 10000;
      var results = [];
      results.more = false;
      try {
        var re = new RegExp(motif, "gi");
        var rows = f.parsed.rows;
        search: for (var i = 0; i < rows.length; i++) {
          for (var sc = 0; sc < seqCols.length; sc++) {
            var seq = String(rows[i][seqCols[sc]] == null ? "" : rows[i][seqCols[sc]]).toUpperCase();
            re.lastIndex = 0;
            var match;
            while ((match = re.exec(seq)) !== null) {
              if (results.length >= MAX_MOTIF_MATCHES) { results.more = true; break search; }
              results.push({ row: i, position: match.index, match: match[0], seqCol: seqCols[sc] });
              if (match[0].length === 0) { re.lastIndex++; }
            }
          }
        }
      } catch (e) {
        showToast("This is not a pattern BioPeek can search for: " + e.message);
        return;
      }

      showMotifResults(results, motif, f);
    }
    rightGroup.insertBefore(motifSearchBtn, rightGroup.firstChild);
  })();

  // ── Feature 21: FASTQ QC Summary Panel ──────────────────────────
  (function() {
    var qcBtn = document.createElement("button");
    qcBtn.className = "vw-tbtn";
    qcBtn.innerHTML = "\u2695 QC";
    qcBtn.title = "FASTQ quality control summary";
    qcBtn.id = "vw-fastq-qc-btn";
    qcBtn.style.display = "none";
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(qcBtn, rightGroup.firstChild);

    qcBtn.addEventListener("click", function() {
      var existing = document.getElementById("vw-fastq-qc-panel");
      if (existing) { existing.remove(); return; }
      var f = files[activeTab];
      if (!f || f.parsed.format !== "fastq") return;

      var rows = f.parsed.rows;
      var stats = f.parsed.stats || {};
      var quality = fastqQualityOf(rows);
      var quals = quality.means;
      var lens = rows.map(function(r) { return r[1]; });
      var totalBases = lens.reduce(function(a, b) { return a + b; }, 0);

      // GC content of every read loaded: G and C of the A, C, G and T, as
      // FastQC's %GC counts (N is not a base of either kind)
      var gcSum = 0, gcTotal = 0;
      for (var i = 0; i < rows.length; i++) {
        var seq = String(rows[i][3] || "");
        for (var j = 0; j < seq.length; j++) {
          var ch = seq.charCodeAt(j) | 32; // lower case
          if (ch === 103 || ch === 99) { gcSum++; gcTotal++; }
          else if (ch === 97 || ch === 116) gcTotal++;
        }
      }
      var gcPct = gcTotal > 0 ? (gcSum / gcTotal * 100).toFixed(1) : "N/A";

      // Per base (the usual Q20 / Q30) and per read (mean quality)
      var q30Pct = quality.q30Bases.replace("%", "");

      // Median of the reads' mean qualities (the mean of the middle two when
      // there is an even number of reads)
      var medianQ = median(quals).toFixed(1);

      // N50 read length
      var sortedLens = lens.slice().sort(function(a, b) { return b - a; });
      var cumLen = 0, n50 = 0, halfTotal = totalBases / 2;
      for (var i = 0; i < sortedLens.length; i++) {
        cumLen += sortedLens[i];
        if (cumLen >= halfTotal) { n50 = sortedLens[i]; break; }
      }

      // Build read-length histogram as inline SVG
      var histBins = 20;
      var minLen = safeMin(lens), maxLen = safeMax(lens);
      var binWidth = maxLen > minLen ? (maxLen - minLen) / histBins : 1;
      var bins = new Array(histBins).fill(0);
      for (var i = 0; i < lens.length; i++) {
        var bi = Math.min(Math.floor((lens[i] - minLen) / binWidth), histBins - 1);
        bins[bi]++;
      }
      var maxBin = safeMax(bins) || 1;
      var svgW = 320, svgH = 80, barW = svgW / histBins;
      var histSvg = '<svg width="' + svgW + '" height="' + (svgH + 16) + '" style="display:block;margin:8px 0">';
      for (var i = 0; i < histBins; i++) {
        var bh = (bins[i] / maxBin) * svgH;
        histSvg += '<rect x="' + (i * barW) + '" y="' + (svgH - bh) + '" width="' + (barW - 1) + '" height="' + bh + '" fill="#60a5fa" rx="1"/>';
      }
      histSvg += '<text x="0" y="' + (svgH + 12) + '" fill="#94a3b8" font-size="9" font-family="var(--vw-mono)">' + minLen + ' bp</text>';
      histSvg += '<text x="' + svgW + '" y="' + (svgH + 12) + '" fill="#94a3b8" font-size="9" font-family="var(--vw-mono)" text-anchor="end">' + maxLen + ' bp</text>';
      histSvg += '</svg>';

      // QC verdict
      var verdict = "PASS", verdictColor = "var(--vw-green)";
      var meanQ = parseFloat(stats["Mean quality"] || 0);
      if (parseFloat(q30Pct) < 60 || meanQ < 20) { verdict = "FAIL"; verdictColor = "var(--vw-red, #f87171)"; }
      else if (parseFloat(q30Pct) < 80 || meanQ < 25) { verdict = "WARN"; verdictColor = "var(--vw-amber, #fbbf24)"; }

      var panel = document.createElement("div");
      panel.id = "vw-fastq-qc-panel";
      panel.style.cssText = "position:absolute;top:40px;right:10px;z-index:9000;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:10px;padding:16px 20px;box-shadow:0 8px 32px rgba(0,0,0,0.4);font-family:var(--vw-sans);max-width:380px;";
      panel.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
        '<span style="font-weight:600;font-size:14px;color:var(--vw-text)">FASTQ QC Summary</span>' +
        '<span style="font-weight:700;font-size:13px;color:' + verdictColor + ';border:1px solid ' + verdictColor + ';border-radius:4px;padding:2px 8px">' + verdict + '</span>' +
        '</div>' +
        '<table style="width:100%;font-size:12px;border-collapse:collapse;color:var(--vw-text)">' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Total reads</td><td style="text-align:right;font-family:var(--vw-mono)">' + rows.length.toLocaleString() + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Total bases</td><td style="text-align:right;font-family:var(--vw-mono)">' + totalBases.toLocaleString() + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Mean length</td><td style="text-align:right;font-family:var(--vw-mono)">' + (rows.length ? Math.round(totalBases / rows.length) : 0) + ' bp</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">N50</td><td style="text-align:right;font-family:var(--vw-mono)">' + n50.toLocaleString() + ' bp</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Mean quality</td><td style="text-align:right;font-family:var(--vw-mono)">Q' + (stats["Mean quality"] || "0") + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Median quality</td><td style="text-align:right;font-family:var(--vw-mono)">Q' + medianQ + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Q20 bases</td><td style="text-align:right;font-family:var(--vw-mono)">' + quality.q20Bases + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Q30 bases</td><td style="text-align:right;font-family:var(--vw-mono)">' + quality.q30Bases + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">Reads with mean Q30+</td><td style="text-align:right;font-family:var(--vw-mono)">' + quality.q30Reads + '</td></tr>' +
        '<tr><td style="padding:3px 0;color:var(--vw-text-dim)">GC content</td><td style="text-align:right;font-family:var(--vw-mono)">' + gcPct + '%</td></tr>' +
        '</table>' +
        (f.truncated || f.parsed._streaming ? '<div style="margin-top:6px;font-size:11px;color:var(--vw-text-muted)">These figures cover the ' + rows.length.toLocaleString() + ' reads loaded, not the whole file.</div>' : '') +
        '<div style="margin-top:10px;font-size:12px;font-weight:600;color:var(--vw-text-dim)">Read Length Distribution</div>' +
        histSvg +
        '<button id="vw-fastq-qc-close" style="position:absolute;top:8px;right:10px;background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:16px">&times;</button>';

      // Insert relative to toolbar
      var toolbar = document.getElementById("vw-toolbar");
      if (toolbar && toolbar.parentNode) {
        toolbar.parentNode.style.position = "relative";
        toolbar.parentNode.appendChild(panel);
      } else {
        document.body.appendChild(panel);
      }

      document.getElementById("vw-fastq-qc-close").addEventListener("click", function() { panel.remove(); });
      // Close on outside click
      setTimeout(function() {
        document.addEventListener("click", function handler(e) {
          if (!panel.contains(e.target) && e.target !== qcBtn) {
            panel.remove();
            document.removeEventListener("click", handler);
          }
        });
      }, 100);
    });

    // Show/hide QC button based on format — patch updateToolbar
    var _origUpdateToolbarQC = updateToolbar;
    updateToolbar = function() {
      _origUpdateToolbarQC();
      var f = files[activeTab];
      qcBtn.style.display = (f && f.parsed && f.parsed.format === "fastq") ? "" : "none";
    };
  })();

  // ── Feature 22: VCF Variant Density Panel ──────────────────────────
  (function() {
    var densBtn = document.createElement("button");
    densBtn.className = "vw-tbtn";
    densBtn.innerHTML = "\u2593 Density";
    densBtn.title = "Variant density per chromosome";
    densBtn.id = "vw-vcf-density-btn";
    densBtn.style.display = "none";
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(densBtn, rightGroup.firstChild);

    densBtn.addEventListener("click", function() {
      var existing = document.getElementById("vw-vcf-density-panel");
      if (existing) { existing.remove(); return; }
      var f = files[activeTab];
      if (!f || f.parsed.format !== "vcf") return;

      // Count variants per chromosome
      var chromCol = f.parsed.columns.indexOf("CHROM");
      if (chromCol < 0) chromCol = 0;
      var chromCounts = {};
      f.parsed.rows.forEach(function(r) {
        var c = String(r[chromCol] || "");
        if (c && c !== ".") chromCounts[c] = (chromCounts[c] || 0) + 1;
      });

      // Sort chromosomes naturally
      var entries = Object.entries(chromCounts).sort(function(a, b) {
        var na = a[0].replace(/^chr/i, ""), nb = b[0].replace(/^chr/i, "");
        var ia = parseInt(na), ib = parseInt(nb);
        if (!isNaN(ia) && !isNaN(ib)) return ia - ib;
        if (!isNaN(ia)) return -1;
        if (!isNaN(ib)) return 1;
        return na.localeCompare(nb);
      }).slice(0, 30);

      var maxCount = safeMax(entries.map(function(e) { return e[1]; })) || 1;
      var totalVariants = f.parsed.rows.length;

      // Build inline SVG horizontal bar chart
      var barH = 18, gap = 3, labelW = 65, valueW = 50;
      var chartW = 360, chartAreaW = chartW - labelW - valueW;
      var svgH = entries.length * (barH + gap) + 10;
      var colors = ["#7c3aed", "#a78bfa", "#6d28d9", "#8b5cf6", "#c4b5fd"];

      var svgParts = ['<svg width="' + chartW + '" height="' + svgH + '" style="display:block">'];
      entries.forEach(function(entry, i) {
        var y = i * (barH + gap) + 5;
        var bw = (entry[1] / maxCount) * chartAreaW;
        var pct = (entry[1] / totalVariants * 100).toFixed(1);
        var color = colors[i % colors.length];
        svgParts.push('<text x="' + (labelW - 4) + '" y="' + (y + barH / 2 + 4) + '" fill="#94a3b8" font-size="10" text-anchor="end" font-family="var(--vw-mono)">' + escapeHtml(entry[0]) + '</text>');
        svgParts.push('<rect x="' + labelW + '" y="' + y + '" width="' + bw + '" height="' + barH + '" fill="' + color + '" rx="3" opacity="0.85"/>');
        svgParts.push('<text x="' + (labelW + chartAreaW + 4) + '" y="' + (y + barH / 2 + 4) + '" fill="#c0caf5" font-size="10" font-family="var(--vw-mono)">' + entry[1].toLocaleString() + ' (' + pct + '%)</text>');
      });
      svgParts.push('</svg>');

      var panel = document.createElement("div");
      panel.id = "vw-vcf-density-panel";
      panel.style.cssText = "position:absolute;top:40px;right:10px;z-index:9000;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:10px;padding:16px 20px;box-shadow:0 8px 32px rgba(0,0,0,0.4);font-family:var(--vw-sans);max-height:80vh;overflow-y:auto;";
      panel.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">' +
        '<span style="font-weight:600;font-size:14px;color:var(--vw-text)">Variant Density</span>' +
        '<span style="font-size:12px;color:var(--vw-text-dim)">' + totalVariants.toLocaleString() + ' total across ' + entries.length + ' chromosomes</span>' +
        '</div>' +
        svgParts.join("") +
        '<button id="vw-density-close" style="position:absolute;top:8px;right:10px;background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:16px">&times;</button>';

      var toolbar = document.getElementById("vw-toolbar");
      if (toolbar && toolbar.parentNode) {
        toolbar.parentNode.style.position = "relative";
        toolbar.parentNode.appendChild(panel);
      } else {
        document.body.appendChild(panel);
      }

      document.getElementById("vw-density-close").addEventListener("click", function() { panel.remove(); });
      setTimeout(function() {
        document.addEventListener("click", function handler(e) {
          if (!panel.contains(e.target) && e.target !== densBtn) {
            panel.remove();
            document.removeEventListener("click", handler);
          }
        });
      }, 100);
    });

    // Show/hide Density button based on format — patch updateToolbar
    var _origUpdateToolbarDens = updateToolbar;
    updateToolbar = function() {
      _origUpdateToolbarDens();
      var f = files[activeTab];
      densBtn.style.display = (f && f.parsed && f.parsed.format === "vcf") ? "" : "none";
    };
  })();

  // ── Feature: VCF FILTER Pie Chart ──────────────────────────────
  (function() {
    var filterBtn = document.createElement("button");
    filterBtn.className = "vw-tbtn";
    filterBtn.innerHTML = "\u25D4 Filters";
    filterBtn.title = "FILTER value breakdown (PASS/FAIL pie chart)";
    filterBtn.id = "vw-vcf-filter-btn";
    filterBtn.style.display = "none";
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (rightGroup) rightGroup.insertBefore(filterBtn, rightGroup.firstChild);

    filterBtn.addEventListener("click", function() {
      var existing = document.getElementById("vw-vcf-filter-panel");
      if (existing) { existing.remove(); return; }
      var f = files[activeTab];
      if (!f || f.parsed.format !== "vcf") return;

      var filterIdx = f.parsed.columns.indexOf("FILTER");
      if (filterIdx < 0) { showToast("No FILTER column found"); return; }

      // Count FILTER values
      var filterCounts = {};
      f.parsed.rows.forEach(function(r) {
        var v = String(r[filterIdx] || ".");
        filterCounts[v] = (filterCounts[v] || 0) + 1;
      });
      var total = f.parsed.rows.length;
      var entries = Object.entries(filterCounts).sort(function(a, b) { return b[1] - a[1]; });

      // Build SVG donut chart
      var svgSize = 160, cx = svgSize / 2, cy = svgSize / 2, radius = 55, innerR = 32;
      var pieColors = { "PASS": "#34d399", ".": "#94a3b8" };
      var failColors = ["#f87171", "#fbbf24", "#fb923c", "#a78bfa", "#60a5fa", "#e879f9"];
      var failIdx = 0;
      entries.forEach(function(e) {
        if (!pieColors[e[0]]) {
          pieColors[e[0]] = failColors[failIdx % failColors.length];
          failIdx++;
        }
      });

      var svgParts = ['<svg width="' + svgSize + '" height="' + svgSize + '" viewBox="0 0 ' + svgSize + ' ' + svgSize + '">'];
      var startAngle = -Math.PI / 2;
      entries.forEach(function(entry) {
        var sliceAngle = (entry[1] / total) * 2 * Math.PI;
        if (sliceAngle < 0.001) return;
        var endAngle = startAngle + sliceAngle;
        var d = donutSlicePath(cx, cy, radius, innerR, startAngle, endAngle);
        svgParts.push('<path d="' + d + '" fill="' + (pieColors[entry[0]] || "#94a3b8") + '" opacity="0.9"/>');
        startAngle = endAngle;
      });
      // Center label
      svgParts.push('<text x="' + cx + '" y="' + (cy - 4) + '" text-anchor="middle" fill="#e2e8f0" font-size="18" font-weight="700" font-family="var(--vw-mono)">' + total.toLocaleString() + '</text>');
      svgParts.push('<text x="' + cx + '" y="' + (cy + 12) + '" text-anchor="middle" fill="#94a3b8" font-size="10" font-family="var(--vw-sans)">variants</text>');
      svgParts.push('</svg>');

      // Build legend
      var legendParts = [];
      entries.forEach(function(entry) {
        var pct = (entry[1] / total * 100).toFixed(1);
        legendParts.push('<div style="display:flex;align-items:center;gap:6px;padding:2px 0">' +
          '<span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:' + (pieColors[entry[0]] || "#94a3b8") + '"></span>' +
          '<span style="color:var(--vw-text);font-size:12px;font-family:var(--vw-mono)">' + escapeHtml(entry[0]) + '</span>' +
          '<span style="color:var(--vw-text-dim);font-size:12px;margin-left:auto">' + entry[1].toLocaleString() + ' (' + pct + '%)</span></div>');
      });

      var panel = document.createElement("div");
      panel.id = "vw-vcf-filter-panel";
      panel.style.cssText = "position:absolute;top:40px;right:10px;z-index:9000;background:var(--vw-panel);border:1px solid var(--vw-border);border-radius:10px;padding:16px 20px;box-shadow:0 8px 32px rgba(0,0,0,0.4);font-family:var(--vw-sans);max-width:320px;";
      panel.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">' +
        '<span style="font-weight:600;font-size:14px;color:var(--vw-text)">FILTER Breakdown</span>' +
        '<button id="vw-vcf-filter-close" style="background:none;border:none;color:var(--vw-text-dim);cursor:pointer;font-size:16px">&times;</button></div>' +
        '<div style="display:flex;align-items:center;gap:16px">' +
        '<div>' + svgParts.join("") + '</div>' +
        '<div style="flex:1">' + legendParts.join("") + '</div></div>';

      var toolbar = document.getElementById("vw-toolbar");
      if (toolbar && toolbar.parentNode) {
        toolbar.parentNode.style.position = "relative";
        toolbar.parentNode.appendChild(panel);
      } else {
        document.body.appendChild(panel);
      }

      document.getElementById("vw-vcf-filter-close").addEventListener("click", function() { panel.remove(); });
      setTimeout(function() {
        document.addEventListener("click", function handler(e) {
          if (!panel.contains(e.target) && e.target !== filterBtn) {
            panel.remove();
            document.removeEventListener("click", handler);
          }
        });
      }, 100);
    });

    // Show/hide Filters button based on format — patch updateToolbar
    var _origUpdateToolbarFilter = updateToolbar;
    updateToolbar = function() {
      _origUpdateToolbarFilter();
      var f = files[activeTab];
      filterBtn.style.display = (f && f.parsed && f.parsed.format === "vcf") ? "" : "none";
    };
  })();


  // ── Examples on the start screen ───────────────────────────────────
  // For a first look without a file of one's own. Small, but shaped like
  // real data: the VCF has SNPs, insertions, deletions and a multi-allelic
  // site on several chromosomes, and some records fail FILTER.
  var EXAMPLE_FILES = {
    vcf: { name: "example-variants.vcf", text: "##fileformat=VCFv4.2\n##reference=GRCh38\n##contig=<ID=chr7,length=159345973,assembly=GRCh38>\n##contig=<ID=chr12,length=133275309,assembly=GRCh38>\n##contig=<ID=chr13,length=114364328,assembly=GRCh38>\n##contig=<ID=chr17,length=83257441,assembly=GRCh38>\n##contig=<ID=chr19,length=58617616,assembly=GRCh38>\n##contig=<ID=chrX,length=156040895,assembly=GRCh38>\n##INFO=<ID=DP,Number=1,Type=Integer,Description=\"Read depth\">\n##INFO=<ID=AF,Number=A,Type=Float,Description=\"Allele frequency\">\n##INFO=<ID=GENE,Number=1,Type=String,Description=\"Gene\">\n##FILTER=<ID=LowQual,Description=\"Quality below 50\">\n##FORMAT=<ID=GT,Number=1,Type=String,Description=\"Genotype\">\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tSAMPLE1\nchr7\t55174772\t.\tGGAATTAAGAGAAGCAACATC\tG\t640\tPASS\tDP=187;AF=0.41;GENE=EGFR\tGT\t0/1\nchr7\t55181378\trs121434568\tC\tT\t812\tPASS\tDP=212;AF=0.48;GENE=EGFR\tGT\t0/1\nchr12\t25245350\trs121913529\tC\tA\t905\tPASS\tDP=240;AF=0.52;GENE=KRAS\tGT\t0/1\nchr13\t32340300\trs80359550\tGT\tG\t388\tPASS\tDP=96;AF=0.47;GENE=BRCA2\tGT\t0/1\nchr17\t7674220\trs28934576\tC\tT\t702\tPASS\tDP=176;AF=0.88;GENE=TP53\tGT\t1/1\nchr17\t43057062\t.\tT\tTG\t41\tLowQual\tDP=14;AF=0.21;GENE=BRCA1\tGT\t0/1\nchr17\t43094464\trs80357906\tC\tCT\t455\tPASS\tDP=121;AF=0.46;GENE=BRCA1\tGT\t0/1\nchr19\t44908684\trs429358\tT\tC\t530\tPASS\tDP=150;AF=0.50;GENE=APOE\tGT\t0/1\nchr19\t44908822\trs7412\tC\tT\t36\tLowQual\tDP=9;AF=0.33;GENE=APOE\tGT\t0/1\nchrX\t31119219\t.\tA\tAT,ATT\t210\tPASS\tDP=63;AF=0.30,0.12;GENE=DMD\tGT\t1/2\n" },
    fastq: { name: "example-reads.fastq", text: "@read1 run=demo lane=1\nGGGTAATCATGGAAAGTTAACTTAGCGGCAGCCTAGTCGAGCTCCTGTCTATAACGGCCT\n+\nEIEGHBAADE@BDC>BBB?@>>?>=?<==9<:89<:88:759775537344336455011\n@read2 run=demo lane=1\nTGCTCTACATGAGTGTCACGGCAGGGTCTTAATATAAGGTTCGGAAACACTGCTAGAAGT\n+\nHHFEFFBADAACD@?@BB>?BB?<?;=?:;:=;::8:86665744693456263401122\n@read3 run=demo lane=1\nTAGTGTTTTGGGTTAAAATTTGGAACGGTTGATATGCAGGCTACTAGGATGGGTATTACG\n+\nFGEHFCDFE@@??DAA?@A??<>=<<@=?<9;<9<;7:875:794458686644253350\n@read4 run=demo lane=1\nTAACTGGCACAGTAACACTGGAGGGAAAGCTCTATATTTGTCTAGCTTCTCCTGCGAGGC\n+\nFGCFBEBCDAEDDDAA>>A=?<<@><;::999<:8<9::86;66877734264552114.\n@read5 run=demo lane=1\nCCAAGGTCGGAACCTGCGGCCATTGACCCTAAGCAGACCCCGGCATGACGACTTGAAGCT\n+\nCCGCCGEDDD@ADD@?C@@>B>;?=>;:>;:<<;:9;7967:7:5737775753312343\n@read6 run=demo lane=1\nCGACGACCAACCCGTGTTAAGTGGAACGATCCGCAAGGCGGGGGCGTTCTCATTTTTTGG\n+\nEFGDCBCBCBBC@D?@A==?A>>;;??=:::::8::9:;66:687438652456410440\n" },
    bed: { name: "example-exons.bed", text: "track name=cancer_exons description=\"Exons of common cancer genes (GRCh38)\"\nchr7\t55019017\t55019365\tEGFR_exon1\t0\t+\nchr7\t55181293\t55181478\tEGFR_exon20\t0\t+\nchr12\t25245274\t25245395\tKRAS_exon2\t0\t-\nchr13\t32315507\t32315667\tBRCA2_exon2\t0\t+\nchr17\t7673701\t7673837\tTP53_exon8\t0\t-\nchr17\t7674181\t7674290\tTP53_exon7\t0\t-\nchr17\t43044295\t43045802\tBRCA1_exon24\t0\t-\nchr17\t43124017\t43124115\tBRCA1_exon2\t0\t-\n" },
    gff: { name: "example-TP53.gff3", text: "##gff-version 3\n##sequence-region chr17 7661779 7687538\nchr17\tRefSeq\tgene\t7661779\t7687538\t.\t-\t.\tID=gene-TP53;Name=TP53;gene_biotype=protein_coding\nchr17\tRefSeq\tmRNA\t7668421\t7687490\t.\t-\t.\tID=rna-NM_000546.6;Parent=gene-TP53;Name=NM_000546.6\nchr17\tRefSeq\texon\t7687377\t7687490\t.\t-\t.\tID=exon-1;Parent=rna-NM_000546.6\nchr17\tRefSeq\texon\t7676521\t7676622\t.\t-\t.\tID=exon-2;Parent=rna-NM_000546.6\nchr17\tRefSeq\texon\t7675994\t7676272\t.\t-\t.\tID=exon-4;Parent=rna-NM_000546.6\nchr17\tRefSeq\tCDS\t7676521\t7676594\t.\t-\t0\tID=cds-NP_000537.3;Parent=rna-NM_000546.6\nchr17\tRefSeq\tCDS\t7675994\t7676272\t.\t-\t1\tID=cds-NP_000537.3;Parent=rna-NM_000546.6\nchr17\tRefSeq\texon\t7668421\t7669690\t.\t-\t.\tID=exon-11;Parent=rna-NM_000546.6\n" }
  };
  document.querySelectorAll(".vw-example-btn").forEach(function(btn) {
    btn.addEventListener("click", function() {
      var ex = EXAMPLE_FILES[btn.getAttribute("data-example")];
      if (ex) addFile(ex.name, ex.text.length, ex.text, false, null);
    });
  });

  // ── Toolbar: primary actions in one row, the rest in menus ─────────
  // The toolbar had grown past the window: at 1280 px Export, Share and the
  // theme switch were off the right edge. Display options (number format,
  // wrapping, row numbers, INFO columns, full screen) join the Display
  // menu, which is now a menu at every width. The row wraps rather than
  // running off the edge. Controls that only act on the table are hidden on
  // Stats, Raw and BioLang, where they did nothing.
  (function() {
    var menu = document.getElementById("vw-view-menu");
    var rightGroup = document.querySelector("#vw-toolbar > div:last-child");
    if (!menu || !rightGroup) return;
    rightGroup.style.flexWrap = "wrap";
    rightGroup.style.justifyContent = "flex-end";
    var firstSeparator = menu.querySelector(":scope > div");
    ["vw-numfmt-toggle", "vw-wrap-toggle", "vw-rownum-toggle", "vw-info-btn", "vw-fullscreen-btn"].forEach(function(id) {
      var b = document.getElementById(id);
      if (!b) return;
      b.classList.remove("vw-tbtn");
      b.classList.add("vw-view-item");
      menu.insertBefore(b, firstSeparator);
    });

    var TABLE_ONLY = [
      "vw-wrap-toggle", "vw-rownum-toggle", "vw-info-btn", "vw-views-btn", "vw-vcf-filter-btn", "vw-bookmark-filter",
      "vw-heatmap-toggle", "vw-detail-toggle", "vw-bookmark-toggle", "vw-pin-toggle",
      "vw-transpose-btn", "vw-highlight-btn", "vw-split-toggle", "vw-coord-input", "vw-coord-sep"
    ];
    function showControlsForView() {
      TABLE_ONLY.forEach(function(id) {
        var el = document.getElementById(id);
        if (el) el.classList.toggle("vw-off-view", currentView !== "table");
      });
    }
    var renderViewBefore = renderView;
    renderView = function() {
      showControlsForView();
      return renderViewBefore.apply(this, arguments);
    };
    showControlsForView();
  })();

  // ── The toolbar in a narrow window, a tablet or a phone ───────────
  // Two rows: the open files, then the views with Search and More. Search
  // opens the search boxes below; More opens the other actions as a sheet.
  // The same controls are used at every width; views.css lays them out, and
  // hides these two buttons in a window wider than 1100 px.
  (function() {
    var toolbar = document.getElementById("vw-toolbar");
    var actions = document.querySelector("#vw-toolbar > div:last-child");
    var views = document.getElementById("vw-view-table").parentNode;
    if (!toolbar || !actions) return;
    actions.id = "vw-actions";
    views.classList.add("vw-views");
    function icon(paths) {
      return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' + paths + "</svg>";
    }
    function button(id, label, paths) {
      var b = document.createElement("button");
      b.type = "button";
      b.id = id;
      b.className = "vw-tbtn vw-phone-btn";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.setAttribute("aria-expanded", "false");
      b.innerHTML = icon(paths);
      toolbar.insertBefore(b, actions);
      return b;
    }
    var find = button("vw-find-btn", "Search", '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>');
    var more = button("vw-more-btn", "More actions", '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.5"/>');
    more.setAttribute("aria-controls", "vw-actions");

    function boxes() {
      return Array.from(toolbar.querySelectorAll(":scope > input")).filter(function(i) { return i.style.display !== "none" && !i.classList.contains("vw-off-view"); });
    }
    function open(which, on) {
      toolbar.classList.toggle("vw-" + which + "-open", on);
      (which === "find" ? find : more).setAttribute("aria-expanded", on ? "true" : "false");
    }
    function isOpen(which) { return toolbar.classList.contains("vw-" + which + "-open"); }
    // What the search boxes hold still filters the table when they are closed
    function sync() {
      var shown = boxes();
      find.classList.toggle("vw-off-view", !shown.length);
      find.classList.toggle("active", shown.some(function(i) { return i.value.trim() !== ""; }));
      var regex = document.getElementById("vw-regex-toggle");
      if (regex) regex.classList.toggle("vw-off-view", searchInput.style.display === "none");
      if (!shown.length) open("find", false);
      var current = views.querySelector(".vw-tbtn.active");
      if (current && views.scrollWidth > views.clientWidth) {
        views.scrollLeft += current.getBoundingClientRect().left - views.getBoundingClientRect().left - (views.clientWidth - current.offsetWidth) / 2;
      }
      // The open file's tab, between the name and Help, which stay in place
      var tab = tabsEl.querySelector(".vw-tab.active"), brand = tabsEl.querySelector(".vw-brand"), end = tabsEl.querySelector(".vw-tabs-end");
      if (tab && tabsEl.scrollWidth > tabsEl.clientWidth) {
        var box = tabsEl.getBoundingClientRect(), t = tab.getBoundingClientRect();
        var from = box.left + (brand ? brand.offsetWidth : 0), to = box.right - (end ? end.offsetWidth : 0);
        if (t.left < from || t.right > to) tabsEl.scrollLeft += t.width > to - from ? t.left - from : t.right > to ? t.right - to : t.left - from;
      }
    }
    find.addEventListener("click", function() {
      var on = !isOpen("find");
      open("more", false);
      open("find", on);
      if (on && boxes()[0]) boxes()[0].focus();
    });
    toolbar.addEventListener("input", sync);
    // A phone moves the page up for its keyboard, and can leave it there
    document.addEventListener("focusout", function() {
      setTimeout(function() {
        if (!/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) window.scrollTo(0, 0);
      }, 100);
    });
    more.addEventListener("click", function(e) {
      e.stopPropagation();
      open("more", !isOpen("more"));
    });
    // An action closes the sheet; Display opens its list inside it
    actions.addEventListener("click", function(e) {
      var b = e.target.closest("button");
      if (b && b.id !== "vw-view-menu-btn" && !b.closest("#vw-view-menu")) open("more", false);
    });
    document.addEventListener("click", function(e) {
      if (isOpen("more") && !actions.contains(e.target)) open("more", false);
    });
    document.addEventListener("keydown", function(e) {
      // Ctrl+E reaches Export, so show it first (Ctrl+K opens the commands)
      if ((e.ctrlKey || e.metaKey) && more.offsetParent && e.key === "e") open("more", true);
      if (e.key !== "Escape" || !isOpen("more")) return;
      e.stopPropagation();
      open("more", false);
      more.focus();
    }, true);
    var renderViewBefore = renderView;
    renderView = function() {
      var result = renderViewBefore.apply(this, arguments);
      sync();
      return result;
    };
    sync();
  })();

  // Last, once everything that finds cells by their place has run
  (function() {
    var drawTable = renderTableView;
    renderTableView = function(f) {
      drawTable(f);
      arrangeColumns(f);
    };
  })();

})();
