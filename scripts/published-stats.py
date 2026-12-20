"""Real files whose figures someone else has published, as a reference.

Each file below comes with figures its source published beside it, made
by that source's own software, not ours:

- genomes from NCBI RefSeq, with NCBI's sequence report (each sequence's
  length and G+C count);
- SAM files from samtools' test suite, with the `samtools stats` output its
  tests expect;
- VCF files from bcftools' test suite, with the `bcftools stats` output its
  tests expect;
- FASTQ runs from ENA, with ENA's read and base counts and md5 sums;
- BAM files the ENCODE processing pipeline made from real experiments,
  with the samtools flagstat (and samtools stats) reports ENCODE
  publishes for each, and its md5 sums.

The files are downloaded into a cache folder (never into the repository)
and checked against their sha256 (md5 for ENA, as ENA publishes it). The
figures are written under the names of BioPeek's Stats cards, for

    python -I scripts/published-stats.py --cache DIR > published.json
    node scripts/check-stats.mjs DIR --reference published.json

The test suites are read at fixed commits, so the expected outputs are the
ones that commit's tests check.
"""

import argparse
import hashlib
import shutil
import http.client
import importlib.util
import json
import os
import sys
import time
import urllib.request
import zipfile

SAMTOOLS = "https://raw.githubusercontent.com/samtools/samtools/327f0957d44bedf8ae41e219743ed4006dea06d9/test/"
BCFTOOLS = "https://raw.githubusercontent.com/samtools/bcftools/2018f66650663e861f722b99f04e481b4176b199/test/"
NCBI = "https://api.ncbi.nlm.nih.gov/datasets/v2/genome/accession/"
ENA = "https://www.ebi.ac.uk/ena/portal/api/filereport?result=read_run&fields=run_accession,read_count,base_count,fastq_ftp,fastq_md5,library_layout&format=json&accession="

# RefSeq assemblies: name, accession
GENOMES = [
    ("phiX174", "GCF_000819615.1"),
    ("SARS-CoV-2 Wuhan-Hu-1", "GCF_009858895.2"),
    ("Enterobacteria phage lambda", "GCF_000840245.1"),
    ("E. coli K-12 MG1655", "GCF_000005845.2"),
    ("S. cerevisiae S288C", "GCF_000146045.2"),
    ("C. elegans", "GCF_000002985.6"),
    ("D. melanogaster", "GCF_000001215.4"),  # gapped
]
# the whole human genome, 3.1 GB: with --large
LARGE_GENOMES = [("H. sapiens GRCh38.p14", "GCF_000001405.40")]

# NCBI annotation, as GFF3, GTF and GenBank
ANNOTATIONS = [("E. coli K-12 MG1655", "GCF_000005845.2"), ("S. cerevisiae S288C", "GCF_000146045.2"), ("D. melanogaster", "GCF_000001215.4")]
LARGE_ANNOTATIONS = [("H. sapiens GRCh38.p14", "GCF_000001405.40")]

# EMBL records from ENA: a file name and its accessions
EMBL_SETS = [
    ("SARS-CoV-2-MN908947", ["MN908947.3"]),
    ("lambda-J02459", ["J02459.1"]),
    ("yeast-chrI-BK006935", ["BK006935.2"]),
    ("lambda-and-phiX174", ["J02459.1", "J02482.1"]),  # two records in one file
]

# EVA's statistics of the 1000 Genomes phase 3 files it holds (chr22: 214 MB
# compressed, 2,504 samples)
EVA_STUDY = ("PRJEB6930", "hsapiens_grch37")
LARGE_EVA_FILES = ["ALL.chr22.phase3_shapeit2_mvncall_integrated_v3plus_nounphased.rsID.genotypes.vcf.gz"]

# RCSB entries: crambin, haemoglobin, ubiquitin by NMR (10 models), GroEL;
# a ribosome only as mmCIF
STRUCTURES = [("1CRN", False), ("4HHB", False), ("1D3Z", False), ("1AON", False)]
LARGE_STRUCTURES = [("4V6X", True)]

# ENCODE IDR thresholded peaks of four sizes
PEAKS = ["ENCFF898UJV", "ENCFF540ATM", "ENCFF337SMP", "ENCFF439DYW"]

PROTEOMES = ["UP000000625"]  # E. coli K-12

# UCI's summary statistics (the .names file), to the decimals given there
TABLES = [
    # no header row: the columns are V1, V2, ... (sepal length, sepal width,
    # petal length, petal width, class; abalone: Sex, Length, Diameter,
    # Height, Whole, Shucked, Viscera and Shell weight, Rings)
    ("iris", "iris.data", 150, 5, {"V1": 5.84, "V2": 3.05, "V3": 3.76, "V4": 1.20}),
    ("abalone", "abalone.data", 4177, 9, {"V2": 0.524, "V3": 0.408, "V4": 0.140, "V5": 0.829,
                                         "V6": 0.359, "V7": 0.181, "V8": 0.239, "V9": 9.934}),
]
# the report lists the GenBank assembly's sequences (four have no RefSeq
# copy), so its figures are the GenBank assembly's sequence report
ASSEMBLY_REPORTS = [("GCF_000001405.40", "GCA_000001405.29", "GCF/000/001/405/GCF_000001405.40_GRCh38.p14/GCF_000001405.40_GRCh38.p14")]

# samtools test/test.pl: test_stat runs `samtools stats -r test.fa FILE`
# and compares with the expected file (the reference only adds the
# mismatch figures, which BioPeek does not show)
SAM_CASES = [
    ("stat/1_map_cigar.sam", "stat/1.stats.expected"),
    ("stat/2_equal_cigar_full_seq.sam", "stat/2.stats.expected"),
    ("stat/3_map_cigar_equal_seq.sam", "stat/3.stats.expected"),
    ("stat/4_X_cigar_full_seq.sam", "stat/4.stats.expected"),
    ("stat/5_insert_cigar.sam", "stat/5.stats.expected"),
    ("stat/7_supp.sam", "stat/7.stats.expected"),
    ("stat/8_secondary.sam", "stat/8.stats.expected"),
    ("stat/15.big_del.sam", "stat/15.stats.expected"),
]

# bcftools test/test.pl: test_vcf_stats; whether the run counted samples
VCF_CASES = [
    ("stats.counts.vcf", "stats.counts.chk", True),
    ("stats.vaf.vcf", "stats.vaf.1.chk", True),
    ("stats.missing-dp.vcf", "stats.missing-dp.chk", False),
    ("stats-smpl-order.vcf", "stats-smpl-order.chk", True),
]

# Single-end Illumina runs at ENA (the read count is then the file's)
RUNS = ["DRR094143", "DRR003736", "DRR015090"]  # the last paired-end
LARGE_RUNS = ["DRR001446"]  # 1.6 GB, 44.5 million reads

# ENCODE alignments with one samtools flagstat report: two DNase-seq
# files (single-end, 36 bp mapped) and an RNA-seq file (paired, about
# half its reads unmapped)
ENCODE_FILES = ["ENCFF998HLF", "ENCFF512ZPM", "ENCFF098PYR"]
LARGE_ENCODE_FILES = []
ENCODE_SITE = "https://www.encodeproject.org"


def fetch(url, tries=4):
    request = urllib.request.Request(url, headers={"User-Agent": "biopeek-stats-check"})
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except (OSError, http.client.HTTPException):
            # ENA's file server drops some long transfers; try again
            if attempt == tries - 1:
                raise
            time.sleep(5 * (attempt + 1))


def download(url, path, tries=6):
    """Streams url to path; a transfer the server drops is resumed from
    the bytes already written."""
    for attempt in range(tries):
        have = os.path.getsize(path) if os.path.exists(path) else 0
        headers = {"User-Agent": "biopeek-stats-check"}
        if have:
            headers["Range"] = f"bytes={have}-"
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=300) as response:
                resumed = have and response.status == 206
                length = response.headers.get("Content-Length")
                expected = (have if resumed else 0) + int(length) if length else None
                with open(path, "ab" if resumed else "wb") as f:
                    for block in iter(lambda: response.read(1 << 20), b""):
                        f.write(block)
            # a server that closes early ends the reads without an error
            if expected is not None and os.path.getsize(path) < expected:
                raise http.client.IncompleteRead(b"", expected - os.path.getsize(path))
            return
        except (OSError, http.client.HTTPException):
            if attempt == tries - 1:
                raise
            time.sleep(15 * (attempt + 1))


def fetch_json(url):
    return json.loads(fetch(url))


def digest(path, kind="sha256"):
    h = hashlib.new(kind)
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def cached(cache, name, url, md5=None):
    """The file at url, kept in cache under name; md5 checked when the
    source publishes one."""
    path = os.path.join(cache, name)
    if not os.path.exists(path):
        download(url, path + ".part")
        os.replace(path + ".part", path)
    if md5 and digest(path, "md5") != md5:
        raise RuntimeError(f"{name}: md5 differs from the one published")
    return path


def n50(lengths):
    total, run = sum(lengths), 0
    for length in sorted(lengths, reverse=True):
        run += length
        if 2 * run >= total:
            return length
    return 0


def tool_stats():
    here = os.path.dirname(os.path.abspath(__file__))
    spec = importlib.util.spec_from_file_location("tool_stats", os.path.join(here, "tool-stats.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ── NCBI genomes ────────────────────────────────────────────────────────

def ncbi_files(cache, accession, wanted):
    """NCBI Datasets package files, saved as accession + suffix: wanted maps
    an annotation type (GENOME_GFF) to the member's ending and the suffix."""
    missing = {t: v for t, v in wanted.items() if not os.path.exists(os.path.join(cache, accession + v[1]))}
    if missing:
        package = os.path.join(cache, accession + ".zip")
        if not os.path.exists(package):
            download(NCBI + accession + "/download?include_annotation_type=" + ",".join(missing), package + ".part")
            os.replace(package + ".part", package)
        with zipfile.ZipFile(package) as archive:
            for ending, suffix in missing.values():
                member = next(m for m in archive.namelist() if m.endswith(ending))
                out = os.path.join(cache, accession + suffix)
                with archive.open(member) as src, open(out + ".part", "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                os.replace(out + ".part", out)
        os.remove(package)
    return [accession + v[1] for v in wanted.values()]


def sequence_figures(accession):
    """NCBI's sequence report for an assembly, as BioPeek's FASTA figures."""
    reports = fetch_json(NCBI + accession + "/sequence_reports")["reports"]
    lengths = [int(r["length"]) for r in reports]
    # NCBI leaves G+C out for some sequences (the fly's unplaced scaffolds)
    gc = sum(int(r["gc_count"]) for r in reports) if all("gc_count" in r for r in reports) else None
    report = fetch_json(NCBI + accession + "/dataset_report")["reports"][0]
    stats = report["assembly_stats"]
    charts = {"Length Distribution": {"type": "histogram", "counts": count_values(lengths)}}
    if gc is not None and int(stats["total_ungapped_length"]) == int(stats["total_sequence_length"]):
        # each sequence's GC %, from NCBI's G+C count (no gaps to leave out)
        charts["GC Content Distribution"] = {"type": "histogram", "counts": count_values(
            [100 * int(r["gc_count"]) / int(r["length"]) for r in reports])}
    figures = {
        "Sequences": len(lengths),
        "Total bp": sum(lengths),
        "Min length": min(lengths),
        "Max length": max(lengths),
        "Avg length": sum(lengths) / len(lengths),
        "N50": n50(lengths),
    }
    # NCBI's G+C count over the bases that are not gaps (runs of N, which
    # BioPeek's GC % leaves out too). The assembly's gap length is
    # total - ungapped; its totals can leave organelles out, so the bases
    # are the sequences' own lengths less the gaps.
    if gc is not None:
        gaps = int(stats["total_sequence_length"]) - int(stats["total_ungapped_length"])
        figures["GC %"] = 100 * gc / (sum(lengths) - gaps)
    figures["_charts"] = charts
    return figures, stats, report


def count_values(values):
    counts = {}
    for v in values:
        counts[v] = counts.get(v, 0) + 1
    return counts


def genome(cache, title, accession):
    name = ncbi_files(cache, accession, {"GENOME_FASTA": ("_genomic.fna", ".fna")})[0]
    figures, stats, _ = sequence_figures(accession)
    charts = figures.pop("_charts")
    return name, {
        "charts": charts,
        "kind": "fasta",
        "source": f"NCBI RefSeq {accession} ({title}): sequence report",
        "figures": figures,
        "also": {
            "NCBI assembly total_sequence_length (nuclear and organelle as NCBI groups them)": int(stats["total_sequence_length"]),
            "NCBI total_ungapped_length (GC % is over it)": int(stats["total_ungapped_length"]),
            "NCBI contig N50": stats.get("contig_n50"),
        },
    }


# ── samtools test suite ─────────────────────────────────────────────────

def samtools_stats_text(text):
    """SN figures and the RL and MAPQ histograms of samtools stats output."""
    sn, rl, mapq = {}, {}, {}
    for line in text.splitlines():
        f = line.split("\t")
        if f[0] == "SN" and len(f) >= 3:
            sn[f[1].rstrip(":")] = float(f[2])
        elif f[0] == "RL" and len(f) >= 3:
            rl[int(f[1])] = rl.get(int(f[1]), 0) + int(f[2])
        elif f[0] == "MAPQ" and len(f) >= 3:
            mapq[int(f[1])] = int(f[2])
    return sn, rl, mapq


def samtools_charts(sn, rl, mapq):
    """BioPeek's read length and MAPQ charts count every record. samtools'
    RL counts primary reads, so it is compared when there are no secondary
    or supplementary records; its MAPQ counts mapped primary reads that are
    not duplicates or QC-failed, so only when the file has none of those."""
    charts, also = {}, {}
    primary_only = int(sn.get("non-primary alignments", 0)) == 0 and int(sn.get("supplementary alignments", 0)) == 0
    if primary_only and rl:
        charts["Read Length Distribution"] = {"type": "histogram", "counts": rl}
    if primary_only and mapq and int(sn.get("reads unmapped", 0)) == 0 and int(sn.get("reads duplicated", 0)) == 0 and int(sn.get("reads QC failed", 0)) == 0:
        charts["Mapping Quality Distribution"] = {"type": "histogram", "counts": mapq}
    elif mapq:
        also["samtools MAPQ histogram: mapped primary reads that are not duplicates or QC-failed"] = sum(mapq.values())
    return charts, also

def samtools_case(cache, sam, expected):
    name = os.path.basename(sam)
    cached(cache, name, SAMTOOLS + sam)
    sn, rl, mapq = samtools_stats_text(fetch(SAMTOOLS + expected).decode())
    charts, chart_notes = samtools_charts(sn, rl, mapq)
    # samtools counts primary records: raw total excludes secondary and
    # supplementary ones, which BioPeek counts as alignments too
    raw, secondary, supplementary = int(sn["raw total sequences"]), int(sn["non-primary alignments"]), int(sn["supplementary alignments"])
    figures = {"Alignments": raw + secondary + supplementary}
    if secondary == 0 and supplementary == 0:
        mapped = int(sn["reads mapped"])
        figures.update({
            "Mapped": mapped,
            "Unmapped": int(sn["reads unmapped"]),
            "Map rate": 100 * mapped / raw if raw else 0,
            "Paired": int(sn["reads paired"]),
        })
    return name, {
        "kind": "sam",
        "source": f"samtools test suite: {expected} (samtools stats)",
        "figures": figures,
        "charts": charts,
        "also": {**chart_notes,
            "samtools raw total sequences (primary)": raw,
            "samtools non-primary alignments": secondary,
            "samtools supplementary alignments": supplementary,
            "samtools average length": sn.get("average length"),
            "samtools maximum length": sn.get("maximum length"),
        },
    }


# ── bcftools test suite ─────────────────────────────────────────────────

def bcftools_case(cache, tools, vcf, expected, samples):
    cached(cache, vcf, BCFTOOLS + vcf)
    figures, also = tools.bcftools_figures(fetch(BCFTOOLS + expected).decode(), samples)
    return vcf, {"kind": "vcf", "source": f"bcftools test suite: {expected} (bcftools stats)", "figures": figures, "also": also}


# ── ENA runs ────────────────────────────────────────────────────────────

def ena_run(cache, accession):
    run = fetch_json(ENA + accession)[0]
    urls, md5s = run["fastq_ftp"].split(";"), run["fastq_md5"].split(";")
    reads, bases = int(run["read_count"]), int(run["base_count"])
    for url, md5 in zip(urls, md5s):
        name = os.path.basename(url)
        cached(cache, name, "https://" + url, md5)
        if len(urls) == 1:
            figures = {"Reads": reads, "Total bp": bases, "Avg length": bases / reads}
        else:
            # a pair of files: each holds one read of every pair; ENA's base
            # count is of both together
            figures = {"Reads": reads}
        yield name, {"kind": "fastq", "source": f"ENA {accession}: read_count, base_count, fastq_md5", "figures": figures,
                     "also": {"ENA base_count (all files of the run)": bases} if len(urls) > 1 else {}}


# ── ENCODE alignments ──────────────────────────────────────────────────

def encode_json(path):
    return fetch_json(ENCODE_SITE + path + ("&" if "?" in path else "?") + "frame=object&format=json")


def encode_file(cache, accession):
    f = encode_json(f"/files/{accession}/")
    if f["status"] != "released" or f["file_format"] != "bam":
        raise RuntimeError(f"{accession} is not a released BAM file")
    name = accession + ".bam"
    cached(cache, name, ENCODE_SITE + f["href"], f["md5sum"])
    metrics = [encode_json(m) for m in f.get("quality_metrics", [])]
    flagstat = [m for m in metrics if "SamtoolsFlagstatsQualityMetric" in m["@type"]]
    if len(flagstat) != 1:
        raise RuntimeError(f"{accession} has {len(flagstat)} flagstat reports")
    q = flagstat[0]
    both = lambda key: int(q.get(key, 0)) + int(q.get(key + "_qc_failed", 0))  # noqa: E731
    # flagstat counts every record (secondary and supplementary too) in
    # total and mapped, as BioPeek's Alignments and Mapped do
    total, mapped = both("total"), both("mapped")
    figures = {"Alignments": total, "Mapped": mapped, "Unmapped": total - mapped, "Map rate": 100 * mapped / total}
    # its paired count is of primary records; when every record is paired
    # the two definitions give the same number
    if both("paired") == total:
        figures["Paired"] = total
    # and each line of BioPeek's read counts table, which is flagstat's
    lines = {"total": "Total", "duplicates": "Duplicates", "mapped": "Mapped", "paired": "Paired in sequencing",
             "read1": "Read 1", "read2": "Read 2", "paired_properly": "Properly paired", "with_itself": "Both mates mapped",
             "singletons": "Mate not mapped (singletons)", "diff_chroms": "Mate on another sequence"}
    for key, line in lines.items():
        if key in q:
            figures["Read counts: " + line] = int(q[key])
    also = {}
    stats = [m for m in metrics if "SamtoolsStatsQualityMetric" in m["@type"]]
    charts = {}
    if stats:
        st = stats[0]
        if st.get("attachment"):
            sn, rl, mapq = samtools_stats_text(fetch(ENCODE_SITE + st["@id"] + st["attachment"]["href"]).decode())
            charts, notes = samtools_charts(sn, rl, mapq)
            also.update(notes)
        also.update({
            "ENCODE samtools stats raw total sequences (primary)": st.get("raw total sequences"),
            "ENCODE samtools stats reads mapped (primary)": st.get("reads mapped"),
            "ENCODE samtools stats average length": st.get("average length"),
            "ENCODE samtools stats maximum length": st.get("maximum length"),
        })
        if int(st.get("non-primary alignments", 0)) == 0 and st.get("raw total sequences") != total:
            raise RuntimeError(f"{accession}: ENCODE's flagstat and stats reports differ")
    return name, {
        "kind": "sam",
        "source": f"ENCODE {accession} ({f.get('dataset', '').strip('/')}, {f.get('assembly')}): samtools flagstat report",
        "figures": figures,
        "charts": charts,
        "also": also,
    }


# ── NCBI annotation: GFF3, GTF and GenBank ─────────────────────────────

def ncbi_annotation(cache, title, accession):
    gff, gtf, gbff = ncbi_files(cache, accession, {
        "GENOME_GFF": ("genomic.gff", ".gff"), "GENOME_GTF": ("genomic.gtf", ".gtf"), "GENOME_GBFF": ("genomic.gbff", ".gbff")})
    seq, _, report = sequence_figures(accession)
    seq.pop("_charts")
    genes = report["annotation_info"]["stats"]["gene_counts"]
    source = f"NCBI RefSeq {accession} ({title}): annotation report gene counts"
    counts = ", ".join(f"{k} {v}" for k, v in genes.items())
    # NCBI's GFF3 types a pseudogene "pseudogene" and every other gene
    # "gene"; its GTF and GenBank files make every gene a gene feature
    gff_genes = {"gene": genes["total"] - genes.get("pseudogene", 0)}
    if genes.get("pseudogene"):
        gff_genes["pseudogene"] = genes["pseudogene"]
    yield gff, {"kind": "gff", "source": source, "figures": {"gene": gff_genes["gene"]},
                "charts": {"Feature Types": {"type": "bars", "counts": gff_genes}}, "also": {"NCBI gene counts": counts}}
    yield gtf, {"kind": "gtf", "source": source, "figures": {"gene": genes["total"]},
                "charts": {"Feature Types": {"type": "bars", "counts": {"gene": genes["total"]}}}, "also": {"NCBI gene counts": counts}}
    yield gbff, {"kind": "genbank", "source": source + " and sequence report",
                 "figures": {k: v for k, v in {"Records": seq["Sequences"], "Total length": seq["Total bp"], "GC %": seq.get("GC %"),
                             "Genes": genes["total"], "Organism": report["organism"]["organism_name"]}.items() if v is not None},
                 "also": {"NCBI gene counts": counts}}


# ── ENA EMBL records ────────────────────────────────────────────────────

def ena_embl(cache, title, accessions):
    """Sequences from ENA in its EMBL format, one file; their lengths as ENA
    gives them, and G+C counts from NCBI's report of the same sequences."""
    name = title + ".embl"
    cached(cache, name, "https://www.ebi.ac.uk/ena/browser/api/embl/" + ",".join(accessions) + "?lineLimit=0")
    lengths = []
    for acc in accessions:
        rows = fetch_json("https://www.ebi.ac.uk/ena/portal/api/search?result=sequence&format=json&fields=accession,base_count&query=accession%3D%22"
                          + acc.split(".")[0] + "%22")
        lengths.append(int(rows[0]["base_count"]))
    return name, {"kind": "embl", "source": "ENA sequence records " + ", ".join(accessions) + ": base_count",
                  "figures": {"Records": len(accessions), "Total length": sum(lengths)}, "also": {}}


# ── RCSB PDB entries ────────────────────────────────────────────────────

def rcsb_entry(cache, entry, cif_only=False):
    info = fetch_json("https://data.rcsb.org/rest/v1/core/entry/" + entry)["rcsb_entry_info"]
    # Atoms: RCSB counts heavy atoms (with alternate locations) and hydrogens
    # of one model; Amino acids: the modeled monomers of a protein-only entry
    figures = {"Atoms": info["deposited_atom_count"] + info.get("deposited_hydrogen_atom_count", 0),
               "Chains": info["deposited_polymer_entity_instance_count"]}
    if info.get("polymer_entity_count_nucleic_acid", 0) == 0 and info.get("polymer_entity_count_protein"):
        figures["Amino acids"] = info["deposited_modeled_polymer_monomer_count"]
    if info["deposited_model_count"] > 1:
        figures["Models"] = info["deposited_model_count"]
    also = {"RCSB polymer_composition": info.get("polymer_composition"), "RCSB deposited_model_count": info["deposited_model_count"],
            "RCSB solvent atoms": info.get("deposited_solvent_atom_count"),
            "RCSB nonpolymer instances": info.get("deposited_nonpolymer_entity_instance_count")}
    for ext in (["cif"] if cif_only else ["pdb", "cif"]):
        name = f"{entry}.{ext}"
        cached(cache, name, f"https://files.rcsb.org/download/{name}")
        yield name, {"kind": "structure", "source": f"RCSB PDB {entry}: rcsb_entry_info", "figures": dict(figures), "also": also}


# ── ENCODE IDR peaks ────────────────────────────────────────────────────

def encode_peaks(cache, accession):
    f = encode_json(f"/files/{accession}/")
    name = accession + ".bed.gz"
    cached(cache, name, ENCODE_SITE + f["href"], f["md5sum"])
    metric = [m for m in (encode_json(q["@id"]) if isinstance(q, dict) else encode_json(q) for q in f.get("quality_metrics", []))
              if "ChipReplicationQualityMetric" in m["@type"]]
    return name, {"kind": "narrowpeak", "source": f"ENCODE {accession} ({f.get('output_type')}): reproducible_peaks",
                  "figures": {"Peaks": int(metric[0]["reproducible_peaks"])}, "also": {}}


# ── UniProt proteome ────────────────────────────────────────────────────

def uniprot_proteome(cache, proteome):
    name = proteome + ".fasta"
    query = "https://rest.uniprot.org/uniprotkb/stream?query=proteome:" + proteome
    cached(cache, name, query + "&format=fasta")
    lengths = [int(x) for x in fetch(query + "&format=tsv&fields=length").decode().split("\n")[1:] if x.strip()]
    return name, {"kind": "fasta", "source": f"UniProt proteome {proteome}: entry lengths",
                  "figures": {"Sequences": len(lengths), "Total residues": sum(lengths), "Min length": min(lengths),
                              "Max length": max(lengths), "Avg length": sum(lengths) / len(lengths)}, "also": {}}


# ── Tables with published summary statistics ───────────────────────────

def uci_table(cache, dataset, file, rows, columns, means):
    """A UCI data set and the summary statistics its .names file gives
    (min, max, mean and SD to two or three decimals)."""
    name = file
    cached(cache, name, f"https://archive.ics.uci.edu/ml/machine-learning-databases/{dataset}/{file}")
    figures = {"Rows": rows, "Columns": columns}
    figures.update({f"{col} (mean)": value for col, value in means.items()})
    return name, {"kind": "csv", "source": f"UCI {dataset}: {dataset}.names (Number of Instances, Summary Statistics)", "figures": figures, "also": {}}


def ncbi_assembly_report(cache, accession, genbank, path):
    name = accession + "_assembly_report.txt"
    cached(cache, name, "https://ftp.ncbi.nlm.nih.gov/genomes/all/" + path + "_assembly_report.txt")
    seq, stats, _ = sequence_figures(genbank)
    seq.pop("_charts")
    return name, {"kind": "tsv", "source": f"NCBI {accession} assembly report, with {genbank}'s sequence report",
                  "figures": {"Rows": seq["Sequences"], "Sequence-Length (mean)": seq["Avg length"]}, "also": {}}


# ── EVA (1000 Genomes) ─────────────────────────────────────────────────

def eva_file(cache, file_name):
    study, species = EVA_STUDY
    listing = os.path.join(cache, f"eva-{study}-files.json")
    if not os.path.exists(listing):
        download(f"https://www.ebi.ac.uk/eva/webservices/rest/v1/studies/{study}/files?species={species}", listing + ".part")
        os.replace(listing + ".part", listing)
    with open(listing, "rb") as f:
        files = json.loads(f.read().decode("utf-8"))["response"][0]["result"]
    entry = next(x for x in files if x["fileName"] == file_name)
    st = entry["stats"]
    cached(cache, file_name, f"https://ftp.ebi.ac.uk/pub/databases/eva/{study}/{file_name}")
    # EVA counts each ALT allele of a record as a variant (a record with
    # two ALTs is two); BioPeek counts records, so those figures are listed
    # beside, not compared. Ti/Tv is per allele in both.
    return file_name, {
        "kind": "vcf",
        "source": f"EVA {study} file {entry['fileId']}: file statistics",
        "figures": {"Samples": st["samplesCount"], "Ti/Tv ratio": st["transitionsCount"] / st["transversionsCount"]},
        "also": {"EVA variantsCount (alleles)": st["variantsCount"], "EVA snpsCount": st["snpsCount"], "EVA indelsCount": st["indelsCount"],
                 "EVA structuralCount": st["structuralCount"], "EVA passCount": st["passCount"], "EVA meanQuality": st["meanQuality"]},
    }


# Published figures that disagree with the source's own file, counted
# from the file independently (plain Python/awk); they are kept under
# "disputed", not compared.
DISPUTED = {
    "ALL.chr22.phase3_shapeit2_mvncall_integrated_v3plus_nounphased.rsID.genotypes.vcf.gz": {
        "Ti/Tv ratio": "bcftools stats 1.25 on this file gives 2.39 (750,034 transitions, 314,468 transversions), as BioPeek does; "
                       "EVA's 2.29 counts them another way it does not document",
    },
    "GCF_000002985.6.fna": {
        "GC %": "NCBI's per-chromosome gc_count does not match its FASTA: chromosome I has 5,388,045 G+C, the report 5,558,428 "
                "(the file gives 35.40% over all seven sequences)",
        "chart: GC Content Distribution": "from the same gc_count",
    },
    "GCF_000001215.4.gff": {
        "gene": "the GFF has 17,537 gene features (13,966 protein_coding); NCBI's report counts 13,962 protein-coding genes",
        "chart: Feature Types": "from the same counts",
    },
    "GCF_000001215.4.gtf": {
        "gene": "the GTF has 17,876 gene features, NCBI's report 17,872 genes",
        "chart: Feature Types": "from the same counts",
    },
    "GCF_000001215.4.gbff": {
        "Genes": "NCBI's report counts 4 genes fewer than its GFF, GTF and GenBank files have",
    },
}


def set_aside(name, entry):
    for key, note in DISPUTED.get(name, {}).items():
        if key.startswith("chart: "):
            value = entry.get("charts", {}).pop(key[7:], None)
        else:
            value = entry.get("figures", {}).pop(key, None)
        if value is not None:
            entry.setdefault("disputed", {})[key] = {"published": value if not isinstance(value, dict) else "(chart)", "why": note}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--cache", default=os.path.join(os.path.expanduser("~"), ".cache", "biopeek-published"))
    parser.add_argument("--large", action="store_true", help="also the large files (GB): the human genome and annotation, a 1.6 GB run")
    parser.add_argument("--only", help="only sources whose name has this text (genome, annotation, embl, structure, peaks, proteome, table, run, encode, samtools, bcftools, eva)")
    args = parser.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    tools = tool_stats()
    result = {"_reference": {"cache": args.cache, "samtools tests": SAMTOOLS, "bcftools tests": BCFTOOLS}}
    big = args.large
    c = args.cache
    jobs = [("genome", lambda t=t, a=a: [genome(c, t, a)]) for t, a in GENOMES + (LARGE_GENOMES if big else [])]
    jobs += [("annotation", lambda t=t, a=a: ncbi_annotation(c, t, a)) for t, a in ANNOTATIONS + (LARGE_ANNOTATIONS if big else [])]
    jobs += [("embl", lambda t=t, a=a: [ena_embl(c, t, a)]) for t, a in EMBL_SETS]
    jobs += [("structure", lambda e=e, o=o: rcsb_entry(c, e, o)) for e, o in STRUCTURES + (LARGE_STRUCTURES if big else [])]
    jobs += [("peaks", lambda a=a: [encode_peaks(c, a)]) for a in PEAKS]
    jobs += [("proteome", lambda p=p: [uniprot_proteome(c, p)]) for p in PROTEOMES]
    jobs += [("table", lambda t=t: [uci_table(c, *t)]) for t in TABLES]
    jobs += [("table", lambda a=a, g=g, p=p: [ncbi_assembly_report(c, a, g, p)]) for a, g, p in ASSEMBLY_REPORTS]
    jobs += [("samtools", lambda s=s, e=e: [samtools_case(c, s, e)]) for s, e in SAM_CASES]
    jobs += [("bcftools", lambda v=v, e=e, k=k: [bcftools_case(c, tools, v, e, k)]) for v, e, k in VCF_CASES]
    jobs += [("run", lambda r=r: ena_run(c, r)) for r in RUNS + (LARGE_RUNS if big else [])]
    jobs += [("encode", lambda a=a: [encode_file(c, a)]) for a in ENCODE_FILES + (LARGE_ENCODE_FILES if big else [])]
    jobs += [("eva", lambda n=n: [eva_file(c, n)]) for n in (LARGE_EVA_FILES if big else [])]
    for kind, job in jobs:
        if args.only and args.only not in kind:
            continue
        for name, entry in job():
            set_aside(name, entry)
            entry["sha256"] = digest(os.path.join(c, name))
            result[name] = entry
            print(f"{name}: {entry['source']}", file=sys.stderr)
    json.dump(result, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
