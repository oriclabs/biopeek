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
    txt:   { icon: "📄", color: "#94a3b8" }
  };

  // Stage 2: Content-based format detection (text files)
  function detectFormatFromName(name) {
    var ext = (name.match(/\.([^.]+)$/) || [,""])[1].toLowerCase();
    if (ext === "gz") ext = (name.replace(/\.gz$/i, "").match(/\.([^.]+)$/) || [,""])[1].toLowerCase();
    if (ext === "fa" || ext === "fna" || ext === "faa" || ext === "fasta") return "fasta";
    if (ext === "fq" || ext === "fastq") return "fastq";
    if (ext === "vcf") return "vcf";
    if (ext === "bed" || ext === "bedgraph" || ext === "bdg" || ext === "narrowpeak" || ext === "broadpeak") return "bed";
    if (ext === "gff" || ext === "gff3" || ext === "gtf") return "gff";
    if (ext === "csv") return "csv";
    if (ext === "tsv") return "tsv";
    if (ext === "sam") return "sam";
    if (ext === "gb" || ext === "gbk" || ext === "gbff" || ext === "genbank" || ext === "embl") return "genbank";
    if (ext === "pdb" || ext === "ent" || ext === "cif" || ext === "mmcif") return "structure";
    return null;
  }

  function detectFormat(name, text) {
    var ext = (name.match(/\.([^.]+)$/) || [,"txt"])[1].toLowerCase();
    if (ext === "fa" || ext === "fna" || ext === "faa") ext = "fasta";
    if (ext === "fq") ext = "fastq";
    if (ext === "gff3" || ext === "gtf") ext = "gff";
    // bedGraph and ENCODE peak files are BED with more columns.
    if (ext === "bedgraph" || ext === "bdg" || ext === "narrowpeak" || ext === "broadpeak") ext = "bed";
    if (ext === "gb" || ext === "gbk" || ext === "gbff" || ext === "genbank" || ext === "embl") ext = "genbank";
    if (ext === "pdb" || ext === "ent" || ext === "cif" || ext === "mmcif") ext = "structure";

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
    if (head.indexOf("##fileformat=VCF") !== -1) return "vcf";
    if (head.indexOf("##gff-version") !== -1) return "gff";

    // FASTA: starts with >
    if (firstLine.charAt(0) === ">" && /^>[^\t]+/.test(firstLine)) return "fasta";

    // FASTQ: starts with @ and has + separator line
    if (firstLine.charAt(0) === "@" && head.indexOf("\n+\n") !== -1) return "fastq";

    // SAM: starts with @HD/@SQ/@RG/@PG header, or first data line has 11+ tab fields
    if (/^@(HD|SQ|RG|PG|CO)\t/m.test(head)) return "sam";
    if (firstLine.charAt(0) !== "@" && firstLine.split("\t").length >= 11) {
      // Verify SAM-like structure: col2=int(flag), col4=int(pos), col5=int(mapq)
      var samParts = firstLine.split("\t");
      if (!isNaN(parseInt(samParts[1])) && !isNaN(parseInt(samParts[3])) && !isNaN(parseInt(samParts[4]))) return "sam";
    }

    // GFF: 9 tab-separated columns, col4 and col5 are integers
    var gffLines = head.split("\n").filter(function(l) { return l && l.charAt(0) !== "#"; });
    if (gffLines.length > 0) {
      var gp = gffLines[0].split("\t");
      if (gp.length === 9 && !isNaN(parseInt(gp[3])) && !isNaN(parseInt(gp[4]))) return "gff";
    }

    // BED: 3+ tab columns, col2 and col3 are integers
    if (/^\S+\t\d+\t\d+/m.test(head)) {
      var bedLines = head.split("\n").filter(function(l) { return l && l.charAt(0) !== "#" && !l.startsWith("track") && !l.startsWith("browser"); });
      if (bedLines.length > 0) {
        var bp = bedLines[0].split("\t");
        if (bp.length >= 3 && !isNaN(parseInt(bp[1])) && !isNaN(parseInt(bp[2]))) return "bed";
      }
    }

    // If extension matches a known format, trust it (weaker signals)
    if (FORMAT_MAP[ext]) return ext;

    // CSV/TSV sniffing
    if (firstLine.indexOf(",") !== -1 && firstLine.split(",").length > 2) return "csv";
    if (firstLine.indexOf("\t") !== -1 && firstLine.split("\t").length > 2) return "tsv";

    return "txt";
  }

  // Stage 3: Post-parse validation — check if parsed result looks reasonable
  function validateParsed(result, name) {
    var warnings = [];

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

    if (result.format === "fastq") {
      // FASTQ should have quality strings matching sequence length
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
        var ch = s.charCodeAt(j) | 32; // lowercase
        if (ch === 97 || ch === 116 || ch === 99 || ch === 103) { total++; if (ch === 99 || ch === 103) gc++; }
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
    // Amino acid composition of first 10 sequences (sampled)
    var aaCounts = {};
    var sampleTotal = 0;
    records.slice(0, 10).forEach(function(r) {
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
  function vcfVariantStats(rows) {
    var out = { snps: 0, indels: 0, other: 0, refOnly: 0, ti: 0, tv: 0 };
    rows.forEach(function(r) {
      var ref = String(r[3]).toUpperCase();
      var alts = String(r[4]).toUpperCase().split(",").filter(function(a) { return a && a !== "." && a !== "*"; });
      if (!alts.length) { out.refOnly++; return; }
      var structural = alts.some(function(a) { return a.charAt(0) === "<" || /[\[\]]/.test(a); });
      if (structural) out.other++;
      else if (ref.length === 1 && alts.every(function(a) { return a.length === 1; })) out.snps++;
      else if (alts.some(function(a) { return a.length !== ref.length; })) out.indels++;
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
      if (u[2]) n *= u[2].toLowerCase() === "k" ? 1e3 : 1e6;
      return isFinite(n) && n === Math.floor(n) ? n : NaN;
    };
    if (!m) return /\s/.test(t) || /:/.test(t) ? null : { name: t, start: null, end: null };
    var start = place(m[2]), end = m[3] === undefined ? null : place(m[3]);
    if (isNaN(start) || (end !== null && (isNaN(end) || end < start))) return null;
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

  var core = {
    matchSequenceName: matchSequenceName,
    sequenceMatcher: sequenceMatcher,
    parseRegion: parseRegion,
    cigarSpan: cigarSpan,
    rowSpan: rowSpan,
    distinctCounter: distinctCounter,
    vcfVariantStats: vcfVariantStats,
    bedCoveredBases: bedCoveredBases,
    proxyUrl: proxyUrl,
    linkCarriesQuery: linkCarriesQuery,
    expandIUPAC: expandIUPAC,
    validateParsed: validateParsed,
    safeMin: safeMin,
    safeMax: safeMax,
    detectFormatFromName: detectFormatFromName,
    detectFormat: detectFormat,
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
  if (typeof module !== "undefined" && module.exports) module.exports = core;
  else root.BioPeekCore = core;
})(typeof globalThis !== "undefined" ? globalThis : this);
