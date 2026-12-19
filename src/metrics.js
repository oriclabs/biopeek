// What each figure and chart in the Stats view means: how BioPeek works it
// out, what it leaves out, and which tools or published figures it has been
// checked against (scripts/check-stats.mjs with scripts/reference-stats.py,
// scripts/tool-stats.py and scripts/published-stats.py; check-tracks.mjs;
// check-3d.mjs; the unit tests against gemmi). A check named here was of
// this exact definition; a figure with no check says so.
//
// viewer.js adds the scope (whole file, the records loaded, a sample) from the
// file's state; this file has no page in it, so tests/unit/metrics.test.js
// runs it in Node.
(function(root) {
  "use strict";

  // The tools and sources, by short name
  var BY = {
    seqkit: "seqkit stats 2.14",
    biopython: "Biopython",
    pandas: "pandas",
    bcftools: "bcftools stats 1.25",
    flagstat: "samtools flagstat 1.25",
    samstats: "samtools stats 1.25",
    fastqc: "FastQC 0.13",
    samview: "samtools view -H 1.25",
    spec: "an independent reading of the format's specification (scripts/reference-stats.py)",
    gemmi: "gemmi",
    ncbi: "NCBI's assembly and annotation reports",
    ena: "ENA's run figures (read and base counts, MD5)",
    encode: "ENCODE's samtools flagstat and stats reports",
    eva: "EVA's file statistics (1000 Genomes chr22)",
    rcsb: "RCSB PDB's entry figures",
    uniprot: "UniProt's proteome figures",
    uci: "the UCI repository's published column means",
    bedtools: "an independent reading that joins overlapping intervals, as bedtools merge does",
    deseq2: "R: DESeq2's results() on the airway data",
    rgwas: "R: qchisq on a GWAS Catalog file's p-values",
    abif: "Biopython's SeqIO abi and abi-trim on its own test traces"
  };

  // [what it is, how it is worked out, [checks]]; the key is the card's name
  var SEQUENCE = {
    "Sequences": ["How many sequences (records starting with >) the file has.", "A count of header lines.", ["seqkit", "biopython", "ncbi", "uniprot"]],
    "Total bp": ["Every base of every sequence, added up.", "The sum of the sequence lengths; N and other letters count.", ["seqkit", "biopython", "ncbi"]],
    "Total residues": ["Every residue of every protein sequence, added up.", "The sum of the sequence lengths.", ["seqkit", "biopython", "uniprot"]],
    "Avg length": ["The mean sequence length.", "Total length divided by the number of sequences, rounded to a whole number.", ["seqkit", "biopython"]],
    "Min length": ["The shortest sequence.", "The smallest sequence length.", ["seqkit", "biopython"]],
    "Max length": ["The longest sequence.", "The largest sequence length.", ["seqkit", "biopython", "ncbi"]],
    "N50": ["The length L such that sequences of length L or more hold at least half of all bases.", "Lengths sorted from longest; N50 is the length at which the running total first reaches half the total.", ["seqkit", "ncbi"]],
    "GC %": ["The share of bases that are G or C.", "100 \u00d7 (G + C) / (every base except N). Other ambiguity codes (R, Y, S...) count in the denominator; upper and lower case alike.", ["seqkit", "biopython", "ncbi"],
      "The gc_pct column of each sequence counts A, C, G, T and U only, so with other ambiguity codes it can differ slightly from this figure."],
    "Type": ["Whether the sequences read as protein or nucleotides.", "The first 200 letters of the first five sequences: protein when over 15% of them are letters only amino acids use (D, E, F, H, I, K, L, M, P, Q, R, S, V, W, Y). A .faa name means protein, .fna nucleotides.", []],
    "Top residues": ["The five commonest amino acids and their share of all residues.", "Counts of each letter A\u2013Z over all sequences.", ["biopython"]]
  };

  var FASTQ = {
    "Reads": ["How many reads the file has.", "A count of four-line records.", ["seqkit", "biopython", "ena"]],
    "Total bp": ["Every base of every read, added up.", "The sum of the read lengths.", ["seqkit", "biopython", "ena"]],
    "Avg length": SEQUENCE["Avg length"], "Min length": SEQUENCE["Min length"], "Max length": SEQUENCE["Max length"],
    "Mean quality": ["The mean of each read's mean Phred quality.", "Each read's qualities (Phred+33) averaged, then those means averaged over the reads.", ["biopython"]],
    "Q30 bases": ["The share of bases with quality 30 or more (an error rate of 1 in 1,000 or less).", "100 \u00d7 bases at Q30 or more / all bases, as FastQC, seqkit and Illumina count it.", ["seqkit", "biopython"]],
    "Q30+ reads": ["The share of reads whose mean quality is 30 or more.", "100 \u00d7 reads with a mean of Q30 or more / reads; the exact mean, not a rounded one.", ["biopython"]]
  };

  var VCF = {
    "Variants": ["Records with at least one alternate allele.", "Records whose ALT is not ., *, or the REF again. A record with several ALT alleles counts once.", ["bcftools", "spec"],
      "bcftools stats and EVA count each ALT allele, so their totals are higher when records have several."],
    "SNPs": ["Records whose REF and every ALT are single bases.", "One per record, however many ALT alleles.", ["bcftools", "spec"], "Compared with bcftools where no record has several ALT alleles: it counts alleles."],
    "Indels": ["Records with an ALT of another length than REF.", "One per record. A replacement that changes length (bcftools calls these 'others') is an indel here, as GATK counts it.", ["bcftools", "spec"]],
    "Other": ["Records that are neither SNPs nor indels: symbolic alleles (<DEL>, <CNV>), breakends, and same-length replacements (MNPs).", "One per record.", ["spec"]],
    "Ti/Tv ratio": ["Transitions (A\u2194G, C\u2194T) over transversions, of single-base changes.", "Each single-base ALT allele counts, as bcftools and EVA count them.", ["bcftools", "eva", "spec"]],
    "No-variant records": ["Records with no alternate allele (ALT is .), as gVCF and all-sites files have.", "A count.", ["bcftools", "spec"]],
    "Meta lines": ["The ## header lines.", "A count.", ["spec"]],
    "Samples": ["The sample columns after FORMAT.", "A count of the #CHROM line's names after FORMAT.", ["bcftools", "eva", "spec"]],
    "PASS": ["Records whose FILTER is PASS.", "A count.", []]
  };

  var SAM = {
    "Alignments": ["Every alignment record, primary, secondary and supplementary.", "A count of records, as samtools flagstat's 'in total' (QC-passed + failed).", ["flagstat", "encode", "spec"]],
    "Mapped": ["Records not flagged unmapped (flag 4).", "As samtools flagstat's 'mapped': secondary and supplementary records count.", ["flagstat", "encode", "spec"]],
    "Unmapped": ["Records flagged unmapped (flag 4).", "Alignments minus Mapped.", ["flagstat", "spec"]],
    "Paired": ["Records flagged as paired in sequencing (flag 1).", "A count. Shown for a whole BAM file only when it has no secondary or supplementary records, where it is flagstat's 'paired in sequencing'.", ["flagstat", "encode"]],
    "Map rate": ["The share of records that are mapped.", "100 \u00d7 Mapped / Alignments, as samtools flagstat's mapped %.", ["flagstat", "encode"]],
    "Header lines": ["Lines of the @ header.", "A count; the @PG line samtools adds on viewing is not in the file.", ["samview", "spec"]]
  };

  var BED = {
    "Regions": ["Rows of the file (track and browser lines aside).", "A count.", ["spec"]],
    "Intervals": ["Rows of the file.", "A count.", ["spec"]],
    "Peaks": ["Rows of the file, one per peak.", "A count.", ["spec", "encode"]],
    "Total bp covered": ["Bases covered by at least one region.", "Overlapping and touching regions are joined first, so a base counts once, as bedtools merge counts it.", ["bedtools"]],
    "Avg region size": ["The mean region length.", "The sum of end \u2212 start over the rows, divided by the rows; overlaps count twice.", ["spec"]],
    "Median width": ["The median peak width.", "The median of end \u2212 start.", ["spec"]],
    "Mean signal": ["The mean of the signalValue column (column 7).", "Rows without a number are left out.", ["spec"]],
    "q < 0.05": ["Peaks with a q-value under 0.05.", "Column 9 holds \u2212log10(q); a peak counts when it is over 1.30103. Rows with \u22121 (no q-value) are left out.", []],
    "Mean value": ["The mean signal over the bases the file covers.", "Each interval's value weighted by its length: \u03a3 value \u00d7 length / \u03a3 length.", ["spec"]],
    "Min value": ["The lowest value.", "Of column 4.", ["spec"]],
    "Max value": ["The highest value.", "Of column 4.", ["spec"]],
    "Chromosomes": ["Distinct sequence names in the first column.", "A count.", ["spec"]]
  };

  var GFF = {
    "Features": ["Feature lines (comments and pragmas aside).", "A count; for GenBank and EMBL, features other than source.", ["spec", "biopython", "ncbi"]],
    "Chromosomes": BED["Chromosomes"],
    "Genes": ["Features of type gene.", "A count of the type column's 'gene'; pseudogenes, typed apart in NCBI's files, are not in it.", ["biopython", "ncbi"]],
    "CDS": ["Coding-sequence features.", "A count of CDS features.", ["biopython"]],
    "Records": ["Records (LOCUS or ID entries) in the file.", "A count.", ["biopython", "ncbi"]],
    "Total length": ["The sequence lengths of every record, added up.", "Each record's sequence letters; its LOCUS/ID length where it has no sequence.", ["biopython", "ncbi"]],
    "Topology": ["Whether the record's molecule is circular or linear.", "From the LOCUS line (GenBank) or ID line (EMBL).", []],
    "Organism": ["The source organism.", "From the record's ORGANISM (GenBank) or OS (EMBL) line.", ["ncbi"]],
    "GC %": ["The share of the sequence's bases that are G or C.", "100 \u00d7 (G + C) / (A + C + G + T).", ["biopython", "ncbi"]]
  };

  var TABLE = {
    "Rows": ["Data rows, the header row aside.", "A count; blank lines are not rows.", ["pandas", "uci", "ncbi"]],
    "Columns": ["Columns of the header (or of the first row, when there is no header).", "A count.", ["pandas"]],
    "Comment lines": ["Lines starting with # before the header.", "A count; they are not rows.", []]
  };

  var STRUCTURE = {
    "Entry": ["The entry's ID.", "From the HEADER line (PDB) or the data_ block's name (mmCIF).", []],
    "Models": ["Models in the file, as NMR entries have several.", "A count of MODEL records (PDB) or pdbx_PDB_model_num values (mmCIF).", ["rcsb"]],
    "Atoms": ["Atoms of one model, alternate places and hydrogens written in the file included.", "ATOM and HETATM records of the first model, as RCSB counts deposited atoms (Biopython keeps one atom per alternate place, so its count can be lower).", ["gemmi", "biopython", "rcsb"]],
    "Atom records (all models)": ["ATOM and HETATM records of every model.", "A count.", ["gemmi"]],
    "Chains": ["Chains of the first model.", "Distinct chain IDs: the author's (auth_asym_id in mmCIF, as PDB files have them).", ["biopython", "rcsb"]],
    "Amino acids": ["Amino-acid residues of the first model.", "Residues named as the 20 standard amino acids, SEC, PYL, MSE, ASX, GLX or UNK.", ["biopython", "rcsb"]],
    "Nucleotides": ["DNA and RNA residues of the first model.", "A count of residues.", []],
    "Ligands and ions": ["Other HETATM residues of the first model, waters aside.", "A count of residues.", []],
    "Waters": ["Water molecules of the first model.", "Residues named HOH, WAT, DOD, H2O or TIP.", []],
    "Method": ["How the structure was determined.", "From EXPDTA (PDB) or _exptl.method (mmCIF).", []],
    "Resolution": ["The resolution the entry states.", "From REMARK 2 (PDB) or _refine / _em_3d_reconstruction (mmCIF).", ["gemmi"]]
  };

  // A Sanger trace file (abif.js)
  var TRACE = {
    "Bases": ["Bases the base caller called.", "The letters of PBAS2 (PBAS1 when there is no PBAS2).", ["abif"]],
    "Mean quality": ["The mean Phred quality of the calls.", "The mean of PCON2 (PCON1), one decimal.", ["abif"]],
    "Q20 bases": ["Calls of quality 20 or more.", "A count of PCON2 values \u2265 20.", ["abif"]],
    "Q30 bases": ["Calls of quality 30 or more.", "A count of PCON2 values \u2265 30.", ["abif"]],
    "Trimmed length": ["Bases left after trimming the poor ends.", "Richard Mott's algorithm with a 0.05 error cutoff, as Biopython's abi-trim; reads of 20 bases or fewer are kept whole.", ["abif"]],
    "Trimmed from": ["The first and last base trimming keeps.", "Numbered from 1.", ["abif"]],
    "Trace points": ["Points in each trace.", "The length of DATA9\u201312 (DATA1\u20134 for fragment analysis).", ["abif"]],
    "Channels": ["The traces: a base each, or a dye each for fragment analysis.", "From FWO_1, the base order (DyeN for fragment files).", ["abif"]],
    "Sample": ["The sample's name.", "SMPL1.", []], "Well": ["The plate well.", "TUBE1.", []], "Instrument": ["The sequencer's name.", "MCHN1.", []],
    "Model": ["The sequencer model.", "MODL1.", []], "Dye set": ["The dye set.", "DySN1.", []], "Polymer": ["The polymer.", "PDMF1.", []],
    "Run": ["The run's name.", "RunN1.", []], "Run started": ["When the run started.", "RUND1 and RUNT1.", ["abif"]],
    "Run finished": ["When the run finished.", "RUND2 and RUNT2.", []], "Base caller": ["The base-calling software.", "SPAC2.", []]
  };

  var COMMON = {
    "Records loaded": ["How many records of the file are loaded in the table.", "The rest is counted by Compute Full-File Stats, which reads the whole file as a stream.", []],
    "File size": ["The file's size on disk.", "Bytes as the browser reports them.", []],
    "Compressed size": ["The size of the compressed file.", "Bytes on disk; the figures are of the decompressed content.", []],
    "Lines": ["Lines of text.", "A count.", []],
    "Characters": ["Characters of text.", "A count.", []]
  };

  var BY_FORMAT = {
    fasta: SEQUENCE, fastq: FASTQ, vcf: VCF, sam: SAM, bam: SAM, bed: BED, gff: GFF,
    genbank: GFF, csv: TABLE, tsv: TABLE, structure: STRUCTURE, pdb: STRUCTURE, cif: STRUCTURE, abi: TRACE
  };

  // Charts, by their title before any "(scope)"
  var CHARTS = {
    "Per-Base Quality": ["The mean quality at each position of the reads.", "For each position, the mean Phred score of the reads long enough to have it.", ["fastqc"]],
    "Mean Quality Distribution": ["How many reads have each mean quality.", "Each read's mean Phred score, in bins.", []],
    "Read Length Distribution": ["How many reads have each length.", "Read lengths in bins; for alignments, every record with a sequence, secondary and supplementary ones included.", ["fastqc", "samstats", "encode"],
      "samtools stats counts primary reads only, so it was compared on files without secondary or supplementary records."],
    "Length Distribution": ["How many sequences have each length.", "Lengths in bins of equal width from the shortest to the longest.", ["ncbi"]],
    "GC Content Distribution": ["How many sequences or reads have each GC share.", "Each sequence's 100 \u00d7 (G + C) / (A + C + G + T), in bins.", ["ncbi"]],
    "Mapping Quality Distribution": ["How many records have each mapping quality (MAPQ).", "Every record's MAPQ, unmapped (0), secondary, supplementary, duplicate and QC-failed records included.", ["samstats"],
      "samtools stats counts mapped primary reads that are not duplicates or QC failures, so it was compared on files that have none of the others."],
    "Variant Types": ["Variants by kind: SNPs, indels, others.", "The Variants, SNPs, Indels and Other figures.", []],
    "Top 4-mer Frequencies": ["The commonest 4-base words of the first five sequences.", "Every overlapping 4-mer of those sequences, on the strand written.", []],
    "Peak Width Distribution": ["How many peaks have each width.", "end \u2212 start, in bins.", []],
    "Volcano Plot": ["Each gene's log2 fold change against how significant it is.", "x: the log2 fold change; y: \u2212log10 of the adjusted p-value (the p-value when there is none). Up: p < \u03b1 and log2 fold change \u2265 the cut; down: \u2264 \u2212cut; rows with NA are left out and counted.", ["deseq2"],
      "Every significant gene is drawn; of the rest, an even share when there are over 200,000."],
    "MA Plot": ["Each gene's mean expression against its log2 fold change.", "x: log10 of DESeq2's baseMean (limma's AveExpr and edgeR's logCPM are log scales already, so as they are); y: the log2 fold change; coloured when p < \u03b1.", ["deseq2"]],
    "Manhattan Plot": ["Each variant's significance along the genome.", "x: chromosomes end to end in genome order (1\u201322, X, Y, MT, then others), each as long as its last variant; y: \u2212log10 p. Lines at 5\u00d710\u207b\u2078 (genome-wide) and 10\u207b\u2075 (suggestive).", ["rgwas"],
      "Every variant below 10\u207b\u00b3 is drawn; of the rest, an even share when there are over 200,000. The counts cover them all."],
    "QQ Plot": ["Observed p-values against those expected if no variant had an effect.", "Sorted \u2212log10 p against \u2212log10((i \u2212 0.5)/n). \u03bb = median of each p's chi-square (1 degree of freedom) / 0.4549, as GenABEL and qqman compute it.", ["rgwas"]]
  };

  function checksOf(list) { return (list || []).map(function(k) { return BY[k] || k; }); }

  function entry(e, key) {
    if (!e) return null;
    return { key: key, what: e[0], how: e[1], checked: checksOf(e[2]), note: e[3] || "" };
  }

  // What a figure means, or null when BioPeek has nothing to say of it.
  // A table's "<column> (mean)" figures are worked out alike for every column.
  function about(format, key) {
    var table = BY_FORMAT[format] || {};
    var e = table[key] || COMMON[key];
    if (!e && (format === "csv" || format === "tsv")) {
      var m = /^(.*) \(mean\)$/.exec(key);
      if (m) e = ["The mean of the column " + m[1] + ".", "Of the cells that are numbers; blanks, NA and . are left out.", ["pandas", "uci"]];
    }
    if (!e && format === "gff" && !/\s/.test(key)) e = ["Features of type " + key + ".", "A count of the type column's '" + key + "' (the five commonest types are shown).", ["spec"]];
    return entry(e, key);
  }

  function aboutChart(title) {
    var base = String(title).replace(/\s*\(.*$/, "").trim();
    return entry(CHARTS[base], base);
  }

  // ── Data dictionary: what each column means ─────────────────────
  // Chosen by the columns a table has (not by how it was read), from the
  // formats' own specifications: VCF 4.3, SAM v1, GFF3 and GTF, UCSC's BED
  // and ENCODE's narrowPeak, minimap2's PAF, BLAST's -outfmt 6, Scanpy's QC
  // names.
  var BED_COLS = {
    chrom: "Chromosome or contig.",
    start: "Start, counted from 0: BED's intervals are half-open, so start 0, end 100 is the first 100 bases.",
    end: "End, not included.",
    name: "Name of the region.",
    score: "A score; 0 to 1000 in BED (a shade in genome browsers). Peak callers write their own.",
    strand: "+ forward, - reverse, . none.",
    thickStart: "Where the thick part (such as the coding region) starts.",
    thickEnd: "Where the thick part ends.",
    itemRgb: "A colour, as R,G,B.",
    blockCount: "How many blocks (exons).",
    blockSizes: "Each block's length, separated by commas.",
    blockStarts: "Each block's start, from start, separated by commas.",
    value: "The signal over these bases (bedGraph).",
    signalValue: "Enrichment over the background (MACS2 writes fold enrichment).",
    pValue: "\u2212log10 p of the peak; \u22121 when not given.",
    qValue: "\u2212log10 q (false discovery rate) of the peak; \u22121 when not given.",
    peak: "The summit: bases from start to the highest point; \u22121 when not given."
  };
  var DICTIONARY = [
    { when: ["CHROM", "POS", "REF", "ALT"], cols: {
      CHROM: "Chromosome or contig, as the reference names it.",
      POS: "Position of the first base of REF, counted from 1.",
      ID: "Names of the variant (such as a dbSNP rs number), separated by semicolons; . when none.",
      REF: "The reference bases at POS (an indel includes the base before it).",
      ALT: "The other alleles, separated by commas; . when none; <DEL> and the like for symbolic alleles; * for an allele missing from an overlapping deletion.",
      QUAL: "Phred-scaled quality that the site varies: 10 is 1 in 10 wrong, 30 is 1 in 1,000; . when not given.",
      FILTER: "PASS when every filter passed, else the filters that failed, as the header's ##FILTER lines define them; . when not filtered.",
      INFO: "Facts about the site, as key=value pairs separated by semicolons; the header's ##INFO lines define each key.",
      FORMAT: "The keys of each sample's values, separated by colons (GT genotype, DP depth, AD allele depths, ...), as ##FORMAT lines define them."
    } },
    { when: ["QNAME", "FLAG", "RNAME"], cols: {
      QNAME: "Name of the read (the template: both mates share it).",
      FLAG: "Bits, added: 1 paired, 2 properly paired, 4 unmapped, 8 mate unmapped, 16 reverse strand, 32 mate reverse, 64 first of the pair, 128 second, 256 secondary, 512 failed QC, 1024 duplicate, 2048 supplementary.",
      RNAME: "Reference sequence it maps to; * when unmapped.",
      POS: "Leftmost mapped base, counted from 1; 0 when unmapped.",
      MAPQ: "Mapping quality, Phred-scaled: how sure the aligner is of the place; 255 when not given.",
      CIGAR: "How the read lines up: M aligned, I insertion, D deletion, N skipped (an intron), S soft clip, H hard clip, = match, X mismatch.",
      RNEXT: "Reference of the mate; = when the same.",
      PNEXT: "Leftmost base of the mate, counted from 1.",
      TLEN: "Template length: from the leftmost to the rightmost mapped base of the pair, negative for the rightmost read.",
      SEQ: "The read's bases, on the reference's forward strand.",
      QUAL: "Base qualities, as Phred + 33 characters.",
      TAGS: "Optional fields, TAG:TYPE:VALUE: NM edit distance, MD mismatching bases, AS alignment score, RG read group, ..."
    } },
    { when: ["seqid", "source", "type", "phase"], cols: {
      seqid: "Chromosome or contig.",
      source: "Program or database that made the feature.",
      type: "Kind of feature, from the Sequence Ontology: gene, mRNA, exon, CDS, ...",
      start: "First base, counted from 1.",
      end: "Last base, included.",
      score: "A score the source gives; . when none.",
      strand: "+ forward, - reverse, . none, ? unknown.",
      phase: "For a CDS: bases to skip before the next codon starts (0, 1 or 2).",
      attributes: "Tag=value pairs separated by semicolons: ID, Name and Parent in GFF3; gene_id and transcript_id in GTF."
    } },
    { when: ["chrom", "start", "end"], cols: BED_COLS },
    { when: ["qname", "tname", "qstart"], cols: {
      qname: "Query sequence name.", qlen: "Query length.", qstart: "Query start, counted from 0.", qend: "Query end, not included.",
      strand: "+ the same strand, - opposite strands.", tname: "Target sequence name.", tlen: "Target length.",
      tstart: "Target start, counted from 0, on its forward strand.", tend: "Target end, not included.",
      matches: "Bases that match.", block_len: "Alignment length, gaps included.", mapq: "Mapping quality, 0 to 255 (255 when missing).",
      tp: "Kind of alignment: P primary, S secondary, I or i inversion.", NM: "Mismatches and gaps.", cg: "The CIGAR.",
      cs: "The differences, in minimap2's short form.", de: "Gap-compressed divergence.", dv: "Approximate divergence.", s1: "Chaining score.", AS: "Alignment score."
    } },
    { when: ["qseqid", "sseqid"], cols: {
      qseqid: "Query id.", sseqid: "Subject (database sequence) id.", pident: "Percent of identical positions.", length: "Alignment length.",
      mismatch: "Mismatches.", gapopen: "Gap openings.", qstart: "Start in the query, counted from 1.", qend: "End in the query.",
      sstart: "Start in the subject; larger than send when the match is on the reverse strand.", send: "End in the subject.",
      evalue: "How many hits this good chance alone would give in a database this size: smaller is better.",
      bitscore: "Score in bits, comparable between databases: larger is better.", qlen: "Query length.", slen: "Subject length.",
      qcovs: "Percent of the query covered by this subject's matches.", staxids: "Taxonomy ids of the subject.", sscinames: "Scientific names of the subject."
    } },
    { when: ["id", "length", "avg_qual"], cols: {
      id: "Read name: the header after @, up to the first space.", length: "Bases in the read.",
      avg_qual: "Mean of the base qualities (Phred).", sequence: "The read's bases.", quality: "Base qualities, as Phred + 33 characters."
    } },
    { when: ["id", "description", "length"], cols: {
      id: "Name: the header after >, up to the first space.", description: "The rest of the header line.", length: "Residues in the sequence.",
      gc_pct: "G and C as a percent of the A, C, G and T (N and other codes left out).", sequence: "The sequence."
    } },
    { when: ["record", "type", "qualifiers"], cols: {
      record: "The record (LOCUS or ID) the feature belongs to.", type: "Feature key: gene, CDS, mRNA, source, ...",
      start: "First base, counted from 1.", end: "Last base, included.", strand: "+ or -.", length: "Bases the feature covers (its parts added).",
      name: "Its gene or locus_tag qualifier.", product: "Its product qualifier.", location: "The location as written (join, complement, <, >).",
      qualifiers: "The other /qualifiers.", translation: "The protein sequence, for a CDS."
    } },
    { when: ["chain", "number", "residue"], cols: {
      model: "Model (NMR files have several).", chain: "Chain, as the authors named it.", number: "Residue number, as the authors gave it.",
      insertion: "Insertion code: tells apart residues that share a number.", residue: "Residue name: three letters for an amino acid, one or two for a nucleotide, the ligand's code.",
      type: "protein, DNA, RNA, ligand, ion or water.", structure: "Secondary structure, from the file's HELIX and SHEET (or struct_conf) records.",
      atoms: "Atoms of the residue in the file.", "B-factor": "Mean B-factor of its atoms (\u00c5\u00b2): how much they move, or how unsure their place is.",
      pLDDT: "The predictor's confidence, 0 to 100: over 90 very high, below 50 very low.", occupancy: "Lowest occupancy of its atoms: below 1 when they have alternate places.",
      x: "Centre of its atoms, \u00c5.", y: "Centre of its atoms, \u00c5.", z: "Centre of its atoms, \u00c5."
    } },
    { when: ["formula", "heavy_atoms"], cols: {
      molecule: "Its place in the file.", name: "Title line (SDF) or name (MOL2).", formula: "Hill order, with the hydrogens a molfile leaves out counted by valence.",
      weight: "Molecular weight, g/mol, from IUPAC's standard atomic weights.", heavy_atoms: "Atoms other than hydrogen.", atoms: "Atoms the file lists.", bonds: "Bonds the file lists.",
      charge: "Net formal charge.", charge_from_partials: "Sum of the partial charges, rounded.", n_plus_o: "Nitrogen and oxygen atoms (Lipinski's acceptors).",
      nh_plus_oh: "Hydrogens on nitrogen and oxygen (Lipinski's donors).", coordinates: "2D or 3D."
    } },
    { when: ["barcode", "total_counts"], cols: {
      barcode: "Cell barcode: one droplet, mostly one cell.", total_counts: "UMIs counted in the cell (Scanpy's total_counts).",
      n_genes_by_counts: "Genes with at least one count.", pct_counts_mt: "Percent of the counts in mitochondrial genes (names starting MT-); high in broken cells.",
      pct_counts_ribo: "Percent of the counts in ribosomal protein genes (RPS, RPL)."
    } },
    { when: ["node", "kind", "branch_length"], cols: {
      node: "Number of the node, in the order the file gives them.", kind: "tip or internal.", name: "Label (a tip's taxon; an internal label may be a support value or a clade name).",
      branch_length: "Length of the branch above it (substitutions per site, usually).", root_distance: "Branch lengths added from the root.",
      support: "Support for the clade below (bootstrap or posterior).", tips_below: "Tips under the node.", parent: "The node above it."
    } },
    { when: ["identity_to_consensus_pct"], cols: {
      id: "Sequence name.", length: "Residues, gaps left out.", gaps: "Gap characters in the row.",
      identity_to_consensus_pct: "Percent of its residues that agree with the consensus.", sequence: "The aligned row, gaps included."
    } },
    { when: ["position", "base", "peak"], cols: {
      position: "Base number in the read.", base: "Base call.", quality: "Phred quality of the call (from the instrument).", peak: "Scan where the base's peak is."
    } }
  ];
  function aboutColumn(columns, name) {
    for (var i = 0; i < DICTIONARY.length; i++) {
      var d = DICTIONARY[i];
      if (d.when.every(function(c) { return columns.indexOf(c) !== -1; })) return d.cols[name] || null;
    }
    return null;
  }

  var api = { about: about, aboutChart: aboutChart, aboutColumn: aboutColumn, sources: BY };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekMetrics = api;
})(typeof window !== "undefined" ? window : this);
