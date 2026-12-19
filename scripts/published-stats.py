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
import http.client
import importlib.util
import io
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
]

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
RUNS = ["DRR094143", "DRR003736"]

# ENCODE alignments with one samtools flagstat report: two DNase-seq
# files (single-end, 36 bp mapped) and an RNA-seq file (paired, about
# half its reads unmapped)
ENCODE_FILES = ["ENCFF998HLF", "ENCFF512ZPM", "ENCFF098PYR"]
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
                mode = "ab" if have and response.status == 206 else "wb"
                with open(path, mode) as f:
                    for block in iter(lambda: response.read(1 << 20), b""):
                        f.write(block)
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

def genome(cache, title, accession):
    name = accession + ".fna"
    path = os.path.join(cache, name)
    if not os.path.exists(path):
        archive = zipfile.ZipFile(io.BytesIO(fetch(NCBI + accession + "/download?include_annotation_type=GENOME_FASTA")))
        member = next(m for m in archive.namelist() if m.endswith("_genomic.fna"))
        with open(path + ".part", "wb") as f:
            f.write(archive.read(member))
        os.replace(path + ".part", path)
    reports = fetch_json(NCBI + accession + "/sequence_reports")["reports"]
    lengths = [int(r["length"]) for r in reports]
    gc = sum(int(r["gc_count"]) for r in reports)
    stats = fetch_json(NCBI + accession + "/dataset_report")["reports"][0]["assembly_stats"]
    figures = {
        "Sequences": len(lengths),
        "Total bp": sum(lengths),
        "Min length": min(lengths),
        "Max length": max(lengths),
        "Avg length": sum(lengths) / len(lengths),
        "N50": n50(lengths),
    }
    # NCBI's G+C count is over the bases; BioPeek's GC % leaves N out, so
    # the two are the same when the assembly has no gaps
    if int(stats["total_ungapped_length"]) == int(stats["total_sequence_length"]):
        figures["GC %"] = 100 * gc / sum(lengths)
    return name, {
        "kind": "fasta",
        "source": f"NCBI RefSeq {accession} ({title}): sequence report",
        "figures": figures,
        "also": {
            "NCBI assembly total_sequence_length (nuclear and organelle as NCBI groups them)": int(stats["total_sequence_length"]),
            "NCBI contig N50": stats.get("contig_n50"),
        },
    }


# ── samtools test suite ─────────────────────────────────────────────────

def samtools_case(cache, sam, expected):
    name = os.path.basename(sam)
    cached(cache, name, SAMTOOLS + sam)
    sn = {}
    for line in fetch(SAMTOOLS + expected).decode().splitlines():
        f = line.split("\t")
        if f[0] == "SN" and len(f) >= 3:
            sn[f[1].rstrip(":")] = float(f[2])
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
        "also": {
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
    if run["library_layout"] != "SINGLE" or ";" in run["fastq_ftp"]:
        raise RuntimeError(f"{accession} is not one single-end file")
    name = os.path.basename(run["fastq_ftp"])
    cached(cache, name, "https://" + run["fastq_ftp"], run["fastq_md5"])
    reads, bases = int(run["read_count"]), int(run["base_count"])
    return name, {
        "kind": "fastq",
        "source": f"ENA {accession}: read_count, base_count, fastq_md5",
        "figures": {"Reads": reads, "Total bp": bases, "Avg length": bases / reads},
        "also": {},
    }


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
    if stats:
        st = stats[0]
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
        "also": also,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--cache", default=os.path.join(os.path.expanduser("~"), ".cache", "biopeek-published"))
    args = parser.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    tools = tool_stats()
    result = {"_reference": {"cache": args.cache, "samtools tests": SAMTOOLS, "bcftools tests": BCFTOOLS}}
    jobs = [lambda t=t, a=a: genome(args.cache, t, a) for t, a in GENOMES]
    jobs += [lambda s=s, e=e: samtools_case(args.cache, s, e) for s, e in SAM_CASES]
    jobs += [lambda v=v, e=e, k=k: bcftools_case(args.cache, tools, v, e, k) for v, e, k in VCF_CASES]
    jobs += [lambda r=r: ena_run(args.cache, r) for r in RUNS]
    jobs += [lambda a=a: encode_file(args.cache, a) for a in ENCODE_FILES]
    for job in jobs:
        name, entry = job()
        entry["sha256"] = digest(os.path.join(args.cache, name))
        result[name] = entry
        print(f"{name}: {entry['source']}", file=sys.stderr)
    json.dump(result, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
