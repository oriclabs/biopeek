// BioPeek's pure logic: parsing, format detection and sequence statistics,
// with no page, storage or network access. The viewer loads this file before
// viewer.js (it sets window.BioPeekCore); the unit tests require() it, so they
// check the code the viewer runs.
(function(root) {
  "use strict";

  // IUPAC ambiguity code expansion for motif search
  var IUPAC_MAP = {
    R: "[AG]", Y: "[CT]", S: "[GC]", W: "[AT]", K: "[GT]", M: "[AC]",
    B: "[CGT]", D: "[AGT]", H: "[ACT]", V: "[ACG]", N: "[ACGT]"
  };
  function expandIUPAC(pattern) {
    // Only expand if pattern looks like a DNA motif (letters only, no regex metacharacters)
    if (/^[ATCGURYSWKMBDHVNatcguryswkmbdhvn]+$/.test(pattern)) {
      return pattern.split("").map(function(c) {
        return IUPAC_MAP[c.toUpperCase()] || c;
      }).join("");
    }
    return pattern; // Already a regex, don't modify
  }

  // Safe min/max for large arrays (Math.min.apply crashes at >30K elements)
  function safeMin(arr) { var m = Infinity; for (var i = 0; i < arr.length; i++) { if (arr[i] < m) m = arr[i]; } return m === Infinity ? 0 : m; }
  function safeMax(arr) { var m = -Infinity; for (var i = 0; i < arr.length; i++) { if (arr[i] > m) m = arr[i]; } return m === -Infinity ? 0 : m; }

  // The formats BioPeek parses, with the icon and colour of each.
  var FORMAT_MAP = {
    fasta: { icon: "🧬", color: "#34d399" },
    fastq: { icon: "📊", color: "#60a5fa" },
    vcf:   { icon: "🔬", color: "#f87171" },
    bed:   { icon: "📍", color: "#fbbf24" },
    gff:   { icon: "📐", color: "#a78bfa" },
    csv:   { icon: "📋", color: "#22d3ee" },
    tsv:   { icon: "📋", color: "#22d3ee" },
    sam:   { icon: "🗂️", color: "#fb923c" },
    genbank: { icon: "📜", color: "#4ade80" },
    structure: { icon: "🧊", color: "#2dd4bf" },
    alignment: { icon: "🧩", color: "#f472b6" },
    tree: { icon: "🌳", color: "#86efac" },
    paf: { icon: "🧷", color: "#fb7185" },
    blast: { icon: "🎯", color: "#facc15" },
    txt:   { icon: "📄", color: "#94a3b8" }
  };

  // Stage 2: Content-based format detection (text files)
  var ALIGNMENT_EXTS = { aln: 1, clustal: 1, clw: 1, clustalw: 1, sto: 1, sth: 1, stk: 1, stockholm: 1 };
  var BLAST_EXTS = { blast: 1, blastn: 1, blastp: 1, blastx: 1, tblastn: 1, tblastx: 1, m8: 1, b6: 1, outfmt6: 1, outfmt7: 1, blast6: 1, blast7: 1 };
  var TREE_EXTS = { nwk: 1, newick: 1, tree: 1, tre: 1, treefile: 1, nex: 1, nexus: 1, nxs: 1, contree: 1 };
  function detectFormatFromName(name) {
    // calls.vcf.gz and calls.vcf.bgz are both a VCF
    var ext = (name.replace(/\.(gz|bgz)$/i, "").match(/\.([^.]+)$/) || [,""])[1].toLowerCase();
    if (ext === "fa" || ext === "fna" || ext === "faa" || ext === "fasta") return "fasta";
    if (ext === "fq" || ext === "fastq") return "fastq";
    if (ext === "vcf") return "vcf";
    if (ext === "bed" || ext === "bedgraph" || ext === "bdg" || ext === "narrowpeak" || ext === "broadpeak") return "bed";
    if (ext === "gff" || ext === "gff3" || ext === "gtf") return "gff";
    if (ext === "csv") return "csv";
    if (ext === "tsv") return "tsv";
    if (ext === "sam") return "sam";
    if (ext === "gb" || ext === "gbk" || ext === "gbff" || ext === "genbank" || ext === "embl") return "genbank";
    if (ext === "pdb" || ext === "ent" || ext === "cif" || ext === "mmcif" || ext === "sdf" || ext === "sd" || ext === "mol" || ext === "mol2") return "structure";
    if (ALIGNMENT_EXTS[ext]) return "alignment";
    if (TREE_EXTS[ext]) return "tree";
    if (ext === "paf") return "paf";
    if (BLAST_EXTS[ext]) return "blast";
    return null;
  }

  // Whole numbers as SAM, GFF and BED write them: digits only, so that
  // "123abc" (which parseInt reads as 123) is not taken for one.
  function isCount(v) { return /^\d+$/.test(v || ""); }

  // The length of a table's preamble: leading "#" comment lines that are
  // not its header (they have another number of fields than the line after
  // them), and blank lines among them. A header written "#tax_id<TAB>..."
  // has as many fields as the rows, so it stays.
  function tablePreamble(text) {
    var at = 0, sawComment = false;
    for (var guard = 0; guard < 200 && at < text.length; guard++) {
      var nl = text.indexOf("\n", at), end = nl === -1 ? text.length : nl;
      var line = text.substring(at, end).replace(/\r$/, "");
      if (line.trim() === "") { if (!sawComment) break; at = end + 1; continue; }
      if (line.charAt(0) !== "#") break;
      // the next line that is not blank or a comment
      var next = end + 1, nextLine = null;
      while (next < text.length) {
        var nn = text.indexOf("\n", next), ne = nn === -1 ? text.length : nn;
        var l = text.substring(next, ne).replace(/\r$/, "");
        if (l.trim() !== "" && l.charAt(0) !== "#") { nextLine = l; break; }
        next = ne + 1;
      }
      if (nextLine === null) break;
      var fields = function(l, sep) { return l.split(sep).length; };
      var sep = nextLine.indexOf("\t") !== -1 ? "\t" : ",";
      if (fields(line, sep) === fields(nextLine, sep) && fields(nextLine, sep) > 1) break; // the header
      sawComment = true;
      at = end + 1;
    }
    return sawComment ? at : 0;
  }

  function detectFormat(name, text) {
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1); // a UTF-8 byte order mark
    var ext = (name.replace(/\.(gz|bgz)$/i, "").match(/\.([^.]+)$/) || [,"txt"])[1].toLowerCase();
    // A file named .csv or .tsv is a table: only a format's own header
    // (##fileformat, @HD, >, LOCUS ...) overrides that, not the shape of
    // its columns, which a wide table can share with SAM, GFF or BED.
    var namedTable = ext === "csv" || ext === "tsv";
    if (ext === "fa" || ext === "fna" || ext === "faa") ext = "fasta";
    if (ext === "fq") ext = "fastq";
    if (ext === "gff3" || ext === "gtf") ext = "gff";
    // bedGraph and ENCODE peak files are BED with more columns.
    if (ext === "bedgraph" || ext === "bdg" || ext === "narrowpeak" || ext === "broadpeak") ext = "bed";
    if (ext === "gb" || ext === "gbk" || ext === "gbff" || ext === "genbank" || ext === "embl") ext = "genbank";
    if (ext === "pdb" || ext === "ent" || ext === "cif" || ext === "mmcif" || ext === "sdf" || ext === "sd" || ext === "mol" || ext === "mol2") ext = "structure";
    if (ALIGNMENT_EXTS[ext]) ext = "alignment";
    if (TREE_EXTS[ext]) ext = "tree";
    if (BLAST_EXTS[ext]) ext = "blast";

    // Content sniff first (overrides wrong extensions)
    var head = text.substring(0, 2000);
    var firstLine = head.split("\n")[0] || "";

    // Strong signatures (unique first chars / headers)
    // GenBank starts with LOCUS; EMBL with ID and two-letter line codes.
    if (/^LOCUS\s/.test(head.replace(/^\s+/, ""))) return "genbank";
    if (/^ID {3}\S/.test(head.replace(/^\s+/, "")) && /^(AC|DE|FT|SQ|XX)(\s|$)/m.test(head)) return "genbank";
    // PDB's fixed columns or record names; mmCIF's data block
    if (/^(ATOM  |HETATM)[ \w]{5} .{4}.[ \w]{3} .[ \d-]{4}.{4}[ \d.-]{24}/m.test(head) || /^HEADER {4}.{40}\d\d-[A-Z]{3}-\d\d {3}\w{4}/m.test(head)) return "structure";
    if (/^\s*(#[^\n]*\n\s*)*data_\S*\s/i.test(head) && /^_(atom_site|entry|audit_conform|struct|cell|exptl|citation|entity|ma_\w+|pdbx_\w+)\./m.test(head)) return "structure";
    // Small molecules: MOL2's record name, or a molfile's counts line (V2000 or V3000) as the fourth line
    if (/^@<TRIPOS>MOLECULE/m.test(head) || /^[^\n]*\n[^\n]*\n[^\n]*\n[ \d]{6}[^\n]*V[23]000[ \t\r]*(\n|$)/.test(head)) return "structure";
    if (head.indexOf("##fileformat=VCF") !== -1) return "vcf";
    if (head.indexOf("##gff-version") !== -1) return "gff";
    // Clustal (and MUSCLE's and Kalign's Clustal output) and Stockholm
    if (/^\s*(CLUSTAL|MUSCLE \(|PROBCONS|Kalign \(.*Clustal|# STOCKHOLM)/i.test(head)) return "alignment";
    // PAF and BLAST tabular, before BED and SAM (a PAF line also starts
    // with a name and two whole numbers)
    var hitsKind = root.BioPeekHits ? root.BioPeekHits.kindOf(head) : null;
    if (hitsKind) return hitsKind;
    // Nexus with a TREES block; Newick: brackets, ending in ";"
    if (/^\s*#NEXUS/i.test(head)) return /begin\s+trees\s*;/i.test(text) ? "tree" : "txt";
    if (/^\s*\(/.test(head) && head.split("\n")[0].indexOf("\t") === -1 && /\)[^()]*;\s*$/.test(text.slice(-4000))) return "tree";

    // FASTA: starts with >
    if (firstLine.charAt(0) === ">" && /^>[^\t]+/.test(firstLine)) return "fasta";

    // FASTQ: starts with @ and has a + separator line, which may repeat the
    // read's name (+SRR001666.1) and may end in CRLF
    if (firstLine.charAt(0) === "@" && /\r?\n\+[^\n]*\r?\n/.test(head)) return "fastq";

    // SAM: starts with @HD/@SQ/@RG/@PG header, or first data line has 11+ tab fields
    if (/^@(HD|SQ|RG|PG|CO)\t/m.test(head)) return "sam";
    if (!namedTable && firstLine.charAt(0) !== "@" && firstLine.split("\t").length >= 11) {
      // SAM's own columns: FLAG (16 bits), POS, MAPQ (0-255) and a CIGAR
      var samParts = firstLine.replace(/\r$/, "").split("\t");
      if (isCount(samParts[1]) && Number(samParts[1]) <= 65535 && isCount(samParts[3]) &&
          isCount(samParts[4]) && Number(samParts[4]) <= 255 &&
          /^(\*|(\d+[MIDNSHP=X])+)$/.test(samParts[5])) return "sam";
    }

    // GFF: 9 tab-separated columns, col4 and col5 are integers
    var gffLines = head.split("\n").filter(function(l) { return l && l.charAt(0) !== "#"; });
    if (!namedTable && gffLines.length > 0) {
      // start, end, strand and phase as GFF writes them
      var gp = gffLines[0].replace(/\r$/, "").split("\t");
      if (gp.length === 9 && isCount(gp[3]) && isCount(gp[4]) && /^[+\-.?]$/.test(gp[6]) && /^[.012]$/.test(gp[7])) return "gff";
    }

    // BED: 3+ tab columns, col2 and col3 are integers
    if (!namedTable && /^\S+\t\d+\t\d+/m.test(head)) {
      var bedLines = head.split("\n").filter(function(l) { return l && l.charAt(0) !== "#" && !l.startsWith("track") && !l.startsWith("browser"); });
      if (bedLines.length > 0) {
        var bp = bedLines[0].split("\t");
        if (bp.length >= 3 && isCount(bp[1]) && isCount(bp[2].replace(/\r$/, "")) && Number(bp[1]) <= Number(bp[2])) return "bed";
      }
    }

    // If extension matches a known format, trust it (weaker signals)
    if (FORMAT_MAP[ext]) return ext;

    // A table may open with comment lines about it
    var skip = tablePreamble(head);
    if (skip) { head = head.substring(skip); firstLine = head.split("\n")[0] || ""; }

    // CSV/TSV sniffing: three or more columns on the first line, or two
    // when at least two lines have the same two-or-more (gene,log2fc), so
    // a line of prose with one comma is not a table
    if (firstLine.indexOf(",") !== -1 && firstLine.split(",").length > 2) return "csv";
    if (firstLine.indexOf("\t") !== -1 && firstLine.split("\t").length > 2) return "tsv";
    var tableLines = head.split("\n").map(function(l) { return l.replace(/\r$/, ""); }).filter(Boolean).slice(0, 5);
    var sameColumns = function(sep) {
      var n = tableLines.map(function(l) { return l.split(sep).length; });
      return tableLines.length >= 2 && n[0] >= 2 && n.every(function(k) { return k === n[0]; });
    };
    if (sameColumns("\t")) return "tsv";
    if (sameColumns(",")) return "csv";

    return "txt";
  }

  // Stage 3: Post-parse validation — check if parsed result looks reasonable
  function validateParsed(result, name) {
    // What the reader itself found wrong comes first.
    var warnings = (result.warnings || []).slice();

    if (result.rows.length === 0) {
      warnings.push("No records parsed. The file may be empty or in an unexpected format.");
    }

    if (result.format === "fasta") {
      // FASTA should have sequences. The column's place differs between DNA
      // (after gc_pct) and protein tables, so it is found by name.
      var seqCol = result.columns.indexOf("sequence");
      if (result.rows.length > 0 && seqCol !== -1 && !result.rows[0][seqCol]) {
        warnings.push("FASTA records found but sequences are empty.");
      }
    }

    if (result.format === "fastq" && !warnings.some(function(w) { return /quality line of another length/.test(w); })) {
      // FASTQ should have quality strings matching sequence length (the
      // reader counts every read; this is for rows from elsewhere)
      if (result.rows.length > 0) {
        var seq = String(result.rows[0][3] || "");
        var qual = String(result.rows[0][4] || "");
        if (seq.length > 0 && qual.length > 0 && seq.length !== qual.length) {
          warnings.push("Sequence and quality lengths don't match (seq=" + seq.length + ", qual=" + qual.length + "). File may be malformed.");
        }
      }
    }

    if (result.format === "vcf") {
      // VCF should have the standard columns
      if (result.columns.length < 8) {
        warnings.push("VCF has fewer than 8 columns. Expected: CHROM, POS, ID, REF, ALT, QUAL, FILTER, INFO.");
      }
    }

    if (result.format === "sam") {
      // SAM should have 11 standard columns
      if (result.rows.length > 0 && result.rows[0].length < 11) {
        warnings.push("SAM records have fewer than 11 fields. File may be truncated or malformed.");
      }
    }

    if (result.format === "bed") {
      // BED: start should be < end
      if (result.rows.length > 0) {
        var badBed = result.rows.filter(function(r) { return r[1] > r[2]; });
        if (badBed.length > 0) {
          warnings.push(badBed.length + " regions have start > end. BED coordinates may be incorrect.");
        }
      }
    }

    // Check for very low parse rate (might be wrong format)
    // (a structure has a row per residue, of many atom lines; FASTA and
    // GenBank records have as many lines of sequence as they need)
    if (["txt", "structure", "fasta", "genbank"].indexOf(result.format) === -1 && result.rows.length > 0) {
      var approxLines = (result._rawLineCount || 0);
      if (approxLines > 10 && result.rows.length < approxLines * 0.1) {
        var hint = "Only " + result.rows.length + " records parsed from ~" + approxLines.toLocaleString() + " lines.";
        if (result.format === "fastq") {
          hint += " Each FASTQ record uses 4 lines. " + result.rows.length + " records = " + (result.rows.length * 4) + " lines expected.";
        } else {
          hint += " The file may be in a different format than detected (" + result.format + "). Try renaming with the correct extension.";
        }
        warnings.push(hint);
      }
    }

    result.warnings = warnings;
    return result;
  }

  // Detect whether sequences are protein or nucleotide.
  // Sample up to 5 sequences; if >20% of residues are amino-acid-only
  // (not in ATCGNUatcgnu), classify as protein.
  function detectSeqType(records, nameHint) {
    if (nameHint && /\.faa$/i.test(nameHint)) return "protein";
    if (nameHint && /\.(fna|fnt)$/i.test(nameHint)) return "dna";
    var sample = records.slice(0, 5);
    var aaOnly = 0, total = 0;
    for (var i = 0; i < sample.length; i++) {
      var s = sample[i].sequence.toUpperCase();
      for (var j = 0; j < Math.min(s.length, 200); j++) {
        var c = s.charAt(j);
        if (/[A-Z]/.test(c)) {
          total++;
          if ("DEFHIKLMPQRSVWY".indexOf(c) >= 0) aaOnly++;
        }
      }
    }
    return (total > 0 && aaOnly / total > 0.15) ? "protein" : "dna";
  }

  function parseFasta(text, nameHint) {
    var records = [];
    var lines = text.split("\n");
    var header = "", seq = [];
    function fastaGC(s) {
      var gc = 0, total = 0;
      for (var j = 0; j < s.length; j++) {
        var ch = s.charCodeAt(j) | 32; // lowercase; RNA's u counts with t
        if (ch === 97 || ch === 116 || ch === 117 || ch === 99 || ch === 103) { total++; if (ch === 99 || ch === 103) gc++; }
      }
      return total > 0 ? Math.round(gc / total * 1000) / 10 : 0;
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trimEnd();
      if (line.charAt(0) === ">") {
        if (header || seq.length) {
          var s = seq.join("");
          records.push({ id: header.split(/\s/)[0], description: header, sequence: s, length: s.length, gc: fastaGC(s) });
        }
        header = line.substring(1);
        seq = [];
      } else if (line) {
        seq.push(line);
      }
    }
    if (header || seq.length) {
      var s = seq.join("");
      records.push({ id: header.split(/\s/)[0], description: header, sequence: s, length: s.length, gc: fastaGC(s) });
    }

    var seqType = detectSeqType(records, nameHint);
    var isProtein = seqType === "protein";

    if (isProtein) {
      return {
        columns: ["id", "description", "length", "sequence"],
        colTypes: ["str", "str", "num", "pseq"],
        rows: records.map(function(r) { return [r.id, r.description, r.length, r.sequence]; }),
        stats: proteinStats(records),
        seqType: "protein"
      };
    }
    return {
      columns: ["id", "description", "length", "gc_pct", "sequence"],
      colTypes: ["str", "str", "num", "num", "seq"],
      rows: records.map(function(r) { return [r.id, r.description, r.length, r.gc, r.sequence]; }),
      stats: fastaStats(records),
      seqType: "dna"
    };
  }

  function fastaStats(records) {
    if (!records.length) return {};
    var lens = records.map(function(r) { return r.length; });
    var total = lens.reduce(function(a, b) { return a + b; }, 0);
    var sorted = lens.slice().sort(function(a, b) { return b - a; });
    var half = total / 2; var cum = 0; var n50 = 0;
    for (var i = 0; i < sorted.length; i++) { cum += sorted[i]; if (cum >= half) { n50 = sorted[i]; break; } }
    var gcCount = 0; var totalBp = 0;
    records.forEach(function(r) {
      for (var j = 0; j < r.sequence.length; j++) {
        var c = r.sequence.charAt(j).toUpperCase();
        if (c === "G" || c === "C") gcCount++;
        if (c !== "N") totalBp++;
      }
    });
    return {
      "Sequences": records.length, "Total bp": total,
      "Avg length": Math.round(total / records.length),
      "Min length": sorted[sorted.length - 1], "Max length": sorted[0],
      "N50": n50, "GC %": totalBp ? (gcCount / totalBp * 100).toFixed(1) + "%" : "N/A"
    };
  }

  function proteinStats(records) {
    if (!records.length) return {};
    var lens = records.map(function(r) { return r.length; });
    var total = lens.reduce(function(a, b) { return a + b; }, 0);
    var sorted = lens.slice().sort(function(a, b) { return b - a; });
    // Amino acid composition of every sequence
    var aaCounts = {};
    var sampleTotal = 0;
    records.forEach(function(r) {
      for (var j = 0; j < r.sequence.length; j++) {
        var c = r.sequence.charAt(j).toUpperCase();
        if (/[A-Z]/.test(c)) {
          aaCounts[c] = (aaCounts[c] || 0) + 1;
          sampleTotal++;
        }
      }
    });
    // Most abundant amino acids
    var topAA = Object.entries(aaCounts).sort(function(a, b) { return b[1] - a[1]; }).slice(0, 5)
      .map(function(e) { return e[0] + " " + (e[1] / sampleTotal * 100).toFixed(1) + "%"; }).join(", ");
    return {
      "Sequences": records.length, "Total residues": total,
      "Avg length": Math.round(total / records.length),
      "Min length": sorted[sorted.length - 1], "Max length": sorted[0],
      "Type": "Protein", "Top residues": topAA
    };
  }

  // Counts every k-mer made only of A, C, G and T (so k-mers with N or other
  // codes are skipped), across all sequences.
  function countKmers(sequences, k) {
    var counts = {};
    var total = 0;
    (sequences || []).forEach(function(seq) {
      if (!seq) return;
      var s = seq.toUpperCase();
      for (var i = 0; i <= s.length - k; i++) {
        var kmer = s.substring(i, i + k);
        if (/^[ACGT]+$/.test(kmer)) {
          counts[kmer] = (counts[kmer] || 0) + 1;
          total++;
        }
      }
    });
    return { counts: counts, total: total };
  }

  // GC percentage in windows of `windowSize` bases, about 200 windows along the
  // sequence. Windows with no A, C, G, T or U are left out. Sequences shorter
  // than two windows give no points.
  function gcWindowPoints(seq, windowSize) {
    var points = [];
    if (!seq || seq.length < windowSize * 2) return points;
    var step = Math.max(1, Math.floor(seq.length / 200)); // sample ~200 points
    for (var i = 0; i <= seq.length - windowSize; i += step) {
      var gc = 0, total = 0;
      for (var j = i; j < i + windowSize; j++) {
        var c = seq.charCodeAt(j) | 32;
        if (c === 103 || c === 99) { gc++; total++; }
        else if (c === 97 || c === 116 || c === 117) { total++; }
      }
      if (total > 0) points.push({ x: i, y: (gc / total) * 100 });
    }
    return points;
  }

  // Accessions typed for an NCBI or UniProt fetch: separated by commas, spaces
  // or new lines.
  function parseAccessions(input) {
    return String(input || "").split(/[,\s\n]+/).map(function(s) { return s.trim(); }).filter(Boolean);
  }

  // Ids that people paste here but that name no sequence at NCBI or UniProt,
  // with what to do instead.
  var OTHER_IDS = [
    [/^(https?|ftp):|^www\.|\//i, "is a link: use the Load box for links"],
    [/^rs\d+$/i, "is a dbSNP variant, not a sequence"],
    [/^[SED]R[RXPSZ]\d+$/i, "is a sequencing run or study: its reads are downloaded from SRA or ENA"],
    [/^(PRJ[NED][A-Z]|SAM[NED][A-Z]?)\d+$/i, "is a project or sample, not a sequence"],
    [/^G(SE|SM|PL|DS)\d+$/i, "is a GEO record: download its files from GEO"],
    [/^GC[AF]_\d+(\.\d+)?$/i, "is a whole genome assembly: download it from NCBI Datasets, or give the accession of one sequence"],
    [/^ENS[A-Z]*\d+(\.\d+)?$/i, "is an Ensembl id: give the RefSeq or UniProt accession"],
    [/^\d+$/, "is a number: NCBI needs the accession, such as NM_000546"],
    [/^[1-9][A-Z0-9]{3}$/i, "is a PDB entry: add the chain, such as 1CRN_A"]
  ];
  var UNIPROT = /^([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9]([A-Z][A-Z0-9]{2}[0-9]){1,2})(-\d+)?$/;
  var NUCLEOTIDE = /^((AC|NC|NG|NT|NW|NM|NR|XM|XR)_\d{6,}|NZ_[A-Z]{1,6}\d{5,}|[A-Z]\d{5}|[A-Z]{2}(\d{6}|\d{8})|[A-Z]{4}\d{8,}|[A-Z]{5}\d{7}|[A-Z]{6}\d{9,})(\.\d+)?$/;
  var PROTEIN = /^((AP|NP|WP|XP|YP)_\d{6,}|[A-Z]{3}(\d{5}|\d{7}))(\.\d+)?$|^[1-9][A-Z0-9]{3}_[A-Z0-9]{1,4}$/;

  /**
   * Where an accession is looked up: { id, db } with db "nucleotide",
   * "protein" or "uniprot", or { id, problem } when it is none, by the formats
   * NCBI and UniProt publish. Chains of PDB entries keep their case.
   */
  function checkAccession(text) {
    var given = String(text || "").trim();
    var id = /^[1-9]\w{3}_/.test(given) ? given.slice(0, 4).toUpperCase() + given.slice(4) : given.toUpperCase();
    for (var i = 0; i < OTHER_IDS.length; i++) {
      if (OTHER_IDS[i][0].test(given)) return { id: given, problem: OTHER_IDS[i][1] };
    }
    // UniProt's letters O, P and Q start no GenBank accession of this form
    if (UNIPROT.test(id)) return { id: id, db: "uniprot" };
    if (NUCLEOTIDE.test(id)) return { id: id, db: "nucleotide" };
    if (PROTEIN.test(/_/.test(id) ? id.toUpperCase() : id)) return { id: id, db: "protein" };
    if (/^[A-Z][A-Z0-9-]{1,9}$/.test(id)) return { id: given, problem: "is not an accession. For a gene, give a transcript or protein, such as NM_000546 for TP53" };
    return { id: given, problem: "is not an accession, such as NM_000546, NP_000537 or P04637" };
  }

  var MOST_ACCESSIONS = 50; // fetched one after the other, as NCBI asks

  /** The accessions in a box: { wanted: [{ id, db }] } once each, or { problem }. */
  function checkAccessions(text) {
    var ids = parseAccessions(String(text || "").replace(/[;|"'<>]+/g, " "));
    if (!ids.length) return { problem: "Enter an accession, such as NM_000546 or P04637." };
    var seen = {}, wanted = [], bad = [];
    ids.forEach(function(text) {
      var one = checkAccession(text);
      if (seen[one.id]) return;
      seen[one.id] = true;
      (one.problem ? bad : wanted).push(one);
    });
    if (bad.length) {
      var shown = bad.slice(0, 3).map(function(b) { return (b.id.length > 40 ? b.id.slice(0, 40) + "\u2026" : b.id) + " " + b.problem + "."; });
      if (bad.length > 3) shown.push("So " + (bad.length === 4 ? "is 1 other." : "are " + (bad.length - 3) + " others."));
      return { problem: shown.join(" ") };
    }
    if (wanted.length > MOST_ACCESSIONS) return { problem: "That is " + wanted.length + " accessions; " + MOST_ACCESSIONS + " at most can be fetched at once." };
    return { wanted: wanted };
  }

  /**
   * A link to load: { url, name }, or { problem } with what to do instead.
   * `secure` says that the page is on https, where browsers block http links.
   */
  function checkLink(text, secure) {
    var given = String(text || "").trim().replace(/^[<"']+|[>"']+$/g, "");
    if (!given) return { problem: "Paste the link of a file." };
    if (/^[a-z]:[\\/]|^file:|^\\\\|^[~/]/i.test(given)) return { problem: "That is a file on this computer: drop it here, or use Choose files." };
    if (/^ftp:/i.test(given)) return { problem: "Browsers no longer open ftp links. Many servers, NCBI's and Ensembl's among them, answer the same link with https:// in front." };
    if (/^(s3|gs|az):/i.test(given)) return { problem: "That is a storage address, not a web link: use the file's https link, or download it and drop it here." };
    if (/\s/.test(given)) return { problem: "One link at a time, without spaces." };
    if (!/^https?:\/\//i.test(given)) {
      if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(given)) return { problem: "Only http and https links can be loaded." };
      if (!/[./]/.test(given) || checkAccession(given).db) {
        return { problem: checkAccession(given).db ? given + " is an accession: use the NCBI box." : "That is not a link. A link looks like https://example.org/variants.vcf." };
      }
      given = (/^(localhost|127\.0\.0\.1)\b/i.test(given) ? "http://" : "https://") + given;
    }
    var url;
    try { url = new URL(given); } catch (e) { return { problem: "That is not a link. A link looks like https://example.org/variants.vcf." }; }
    var local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
    // A name without a dot can be a server of one's own network, given in full
    if (!local && url.hostname.indexOf(".") === -1 && !/^\s*[<"']*https?:/i.test(text)) return { problem: url.hostname + " is not the address of a website." };
    if (url.username || url.password) return { problem: "The link holds a user name or password, which browsers refuse. Download the file and drop it here." };
    if (secure && url.protocol === "http:" && !local) return { problem: "Browsers block http:// links on a secure page. Try it with https:// in front, or download the file and drop it here." };
    // GitHub's page about a file, and the file itself
    var blob = url.hostname === "github.com" && url.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
    if (blob) url = new URL("https://raw.githubusercontent.com/" + blob[1] + "/" + blob[2] + "/" + blob[3]);
    var name = url.pathname.split("/").pop();
    if (!name && url.search.length < 2) return { problem: "The link is to a site or folder, not to a file." };
    try { name = decodeURIComponent(name); } catch (e) { /* as it is */ }
    return { url: url.href, name: name || "remote-file.txt" };
  }

  // A page answered in place of a file: a sign-in, "not found" or preview page
  function isWebPage(text) {
    return /^\uFEFF?\s*(<!doctype html|<html[\s>])/i.test(String(text).slice(0, 500));
  }

  /**
   * The columns of a table in the order they are shown: `order` as far as it
   * fits a table of `count` columns, then the columns it does not name.
   */
  function columnOrder(order, count) {
    var seen = {}, out = [];
    (order || []).forEach(function(c) {
      if (c >= 0 && c < count && !seen[c]) { seen[c] = true; out.push(c); }
    });
    for (var c = 0; c < count; c++) if (!seen[c]) out.push(c);
    return out;
  }

  /** `order` with column `from` put where column `to` is. */
  function moveColumn(order, from, to) {
    var at = order.indexOf(to), out = order.filter(function(c) { return c !== from; });
    out.splice(at, 0, from);
    return out;
  }

  // Names BioPeek gives itself, which say nothing about what is in the file
  var MADE_UP_NAME = /^(pasted\.\w+|merged_\w+_\d+files\.\w+|batch_\d+_sequences\.fasta|remote-file\.txt|shared-file\.txt)$/;

  /**
   * Whether two recent files ({ name, size, content }) are one file, opened
   * again or edited since. Browsers do not tell where a file is, so the name
   * decides; under a made-up name only the same content is the same file.
   */
  function sameRecent(a, b) {
    if (a.name !== b.name) return false;
    return !MADE_UP_NAME.test(a.name) || (a.size === b.size && a.content === b.content);
  }

  // AllOrigins, the public proxy BioPeek offers (never uses on its own) for
  // links whose server does not let web pages read them.
  function proxyUrl(url) {
    return "https://api.allorigins.win/raw?url=" + encodeURIComponent(url);
  }

  // Whether a link has a query string, which in signed or private links often
  // holds an access token: BioPeek says so before the link goes to a proxy.
  function linkCarriesQuery(url) {
    try { return new URL(url).search.length > 1; } catch (e) { return String(url).indexOf("?") !== -1; }
  }

  // ── VCF and BED summary statistics ─────────────────────────────────

  var TRANSITIONS = { AG: 1, GA: 1, CT: 1, TC: 1 };

  /**
   * Variant counts for VCF rows (REF at [3], ALT at [4]). Each record is
   * counted once, by its alternate alleles:
   * - ALT "." (a reference-only record, as in gVCF and all-sites files) and
   *   the "*" allele (deleted by an upstream variant) are not variants; a
   *   record with no other allele is counted in refOnly;
   * - symbolic alleles (<DEL>, <INS:ME>) and breakends are structural
   *   variants, counted as other;
   * - all alleles one base, REF one base: SNP; any allele of a different
   *   length from REF: indel; otherwise (MNPs) other.
   * Ti/Tv counts every single-base substitution allele with A, C, G or T on
   * both sides, so A>G,T adds one transition and one transversion.
   */
  // ── VCF samples ────────────────────────────────────────────────
  // A VCF's columns after INFO are FORMAT (the keys, such as GT:AD:DP:GQ)
  // and one column per sample with that sample's values in the same order.
  // The specification lets a sample drop trailing keys, and "." means missing.

  // The sample's values by FORMAT key; a key the sample left off is ".".
  function vcfSampleFields(format, sample) {
    var keys = String(format || "").split(":");
    var vals = String(sample === undefined || sample === null ? "" : sample).split(":");
    var out = {};
    for (var i = 0; i < keys.length; i++) {
      if (!keys[i] || keys[i] === ".") continue;
      var v = vals[i];
      out[keys[i]] = v === undefined || v === "" ? "." : v;
    }
    return out;
  }

  // A GT value as alleles and words: "0/1" with REF A and ALT G is
  // "het, A/G"; "1|1" is "hom alt, G|G (phased)". Alleles index REF (0)
  // then each ALT in turn; "." is a missing allele.
  function decodeGenotype(gt, ref, alt) {
    var s = String(gt === undefined || gt === null ? "." : gt);
    var alleles = [String(ref || "")].concat(String(alt || ".") === "." ? [] : String(alt).split(","));
    var phased = s.indexOf("|") !== -1;
    var parts = s.split(/[\/|]/);
    var called = parts.filter(function(p) { return p !== "."; });
    var bases = parts.map(function(p) {
      if (p === ".") return ".";
      var n = Number(p);
      return /^\d+$/.test(p) && n < alleles.length ? alleles[n] : "?" + p;
    });
    var shown = bases.join(phased ? "|" : "/");
    var kind;
    if (!called.length) kind = "missing";
    else if (called.length < parts.length) kind = "partly missing";
    else if (parts.length === 1) kind = called[0] === "0" ? "haploid ref" : "haploid alt";
    else {
      var same = called.every(function(p) { return p === called[0]; });
      if (same) kind = called[0] === "0" ? "hom ref" : "hom alt";
      else kind = called.indexOf("0") !== -1 ? "het" : "het, two ALT alleles";
    }
    var text = kind === "missing" ? "missing" : kind + ", " + shown + (phased ? " (phased)" : "");
    var bad = bases.some(function(b) { return b.charAt(0) === "?"; });
    return { kind: kind, alleles: bases, phased: phased, text: bad ? text + " (allele not in REF/ALT)" : text };
  }

  // GT, DP, GQ and AD of one sample of a VCF record, decoded for reading.
  // AD's depths are labelled with their alleles: "A 10, G 5".
  function vcfSampleSummary(row, columns, sampleCol) {
    var ci = function(name) { return columns.indexOf(name); };
    var fmtIdx = ci("FORMAT");
    if (fmtIdx < 0 || sampleCol <= fmtIdx || sampleCol >= columns.length) return null;
    var ref = row[ci("REF")], alt = row[ci("ALT")];
    var fields = vcfSampleFields(row[fmtIdx], row[sampleCol]);
    var alleles = [String(ref || "")].concat(String(alt || ".") === "." ? [] : String(alt).split(","));
    var ad = fields.AD;
    var adText = ad === undefined ? "not given" : ad === "." ? "missing" : ad.split(",").map(function(d, i) {
      return (alleles[i] !== undefined ? alleles[i] : "allele " + i) + " " + d;
    }).join(", ");
    var gtRaw = fields.GT;
    return {
      sample: columns[sampleCol],
      fields: fields,
      GT: gtRaw === undefined ? "not given" : gtRaw + " (" + decodeGenotype(gtRaw, ref, alt).text + ")",
      DP: fields.DP === undefined ? "not given" : fields.DP === "." ? "missing" : fields.DP,
      GQ: fields.GQ === undefined ? "not given" : fields.GQ === "." ? "missing" : fields.GQ,
      AD: adText
    };
  }

  // True when a VCF row has an ALT allele: a reference-only record (ALT
  // "." or "*", as in gVCF and all-sites files, or the REF again) is not
  // a variant.
  // The ALT alleles that are variants: not ".", "*" or the REF itself
  // (an ALT equal to REF changes nothing; bcftools counts it as no-ALT)
  function vcfAltAlleles(r) {
    var ref = String(r[3]).toUpperCase();
    return String(r[4]).toUpperCase().split(",").filter(function(a) { return a && a !== "." && a !== "*" && a !== ref; });
  }

  function vcfHasAlt(r) {
    return vcfAltAlleles(r).length > 0;
  }

  // ── VCF header definitions and annotations ─────────────────────
  // ##INFO=<ID=..,Number=..,Type=..,Description=".."> lines, by ID.
  function vcfInfoDefs(metaLines) {
    var defs = {};
    (metaLines || []).forEach(function(line) {
      var m = /^##INFO=<(.*)>\s*$/.exec(line);
      if (!m) return;
      var body = m[1], d = {}, re = /([A-Za-z_]+)=("((?:[^"\\]|\\.)*)"|[^,]*)/g, x;
      while ((x = re.exec(body))) d[x[1]] = x[3] !== undefined ? x[3].replace(/\\(.)/g, "$1") : x[2];
      if (d.ID) defs[d.ID] = { number: d.Number || "", type: d.Type || "", description: d.Description || "" };
    });
    return defs;
  }

  // The fields of VEP's CSQ or SnpEff's ANN, from their header line's
  // description ("... Format: Allele|Consequence|IMPACT|SYMBOL|..." for VEP,
  // "Functional annotations: 'Allele | Annotation | ...'" for SnpEff).
  // VEP's CSQ, SnpEff's ANN, bcftools csq's BCSQ, and any other INFO field
  // whose description lists its parts ("Format: Allele|Consequence|...",
  // as gnomAD's vep does) with a consequence among them.
  function vcfAnnotationFormat(defs) {
    var out = [], ids = Object.keys(defs || {});
    var known = ["CSQ", "ANN", "BCSQ"], order = known.filter(function(id) { return ids.indexOf(id) >= 0; })
      .concat(ids.filter(function(id) { return known.indexOf(id) < 0; }));
    order.forEach(function(id) {
      var d = defs[id];
      if (!d || d.type !== "String") return;
      var m = /Format:\s*'?([^']+?)'?\s*"?$/.exec(d.description) || /annotations:\s*'([^']+)'/i.exec(d.description);
      if (!m || m[1].indexOf("|") < 0) return;
      var fields = m[1].split("|").map(function(s) { return s.trim(); });
      if (fields.indexOf("Consequence") < 0 && fields.indexOf("Annotation") < 0) return;
      out.push({ id: id, fields: fields });
    });
    return out;
  }

  // bcftools +split-vep's default severity scale, least severe first; terms
  // on one line are equally severe. A consequence term is matched by the
  // first of these it contains, in this order; a term with none ranks above
  // them all, later new terms higher still, as bcftools ranks them.
  var SEVERITY = ["intergenic", "feature_truncation feature_elongation", "regulatory", "TF_binding_site TFBS", "downstream upstream",
    "non_coding_transcript non_coding", "intron NMD_transcript", "non_coding_transcript_exon", "5_prime_utr 3_prime_utr",
    "coding_sequence mature_miRNA", "stop_retained start_retained synonymous", "incomplete_terminal_codon", "splice_region",
    "missense inframe protein_altering", "transcript_amplification", "exon_loss", "disruptive",
    "start_lost stop_lost stop_gained frameshift", "splice_acceptor splice_donor", "transcript_ablation"];
  var SCALE = [];
  SEVERITY.forEach(function(line, level) { line.split(" ").forEach(function(term) { SCALE.push([term.toLowerCase(), level + 1]); }); });
  var newTerms = {}, newCount = 0;
  function termSeverity(term) {
    var key = String(term).toLowerCase();
    for (var i = 0; i < SCALE.length; i++) if (key.indexOf(SCALE[i][0]) >= 0) return SCALE[i][1];
    if (!newTerms[key]) newTerms[key] = 1000 + (++newCount);
    return newTerms[key];
  }
  function consequenceSeverity(value) {
    var top = -1;
    String(value || "").split("&").forEach(function(term) { if (term) top = Math.max(top, termSeverity(term)); });
    return top;
  }

  // The most severe of a record's annotations (one per transcript and
  // allele, comma-separated), as bcftools +split-vep -s worst chooses it:
  // by its consequence on the scale above, the first of equals kept. A
  // format without a consequence is ranked by IMPACT (HIGH, MODERATE, LOW,
  // MODIFIER). Returns the named fields of that one, and how many
  // annotations there were.
  var IMPACTS = { HIGH: 4, MODERATE: 3, LOW: 2, MODIFIER: 1 };
  function vcfWorstAnnotation(value, format) {
    if (!value || value === "." || !format) return null;
    var f = format.fields, col = function(names) {
      for (var i = 0; i < names.length; i++) { var c = f.indexOf(names[i]); if (c >= 0) return c; }
      return -1;
    };
    var at = {
      // VEP, SnpEff, then bcftools csq's BCSQ names
      gene: col(["SYMBOL", "Gene_Name", "gene", "Gene"]), consequence: col(["Consequence", "Annotation"]),
      impact: col(["IMPACT", "Annotation_Impact"]), hgvsc: col(["HGVSc", "HGVS.c", "dna_change"]), hgvsp: col(["HGVSp", "HGVS.p", "amino_acid_change"]),
      transcript: col(["Feature", "Feature_ID", "transcript"]), allele: col(["Allele"])
    };
    var best = null, bestRank = -1, all = String(value).split(",");
    all.forEach(function(one) {
      var parts = one.split("|");
      var rank = at.consequence >= 0 ? consequenceSeverity(parts[at.consequence]) : at.impact >= 0 ? (IMPACTS[parts[at.impact]] || 0) : 0;
      if (rank > bestRank) { best = parts; bestRank = rank; }
    });
    var get = function(c) { return c >= 0 && best[c] !== undefined ? best[c] : ""; };
    return { gene: get(at.gene), consequence: get(at.consequence).replace(/&/g, ", "), impact: get(at.impact),
      hgvsc: get(at.hgvsc), hgvsp: get(at.hgvsp), transcript: get(at.transcript), allele: get(at.allele), count: all.length };
  }

  // ClinVar's significance in words: Pathogenic, Likely_pathogenic... with
  // the underscores as spaces, conflicting reports kept as written
  function clinvarSignificance(value) {
    return value && value !== "." ? String(value).replace(/_/g, " ").replace(/\|/g, "; ").replace(/\/\s*/g, " / ") : "";
  }

  // A sample's genotype from its column (GT first, as the VCF specification
  // puts it): "hom-ref", "het", "hom-alt", or "" when missing (./.)
  function genotypeOf(cell) {
    var gt = String(cell || "").split(":")[0];
    if (!gt || gt === ".") return "";
    var alleles = gt.split(/[\/|]/);
    if (alleles.some(function(a) { return a === "." || a === ""; })) return "";
    var alt = alleles.filter(function(a) { return a !== "0"; }).length;
    if (!alt) return "hom-ref";
    if (alt < alleles.length) return "het";
    return alleles.every(function(a) { return a === alleles[0]; }) ? "hom-alt" : "het";
  }

  function infoValue(info, key) {
    var m = new RegExp("(?:^|;)" + String(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?:=([^;]*))?(?:;|$)").exec(String(info || ""));
    return m ? (m[1] === undefined ? true : m[1]) : null;
  }

  // The VCF quick filters, by name; view.quick lists the ones turned on and
  // view.annotation is the file's CSQ/ANN format (for "high").
  var VCF_QUICK = {
    pass: function(r) { return r[6] === "PASS"; },
    qual30: function(r) { return typeof r[5] === "number" && r[5] >= 30; },
    snp: function(r) { return vcfKind(r) === "SNPs"; },
    indel: function(r) { return vcfKind(r) === "Indels"; },
    high: function(r, q, view) {
      return (view.annotation || []).some(function(fmt) {
        var a = vcfWorstAnnotation(infoValue(r[7], fmt.id), fmt);
        return a && a.impact === "HIGH";
      });
    },
    pathogenic: function(r) { var s = infoValue(r[7], "CLNSIG"); return typeof s === "string" && /(^|[|,/_ ])(Likely_)?pathogenic/i.test(s) && !/conflicting/i.test(s); },
    gt: function(r, q) { return genotypeOf(r[q.col]) === q.want; }
  };
  function quickTest(view, q, row) { var t = VCF_QUICK[q.id]; return t ? t(row, q, view) : true; }

  // A record's kind as the Variant Types chart counts it: "SNPs", "Indels",
  // "Other", or null when it has no alternate allele.
  function vcfKind(r, alts) {
    var ref = String(r[3]).toUpperCase();
    alts = alts || vcfAltAlleles(r);
    if (!alts.length) return null;
    if (alts.some(function(a) { return a.charAt(0) === "<" || /[\[\]]/.test(a); })) return "Other";
    if (ref.length === 1 && alts.every(function(a) { return a.length === 1; })) return "SNPs";
    if (alts.some(function(a) { return a.length !== ref.length; })) return "Indels";
    return "Other";
  }

  function vcfVariantStats(rows) {
    var out = { snps: 0, indels: 0, other: 0, refOnly: 0, ti: 0, tv: 0 };
    rows.forEach(function(r) {
      var ref = String(r[3]).toUpperCase();
      var alts = vcfAltAlleles(r);
      var kind = vcfKind(r, alts);
      if (!kind) { out.refOnly++; return; }
      if (kind === "SNPs") out.snps++;
      else if (kind === "Indels") out.indels++;
      else out.other++;
      alts.forEach(function(a) {
        if (ref.length === 1 && a.length === 1 && a !== ref && /^[ACGT]$/.test(ref) && /^[ACGT]$/.test(a)) {
          if (TRANSITIONS[ref + a]) out.ti++; else out.tv++;
        }
      });
    });
    return out;
  }

  /**
   * Bases covered by BED rows (chrom at [0], start at [1], end at [2], 0-based
   * half-open), with overlapping and touching regions counted once, as
   * bedtools merge would join them. Rows with end <= start are skipped.
   */
  function bedCoveredBases(rows) {
    var byChrom = {};
    rows.forEach(function(r) {
      var s = Number(r[1]), e = Number(r[2]);
      if (!isFinite(s) || !isFinite(e) || e <= s) return;
      (byChrom[r[0]] = byChrom[r[0]] || []).push([s, e]);
    });
    var total = 0;
    Object.keys(byChrom).forEach(function(c) {
      var iv = byChrom[c].sort(function(a, b) { return a[0] - b[0]; });
      var cs = iv[0][0], ce = iv[0][1];
      for (var i = 1; i < iv.length; i++) {
        if (iv[i][0] <= ce) { if (iv[i][1] > ce) ce = iv[i][1]; }
        else { total += ce - cs; cs = iv[i][0]; ce = iv[i][1]; }
      }
      total += ce - cs;
    });
    return total;
  }

  // Mean and population variance (divided by n) of numbers in memory: two
  // passes with a correction term, so values far from zero keep their
  // spread (the NIST StRD NumAcc data sets).
  function meanAndVariance(nums) {
    var n = nums.length;
    if (!n) return { mean: NaN, variance: NaN };
    var sum = 0;
    for (var i = 0; i < n; i++) sum += nums[i];
    var mean = sum / n, ss = 0, d = 0;
    for (var k = 0; k < n; k++) { var dk = nums[k] - mean; ss += dk * dk; d += dk; }
    return { mean: mean + d / n, variance: Math.max(0, (ss - d * d / n) / n) };
  }

  // The same, one value at a time (Welford), for a file read in pieces.
  function runningMoments() {
    var n = 0, mean = 0, m2 = 0;
    return {
      add: function(x) { n++; var delta = x - mean; mean += delta / n; m2 += delta * (x - mean); },
      result: function() { return { n: n, mean: n ? mean : NaN, variance: n ? Math.max(0, m2 / n) : NaN }; }
    };
  }

  // ── Whole-file summary ─────────────────────────────────────────
  // The Stats view's summary figures for a file read piece by piece, with
  // the same names and the same definitions as the stats of the loaded
  // rows (fastaStats, proteinStats, the viewer's fastqStatsOf, bedStatsOf,
  // bedSubtypeStatsOf, gffStatsOf, samStatsOf and csvStatsOf). Memory grows
  // with the number of different lengths and chromosomes, not of records;
  // the bases BED regions cover are merged as they come when the file is
  // sorted, and kept (up to MAX_KEPT_INTERVALS) when it is not.
  var MAX_KEPT_INTERVALS = 5e6;

  function lengthCounts() {
    var counts = new Map(), n = 0, total = 0, min = Infinity, max = -Infinity;
    return {
      add: function(len) {
        counts.set(len, (counts.get(len) || 0) + 1);
        n++; total += len;
        if (len < min) min = len;
        if (len > max) max = len;
      },
      n: function() { return n; },
      total: function() { return total; },
      min: function() { return n ? min : 0; },
      max: function() { return n ? max : 0; },
      // The longest length L with the lengths of at least L covering half the total
      n50: function() {
        var keys = Array.from(counts.keys()).sort(function(a, b) { return b - a; });
        var cum = 0;
        for (var i = 0; i < keys.length; i++) {
          cum += keys[i] * counts.get(keys[i]);
          if (cum >= total / 2) return keys[i];
        }
        return 0;
      },
      median: function() {
        if (!n) return 0;
        var keys = Array.from(counts.keys()).sort(function(a, b) { return a - b; });
        function at(k) {
          var seen = 0;
          for (var i = 0; i < keys.length; i++) { seen += counts.get(keys[i]); if (seen > k) return keys[i]; }
          return keys[keys.length - 1];
        }
        return n % 2 ? at((n - 1) / 2) : (at(n / 2 - 1) + at(n / 2)) / 2;
      }
    };
  }

  // Bases covered by intervals, overlaps once (as bedtools merge). Each
  // chromosome keeps its merged runs as flat [start, end, ...]; a file in
  // order merges as it comes, one out of order is sorted at the end.
  function coveredBases() {
    var chroms = new Map(), stored = 0, tooMany = false;
    return {
      add: function(c, s, e) {
        if (tooMany || !isFinite(s) || !isFinite(e) || e <= s) return;
        var ch = chroms.get(c);
        if (!ch) chroms.set(c, ch = { runs: [], sorted: true });
        var runs = ch.runs, last = runs.length - 2;
        if (last >= 0 && s >= runs[last]) {
          if (s <= runs[last + 1]) { if (e > runs[last + 1]) runs[last + 1] = e; return; }
        } else if (last >= 0) {
          ch.sorted = false;
        }
        if (++stored > MAX_KEPT_INTERVALS) { tooMany = true; return; }
        runs.push(s, e);
      },
      // The bases, or null past MAX_KEPT_INTERVALS separate runs
      result: function() {
        if (tooMany) return null;
        var total = 0;
        chroms.forEach(function(ch) {
          var runs = ch.runs, pairs = [];
          if (!ch.sorted) {
            for (var i = 0; i < runs.length; i += 2) pairs.push([runs[i], runs[i + 1]]);
            pairs.sort(function(a, b) { return a[0] - b[0]; });
          }
          var n = ch.sorted ? runs.length / 2 : pairs.length;
          var cs = -Infinity, ce = -Infinity;
          for (var k = 0; k < n; k++) {
            var s = ch.sorted ? runs[2 * k] : pairs[k][0], e = ch.sorted ? runs[2 * k + 1] : pairs[k][1];
            if (s <= ce) { if (e > ce) ce = e; }
            else { if (ce > cs) total += ce - cs; cs = s; ce = e; }
          }
          if (ce > cs) total += ce - cs;
        });
        return total;
      }
    };
  }

  // GenBank and EMBL flat files read line by line: the figures parseGenbank
  // gives (Records, Total length, Features but source, Genes, CDS, GC % over
  // A/C/G/T, and a lone record's Topology and Organism), by its rules.
  function flatFileSummary() {
    var records = 0, total = 0, features = 0, genes = 0, cds = 0, gc = 0, acgt = 0;
    var embl = null, rec = null, section = null;
    function finish() {
      if (!rec) return;
      records++;
      total += rec.seq || rec.stated;
      if (records === 1) { var first = rec; flat.first = first; }
      rec = null; section = null;
    }
    function feature(line) {
      if (line.charAt(5) === " ") return;
      var key = line.substring(5, 21).trim();
      if (!key) return;
      if (key !== "source") features++;
      if (key === "gene") genes++;
      else if (key === "CDS") cds++;
    }
    function sequence(line) {
      for (var i = 0; i < line.length; i++) {
        var c = line.charCodeAt(i);
        if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
          rec.seq++;
          c &= ~32;
          if (c === 71 || c === 67) { gc++; acgt++; } else if (c === 65 || c === 84) acgt++;
        }
      }
    }
    var flat = {
      first: null,
      line: function(raw) {
        var line = raw.replace(/\s+$/, "");
        if (!line) return;
        if (embl === null) embl = /^ID {3}/.test(line);
        if (line === "//") { finish(); return; }
        if (embl) {
          var code = line.substring(0, 2), body = line.substring(5);
          if (code === "ID") {
            finish();
            var bp = (body.match(/(\d+)\s*(BP|AA)\.?\s*$/i) || [])[1];
            rec = { stated: bp ? parseInt(bp, 10) : 0, seq: 0, topology: /circular/i.test(body) ? "circular" : "linear", organism: "" };
          } else if (!rec) return;
          else if (code === "OS") { if (!rec.organism) rec.organism = body.trim(); }
          else if (code === "FT") { section = "features"; feature("  " + line.substring(2)); }
          else if (code === "SQ") section = "seq";
          else if (code === "  " && section === "seq") sequence(line);
          return;
        }
        if (/^LOCUS\s/.test(line)) {
          finish();
          var t = line.substring(12).trim().split(/\s+/), len = 0;
          for (var k = 1; k < t.length; k++) if (/^(bp|aa)$/i.test(t[k]) && /^\d+$/.test(t[k - 1])) len = parseInt(t[k - 1], 10);
          rec = { stated: len, seq: 0, topology: /\bcircular\b/i.test(line) ? "circular" : "linear", organism: "" };
          return;
        }
        if (!rec) return;
        if (/^[A-Z]/.test(line)) {
          var field = line.substring(0, 12).trim();
          section = field === "FEATURES" ? "features" : field === "ORIGIN" ? "seq" : null;
          return;
        }
        if (section === "seq") sequence(line);
        else if (section === "features") feature(line);
        else if (section === null && /^ {2}ORGANISM/.test(line)) rec.organism = line.substring(12).trim();
      },
      result: function() {
        finish();
        var out = { "Records": records, "Total length": total, "Features": features, "Genes": genes, "CDS": cds };
        if (acgt) out["GC %"] = Number((gc / acgt * 100).toFixed(1));
        if (records === 1 && flat.first) {
          out["Topology"] = flat.first.topology;
          if (flat.first.organism) out["Organism"] = flat.first.organism;
        }
        return out;
      }
    };
    return flat;
  }

  function wholeFileSummary(parsed) {
    var fmt = parsed.format, sub = parsed.subtype && parsed.subtype !== "bed" ? parsed.subtype : null;
    var protein = parsed.seqType === "protein";
    var lengths = lengthCounts(), widths = lengthCounts(), covered = coveredBases();
    var chroms = new Set(), types = {}, residues = {};
    var gc = 0, notN = 0, letters = 0, seqOpen = false, seqLen = 0;
    var q = { means: 0, meanSum: 0, q30Reads: 0, bases: 0, q30: 0 };
    var rows = 0, mapped = 0, paired = 0, sumWidth = 0;
    var value = { len: 0, weighted: 0, min: Infinity, max: -Infinity }, signal = { n: 0, sum: 0 }, withQ = 0, qBelow = 0;
    var flat = fmt === "genbank" ? flatFileSummary() : null;
    var means = (parsed.columns || []).map(function(col, ci) {
      return (parsed.colTypes || [])[ci] === "num" ? { sum: 0, n: 0 } : null;
    });

    function endSequence() {
      if (seqOpen) lengths.add(seqLen);
      seqOpen = false; seqLen = 0;
    }
    return {
      // A GenBank or EMBL line.
      flatLine: function(line) { if (flat) flat.line(line); },
      // A FASTA line, header or sequence.
      fastaLine: function(line) {
        if (line.charAt(0) === ">") { endSequence(); seqOpen = true; return; }
        seqOpen = true;
        seqLen += line.length;
        for (var i = 0; i < line.length; i++) {
          var c = line.charCodeAt(i) & ~32; // upper case
          if (protein) {
            if (c >= 65 && c <= 90) { var a = String.fromCharCode(c); residues[a] = (residues[a] || 0) + 1; letters++; }
          } else {
            if (c === 71 || c === 67) gc++;
            if (c !== 78) notN++;
          }
        }
      },
      // A FASTQ read: its sequence length and quality line.
      fastqRead: function(len, qual) {
        lengths.add(len);
        if (!qual.length) return;
        var sum = 0, n30 = 0;
        for (var i = 0; i < qual.length; i++) { var v = qual.charCodeAt(i) - 33; sum += v; if (v >= 30) n30++; }
        var mean = sum / qual.length;
        q.means++; q.meanSum += mean; if (mean >= 30) q.q30Reads++;
        q.bases += qual.length; q.q30 += n30;
      },
      // A parsed row of a tabular format.
      row: function(r) {
        rows++;
        if (fmt === "bed") {
          chroms.add(r[0]);
          var s = Number(r[1]), e = Number(r[2]);
          covered.add(r[0], s, e);
          sumWidth += e - s;
          if (sub === "bedgraph") {
            var v = Number(r[3]);
            if (!isNaN(v)) { value.len += e - s; value.weighted += v * (e - s); if (v < value.min) value.min = v; if (v > value.max) value.max = v; }
          } else if (sub) {
            widths.add(e - s);
            var sv = Number(r[6]);
            if (!isNaN(sv)) { signal.n++; signal.sum += sv; }
            var qv = Number(r[8]);
            if (!isNaN(qv) && qv >= 0) { withQ++; if (qv > 1.30103) qBelow++; }
          }
        } else if (fmt === "gff") {
          chroms.add(r[0]);
          types[r[2]] = (types[r[2]] || 0) + 1;
        } else if (fmt === "sam") {
          if (!(r[1] & 4)) mapped++;
          if (r[1] & 1) paired++;
        } else if (fmt === "csv" || fmt === "tsv") {
          for (var ci = 0; ci < means.length; ci++) {
            if (!means[ci]) continue;
            // A piece of the file may have guessed a column's type otherwise
            var x = typeof r[ci] === "string" && r[ci] !== "" ? Number(r[ci]) : r[ci];
            if (typeof x === "number" && !isNaN(x)) { means[ci].sum += x; means[ci].n++; }
          }
        }
      },
      // The figures, or null for a format without a summary here.
      result: function() {
        var total;
        if (flat) return flat.result();
        if (fmt === "fasta") {
          endSequence();
          var n = lengths.n();
          if (!n) return {};
          total = lengths.total();
          var common = { "Avg length": Math.round(total / n), "Min length": lengths.min(), "Max length": lengths.max() };
          if (protein) {
            var top = Object.keys(residues).map(function(k) { return [k, residues[k]]; })
              .sort(function(a, b) { return b[1] - a[1]; }).slice(0, 5)
              .map(function(e) { return e[0] + " " + (e[1] / letters * 100).toFixed(1) + "%"; }).join(", ");
            return Object.assign({ "Sequences": n, "Total residues": total }, common, { "Type": "Protein", "Top residues": top });
          }
          return Object.assign({ "Sequences": n, "Total bp": total }, common,
            { "N50": lengths.n50(), "GC %": notN ? (gc / notN * 100).toFixed(1) + "%" : "N/A" });
        }
        if (fmt === "fastq") {
          var reads = lengths.n();
          total = lengths.total();
          var pct = function(a, b) { return b ? (a / b * 100).toFixed(1) + "%" : "0%"; };
          return {
            "Reads": reads, "Total bp": total,
            "Avg length": reads ? Math.round(total / reads) : 0,
            "Min length": lengths.min(), "Max length": lengths.max(),
            "Mean quality": q.means ? (q.meanSum / q.means).toFixed(1) : 0,
            "Q30 bases": pct(q.q30, q.bases), "Q30+ reads": pct(q.q30Reads, q.means)
          };
        }
        var bases = covered.result();
        var coveredCard = bases === null ? "not counted (over " + MAX_KEPT_INTERVALS.toLocaleString("en-US") + " unsorted regions)" : bases;
        if (fmt === "bed" && sub === "bedgraph") {
          return {
            "Intervals": rows, "Total bp covered": coveredCard,
            "Mean value": value.len ? Number((value.weighted / value.len).toPrecision(4)) : 0,
            "Min value": rows ? value.min : 0, "Max value": rows ? value.max : 0,
            "Chromosomes": chroms.size
          };
        }
        if (fmt === "bed" && sub) {
          var peaks = {
            "Peaks": rows, "Median width": Math.round(widths.median()), "Total bp covered": coveredCard,
            "Mean signal": signal.n ? Number((signal.sum / signal.n).toPrecision(4)) : 0,
            "Chromosomes": chroms.size
          };
          if (withQ) peaks["q < 0.05"] = qBelow;
          return peaks;
        }
        if (fmt === "bed") {
          return {
            "Regions": rows, "Total bp covered": coveredCard,
            "Avg region size": rows ? Math.round(sumWidth / rows) : 0, "Chromosomes": chroms.size
          };
        }
        if (fmt === "gff") {
          var out = { "Features": rows, "Chromosomes": chroms.size };
          Object.keys(types).map(function(k) { return [k, types[k]]; }).sort(function(a, b) { return b[1] - a[1]; })
            .slice(0, 5).forEach(function(t) { out[t[0]] = t[1]; });
          return out;
        }
        if (fmt === "sam") {
          return {
            "Alignments": rows, "Mapped": mapped, "Unmapped": rows - mapped, "Paired": paired,
            "Map rate": rows ? (mapped / rows * 100).toFixed(1) + "%" : "0%"
          };
        }
        if (fmt === "csv" || fmt === "tsv") {
          var t = { "Rows": rows, "Columns": (parsed.columns || []).length };
          means.forEach(function(m, ci) { if (m && m.n) t[parsed.columns[ci] + " (mean)"] = (m.sum / m.n).toFixed(2); });
          return t;
        }
        return null;
      }
    };
  }

  // Counts different values, whatever their length: a number when exact, or
  // text saying how many there are at least, from 10,000 on or once the
  // values kept for comparison pass maxChars characters.
  function distinctCounter(maxChars) {
    var seen = new Set(), chars = 0, atLeast = "";
    return {
      add: function(v) {
        if (atLeast) return;
        v = String(v);
        if (seen.has(v)) return;
        seen.add(v);
        chars += v.length;
        if (seen.size > 10000) atLeast = ">10,000";
        else if (chars > maxChars) atLeast = "\u2265" + seen.size.toLocaleString();
        if (atLeast) seen = null;
      },
      result: function() { return atLeast || seen.size; }
    };
  }

  // ── Genome positions ────────────────────────────────────────────────

  // Which of `names` a typed or foreign sequence name means, or null. The
  // same name wins; then the same ignoring case; then the same but for a
  // leading "chr" (1 and chr1), if exactly one name fits. M and MT are not
  // matched to each other: hg19's chrM and GRCh37's MT are different
  // sequences.
  function matchSequenceName(name, names) { return sequenceMatcher(names)(name); }

  // The same for many names against one list, which is looked through once.
  function sequenceMatcher(names) {
    var same = new Set(names), low = new Map(), bare = new Map();
    var add = function(map, key, n) { var a = map.get(key); if (a) a.push(n); else map.set(key, [n]); };
    same.forEach(function(n) {
      var l = String(n).toLowerCase();
      add(low, l, n);
      add(bare, l.replace(/^chr/, ""), n);
    });
    return function(name) {
      name = String(name);
      if (same.has(name)) return name;
      var l = name.toLowerCase(), b = l.replace(/^chr/, "");
      var hits = low.get(l) || (b && bare.get(b)) || [];
      return hits.length === 1 ? hits[0] : null;
    };
  }

  // "chr1", "chr1:12,345" or "chr1:1k-5k" as { name, start, end }: 1-based,
  // both ends included; end is null for a single place, and both are null for
  // a whole sequence. `names`, when given, settles names that have a colon of
  // their own (HLA-A*01:01). null when it is not a region.
  function parseRegion(text, names) {
    var t = String(text || "").trim();
    if (!t) return null;
    if (names && matchSequenceName(t, names)) return { name: matchSequenceName(t, names), start: null, end: null };
    var m = t.match(/^(.+):(\d[\d,]*(?:\.\d+)?[kmKM]?)(?:\s*(?:-|\u2013|\.\.)\s*(\d[\d,]*(?:\.\d+)?[kmKM]?))?$/);
    var place = function(v) {
      var u = v.match(/^([\d,.]+)([kmKM]?)$/), n = Number(u[1].replace(/,/g, ""));
      if (u[2]) {
        // 1.005k is 1005: the product is rounded when it is that close
        n *= u[2].toLowerCase() === "k" ? 1e3 : 1e6;
        if (Math.abs(n - Math.round(n)) < 1e-6) n = Math.round(n);
      }
      return isFinite(n) && n === Math.floor(n) ? n : NaN;
    };
    if (!m) return /\s/.test(t) || /:/.test(t) ? null : { name: t, start: null, end: null };
    var start = place(m[2]), end = m[3] === undefined ? null : place(m[3]);
    // Positions are 1-based: a range that ends before 1 (chr1:0-0) is none
    if (isNaN(start) || (end !== null && (isNaN(end) || end < start || end < 1))) return null;
    var name = m[1].trim();
    return { name: (names && matchSequenceName(name, names)) || name, start: Math.max(1, start), end: end };
  }

  // Bases of the reference a CIGAR covers (M, D, N, = and X).
  function cigarSpan(cigar) {
    var len = 0, re = /(\d+)([MIDNSHP=X])/g, m;
    while ((m = re.exec(String(cigar)))) if ("MDN=X".indexOf(m[2]) !== -1) len += Number(m[1]);
    return len;
  }

  // The place of a table row, 1-based with both ends included, whatever the
  // format counts in: { name, start, end }, or null for a row without one.
  function rowSpan(format, row) {
    var name, start, end;
    if (format === "vcf") { name = row[0]; start = Number(row[1]); end = start + Math.max(1, String(row[3] || "").length) - 1; }
    else if (format === "bed") { name = row[0]; start = Number(row[1]) + 1; end = Math.max(start, Number(row[2])); }
    else if (format === "gff") { name = row[0]; start = Number(row[3]); end = Number(row[4]); }
    else if (format === "sam") {
      name = row[2]; start = Number(row[3]);
      end = start + Math.max(1, (row[1] & 4) ? 0 : cigarSpan(row[5])) - 1;
      if (name === "*" || start < 1) return null;
    } else return null;
    return isFinite(start) && isFinite(end) ? { name: String(name), start: start, end: end } : null;
  }

  // ── The view: one description, used by the table and by its code ──
  // A view is { format, file, columns, colTypes, filters: [{col, values}],
  // region: {col, name, start, end} or null, search: {term, regex},
  // motif, sort: [{col, asc}], hidden: [col], picked, bookmarks }.
  // filterView and sortView give the rows the table shows; bioLangFromView
  // writes BioLang that gives the same records in the same order.

  // The order of two cells: numbers by value, anything else as text by
  // character code, as BioLang, Python and `sort` order text.
  function compareCells(a, b) {
    if (typeof a === "number" && typeof b === "number") {
      if (a !== a || b !== b) return (a !== a ? 1 : 0) - (b !== b ? 1 : 0);
      return a < b ? -1 : a > b ? 1 : 0;
    }
    var x = String(a), y = String(b);
    return x < y ? -1 : x > y ? 1 : 0;
  }

  function isSeqColType(t) { return t === "seq" || t === "pseq"; }

  // rows: [{row, idx}]. Keeps those the view's filters let through.
  function filterView(view, rows) {
    var out = rows;
    if (view.picked) out = out.filter(function(item) { return view.picked[item.idx] === 1; });
    var filters = view.filters || [];
    var region = view.region;
    if (filters.length || region) {
      var sets = filters.map(function(fl) { return { col: fl.col, set: new Set(fl.values.map(String)) }; });
      out = out.filter(function(item) {
        if (region) {
          var at = rowSpan(view.format, item.row);
          if (!at || at.start > region.end || at.end < region.start) return false;
        }
        for (var i = 0; i < sets.length; i++) if (!sets[i].set.has(String(item.row[sets[i].col]))) return false;
        return true;
      });
    }
    if (view.motif) {
      var motifRe = null;
      try { motifRe = new RegExp(view.motif, "i"); } catch (e) { motifRe = null; }
      var seqCols = (view.colTypes || []).map(function(t, i) { return isSeqColType(t) ? i : -1; }).filter(function(i) { return i >= 0; });
      if (motifRe && seqCols.length) out = out.filter(function(item) {
        return seqCols.some(function(ci) { return motifRe.test(String(item.row[ci])); });
      });
    }
    var search = view.search;
    if (search && search.term) {
      if (search.regex) {
        var re = null;
        try { re = new RegExp(search.term, "i"); } catch (e) { re = null; }
        if (re) out = out.filter(function(item) { return item.row.some(function(c) { return re.test(String(c)); }); });
      } else {
        var term = search.term.toLowerCase();
        out = out.filter(function(item) { return item.row.some(function(c) { return String(c).toLowerCase().indexOf(term) !== -1; }); });
      }
    }
    if (view.bookmarks && view.bookmarks.size) out = out.filter(function(item) { return view.bookmarks.has(item.idx); });
    if (view.quick && view.quick.length) out = out.filter(function(item) {
      return view.quick.every(function(q) { return quickTest(view, q, item.row); });
    });
    return out;
  }

  // The rows in the view's order; equal rows keep the file's order.
  function sortView(view, rows) {
    var keys = view.sort || [];
    if (!keys.length) return rows;
    return rows.slice().sort(function(a, b) {
      for (var i = 0; i < keys.length; i++) {
        var c = compareCells(a.row[keys[i].col], b.row[keys[i].col]);
        if (c !== 0) return keys[i].asc ? c : -c;
      }
      return a.idx - b.idx;
    });
  }

  var BL_RESERVED = ["and", "as", "break", "continue", "else", "end", "false", "fn", "for", "given", "if", "import",
    "in", "let", "match", "nil", "not", "or", "pipeline", "return", "true", "when", "while", "struct", "enum", "type"];

  // A BioLang string literal. BioLang writes other control characters as
  // \u{..}, with braces.
  function blString(s) {
    return '"' + String(s).replace(/[\\"\u0000-\u001f\u007f]/g, function(c) {
      var named = { "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t" }[c];
      return named || "\\u{" + c.charCodeAt(0).toString(16) + "}";
    }) + '"';
  }

  // A cell of a number column as a BioLang number, or nil when it is none
  // (GFF's "." score, an empty cell).
  var NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  function blNumber(v) {
    var n = typeof v === "number" ? v : (typeof v === "string" && NUMBER_TEXT.test(v.trim()) ? Number(v.trim()) : NaN);
    return isFinite(n) ? String(n) : "nil";
  }

  // Column names made different as R's make.unique does: a second "b" is
  // "b.1", a third "b.2", skipping names already taken. (A table literal
  // keeps one column per name, so a repeated one was lost.)
  // Whether a table's first row is a header. It is data when every number
  // column (types[ci] "num", judged from the rows below) has a number there
  // too, inside the range of that column's first 100 values, as UCI's
  // iris.data and abalone.data start. A header of years over a column of
  // percentages (2019 above 0 to 100) stays a header; a table with no
  // number columns keeps its first row as the header.
  function firstRowIsData(first, rows, types) {
    var numberColumns = 0;
    for (var ci = 0; ci < types.length; ci++) {
      if (types[ci] !== "num") continue;
      numberColumns++;
      var text = first[ci] === undefined ? "" : String(first[ci]).trim();
      var v = Number(text);
      if (text === "" || isNaN(v)) return false;
      var min = Infinity, max = -Infinity;
      for (var ri = 0; ri < Math.min(rows.length, 100); ri++) {
        var cell = rows[ri][ci], n = typeof cell === "number" ? cell : Number(String(cell).trim());
        if (cell === undefined || String(cell).trim() === "" || isNaN(n)) continue;
        if (n < min) min = n;
        if (n > max) max = n;
      }
      if (!(v >= min && v <= max)) return false;
    }
    return numberColumns > 0;
  }

  function uniqueNames(columns) {
    var taken = new Set(columns.map(String)), seen = new Set();
    return columns.map(function(c) {
      c = String(c);
      if (!seen.has(c)) { seen.add(c); return c; }
      for (var k = 1; ; k++) {
        var n = c + "." + k;
        if (!taken.has(n)) { taken.add(n); seen.add(n); return n; }
      }
    });
  }

  // `let name = table({...})` for the first maxRows rows: every value as it
  // is in the file (no cut text, no 0 for a missing number).
  // Starter lines for the BioPeek console, from the table's columns (as
  // the console names them) and its format. Each runs on the core build.
  function consoleSnippets(format, columns, colTypes, hasFiltered) {
    var names = uniqueNames(columns), out = [];
    var field = function(n) { return /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? "r." + n : "r[" + blString(n) + "]"; };
    var has = function(n) { return names.indexOf(n) !== -1; };
    var add = function(label, code) { out.push({ label: label, code: code }); };
    add("How many rows", "data |> nrow()");
    if (hasFiltered) add("Rows the table shows", "filtered |> nrow()");
    var byFormat = {
      vcf: has("FILTER") && ["PASS variants", "data |> filter(|r| r.FILTER == \"PASS\") |> nrow()"],
      gff: has("type") && ["Genes", "data |> filter(|r| r.type == \"gene\") |> nrow()"],
      gtf: has("type") && ["Genes", "data |> filter(|r| r.type == \"gene\") |> nrow()"],
      sam: has("MAPQ") && ["Reads with MAPQ 30 or more", "data |> filter(|r| r.MAPQ >= 30) |> nrow()"],
      bam: has("MAPQ") && ["Reads with MAPQ 30 or more", "data |> filter(|r| r.MAPQ >= 30) |> nrow()"],
      fastq: has("avg_qual") && ["Reads with mean quality 30 or more", "data |> filter(|r| r.avg_qual >= 30) |> nrow()"],
      fasta: has("length") && ["Lengths", "col(data, \"length\") |> summary()"]
    }[format];
    if (byFormat) add(byFormat[0], byFormat[1]);
    var num = -1, cat = -1;
    for (var i = 0; i < names.length; i++) {
      if (num < 0 && colTypes[i] === "num") num = i;
      if (cat < 0 && colTypes[i] !== "num" && /^(CHROM|chrom|seqid|RNAME|type|FILTER|strand|kind|chain|record|Chromosome|chr)$/.test(names[i])) cat = i;
    }
    if (num >= 0) {
      add("Summary of " + names[num], "col(data, " + blString(names[num]) + ") |> summary()");
      add("Top 10 by " + names[num], "data |> sort_by(|r| -" + field(names[num]) + ") |> head(10)");
    }
    if (cat >= 0) add("Counts of " + names[cat], "data |> value_counts(" + blString(names[cat]) + ")");
    add("Describe every column", "describe(data)");
    return out;
  }

  function bioLangTable(name, columns, colTypes, rows, maxRows) {
    var count = Math.min(rows.length, maxRows);
    var names = uniqueNames(columns);
    var parts = names.map(function(col, ci) {
      var number = colTypes[ci] === "num";
      var values = new Array(count);
      for (var ri = 0; ri < count; ri++) {
        var v = rows[ri][ci];
        values[ri] = number ? blNumber(v) : (v === undefined || v === null ? "nil" : blString(v));
      }
      return "  " + blString(col) + ": [" + values.join(", ") + "]";
    });
    return "let " + name + " = table({\n" + parts.join(",\n") + "\n})\n";
  }
  function blField(name) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && BL_RESERVED.indexOf(name) < 0 ? "r." + name : "r[" + blString(name) + "]";
  }

  // How each BioPeek column is read from BioLang's record, giving the value
  // the table holds: numbers as numbers, text as the same text. null: the
  // column has no counterpart in what BioLang's reader gives.
  var BL_COLUMNS = {
    vcf: { CHROM: "r.chrom", POS: "r.pos", ID: "r.id", REF: "r.ref", ALT: "r.alt",
      QUAL: 'if r.qual == nil { "." } else { r.qual }', FILTER: "r.filter" },
    gff: { seqid: "r.seqid", source: "r.source", type: 'r["type"]', start: "r.start", end: 'r["end"]',
      score: 'if r.score == nil { "." } else { r.score }', strand: "r.strand", phase: "r.phase", attributes: "r.attributes" },
    sam: { QNAME: "r.qname", FLAG: "r.flag", RNAME: "r.rname", POS: "r.pos", MAPQ: "r.mapq", CIGAR: "r.cigar",
      RNEXT: "r.rnext", PNEXT: "r.pnext", TLEN: "r.tlen", SEQ: "str(r.seq)", QUAL: "r.qual" },
    bed: { chrom: "r.chrom", start: "r.start", end: 'r["end"]', name: "r.name", score: "str(r.score)", strand: "r.strand" },
    // BioPeek's description is the whole header line; BioLang splits off
    // the id, and the two are joined again by the usual single space.
    fasta: { id: "r.id", description: 'if r.description == "" { r.id } else { r.id + " " + r.description }', length: "r.length", sequence: "str(r.seq)" },
    fastq: { id: "r.id", length: "r.length", sequence: "str(r.seq)", quality: "r.quality" }
  };
  var BL_READERS = { vcf: "read_vcf", csv: "read_csv", tsv: "read_tsv", fasta: "read_fasta", fastq: "read_fastq",
    bed: "read_bed", gff: "read_gff", sam: "read_sam" };

  function blColumn(view, ci) {
    var name = view.columns[ci];
    if (view.format === "csv" || view.format === "tsv") {
      var f = blField(name);
      return view.colTypes[ci] === "num" ? "if " + f + ' == nil { "" } else { ' + f + " }"
        : "if " + f + ' == nil { "" } else { str(' + f + ") }";
    }
    if (view.format === "bed" && view.subtype && ci > 2) return null;
    var map = BL_COLUMNS[view.format];
    return map && Object.prototype.hasOwnProperty.call(map, name) ? map[name] : null;
  }

  // BioLang for a region test: the same span rowSpan gives each record.
  function blRegion(format, start, end) {
    var S = String(start), E = String(end);
    if (format === "vcf") return "r.pos <= " + E + " and (if len(r.ref) > 1 { r.pos + len(r.ref) - 1 } else { r.pos }) >= " + S;
    if (format === "bed") return "r.start + 1 <= " + E + " and (r[\"end\"] >= " + S + " or r.start + 1 >= " + S + ")";
    if (format === "gff") return "r.start <= " + E + " and r[\"end\"] >= " + S;
    if (format === "sam") return 'r.rname != "*" and r.pos >= 1 and r.pos <= ' + E + " and (if r.is_unmapped or r.end_pos < r.pos { r.pos } else { r.end_pos }) >= " + S;
    return null;
  }

  // A filter's values as BioLang: numbers for a number column, text for
  // any other (a gene named "12" stays "12").
  function blValues(values, numeric) {
    var nums = [], texts = [];
    values.forEach(function(v) {
      var s = String(v);
      if (numeric && s !== "" && String(Number(s)) === s) nums.push(s); else texts.push(blString(s));
    });
    return { nums: nums, texts: texts };
  }

  // An expression of the record r, for another name: r outside quoted text
  // and not after a dot (columns named "r" or "gene r" keep their names).
  function blRename(expr, name) {
    var out = "", inText = false;
    for (var i = 0; i < expr.length; i++) {
      var c = expr.charAt(i);
      if (inText) {
        out += c;
        if (c === "\\") { out += expr.charAt(++i); continue; }
        if (c === '"') inText = false;
        continue;
      }
      if (c === '"') { inText = true; out += c; continue; }
      // r itself, not a field r (x.r) or part of a longer name
      if (c === "r" && !/[\w$.]/.test(expr.charAt(i - 1) || "") && !/[\w$]/.test(expr.charAt(i + 1) || "")) { out += name; continue; }
      out += c;
    }
    return out;
  }

  // { code, notes }: BioLang that reads the file and keeps, in order, the
  // records the view shows. A part of the view that BioLang cannot express
  // is named in notes (and in a comment), never left out silently.
  function bioLangFromView(view) {
    var notes = [];
    var reader = BL_READERS[view.format];
    if (!reader) return { code: "", notes: ["BioLang has no reader for " + view.format + " files"] };
    var pipes = [];
    var col = function(ci, why) {
      var e = blColumn(view, ci);
      if (e === null) notes.push(why + " uses the column " + view.columns[ci] + ", which BioLang's " + reader + " does not give");
      return e;
    };
    if (view.picked) notes.push("only the records picked in another view are shown");
    if (view.bookmarks && view.bookmarks.size) notes.push("only starred records are shown");
    (view.filters || []).forEach(function(fl) {
      var e = col(fl.col, "a filter");
      if (e === null) return;
      var v = blValues(fl.values, (view.colTypes || [])[fl.col] === "num");
      var tests = [];
      if (v.nums.length) tests.push("[" + v.nums.join(", ") + "] |> contains(" + e + ")");
      if (v.texts.length) tests.push("[" + v.texts.join(", ") + "] |> contains(" + e + ")");
      pipes.push("  |> filter(|r| " + (tests.length ? tests.join(" or ") : "false") + ")");
    });
    if (view.region) {
      var rt = blRegion(view.format, view.region.start, view.region.end);
      if (rt) pipes.push("  |> filter(|r| " + rt + ")");
      else notes.push("the region " + view.region.name + ":" + view.region.start + "-" + view.region.end + " is not reproduced");
    }
    if (view.motif) {
      var seqs = (view.colTypes || []).map(function(t, i) { return isSeqColType(t) ? i : -1; }).filter(function(i) { return i >= 0; });
      var exprs = seqs.map(function(ci) { return col(ci, "the motif search"); }).filter(function(e) { return e !== null; });
      if (exprs.length) pipes.push("  |> filter(|r| " + exprs.map(function(e) { return "regex_match(" + e + ", " + blString("(?i)" + view.motif) + ")"; }).join(" or ") + ")");
    }
    if (view.search && view.search.term) {
      var all = view.columns.map(function(_, ci) { return blColumn(view, ci); });
      if (all.some(function(e) { return e === null; })) {
        notes.push("the search for \"" + view.search.term + "\" looks in every column, and BioLang's " + reader + " does not give them all");
      } else {
        var test = view.search.regex ? "regex_match(str(c), " + blString("(?i)" + view.search.term) + ")"
          : "lower(str(c)) |> contains(" + blString(view.search.term.toLowerCase()) + ")";
        pipes.push("  |> filter(|r| [" + all.join(", ") + "] |> any(|c| " + test + "))");
      }
    }
    var keys = (view.sort || []).map(function(k) { return { e: col(k.col, "the sort"), asc: k.asc }; })
      .filter(function(k) { return k.e !== null; });
    if (keys.length) {
      var cmp = "0";
      for (var i = keys.length - 1; i >= 0; i--) {
        var a = blRename(keys[i].e, "a"), b = blRename(keys[i].e, "b");
        var one = keys[i].asc ? "order(" + a + ", " + b + ")" : "order(" + b + ", " + a + ")";
        cmp = i === keys.length - 1 ? one : "if " + one + " != 0 { " + one + " } else { " + cmp + " }";
      }
      pipes.push("  |> sort_by(|a, b| " + cmp + ")");
    }
    var hidden = view.hidden || [];
    var isTable = ["csv", "tsv", "bed", "gff", "sam", "fasta", "fastq"].indexOf(view.format) >= 0;
    if (hidden.length && isTable) {
      var shownCols = [];
      view.columns.forEach(function(c, ci) {
        if (hidden.indexOf(ci) >= 0) return;
        var e = blColumn(view, ci);
        if (e === null) return;
        var m = /^r\.(\w+)$/.exec(e) || /^r\["([^"]+)"\]$/.exec(e) || /^str\(r\.(\w+)\)$/.exec(e);
        var field = view.format === "csv" || view.format === "tsv" ? c : m ? m[1] : null;
        if (field) shownCols.push(blString(field));
      });
      if (shownCols.length) pipes.push("  |> select(" + shownCols.join(", ") + ")");
    }
    var lines = ["# The records BioPeek shows for " + view.file + ", in the order shown."];
    notes.forEach(function(n) { lines.push("# Not reproduced: " + n + "."); });
    if (keys.length) {
      lines.push("# Order as the table sorts: numbers by value, text by character code.");
      lines.push("fn order(x, y) {");
      lines.push("  if is_num(x) and is_num(y) { if x < y { -1 } else if x > y { 1 } else { 0 } }");
      lines.push("  else if str(x) < str(y) { -1 } else if str(x) > str(y) { 1 } else { 0 }");
      lines.push("}");
    }
    var read = reader + "(" + blString(view.file) + ")";
    if (view.format === "fasta" || view.format === "fastq") read += " |> collect()";
    lines.push("let data = " + read);
    pipes.forEach(function(p) { lines.push(p); });
    lines.push("data");
    return { code: lines.join("\n"), notes: notes };
  }

  // ── A BioLang notebook (.bln, version 1) for the open file ─────
  // What each format's numbers and groups are, read from BioLang's records
  var NB_NUMBERS = {
    vcf: [["QUAL", "r.qual"]],
    gff: [["length", 'r["end"] - r.start + 1']],
    sam: [["MAPQ", "r.mapq"]],
    bed: [["length", 'r["end"] - r.start']],
    fasta: [["length", "r.length"], ["GC %", "gc_content(r.seq) * 100"]],
    fastq: [["length", "r.length"], ["mean quality", "mean_phred(r.quality)"]]
  };
  var NB_GROUPS = { vcf: ["CHROM", "r.chrom"], gff: ["type", 'r["type"]'], sam: ["RNAME", "r.rname"], bed: ["chrom", "r.chrom"] };
  function nbScalar(v) {
    v = String(v);
    return /^[A-Za-z0-9][A-Za-z0-9 ._()+-]*$/.test(v) && !/: |\s#/.test(v) && v.trim() === v ? v : JSON.stringify(v);
  }
  // Plain ```bl cells, which BioLang 1.9 runs too (it shows a cell with
  // {attributes} as text); the first line says what the cell is
  function nbCell(what, code) {
    return "```bl\n" + (what ? "# " + what + "\n" : "") + code + "\n```";
  }
  // view: describeView's; info: { sha256, bytes, size, version, made (ISO),
  // shown (records the table shows), total (records read), partial (true
  // when BioPeek read only the start of the file), protein, warnings,
  // figures: [[label, value, what]], groupCol (a CSV/TSV column to count
  // by, or -1) }
  function notebookFromView(view, info) {
    var made = bioLangFromView(view);
    if (!made.code) return null;
    var lines = made.code.split("\n");
    if (lines[lines.length - 1] === "data") lines.pop();
    var filtered = info.shown !== info.total, n = function(x) { return Number(x).toLocaleString("en-US"); };
    var out = [
      "---",
      "bln: 1",
      "title: " + nbScalar(view.file + ", as BioPeek showed it"),
      "date: " + info.made.slice(0, 10),
      'biolang: ">=1.9"'
    ];
    // Only key: value lines, which BioLang 1.9 reads too (an inputs: list
    // would need a url for input() to fetch; the file is local)
    out.push("---", "", "# " + view.file, "");
    out.push("BioPeek " + info.version + " made this notebook from `" + view.file + "` (" + info.size + (info.bytes >= 1024 ? ", " + n(info.bytes) + " bytes" : "") + (info.sha256 ? ", SHA-256 `" + info.sha256 + "`" : "") + ") on " + info.made.replace("T", " ").replace(/\.\d+Z$/, " UTC") + ". " +
      "The code reads the file by its name, so keep the notebook in the folder that holds it; `sha256sum` (or `Get-FileHash` on Windows) on the file should give the same SHA-256.", "");
    out.push("## The records", "");
    var exact = !made.notes.length;
    if (info.partial) out.push("BioPeek read the first " + n(info.total) + " records of the file (it reads a large file in part) and the table showed " + (filtered ? n(info.shown) + " of them" : "them all") +
      ". This cell reads the whole file" + (filtered ? (exact ? ", with the same filters, search and order." : "; it cannot give the same ones: " + made.notes.join("; ") + ".") : "."), "");
    else out.push(filtered ? "The table showed " + info.shown.toLocaleString("en-US") + " of " + info.total.toLocaleString("en-US") + " records, with its filters, search and order. " +
        (exact ? "This cell gives the same ones, in the same order." : "This cell cannot give exactly the same ones: " + made.notes.join("; ") + ".") :
      "The table showed all " + info.total.toLocaleString("en-US") + " records" + (view.sort && view.sort.length ? ", sorted. " + (exact ? "This cell gives them in the same order." : "This cell cannot give the same order: " + made.notes.join("; ") + ".") : "."), "");
    if (info.warnings && info.warnings.length) {
      out.push("BioPeek warned about this file; BioLang may refuse to read it until it is mended:", "");
      info.warnings.forEach(function(w) { out.push("- " + String(w).replace(/\r?\n/g, " ")); });
      out.push("");
    }
    out.push(nbCell("", lines.join("\n") + '\nprintln(f"{len(data)} records")'), "");
    if (info.figures && info.figures.length) {
      out.push("## BioPeek's figures", "", (filtered ? "For all the records BioPeek read, not only those shown. " : "") + "The cells below work some of them out again.", "");
      out.push("| Figure | Value | What it is |", "|---|---|---|");
      var cell = function(s) { return String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " "); };
      info.figures.forEach(function(fg) { out.push("| " + cell(fg[0]) + " | " + cell(fg[1]) + " | " + cell(fg[2] || "") + " |"); });
      out.push("");
    }
    var hidden = view.hidden || [], numbers = [], group = null;
    if (view.format === "csv" || view.format === "tsv") {
      view.columns.forEach(function(c, ci) {
        if (numbers.length < 4 && view.colTypes[ci] === "num" && hidden.indexOf(ci) < 0) numbers.push([c, "number(" + blField(c) + ")"]);
      });
      if (info.groupCol >= 0 && hidden.indexOf(info.groupCol) < 0) group = [view.columns[info.groupCol], blField(view.columns[info.groupCol])];
    } else if (!(hidden.length && view.format !== "vcf")) {
      numbers = (NB_NUMBERS[view.format] || []).filter(function(x) { return !(info.protein && /gc_content/.test(x[1])); });
      group = NB_GROUPS[view.format] || null;
    }
    if (numbers.length) {
      out.push("## Numbers", "");
      if (view.format === "csv" || view.format === "tsv") {
        out.push("A column BioPeek counts as numbers may hold some text (such as X and Y among chromosome numbers); BioLang then reads it all as text. `number` reads a value as BioPeek does: a number, or text that is one.", "");
        out.push(nbCell("number: a value as BioPeek reads it", "fn number(v) { if is_num(v) { v } else { try { float(v) } catch e { nil } } }"), "");
      }
      numbers.forEach(function(n) {
        out.push(nbCell("Summary of " + n[0], "data |> map(|r| " + n[1] + ") |> filter(|v| is_num(v)) |> summary()"), "");
      });
    }
    if (numbers.length || group) {
      out.push("## Charts", "");
      numbers.forEach(function(n) {
        out.push(nbCell("Histogram of " + n[0], "histogram(data |> map(|r| " + n[1] + ") |> filter(|v| is_num(v)), {title: " + blString(n[0]) + "})"), "");
      });
      if (group) {
        out.push(nbCell("Records by " + group[0], "let counts = to_table(data |> map(|r| {key: str(" + group[1] + ")}) |> count_by(\"key\"))\n" +
          "plot(counts, {type: \"bar\", x: \"key\", y: \"count\", title: " + blString("Records by " + group[0]) + "})"), "");
      }
    }
    return out.join("\n");
  }

  // ── Genome browser links ───────────────────────────────────────
  // Each assembly with its UCSC database and the Ensembl site and species
  // that show the same assembly. Ensembl's main site shows only the newest
  // assembly of a species, so the older ones point at the archive that
  // still does; an assembly with no Ensembl browser has ensembl: null.
  var ASSEMBLIES = [
    { key: "hg38", label: "Human GRCh38 (hg38)", ucsc: "hg38", ensembl: "https://www.ensembl.org/Homo_sapiens", chr: true,
      names: /^(hg38|grch38(\.p\d+)?|hs38(dh)?|gca_000001405\.(1[5-9]|2\d)|gcf_000001405\.(2[6-9]|[34]\d))$/i },
    { key: "hg19", label: "Human GRCh37 (hg19)", ucsc: "hg19", ensembl: "https://grch37.ensembl.org/Homo_sapiens", chr: true,
      names: /^(hg19|grch37(\.p\d+)?|b37|hs37d5|hs37|human_g1k_v37|gca_000001405\.(1[0-4]|[1-9])|gcf_000001405\.(1\d|2[0-5]))$/i },
    { key: "hs1", label: "Human T2T-CHM13 (hs1)", ucsc: "hs1", ensembl: null, chr: true,
      names: /^(hs1|t2t-chm13(v2(\.0)?)?|chm13(v2(\.0)?)?|gca_009914755\.\d)$/i },
    { key: "mm39", label: "Mouse GRCm39 (mm39)", ucsc: "mm39", ensembl: "https://www.ensembl.org/Mus_musculus", chr: true,
      names: /^(mm39|grcm39(\.p\d+)?|gca_000001635\.9)$/i },
    { key: "mm10", label: "Mouse GRCm38 (mm10)", ucsc: "mm10", ensembl: "https://nov2020.archive.ensembl.org/Mus_musculus", chr: true,
      names: /^(mm10|grcm38(\.p\d+)?|gca_000001635\.[2-8])$/i },
    { key: "rn7", label: "Rat mRatBN7.2 (rn7)", ucsc: "rn7", ensembl: "https://www.ensembl.org/Rattus_norvegicus", chr: true,
      names: /^(rn7|mratbn7\.2)$/i },
    { key: "danRer11", label: "Zebrafish GRCz11 (danRer11)", ucsc: "danRer11", ensembl: "https://www.ensembl.org/Danio_rerio", chr: true,
      names: /^(danrer11|grcz11)$/i },
    { key: "dm6", label: "Fly BDGP Release 6 (dm6)", ucsc: "dm6", ensembl: "https://www.ensembl.org/Drosophila_melanogaster", chr: true,
      names: /^(dm6|bdgp6(\.\d+)?|bdgp release 6)$/i },
    { key: "ce11", label: "Worm WBcel235 (ce11)", ucsc: "ce11", ensembl: "https://www.ensembl.org/Caenorhabditis_elegans", chr: true,
      names: /^(ce11|wbcel235)$/i },
    { key: "sacCer3", label: "Yeast R64 (sacCer3)", ucsc: "sacCer3", ensembl: "https://www.ensembl.org/Saccharomyces_cerevisiae", chr: true,
      names: /^(saccer3|r64(-1-1)?)$/i }
  ];

  // The assembly a name stands for (one of ASSEMBLIES), or null. A list of
  // names, such as a header's "GRCh38, hg38", is read name by name; names
  // that disagree give null.
  function assemblyFromName(text) {
    var found = null, clash = false;
    String(text || "").split(/[,;]\s*/).forEach(function(n) {
      var name = n.trim().replace(/\.(fa|fasta|fna)(\.gz)?$/i, "").replace(/^.*[\\/]/, "");
      if (!name) return;
      var a = ASSEMBLIES.filter(function(x) { return x.names.test(name); })[0];
      if (!a) return;
      if (found && found !== a) clash = true;
      found = a;
    });
    return clash ? null : found;
  }

  function assemblyByKey(key) { return ASSEMBLIES.filter(function(a) { return a.key === key; })[0] || null; }

  // A link to a place in a genome browser, or null with the reason.
  // span: { name, start, end }, 1-based and closed, as rowSpan gives it (so
  // a BED interval's start is already one more than the file's).
  function genomeLink(site, assemblyKey, span) {
    var a = assemblyByKey(assemblyKey);
    if (!a) return { url: null, why: "the assembly is not known" };
    if (!span || !isFinite(span.start) || !isFinite(span.end)) return { url: null, why: "the record has no place on the genome" };
    var name = String(span.name);
    var start = Math.max(1, Math.round(span.start)), end = Math.max(start, Math.round(span.end));
    if (site === "ucsc") {
      // UCSC names the chromosomes chr1 … chrX, chrY, chrM.
      var u = name;
      if (a.chr && !/^chr/i.test(u)) u = /^(MT|M)$/i.test(u) ? "chrM" : /^([0-9]+|[XYWZ]|[IVX]+|2L|2R|3L|3R|4)$/i.test(u) ? "chr" + u : u;
      return { url: "https://genome.ucsc.edu/cgi-bin/hgTracks?db=" + a.ucsc + "&position=" + encodeURIComponent(u + ":" + start + "-" + end), why: "" };
    }
    if (site === "ensembl") {
      if (!a.ensembl) return { url: null, why: "Ensembl has no browser for " + a.label };
      // Ensembl names them without chr; the mitochondrion is MT.
      var e = name.replace(/^chr/i, "");
      if (/^M$/i.test(e)) e = "MT";
      return { url: a.ensembl + "/Location/View?r=" + encodeURIComponent(e + ":" + start + "-" + end), why: "" };
    }
    return { url: null, why: "unknown site " + site };
  }

  // ── Reading a file in pieces ───────────────────────────────────
  // How much of text is whole records: up to the last line end, and for
  // FASTQ up to the end of the last whole 4-line record (the text must
  // start at a record, as a file does).
  function wholeRecordsEnd(text, format) {
    var end = text.lastIndexOf("\n") + 1;
    if (format === "fasta") {
      // The last record may go on past the text: end before its header,
      // unless it is the only one (see fastaCutRecord).
      var last = text.lastIndexOf("\n>", end - 1);
      return last > 0 ? last + 1 : end;
    }
    if (format !== "fastq") return end;
    var lines = 0, cut = 0, i = -1;
    while ((i = text.indexOf("\n", i + 1)) !== -1) {
      lines++;
      if (lines % 4 === 0) cut = i + 1;
    }
    return cut;
  }

  // True when a FASTA preview (text that the file goes on after, cut by
  // wholeRecordsEnd) holds one record only: that record is cut.
  function fastaCutRecord(preview) {
    var first = preview.indexOf(">");
    return first !== -1 && preview.indexOf("\n>", first) === -1;
  }

  // Counts a file's records from pieces of its text, as they come; a line
  // split between two pieces is counted once. FASTA counts ">" lines and
  // FASTQ every fourth; other formats count lines that are not headers.
  function recordCounter(format) {
    var count = 0, tail = "", lineInRecord = 0, headerRow = null;
    function line(l) {
      if (l.charAt(l.length - 1) === "\r") l = l.slice(0, -1);
      if (format === "fasta") { if (l.charAt(0) === ">") count++; return; }
      if (format === "fastq") {
        if (lineInRecord === 0 && l.charAt(0) === "@") count++;
        lineInRecord = (lineInRecord + 1) % 4;
        return;
      }
      if (format === "bed" && /^(track|browser)(\s|$)/.test(l)) return;
      if (format === "sam" && l.charAt(0) === "@") return; // header lines
      // Only a table has a header row of names; a GFF or VCF record may
      // start with a letter (chr1)
      var table = format === "csv" || format === "tsv" || format === "txt";
      if (l.charAt(0) === "#" || (table && !headerRow && count === 0 && /^[a-zA-Z]/.test(l))) {
        if (!headerRow) headerRow = l;
      } else if (l.trim()) count++;
    }
    return {
      add: function(text) {
        var lines = (tail + text).split("\n");
        tail = lines.pop();
        for (var i = 0; i < lines.length; i++) line(lines[i]);
      },
      end: function() { if (tail) line(tail); tail = ""; return count; },
      count: function() { return count; },
      headerRow: function() { return headerRow; }
    };
  }

  var core = {
    matchSequenceName: matchSequenceName,
    sequenceMatcher: sequenceMatcher,
    parseRegion: parseRegion,
    cigarSpan: cigarSpan,
    rowSpan: rowSpan,
    wholeRecordsEnd: wholeRecordsEnd,
    fastaCutRecord: fastaCutRecord,
    recordCounter: recordCounter,
    ASSEMBLIES: ASSEMBLIES,
    assemblyFromName: assemblyFromName,
    assemblyByKey: assemblyByKey,
    genomeLink: genomeLink,
    compareCells: compareCells,
    filterView: filterView,
    sortView: sortView,
    bioLangFromView: bioLangFromView,
    blRename: blRename,
    bioLangTable: bioLangTable,
    blString: blString,
    uniqueNames: uniqueNames,
    consoleSnippets: consoleSnippets,
    notebookFromView: notebookFromView,
    firstRowIsData: firstRowIsData,
    distinctCounter: distinctCounter,
    vcfVariantStats: vcfVariantStats,
    vcfHasAlt: vcfHasAlt,
    vcfKind: vcfKind,
    genotypeOf: genotypeOf,
    infoValue: infoValue,
    quickTest: quickTest,
    vcfInfoDefs: vcfInfoDefs,
    vcfAnnotationFormat: vcfAnnotationFormat,
    vcfWorstAnnotation: vcfWorstAnnotation,
    clinvarSignificance: clinvarSignificance,
    vcfSampleFields: vcfSampleFields,
    decodeGenotype: decodeGenotype,
    vcfSampleSummary: vcfSampleSummary,
    bedCoveredBases: bedCoveredBases,
    wholeFileSummary: wholeFileSummary,
    meanAndVariance: meanAndVariance,
    runningMoments: runningMoments,
    proxyUrl: proxyUrl,
    linkCarriesQuery: linkCarriesQuery,
    expandIUPAC: expandIUPAC,
    validateParsed: validateParsed,
    safeMin: safeMin,
    safeMax: safeMax,
    detectFormatFromName: detectFormatFromName,
    detectFormat: detectFormat,
    tablePreamble: tablePreamble,
    detectSeqType: detectSeqType,
    parseFasta: parseFasta,
    fastaStats: fastaStats,
    proteinStats: proteinStats,
    countKmers: countKmers,
    gcWindowPoints: gcWindowPoints,
    parseAccessions: parseAccessions,
    checkAccession: checkAccession,
    checkAccessions: checkAccessions,
    checkLink: checkLink,
    isWebPage: isWebPage,
    sameRecent: sameRecent,
    columnOrder: columnOrder,
    moveColumn: moveColumn,
    IUPAC_MAP: IUPAC_MAP,
    FORMAT_MAP: FORMAT_MAP
  };
  // SHA-256 (FIPS 180-4), fed in pieces so a large file need not be in
  // memory at once: var h = core.sha256(); h.update(bytes)...; h.hex()
  core.sha256 = function() {
    var K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
      0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
    var H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    var W = new Uint32Array(64), block = new Uint8Array(64), filled = 0, total = 0;
    function compress(b, o) {
      for (var i = 0; i < 16; i++) W[i] = (b[o + 4 * i] << 24) | (b[o + 4 * i + 1] << 16) | (b[o + 4 * i + 2] << 8) | b[o + 4 * i + 3];
      for (i = 16; i < 64; i++) {
        var x = W[i - 15], y = W[i - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
      }
      var a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var t1 = (h + S1 + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var t2 = (S0 + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      H[0] += a; H[1] += bb; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
    var api = {
      update: function(bytes) {
        var i = 0, n = bytes.length;
        total += n;
        if (filled) {
          while (filled < 64 && i < n) block[filled++] = bytes[i++];
          if (filled < 64) return api;
          compress(block, 0);
          filled = 0;
        }
        for (; i + 64 <= n; i += 64) compress(bytes, i);
        while (i < n) block[filled++] = bytes[i++];
        return api;
      },
      hex: function() {
        var bits = total * 8, pad = new Uint8Array((filled < 56 ? 56 : 120) - filled + 8);
        pad[0] = 0x80;
        var hi = Math.floor(bits / 4294967296), lo = bits >>> 0, e = pad.length;
        pad[e - 8] = hi >>> 24; pad[e - 7] = hi >>> 16; pad[e - 6] = hi >>> 8; pad[e - 5] = hi;
        pad[e - 4] = lo >>> 24; pad[e - 3] = lo >>> 16; pad[e - 2] = lo >>> 8; pad[e - 1] = lo;
        total -= pad.length;
        api.update(pad);
        var out = "";
        for (var k = 0; k < 8; k++) out += ("00000000" + H[k].toString(16)).slice(-8);
        return out;
      }
    };
    return api;
  };

  // A small menu under a button (Save: PNG, larger PNG, SVG). `items` is a
  // list of { label, run } or a function giving one when the menu opens. Up
  // and Down move, Escape or a click elsewhere closes it.
  core.saveMenu = function(button, items) {
    var menu = null;
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    function close(focus) {
      if (!menu) return;
      menu.remove();
      menu = null;
      button.setAttribute("aria-expanded", "false");
      document.removeEventListener("mousedown", outside, true);
      if (focus) button.focus();
    }
    function outside(e) { if (menu && !menu.contains(e.target) && !button.contains(e.target)) close(false); }
    button.addEventListener("click", function() {
      if (menu) { close(true); return; }
      menu = document.createElement("div");
      menu.className = "vw-save-menu";
      menu.setAttribute("role", "menu");
      (typeof items === "function" ? items() : items).forEach(function(it) {
        var b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "menuitem");
        b.tabIndex = -1;
        b.textContent = it.label;
        b.addEventListener("click", function() { close(true); it.run(); });
        menu.appendChild(b);
      });
      menu.addEventListener("keydown", function(e) {
        var all = Array.prototype.slice.call(menu.children), k = all.indexOf(document.activeElement);
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
        else if (e.key === "ArrowDown") { e.preventDefault(); all[(k + 1) % all.length].focus(); }
        else if (e.key === "ArrowUp") { e.preventDefault(); all[(k - 1 + all.length) % all.length].focus(); }
        else if (e.key === "Home" || e.key === "End") { e.preventDefault(); all[e.key === "Home" ? 0 : all.length - 1].focus(); }
        else if (e.key === "Tab") close(false);
      });
      document.body.appendChild(menu);
      var r = button.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
      menu.style.left = Math.max(4, Math.min(window.innerWidth - mw - 4, r.right - mw)) + "px";
      menu.style.top = (r.bottom + 4 + mh > window.innerHeight ? Math.max(4, r.top - mh - 4) : r.bottom + 4) + "px";
      button.setAttribute("aria-expanded", "true");
      document.addEventListener("mousedown", outside, true);
      menu.firstChild.focus();
    });
  };
  // An SVG's text as a PNG `scale` times its size, on `background`
  core.svgToPng = function(svgText, width, height, scale, background, done) {
    var canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    var g = canvas.getContext("2d"), url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml" })), img = new Image();
    img.onload = function() {
      g.scale(scale, scale);
      g.fillStyle = background;
      g.fillRect(0, 0, width, height);
      g.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob(done);
    };
    img.onerror = function() { URL.revokeObjectURL(url); done(null); };
    img.src = url;
  };
  // The usual choices for a picture drawn at a scale: `save(scale)`
  core.pngChoices = function(save) {
    return [{ label: "PNG", run: function() { save(2); } }, { label: "PNG, twice as large (for print)", run: function() { save(4); } }];
  };

  if (typeof module !== "undefined" && module.exports) module.exports = core;
  else root.BioPeekCore = core;
})(typeof globalThis !== "undefined" ? globalThis : this);
