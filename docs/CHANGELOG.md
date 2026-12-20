# BioPeek — Changelog

## v1.6.5

From a review of 1.6.4, checked on the six FastQC reference files (200 to 1.1 million reads).

### Fixed
- **GC per read was rounded to whole percentages**, so some percentages got two GC counts and others none (a 101-base read's 50 and 51 GC both went to 50%), which could move the curve's peak. Each read is now spread over the percentages its GC could round to, (g ± 0.5) / n, and counts once in all. A read with no A, C, G or T counts at 0%, as FastQC counts it (49,390 such reads in DRR015090: BioPeek left them out).
- **The Compare note said too much about GC per read**: that its curve "peaks in the same place" as FastQC's. On SRR6357070 it did not (44% and 42%), and the highest bin of a small file is noise. It now says the curves have the same centre and spread and differ bin by bin. Measured: mean GC per read within 0.75 points on all six files; the curves overlap by 96 to 99% on files of 50,000 reads or more, and 83% on the 200-read file.
- **A file read in part and then paged** showed the preview banner above the paged one.
- **The Excel report's message** counted tabs still being checked as exported. It now says how many were exported and how many are only listed.

### Checks
- `scripts/check-compare.mjs`: GC per read covers every read, has FastQC's centre (mean within one point) and, on files of 10,000 reads or more, overlaps FastQC's by 95% or more; the peak check is gone. Six reference files: 465 agree, 0 differ (four differed before); the two picture files: 656 agree.

## v1.6.4

Found opening NCBI's GRCh38.p14 GenBank file (GCF_000001405.40, 4.53 GB). Its whole-file figures were right (705 records, 3,298,430,636 bp, 724,675 features besides the 705 source features: NCBI's assembly report and a count of the file agree); the messages about what was loaded were not.

### Fixed
- **Load Full File read the file again only as far as the first read.** A text file over 50 MB is first read to 50 MB; Load Full File parsed those 50 MB again and said "stats above cover the whole file" (54,872 of 725,380 features). It now reads the file itself; above the size a browser can hold (450 MB) it pages the formats that can be paged, and a GenBank or EMBL file says it is too large to load whole, without the button.
- **The preview banner's line total** counted only the part read ("~848,456 total" for 4.53 GB). It now says how much was read, of how much.
- **After Load Full File the table kept the preview's rows** (13,064 in the table and footer, 54,872 in Stats). The tab, toolbar, table and footer are drawn again from the whole file, as after Load All Records; a read that fails says so and keeps the preview.
- **Compute Full-File Stats on a GenBank or EMBL file** showed an empty column table of "0 total rows" under the right whole-file figures. It now says the figures and the charts marked "whole file" cover all of it, and that these files, not being tables, have no per-column figures.

### Changed
- **Light theme by default.** BioPeek, its help page and the extension's popup open light; a dark theme chosen before is kept (it is saved as "theme": "dark"), and the toolbar button switches as before. The popup had its colours fixed dark; it now has both themes and follows the one chosen.

### Fixed (also)
- **The Σ row with a filter** kept its figures over the rows shown after a column's type was changed (Treat as Text / Number) until the filter changed. Whatever clears the whole-file summary now clears that one too.
- **Release: `Stores:` lines from GitHub's merge page** end in a carriage return, so the last store named ("Stores: chrome firefox") was not matched. The line's carriage returns are now dropped.

### Tests
- `tests/e2e/large-genbank.spec.js`, with the preview sizes set lower so a 700 KB file is read in part: Load Full File gives every feature; a file too large to hold says so and gives whole-file counts without a "0 total rows" table. Both fail on 1.6.3.

## v1.6.3

Found by comparing the gallery pictures with samtools, bcftools, FastQC, igv.js, Mol*, R and matplotlib on the same data: every figure matched; these four could mislead a reader.

### Changed
- **The summary row follows the filter.** With a filter, a quick filter or a search, the table's Σ row works out its figures over the rows shown, and its tooltip says so ("Figures for the 32 rows shown, of 40"). It counted every row, so "39 uniq" stood above 32 rows. Without a filter it is as before (every row, or the whole file after Compute Full-File Stats).
- **The chromosome chips count the rows the other filters leave**, so each says how many rows choosing it shows; the tooltip gives the file's count too.
- **Compare says exactly what agrees with FastQC 0.13**: quality by position, read lengths, duplication, overrepresented sequences and adapter content. GC per read counts each read's own GC, while FastQC fits a model to it, so the two peak in the same place but their counts differ a little. `scripts/check-compare.mjs` now checks that the chart counts every read once and peaks where FastQC's does.
- **The built-in example VCF** is sorted (its two chr7 records were not) and declares its contigs, so bcftools can index it.

### Fixed
- **Signal tracks:** where one pixel covers the ends of two bedGraph or bigWig intervals, the tooltip named the blend of their values as the value at one base. It now gives each interval with its own value.

### Release
- **A push can name its stores.** A "Stores: chrome firefox" line in the commit message (a merge commit's body) sends the new version to those stores only; a run by hand can choose two stores too. 1.6.3 goes to Chrome and Firefox while Edge reviews 1.6.1.

## v1.6.2

### Changed
- **The extensions no longer ask for `activeTab`.** Nothing used it: the right-click menu's link, page address and selected text come with the `contextMenus` permission, and opening BioPeek's own tabs needs none. The Chrome Web Store rejected 1.6.1 for asking for it. The extensions now ask for `contextMenus` and `storage` only, and a repository test keeps that list exact.

## v1.6.1

### Added
- **3D in the extensions.** The Chrome, Edge and Firefox extensions draw PDB and mmCIF structures and small molecules in 3D, as the web app does, instead of sending you to the web app to choose the file again. They carry 3Dmol.js (about 170 KB compressed). Its one `eval`, which runs a callback given as text and which BioPeek never uses, is replaced by an error, as an extension's policy forbids it; the build stops if 3Dmol.js changes there.

### Tests
- **The extension as installed.** `tests/e2e/extension.spec.js` loads the Chrome build as an extension and checks, at `chrome-extension://` and under its own policy, the background worker, the popup, eight formats including the WebAssembly readers' BCF, CRAM, h5ad, .rds and .RData, and a structure drawn in 3D. CI and every release run it before anything reaches a store.
- **The release installs BioLang** for the "Copy .bl" tests, as CI and the web app's publishing do; without it, the 1.6.0 release stopped before it was made.

## v1.6.0

### Added
- **BCF, CRAM, AnnData, 10x .h5 and R files**, read with BioLang's own readers (its WebAssembly, in a worker, reading a file a piece at a time) instead of new JavaScript readers. A BCF opens as the VCF `bcftools view` prints for it (identical on 686,465 ClinVar records and 20,000 1000 Genomes records with 2,504 samples), and a CRAM as the SAM `samtools view` prints (identical, MD and NM included, on 24,329 reads; from the bases a CRAM carries when it has no reference), both as a large compressed VCF or SAM opens: the first records, the rest counted, whole-file figures (ClinVar's agree with bcftools stats), never all the text at once; any region of a CRAM through its .crai; an .h5ad or Cell Ranger .h5 as a row per cell with the 10x matrix view's counts, obs's columns and the UMAP for Scatter, and a tab of genes (agreeing with scanpy's calculate_qc_metrics); an .rds or .RData as its tables (5,581,677 cells of 13 real files agree with R).
- **What a figure means.** Each figure and chart in Stats has a **?** that says what it counts, how BioPeek works it out, which rows it covers (the loaded part or the whole file) and which tools or published figures it was checked against (`src/metrics.js`).
- **From a chart to its rows.** A bar of a histogram, bar chart or pie opens its rows in the table, by mouse or keyboard, with Back to the stats.
- **VCF quick filters**: PASS, QUAL ≥ 30, SNPs, indels, high impact, pathogenic (ClinVar), and a sample's genotype, one click each.
- **Variant annotations in Expand INFO.** VEP's CSQ (and gnomAD's vep), SnpEff's ANN and bcftools csq's BCSQ give each record its most severe annotation: gene, consequence, impact, HGVS.c, HGVS.p and the number of annotations. It is the one `bcftools +split-vep -s worst` picks; all 141,712 records of bcftools' test files and gnomAD v4.1's chrY exomes agree (`scripts/annotation-reference.py`, `scripts/check-annotations.mjs`).
- **Volcano, MA, Manhattan and QQ plots** for differential expression and GWAS results tables, recognised by their columns, with the guess explained, thresholds to change and a way to turn it off. Compute Full-File Stats draws them from the whole file. Checked against R: DESeq2's results on the airway data, and λ for a GWAS Catalog study (558,610 p-values) (`scripts/check-plots.mjs`).
- **Sanger traces (ABIF: .ab1, .abi, .fsa)** open in a Trace view: the chromatogram with base calls, qualities and the trimmed ends, find by base or sequence, and FASTA/FASTQ export. Calls, qualities, peaks, traces and Mott trimming agree with Biopython on its test traces (`scripts/abif-reference.py`, `scripts/check-abif.mjs`).
- **Compare view** (9): open files side by side, their figures in one table with each file's scope (whole file or loaded part), and charts on common axes. FASTQ files get FastQC's mean quality by position, GC per read, read lengths, duplication levels, overrepresented sequences and adapter content, worked out from FastQC's manual; on six files of 200 to 1.1 million reads all 448 figures agree with FastQC 0.13 (`scripts/fastqc-reference.py`, `scripts/check-compare.mjs`). Other files get a number column's distribution on common bins. It replaces the comparison card in Stats.
- **Overlap of two files** in Compare: BED, peak and GFF intervals as bedtools intersect -u/-v and bedtools jaccard give them, two VCFs as bcftools isec does (with each set's Ti/Tv), and tables by a key column; each set opens as a tab. On nine pairs (ENCODE peak sets, two people's 1000 Genomes chr22 variants, edge cases) all 64 figures agree with bedtools 2.31.1 and bcftools 1.25 (`scripts/intersect-reference.py`, `scripts/check-intersect.mjs`).
- **bigWig and bigBed files**: the start of the file in the table, the file's whole-file figures in Stats, any region read through the file's own index, and a wide bigWig region (a whole chromosome) from its zoom levels, drawn in Tracks. Header figures, every record of every chromosome, regions and bigWigSummary's mean, min and max bins agree with UCSC's tools on two ENCODE bigWigs, two ENCODE bigBeds and fixedStep/variableStep files: 522 of 522 (`scripts/bbi-reference.py`, `scripts/check-bbi.mjs`).
- **10x count matrices**: matrix.mtx(.gz) opened with its barcodes and features becomes one tab with a row per cell (total counts, genes, % mitochondrial, % ribosomal, as Scanpy names them), read a piece at a time. Stats has the size, sparsity, medians and the 20 genes with the most counts. Every cell of the PBMC 3k and 10k matrices agrees with SciPy, and the medians and genes detected with 10x's own summary (26/26); 25 million entries read in about 2 seconds.
- **Sessions**: tabs keep their own filters and search; the open tabs can be saved by name and opened again from the start page, each as it was; after a reload the last set of tabs can be restored.
- **BioLang notebook (.bln)** from Export or Ctrl+K: the file, the records shown, BioPeek's figures, summaries and charts as cells; runs in BioLang 1.9 and later. Checked by running every cell in BioLang (scripts/check-notebooks.mjs).
- **Console**: the rows the table shows are `filtered`; starter lines per format; results that are tables show as tables, with a chart and Open as a tab; Up and Down recall earlier lines.
- **What a column means**, on its header: the format's definition (0- or 1-based, half-open or not, what FLAG's bits are) and the file's own ##INFO, ##FILTER and ##FORMAT descriptions or GFF build and sequence regions.
- **Save menu** on every chart: PNG, a PNG twice as large (drawn again, not enlarged), and SVG with the theme's colours written in. Saved charts used to lose colours given as the page's theme variables.
- **Command palette** (Ctrl+K): every action shown, by name, narrowed as you type; the first entry searches the table for what you typed.
- **Stats report**: one self-contained HTML page with the file's SHA-256 (worked out in pieces, so large files fit), figures with their definitions and checks, charts and the column table; no records.
- **Table charts** in Stats: box or violin plots by group, a Pearson or Spearman correlation matrix, and a clustered heatmap (log2, z-scores by row or column, complete or average linkage, with dendrograms). Against matplotlib's boxplot_stats, SciPy's gaussian_kde, pandas' corr and seaborn's clustermap on iris, abalone, the airway DESeq2 results and two GEO expression tables: 410/410, including the leaf order of 1,000-row heatmaps.
- **Protein structures in 3D**: a sequence strip that follows the view; Pocket names and draws the residues within 5 Å of a ligand; chains and ligands can be hidden; Measure gives distances and angles. Stats adds a Ramachandran plot and a contact map (Cα within 8 Å). Against Biopython 1.87 (PPBuilder angles, NeighborSearch pockets) on 1CRN, 4HHB, 1AON, 1D3Z and the 4V6X ribosome, as PDB and mmCIF: 77/77, angles within 0.002°.
- **Small molecules (SDF, MOL, MOL2)** open with a row per molecule (formula, molecular weight, heavy atoms, bonds, charge, Lipinski's N+O and NH+OH, data fields) and draw one molecule at a time in 3D, with distances and angles (Measure). Hydrogens a molfile leaves out are counted by valence as RDKit counts them. Against RDKit and PubChem's own figures: 10,477 of 10,478 agree over 1,449 molecules (PubChem, ChEMBL, RCSB ligands, DUD-E MOL2); the one other is PubChem's rounding of a 1,333 g/mol weight.
- **Zstandard files (.zst)** of up to 200 MB open as the file inside, decompressed in the page.
- **Parquet files** open as tables, read in the page without a library: the footer first, then only the row groups needed (Load all rows for the rest). PLAIN, dictionary, RLE, DELTA_* and BYTE_STREAM_SPLIT encodings; v1 and v2 pages; Snappy, gzip, LZ4 and ZSTD (a new Zstandard decoder, zstd.js, written from RFC 8878). Every value of 36 Apache parquet-testing files and of gene and GFF tables written at each compression agrees with pyarrow (471/471); the Zstandard decoder gives the zstd library's bytes for 49 samples at levels -5 to 22.
- **Excel workbooks (.xlsx)** open as tables, read in the page without a library: every sheet (a list above the table changes sheet), shared and inline strings, booleans, errors, formulas' values and dates (1900 and 1904 systems). Columns of numbers saved as text are read as numbers. Every cell of 16 workbooks agrees with openpyxl, including three GEO supplementary files; a Strict Open XML workbook, which openpyxl reads no sheets from, is read too.
- **PAF and BLAST tabular** (-outfmt 6 and 7) open as tables with named columns. PAF: paftools.js stat's figures, a dot plot, identity and MAPQ distributions; BLAST: hits, queries, subjects, identity, e-values, and -outfmt 7's own hit counts checked. Both can use Scatter. Checked against paftools.js stat, pandas and BLAST+ 2.17 output.
- **Trees**: Newick and Nexus (with TRANSLATE) open with a row per node and a Tree view: phylogram with a scale bar or cladogram, ladderize, support values and inner node names, find by name (tips, or inner nodes with their clade), Save SVG, and export as Newick. Checked against Biopython's Bio.Phylo, including GTDB's 10,122-tip archaeal tree.
- **Alignments**: Clustal (also MUSCLE's and Kalign's), Stockholm (Pfam, Rfam) and aligned FASTA open with a row per sequence and an Align view (key 0): Zappo, Taylor, percent-identity or nucleotide colours, the consensus, Clustal's conservation marks, a sequence logo in bits (Logo SVG), Stockholm's #=GC lines, and export as aligned FASTA. Checked against Biopython and Clustal's own conservation lines.
- **Tracks**: move, hide and colour each track (kept between visits), + Add track, one value scale for signal tracks, an open FASTA as the reference (bases at base zoom, and mismatches for reads without an MD tag), named regions (listed, drawn on the ruler and written on Save PNG), and a line before drawing when the files state different assemblies.
- **Regions of a bgzipped file through its tabix or CSI index.** A large .vcf.gz, .bed.gz or .gff.gz opened with its .tbi or .csi reads the lines of a region typed in the coordinate box from their place in the file. They are the lines tabix 1.25 gives: 64 regions of 1000 Genomes' chr22, gnomAD's chrY, a yeast GFF3 and an ENCODE BED agree, through both index kinds (`scripts/tabix-reference.py`, `scripts/check-tabix.mjs`).

### Fixed
- **Two FASTQ files showed two "Add GC% column?" bars**: the offer is now made once, for the file opened last.
- **A Sanger trace's footer read "parsed in undefineds"**: it now leaves the time out when there is none.
- **A saved session knows its files by their SHA-256**, of all the file's bytes (and of all its text when the tab holds it whole), worked out after a tab opens (files up to 1 GB) or when the session is saved. A file of the same name and size, or the same file changed anywhere since, is not opened, and the session says so. Before, only the first and last 64 KB of a large file were compared.
- **A CRAM in a session** is kept as the CRAM with its .crai and reference, and opens again as a CRAM with its regions; it was opened again as the SAM text shown for it. Files that cannot be opened again are named with their companions.
- **BioLang's readers keep each request's files apart**: a CRAM still being read and another file of the same name opened later no longer stand for each other. A crashed reader is stopped before a new one starts; what a reader leaves in memory is let go when it fails part way; .RData object names may hold commas and quotes; an .RData saved as text (RDA) or in the computer's own binary form (RDB) is named as such.
- **An AnnData or 10x .h5 file in a session** opens again with its genes tab; the genes tab, which has no file of its own, was taken for a changed file, and closed. If the file has changed, both tabs stay closed.
- **Opening a session waits for its own files**: each file it opens is given the tab made from it as that tab is made, so a file opened meanwhile (even one of the same name, or one that fails), or a tab closed meanwhile, is never taken for it. Until its SHA-256 matches, a tab holds no data that any view, export or other tab can read, and nothing can be done on it (but switching or closing tabs; the Excel report of all tabs names it as "Verification pending", with no sheet); then it is shown with its saved search, filters and view, or closed if the file has changed. A file still loading after two minutes is named as still opening and meets the same check whenever it opens, without taking the front from the session's own front tab.
- **Saving a session** says when the browser did not keep it (its storage full or turned off), instead of "Session saved"; a session may be named `__proto__` or `constructor`; a session keeps a .zst's own name, for when the recent files have been cleared. A tab made with a file (an AnnData file's genes) that was closed before saving stays closed.
- **A large Zstandard file in a session or the recent files** opens again from the .zst on disk (as a .gz did); when it cannot be found or has changed, BioPeek names the .zst, not the file inside it.
- **A CRAM opened without its .crai** says so (in Stats, and when it is shown in part), and the region box reads a region of a CRAM opened with one.
- **Damaged or hostile files** no longer hang the page or take all its memory: Zstandard (truncated frames, blocks over 128 KB, Huffman weights over 11, repeat offset 0), Parquet (negative page sizes, DELTA headers that never end, page and Thrift sizes past the bytes there, decompressed pages over 512 MB, a limit now met within a row group), Excel (rows and columns past Excel's own, parts that inflate past their stated size; ZIP64 workbooks, namespaced XML and comments now read), bigWig/bigBed (trees that loop, blocks past the file), tabix/CSI (counts below zero, depth 10 and more, SAM lines without an end column), ABIF (entries longer than said) and Matrix Market (sizes past 20 million, symmetric matrices that are not square). Columns named `constructor` or `__proto__` keep their names. Every reference check agrees as before.
- **Smaller fixes**: zoomed-in bigWig bins at a feature's right edge; trees and alignments of over 100,000 items no longer overflow the stack; the GC distribution in Compare counts reads with bases only; a saved sequence logo escapes its letters; a whole-sequence tabix region reaches past 2^31 with a CSI index; a sheet that cannot be read says so.
- **SDF files with Windows line ends** drew the second and later molecules from the wrong part of the file in 3D.
- **A FASTA record cut by the preview** kept its "Cut record" card after Compute Full-File Stats had read it whole.
- **Compute Full-File Stats on a VCF with thousands of samples** (1000 Genomes' chr22, 2,504 samples) ran the page out of memory and stopped. The whole-file pass reads a VCF's eight site columns only. Its records, samples and Ti/Tv agree with bcftools stats.
- **A VCF's Expand INFO** keeps `.` and values for each allele as written (they became 0), types fields as the header declares them, and does nothing the second time.
- **Messages are read out by screen readers.**
- **Stats are checked against Biopython, pandas and the format specifications.** `scripts/check-stats.mjs` opens files in the viewer and compares every figure of the Stats view with `scripts/reference-stats.py`; the test fixtures' figures are kept in `tests/reference/fixtures.json` (with the tool versions and each file's checksum) and checked on every test run. On the test fixtures, the sample files and 39 real files (ClinVar's 1.9 GB VCF among them) every figure now agrees.
- **Compute Full-File Stats updates the summary figures too** (sequences, total length, N50, GC, reads, regions, features, rows and so on), and Save and Copy give them. Only the charts changed; the figures above them stayed those of the preview.
- **A preview no longer passes a cut record off as whole.** It ends at the last whole record; a FASTA file whose first sequence is longer than the preview (a chromosome) says its length and GC are of the loaded part.
- **The loaded count of a large file is a card of its own** ("Records loaded: 12,625 of 4,621,994"). It replaced another figure, such as a VCF's No-variant records.
- **FASTQ quality:** "Q30 bases" is the share of bases at Q30 or more, as FastQC, seqkit and Illumina count it, and the QC verdict uses it; "Q30+ reads" counts reads by their exact mean, not one rounded to a decimal first. A blank line no longer shifts every read after it, and reads whose quality line is of another length than their sequence are counted in the warning.
- **The standard deviation is exact for values far from zero** (the NIST accuracy data sets gave 0), and the column table says it is the population SD.
- **Histogram axes** end at the lowest and highest value, with enough decimals to tell bins apart; a column of one value shows one bar labelled with it.
- **Charts along chromosomes** put VCF, GFF and SAM positions in the same bins as the Tracks view, and a VCF's charts count variants only, as its summary does. Per-base quality covers every loaded read and reads longer than 150 bases, and its scale goes past Q41.
- **GenBank and EMBL:** a record's length is its sequence's when the LOCUS or ID line says otherwise (with a warning), and protein translations are protein sequences.
- **Structures:** a PDB file whose values sit outside their columns, and an mmCIF atom list whose rows are short by whole rows, are reported instead of drawn wrong; MODEL 0 stays model 0; CIF values such as loop_1 are values.
- **Tables:** comment lines before a header are passed over, a UTF-8 byte order mark is not part of the first column's name, a VCF record whose ALT is its REF again is no variant (as bcftools counts it), a BED score is a number, NA or . in a number column stays as written (it showed NaN, and a blank 0), and RNA's U counts in GC.
- **Saved files follow the table's sort**, CSV column names with commas are quoted, and Excel's column stats follow moved columns.
- **The Reverse Complement FASTA export** writes the sequences (it wrote the descriptions), and BLAST is offered for protein sequences too.
- **No freezes:** a search for an empty match (`()` or `.*`), a motif found millions of times, and a scatter axis of one value no longer hang the page.
- **Values from a file are always shown as text**, never read as page markup, in the table, colours, console and charts.
- **Closing a tab** keeps the other tabs' sort, hidden columns and stars; Ctrl+G opens Go to row once and goes to the row's page; Ctrl+Shift+G reaches the coordinate box; two quick view switches draw once.
- **A file loaded from a link** is no longer marked as partly loaded, and a read of the whole file that fails leaves the preview with a message.
- **A large BAM file's figures become the whole file's once its reads are counted.** Alignments, Mapped, Unmapped and Map rate kept showing the first 100,000 reads after Count every read; they now take the counts, which are samtools flagstat's (checked against ENCODE's flagstat reports).
- **A chart with nothing to draw no longer stops the Stats view.** A SAM file whose reads are all unmapped broke off at the position chart, and the charts after it were missing.
- **Small numbers are shown in full in the table.** A p-value of 0.000012345 showed as 0, as numbers were cut to three decimals. The 1,234 button now turns separators off and on (it did nothing), and conditional formatting compares a cell's value, not its text (1,234 was read as 1).
- **The BioLang console** loads every table, values as they are; columns of the same name are named as R names them (b, b.1); code made from the view keeps columns named r; and a console opened while another tab's was loading gets its own file.
- **Questions and messages use BioPeek's own dialogs**, not the browser's boxes.
- **The figures were also checked against the standard tools and published sources**: seqkit, bcftools, samtools (stats, flagstat, depth), tabix and FastQC run on the same files, and the figures NCBI, RCSB, ENA, ENCODE, EVA, UniProt and the UCI repository publish for their own files (`scripts/tool-stats.py`, `scripts/published-stats.py`). The Tracks view's depth, overlaps and gene models were compared with samtools depth, tabix and Ensembl's REST API (`scripts/track-reference.py`, `scripts/check-tracks.mjs`), and the 3D view's atoms, chains and residues with RCSB (`scripts/check-3d.mjs`).
- **An mmCIF NMR entry draws one model in 3D.** All of its models were drawn over each other (3Dmol's mmCIF reader takes them as one), and choosing another model failed. A multi-model structure's Atoms figure is of one model, as RCSB and Biopython count it, with the records of every model beside it.
- **A table with no header row keeps its first row.** When the first row is values like the rows below it (UCI's iris.data, abalone.data), it is read as data and the columns are named V1, V2… as R names them, with a note saying so.
- **GenBank and EMBL files:** Compute Full-File Stats counts records, features, genes, CDS and GC from the whole file; it read them as a table.
- **The GC content chart** of a FASTA or FASTQ file is computed from the sequences, so values that fall on a bin's edge are in the right bin, and bar charts say each bar's value on hover.
- **Recent files too large to keep say so.** A file over 5 MB is marked Large; in Chrome and Edge, one that was dropped or opened with the installed app opens from disk again once allowed, and otherwise the message says to choose it again and why. The list says it holds the last 50 files.

## v1.5.0

### Fixed
- **FASTQ files no longer get a warning about every read.** The check that a read has as many qualities as bases compared the wrong columns.
- **A file chosen or dropped while the web app is still loading** opens once it has loaded. It was ignored.
- **Files compressed with bgzip** (most .vcf.gz files from variant callers) open whatever their size. Chrome refused any longer than one block (64 KB), with "Could not decompress .gz file".
- **The coordinate box** takes the names each file uses (1 or chr1, HLA and accession names), commas, and 1k or 1.5M, as its hint said. A region shows every row that overlaps it, not only rows that start in it, and emptying the box shows all rows again.
- **Compressed files opened from a link** are decompressed; they showed as garbled text.
- **Merging SAM files** gave a first row made of the column names, and lost the header.

### Changed
- **On a phone, a tablet or in a window up to 1,100 pixels wide, the header takes two rows instead of up to six**: the open files, then the views with Search and More. More holds Export, Display, Filters, NCBI, Screenshot and Share. Buttons are large enough for a finger, the open file and view stay in sight, the page buttons fit, and the plots keep their less used controls behind Options.
- **On a phone the title row no longer slides under the address bar**, and the start screen begins below the name. The page was higher than the window in sight, and older browsers hid the top of the start screen.
- **Moving a column only changes the view.** It rewrote the rows, so charts, the summary row and filters read the wrong column, and the Stats page of a VCF file broke. CSV, TSV, Excel and HTML files are saved in the order shown; BED, SAM and VCF keep the order of their format.
- **Column widths stay** after sorting and filtering, and a column can be narrower than its values. The menu of a column has Move left, Move right, Fit width and Reset columns, also for touch screens.
- **Stats on a phone** fit the screen: figures in two columns, charts as wide as the page, and a block for each column in place of a table that ran off the side. Chart text is no longer scaled down until it cannot be read. The stats of one column come up from below, and a tap on the table closes them.
- **The scatter plot shows large positions as 50M**, where the numbers of the left axis were cut off.
- **The table has room after its last column**, and the "#" heading stays in place when the table is scrolled sideways.
- **Icon buttons have a tooltip** that shows quickly, with the mouse and with the keyboard. Screenshot and Share have clearer icons.
- **Recent Files lists a file once.** A file that was edited or just opened again got another entry each time. Now its entry is renewed, and copies from before are cleared. Pasted text stays apart unless it is the same.
- **An update of the website shows at once.** Browsers kept its files for up to four hours, so the old layout could stay after an update.
- **Load and Fetch NCBI check what you enter.** A gene name, an rs number, an SRA run, a local path, an ftp link or a typing error gets a note under the box saying what to use instead, and your text stays. Accessions go to the right database, UniProt included when several are fetched, and those not found are named. A web page or an error page is no longer opened as if it were the file. A link to a file's page on GitHub loads the file.
- **Each tab keeps its own view, and a new file opens on Table.** Opening a file after looking at another tab's Stats showed the new file's Stats straight away.
- **Menus fit their content and stay on screen.** Export, Views, Help, the column and cell menus and the sequence and JSON popups size to what they hold (up to a limit) and flip left or up near an edge. The Export menu was squeezed to the width of its button.
- **The HTML export follows the reader's light or dark setting**, and prints light. It was always dark, with notes at low contrast; it also keeps the colour-blind bases when they are on.
- **The Stats screenshot includes the charts**, not only the value cards.
- **Charts fit.** The largest bar's value was cut off (1 for 17), long labels are shortened with the full name on hover, histogram axis numbers stay inside the chart, and charts fill their cards. The Stats heading keeps the file name's case.
- **The share dialog** opened twice gave an empty link; it now shows one at a time and closes with Escape.
- **The last visible column can't be hidden.**
- **A copy the browser blocks says so** instead of failing silently.
- **The start page lists every format** with its extensions and the charts drawn for it, instead of nine tags. The file picker accepts .gz (and .faa in the web app), the start screen scrolls on a short window instead of cutting off, and the Load button's text is readable (white on light purple was 2.7:1).
- **Web app: the name, help and the theme switch are in the tab row.** BioPeek's name starts the row and Help and the light/dark switch end it, so the toolbar below keeps only the file's controls and no extra bar is needed. With many tabs only the tabs scroll. The start screen shows the name too.
- **Larger text.** The table, raw view and sequences are 13px (were 12px), and labels, notes and small table text are 12px (were 10–11px). The toolbar and tabs stay at 12px. A+ in the Display menu makes it larger still.
- **No more bars across the top.** The update message, the offer to install and the offer to reopen your last file are now small notices in the bottom-right corner, one at a time, so they no longer push the page down. The update notice links to what's new and closes by itself after 15 seconds.
- **Diff is an on/off button.** Clicking it again goes back to the table, and it shows when it's on. Selecting rows no longer makes the toolbar's Diff button disappear (the Diff Rows button used the same id and removed it).
- **Display menu toggles show when they're on**: Transpose, Wrap, # Rows, 1,234, Fullscreen and Highlight (while a rule is set). Transpose stays right after Ctrl+T or undo.
- **Table (or key 1) leaves Diff.** It did nothing while the Diff showed, as Table still counted as the current view.
- **Double-clicking in the Diff table no longer edits the open file.** The cell editor took the Diff cell's position and changed a different cell of the file.
- **Column stats** is in each column's menu (the filter icon). The side panel opened only on double-clicking a header, which never happened because the first click sorts and redraws the table; it would also have shown the next column. In the extension it failed outright (a missing element).
- **Escape closes the FASTQ QC, VCF density and VCF filter panels.**
- **The web app's Help links to its own guide** (peek.biolang.dev/help.html), the same one the extension ships, so "What's new" opens the changes for the version you're running. It linked to the biolang.dev page, whose version history stopped at 1.3.0.
- **No feedback bar** at the top of the web app. Its link, to report a problem or suggest a feature, is in the Help menu and now also in About.
- **Install BioPeek** is in the Help menu whenever the browser can install the web app, so dismissing the install bar no longer hides it for good.
- **Amber in the light theme is darker** (#92400e, was #b45309), for warnings, the large-file banners and the letter G. It was 4.07:1 against the light grey used for hovers and highlights, under WCAG AA's 4.5:1; it is now at least 5.75:1 on every light background.
- **Chart labels follow the theme.** Axis labels, values and the donut's centre were fixed colours chosen for a dark background, so in the light theme they were 1.23:1 to 2.56:1. They now use the theme's text colours, and change with it. A saved chart PNG takes the current theme's background and label colours, instead of always being dark.
- **Screenshots**: the summary line, sequence lengths, "…" and the page line were faint grey (2.45:1 in light, under 3:1 in dark); they now use the theme's dim text colour, as does the letter N in light.
- **Compute Full-File Stats and NCBI Fetch buttons**: white on the dark theme's light purple was 2.72:1; the text is now the page's background colour (7:1 or more in both themes).
- Contrast tests now cover the Stats, Raw and BioLang views, a large file's banner and Stats card, the Display, Export and Help menus, About and the NCBI dialog, and chart text, in both themes.

### Added
- **BAM** (.bam, with or without its .bai index) opens in the same table, charts and raw view as SAM, read in the browser with nothing sent anywhere. Up to 100,000 reads load at once; a longer file says it is partly loaded and can be read up to 1,000,000. With the index, typing a region goes straight to its place in the file, and the totals come from the index. Damaged or cut-short files show what could be read and say where it stops. The values are the same as samtools gives, checked on its own output.
- **Genome tracks** (the Tracks button, or key 5, for BAM, SAM, VCF, BED, bedGraph, peak, GFF and GTF files): every open file with positions on one axis. Reads show their depth (the same as `samtools depth`) and, closer in, each read with its gaps, insertions and mismatches; genes show their transcripts, exons and coding parts; bedGraph shows its values. Drag, the arrow keys, Ctrl and the wheel or + and − move and zoom; the box takes a region or a gene name. Clicking something shows its details and takes you to its row. Each track says which assembly its file names, or that it names none, and a warning appears when files give the same sequence different lengths. chr1 and 1 are matched only when one name fits. Save PNG saves the picture.
- **3D structures** (.pdb, .ent, .cif, .mmcif): a row per residue with its chain, number, type, secondary structure, atoms, mean B-factor (or pLDDT, when the file says it is a prediction) and place. In the web app, the 3D button (or key 6) draws it as cartoon, sticks, spheres or a surface, coloured by chain, kind of residue, B-factor or AlphaFold's pLDDT bands. Click a residue to see what it is and go to its row, or type one, such as B:92. The extension does not carry the 3D part, to stay small; its 3D button opens the web app. The drawing is 3Dmol.js 3.0.0 (BSD-3-Clause), served with the app and loaded only when a structure is first drawn.
- **Scatter plots** (the Scatter button, or key 7, for CSV and TSV files with two or more columns of numbers): UMAP, t-SNE, PCA and tissue coordinates are found by their names, or choose any two columns. Colour by a category or a number, hide categories in the legend, and point at one to pick it out. Draw a box or a lasso around points and the table, its filters and its exports show only those rows. Save the plot with its axes and legend as a PNG. It is drawn with WebGL and stays smooth at 500,000 points; without WebGL it uses a plain canvas.
- **Files from BioLang Studio**: Studio can open a result in the BioPeek web app. The file goes from one browser window to the other and is not uploaded. BioPeek takes one file, only from the Studio window that opened it, and treats it as a file you dropped.
- **Read counts** for a BAM, the same as `samtools flagstat`, in the Stats view.
- **TAGS column** for SAM and BAM: the optional fields of each read (NM, MD, RG and so on). They were left out before.
- **Export as SAM** for SAM and BAM, with the header and the reads shown.
- **Alignments along chromosomes** in the Stats view of SAM and BAM.
- **Excel report** (Export menu): an .xlsx with an About sheet, a Stats sheet (the summary, statistics for each column and the common values of text columns) and a sheet for each open tab (the current one as shown, filters applied), with a frozen header and filters on every sheet.
- **GenBank and EMBL** (.gb, .gbk, .gbff, .embl, or a LOCUS/ID line): a row per feature with its record, type, start, end, strand, length, name, product, location and qualifiers (and the translation for CDS); joined and split locations, complement(), partial ends and features across the origin of a circular sequence. Stats give records, length, features, genes, CDS, GC % and topology. The **feature map** shows a circular record (a plasmid) as a ring with labelled features, and others as a line with features as arrows on each strand. Export the sequence as FASTA or the features as GFF3.
- **bedGraph** (.bedgraph, .bdg, or a `track type=bedGraph` line): chrom, start, end and value columns; intervals, bases covered, length-weighted mean, min and max; a signal track along each chromosome (negative values in red) and the value distribution.
- **narrowPeak and broadPeak** (ENCODE peak calls; also known by their columns under another name): named columns, peak count, median width, mean signal and how many peaks pass q < 0.05; peak, width, signal and q-value charts.
- **Position track** in the Stats view for BED, GFF and VCF too: where records fall along each chromosome, shaded by how many there are.
- **Text size in the web app**: A− / A+ / Reset in the Display menu, as in the extension, remembered between visits.
- **Colour-blind safe bases** (Display menu): A, C, G and T in Okabe-Ito colours, told apart by hue and lightness rather than red against green. At least 5.1:1 contrast in both themes.
- **Column stats for files that load whole.** The per-column table (count, unique, min, max, mean, median, standard deviation) was only offered for large files, under Full-File Stats. A file that loads whole now shows it in the Stats view straight away, worked out exactly from every row.

## v1.4.1

### Fixed
- **Statistics after loading a large file in full**: the per-column table (count, unique, min, max, mean, median, stdev) was shown only while a file was partly loaded, so "Load All Records" or "Load Full File" made it disappear, even when it had already been computed. The card now stays, says the file is loaded in full, and keeps the table or the button to compute it. When the table had been computed before loading, its card also lost its heading.
- **Histograms in Stats**: they used only the first 10,000 rows, so a sorted column (ids, positions) showed only the start of the file. They now use up to 10,000 rows spread evenly over the whole file, and say so in the title.

## v1.4.0

### New
- **Web version at peek.biolang.dev**: its own address instead of biolang.dev/viewer, with its own light/dark switch, and it works offline once opened. On the first visit it brings settings, saved views and recent files over from biolang.dev and then clears them there; it never overwrites anything already saved at the new address. The extensions' homepage link points there.
- **Example files on the start screen**: one click opens an example VCF (SNPs, indels, a multi-allelic site, FILTER failures), FASTQ, BED or GFF.
- **Prev / Next in record details**: steps through records in the table's order after sorting and filtering; moving down the table with the keyboard updates the panel.
- **Toolbar**: Display is a menu at every width, and number format, Wrap, # Rows, Expand INFO and Full screen moved into it. At 1280 px, Export, Share, Screenshot, NCBI, the theme switch and zoom used to be off the right edge. Table-only controls are hidden on Stats, Raw and BioLang.
- **Summary** (was Split View, inside the Display menu) is a toggle next to the view buttons and on the `S` key, and BioPeek remembers it.
- **Title bar**: help and the light/dark switch sit at its end, with clear sun and moon icons, and are there on the start screen too. The web viewer leaves the switch to the biolang.dev header, so the page no longer has two.
- **Help menu** (the ? in the title bar): keyboard shortcuts, the user guide, what's new, Report a problem, and About BioPeek, which shows the version and says exactly when data leaves your computer (accession fetches, BLAST, genome-browser links, and the proxy only if chosen). Before, the guide could only be opened from the extension's popup.
- **Proxy is a choice**: a link whose server blocks direct loading goes to AllOrigins only when you click *Load through AllOrigins*, with a warning when the link has a query string. HTTP errors are reported with their status.
- **BioGist hand-off**: accepts links only from BioGist's Chrome and Edge store builds, and only http(s); the viewer reads `#url=`.
- **BioLang 1.9.0** WASM in the console.

### Fixed
- **Saved settings**: a browser that blocks or damages saved data (private windows, blocked site data) no longer stops the viewer from starting; settings fall back to their defaults.
- **Heat-map cells** show numbers in plain text, in the table and in screenshots; coloured digits on heat colours were hard to read.
- **VCF statistics**:
  - records with no variant (ALT `.`) and `*` alleles were counted as SNPs and transversions;
  - symbolic alleles and breakends were counted as indels (now Other);
  - Ti/Tv left out multi-allelic SNP sites and counted N as a transversion.
- **BED**: *Total bp covered* counted overlapping regions twice.
- **FASTA**:
  - the GC distribution chart was always empty for DNA;
  - a DNA record with 0% GC was reported as empty.
- **Charts**:
  - a donut slice covering the whole ring drew nothing (Variant Types for an all-SNP file, the FILTER chart when every record passed);
  - histogram axes repeated and misplaced count labels.
- **Security**:
  - no web-accessible resources, so websites can't load BioPeek's pages;
  - Firefox no longer requests the `downloads` permission;
  - removed an unchecked `postMessage` file receiver.
- **Text contrast** meets WCAG AA in both themes.

## v1.3.0 (published 2026-03-22)

### New Features
- **Sequence color toggle** — toolbar button to turn nucleotide/amino acid coloring on/off. Persisted across sessions. Affects DNA (A/T/C/G), protein (Zappo scheme), codon, and motif coloring.
- **Protein FASTA support** — auto-detects protein sequences (.faa or by content analysis). Amino acids colored by physicochemical property (hydrophobic=amber, aromatic=purple, polar=green, positive=blue, negative=red, special=cyan). Protein-specific stats (top residues, composition). GC% offer suppressed for protein files.
- **Chromosome tag toggle highlight** — clicking a chromosome/region tag in the stats strip now shows a visible active state (accent border, tinted background, bold text). Multi-select supported. Click again to deselect. Clear visual feedback for which filter is active.
- **NCBI sequence fetch** — fetch FASTA sequences by accession (GenBank, RefSeq, UniProt) from the drop zone or toolbar. Batch fetch supports multiple accessions comma/space separated. 15s timeout with AbortController.
- **NCBI fetch modal** — styled CSS modal replaces browser prompt(). Shows helper text, supports Enter/Escape, click-outside-to-close.
- **IUPAC motif expansion** — motif search now supports IUPAC ambiguity codes (R=[AG], Y=[CT], S=[GC], W=[AT], K=[GT], M=[AC], B=[CGT], D=[AGT], H=[ACT], V=[ACG], N=[ACGT]). Pure DNA patterns auto-expanded; regex patterns passed through unchanged.
- **GC% sliding window plot** — FASTA stats view shows a line chart of GC% across a 100bp sliding window for the first sequence. Y-axis 0-100%, 50% reference line, ~200 sample points.
- **K-mer frequency table** — FASTA stats view shows top 20 4-mers with count, frequency %, and bar chart. Sampled from first 5 sequences.

- **Responsive Display dropdown** — toolbar toggle buttons (Color, Heatmap, Detail, Bookmarks, Pin, Transpose, Highlight, Split) collapse into a "Display" dropdown on narrow screens. Auto-expands to inline buttons on wide screens (>1200px). Active toggles show amber border and checkmarks.
- **Heatmap toggle** — global on/off from Display menu. Auto-detects numeric columns including CSV string values. Amber highlight when active. Resets per tab.
- **Streaming mode** — files >10MB: counts records via chunk scan, parses first 5MB as preview. "Load All Records" for full parse. Memory-efficient.
- **Sticky summary row** — mean/unique counts row sticks below column headers while scrolling.
- **First/Last pagination** — ⏮ First and Last ⏭ buttons added to pagination bar.
- **Version update banner** — returning users see one-time dismissable banner after updates.

### Fixes
- **BioGist hand-off works** — BioGist's "Open in BioPeek" sends the file link through `runtime.onMessageExternal`; BioPeek accepts it only from BioGist's store ids (and `externally_connectable` in Chromium), only for http(s) links, and opens it in the viewer. The internal `fetch-for-viewer` path, which falsely claimed to bypass CORS, and the open `postMessage` file receiver are removed.
- **Not detectable by websites** — the manifests no longer list `web_accessible_resources` for every site; BioPeek opens its pages in its own tabs, which does not need them.
- **Firefox no longer asks for downloads** — the permission and the unused download listener are removed, matching Chrome.
- **BioLang WASM updated** to the 1.9.0 build.
- **Help screenshots are WebP** — same images at about 40% of the size.
- Links and the homepage point at biolang.dev; manifests name Oric Labs as author.
- **Stack overflow on large files** — Math.min/max.apply replaced with loop-based safeMin/safeMax (crashes at >30K elements)
- **Heatmap not applying on tab switch** — cache invalidation + parseFloat on string columns
- **HTML export page-only** — now exports all filtered rows (capped at 10K for HTML, unlimited for CSV)
- **Screenshot quality bars** — renders heatmap bars matching table view, not raw ASCII chars
- **Screenshot color toggle** — respects on/off state for sequence coloring
- **Screenshot heatmap** — includes heatmap gradient on numeric cells
- **Race condition guards** — FileReader callbacks check activeTab hasn't changed
- **Light theme nucleotide colors** — darkened for readability on white background
- **Highlight dialog** — shows active rule, pre-populates column/operator/value
- **Toolbar chips after Load All Records** — updates record count and drops streaming label
- **Filter cache key** — includes Set values to prevent stale multi-select results
- **GC% offer** — suppressed when gc_pct column already exists from parser
- **Partial load message** — shows actual bytes loaded, not hardcoded "50 MB"
- **GZ files via extension popup** — binary data preserved through session storage
- **Sequence overflow in detail panel** — scrolls inside 200px container
- **Overlay auto-cleanup** — dismissed on tab switch/close/file load
- **Sort/filter icons** — SVG funnel + visible resize handles on column headers
- **innerHTML XSS prevention** — replaced innerHTML += with createElement/appendChild

### Improvements
- **Early development banner removed** — replaced with clean feedback link
- 91 automated tests (was 0)
- Help file updated with all v1.3.0 features and bug fixes

## v1.2.0 (published)

- Initial Chrome Web Store release
- FASTA, FASTQ, VCF, BED, GFF, SAM, CSV/TSV support
- Quality heatmaps, variant tables, sequence coloring
- Motif search with regex patterns
- Genomic coordinate navigation
- Multi-tab with file diff
- BioLang WASM console
- Dark/light themes
- Context menus: "Open in BioPeek", "Analyze selection"
- GZ transparent decompression via DecompressionStream
- Large file streaming with chunked preview
- Session restore via IndexedDB
- Export: CSV, TSV, BED, VCF, HTML, screenshot
