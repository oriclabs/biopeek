"""BioPeek's Stats figures as the standard command-line tools give them.

Runs seqkit (FASTA, FASTQ), bcftools (VCF) and samtools (SAM, BAM) on each
file and writes their figures under the names of BioPeek's Stats cards,
where the two define a figure the same way. Figures the tools define
otherwise are under "also", named for what they count, so they can be read
side by side but are not compared.

    python3 scripts/tool-stats.py FILE... > tools.json
    node scripts/check-stats.mjs FILE... --reference tools.json

The tools are found on PATH, or in the folder BIOTOOLS names. Gzipped
files are read by the tools themselves.
"""

import json
import os
import shutil
import subprocess
import sys

BIN = os.environ.get("BIOTOOLS", "")


def tool(name):
    path = os.path.join(BIN, name) if BIN else shutil.which(name)
    if not path or not os.path.exists(path):
        raise RuntimeError(f"{name} not found (set BIOTOOLS to its folder)")
    return path


def run(*args):
    done = subprocess.run(args, capture_output=True, text=True)
    if done.returncode != 0:
        raise RuntimeError(done.stderr.strip().splitlines()[-1] if done.stderr.strip() else f"{args[0]} failed")
    return done.stdout


def version(name):
    try:
        out = run(tool(name), "version" if name == "seqkit" else "--version")
        return out.splitlines()[0].strip()
    except Exception as e:  # noqa: BLE001
        return f"unavailable: {e}"


def kind_of(path):
    name = path.lower()
    if name.endswith(".gz"):
        name = name[:-3]
    ext = name.rsplit(".", 1)[-1]
    return {
        "fa": "fasta", "fasta": "fasta", "fna": "fasta", "faa": "fasta", "fas": "fasta",
        "fq": "fastq", "fastq": "fastq", "vcf": "vcf", "bcf": "vcf", "sam": "sam", "bam": "sam",
    }.get(ext)


# ── seqkit stats -a ─────────────────────────────────────────────────────

def seqkit(path, fastq):
    out = run(tool("seqkit"), "stats", "-a", "-T", path).splitlines()
    head, row = out[0].split("\t"), out[1].split("\t")
    s = dict(zip(head, row))
    protein = s["type"] == "Protein"
    n = int(s["num_seqs"])
    total = int(s["sum_len"])
    figures = {
        ("Reads" if fastq else "Sequences"): n,
        ("Total residues" if protein else "Total bp"): total,
        "Avg length": total / n if n else 0,  # seqkit prints it to one decimal
        "Min length": int(s["min_len"]),
        "Max length": int(s["max_len"]),
    }
    also = {"seqkit GC(%): G+C over every letter, N included": float(s["GC(%)"])}
    if not fastq and not protein:
        figures["N50"] = int(s["N50"])
    if fastq:
        # as seqkit prints it (to a whole percent): compared at that precision
        figures["Q30 bases"] = s["Q30(%)"]
        also["seqkit Q20(%): bases at Q20 or more"] = float(s["Q20(%)"])
        also["seqkit AvgQual: from the mean error probability, not the mean Phred"] = float(s["AvgQual"])
    return figures, also


# ── FastQC ──────────────────────────────────────────────────────────────

def fastqc_charts(path):
    """FastQC's per-base mean quality (one position per row, --nogroup) and
    its sequence length distribution, as references for BioPeek's charts."""
    import tempfile
    import zipfile

    with tempfile.TemporaryDirectory() as out:
        run(tool("fastqc"), "--nogroup", "--quiet", "--outdir", out, path)
        report = next(os.path.join(out, n) for n in os.listdir(out) if n.endswith("_fastqc.zip"))
        with zipfile.ZipFile(report) as z:
            text = z.read(next(n for n in z.namelist() if n.endswith("fastqc_data.txt"))).decode()
    sections, name = {}, None
    for line in text.splitlines():
        if line.startswith(">>END_MODULE"):
            name = None
        elif line.startswith(">>"):
            name = line[2:].split("\t")[0]
            sections[name] = []
        elif name and not line.startswith("#"):
            sections[name].append(line.split("\t"))
    charts = {}
    means = {row[0]: float(row[1]) for row in sections.get("Per base sequence quality", []) if row[0].isdigit()}
    if means:
        charts["Per-Base Quality"] = {"type": "means", "values": means, "decimals": 1}
    lengths = sections.get("Sequence Length Distribution", [])
    if lengths and all(row[0].isdigit() for row in lengths):
        charts["Read Length Distribution"] = {"type": "histogram", "counts": {int(r[0]): int(float(r[1])) for r in lengths if float(r[1])}}
    return charts


# ── bcftools stats ──────────────────────────────────────────────────────

def bcftools(path):
    return bcftools_figures(run(tool("bcftools"), "stats", path))


def bcftools_figures(out, samples=True):
    """BioPeek's cards from the text of bcftools stats (also its test
    suite's expected .chk files; samples=False when made without -s -)."""
    sn = {}
    tstv = None
    for line in out.splitlines():
        f = line.split("\t")
        if f[0] == "SN":
            sn[f[2].rstrip(":")] = int(f[3])
        elif f[0] == "TSTV" and tstv is None:
            tstv = (int(f[2]), int(f[3]))
    records, no_alt = sn["number of records"], sn["number of no-ALTs"]
    figures = {"Variants": records - no_alt}
    if no_alt:
        figures["No-variant records"] = no_alt
    if samples and sn.get("number of samples"):
        figures["Samples"] = sn["number of samples"]
    ts, tv = tstv or (0, 0)
    # Transitions over transversions of the single-base A/C/G/T alleles
    figures["Ti/Tv ratio"] = ts / tv if tv else "N/A"
    also = {
        # bcftools counts alleles by type: a site with a SNP and an indel
        # allele is in both; BioPeek counts each record once
        "bcftools number of SNPs (by allele type)": sn["number of SNPs"],
        "bcftools number of indels (by allele type)": sn["number of indels"],
        "bcftools number of MNPs": sn["number of MNPs"],
        "bcftools number of others": sn["number of others"],
        "bcftools number of multiallelic sites": sn["number of multiallelic sites"],
    }
    # When no site mixes types and none is "other" (bcftools' class for a
    # length-changing replacement such as AT>G, which BioPeek and GATK
    # count as an indel), BioPeek's per-record counts are the same
    if sn["number of multiallelic sites"] == 0 and sn["number of others"] == 0:
        figures["SNPs"] = sn["number of SNPs"]
        figures["Indels"] = sn["number of indels"]
    return figures, also


# ── samtools flagstat ───────────────────────────────────────────────────

def samtools(path):
    out = run(tool("samtools"), "flagstat", "-O", "tsv", path)
    # Each line: QC-passed, QC-failed, what; BioPeek counts both
    fl = {}
    for line in out.splitlines():
        f = line.split("\t")
        if len(f) >= 3 and f[0].isdigit() and f[1].isdigit():
            fl[f[2]] = int(f[0]) + int(f[1])
    total = fl["total (QC-passed reads + QC-failed reads)"]
    mapped = fl["mapped"]
    header = run(tool("samtools"), "view", "-H", "--no-PG", path)
    figures = {
        "Alignments": total,
        "Mapped": mapped,
        "Unmapped": total - mapped,
        "Map rate": 100 * mapped / total if total else 0,
        "Header lines": len([l for l in header.splitlines() if l]),
    }
    also = {
        "samtools paired in sequencing (primary records only)": fl["paired in sequencing"],
        "samtools secondary": fl["secondary"],
        "samtools supplementary": fl["supplementary"],
    }
    if fl["secondary"] == 0 and fl["supplementary"] == 0:
        figures["Paired"] = fl["paired in sequencing"]
    return figures, also


def reference(path):
    kind = kind_of(path)
    try:
        if kind == "fasta":
            figures, also = seqkit(path, False)
        elif kind == "fastq":
            figures, also = seqkit(path, True)
            if shutil.which("fastqc") or os.path.exists(os.path.join(BIN, "fastqc")):
                return {"kind": kind, "figures": figures, "also": also, "charts": fastqc_charts(path)}
        elif kind == "vcf":
            figures, also = bcftools(path)
        elif kind == "sam":
            figures, also = samtools(path)
        else:
            return {"error": "no tool for this format here"}
    except Exception as e:  # noqa: BLE001 - a file a tool refuses is a finding
        return {"kind": kind, "error": str(e)}
    return {"kind": kind, "figures": figures, "also": also}


def main():
    result = {"_reference": {t: version(t) for t in ("seqkit", "bcftools", "samtools", "fastqc")}}
    for path in sys.argv[1:]:
        result[os.path.basename(path)] = reference(path)
    json.dump(result, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
