"""Reference figures for BioPeek's Stats view, computed independently.

Each figure BioPeek shows is computed here again from the file, with
standard libraries where there is one (Biopython for sequences, GenBank,
EMBL and structures; pandas for tables) and from the format's
specification otherwise (VCF, SAM, BED, GFF). The names are BioPeek's
card labels, so scripts/check-stats.mjs can compare them one by one.

Where a common tool defines a figure differently, the tool's figure is
given too under "also", with what it means, so a difference in
definition is seen as that and not as a wrong number.

    python -I scripts/reference-stats.py FILE... > reference.json

Needs Biopython and pandas. Gzipped files (.gz) are read as text.
"""

import gzip
import json
import math
import os
import statistics
import sys
from collections import Counter


def open_text(path):
    if path.endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8", errors="replace")
    return open(path, encoding="utf-8", errors="replace")


def kind_of(path):
    name = path.lower()
    if name.endswith(".gz"):
        name = name[:-3]
    ext = name.rsplit(".", 1)[-1]
    return {
        "fa": "fasta", "fasta": "fasta", "fna": "fasta", "faa": "fasta", "fas": "fasta",
        "fq": "fastq", "fastq": "fastq",
        "vcf": "vcf", "sam": "sam",
        "bed": "bed", "bedgraph": "bedgraph", "bdg": "bedgraph",
        "narrowpeak": "narrowpeak", "broadpeak": "broadpeak",
        "gff": "gff", "gff3": "gff", "gtf": "gtf",
        "csv": "csv", "tsv": "tsv",
        "gb": "genbank", "gbk": "genbank", "gbff": "genbank", "embl": "embl",
        "pdb": "pdb", "ent": "pdb", "cif": "cif",
    }.get(ext)


def n50(lengths):
    total = sum(lengths)
    run = 0
    for length in sorted(lengths, reverse=True):
        run += length
        if run * 2 >= total:
            return length
    return 0


def lengths_summary(lengths, count_label, total_label):
    return {
        count_label: len(lengths),
        total_label: sum(lengths),
        "Avg length": sum(lengths) / len(lengths) if lengths else 0,
        "Min length": min(lengths) if lengths else 0,
        "Max length": max(lengths) if lengths else 0,
    }


# ── Sequences (Biopython) ──────────────────────────────────────────────

AMINO_ONLY = set("DEFHIKLMPQRSVWY")


def looks_protein(records):
    # As BioPeek decides: letters only found in proteins, in the first
    # 200 letters of the first records.
    total = only = 0
    for record in records[:20]:
        for c in str(record.seq)[:200].upper():
            if c.isalpha():
                total += 1
                only += c in AMINO_ONLY
    return total > 0 and only / total > 0.15


def fasta(path):
    from Bio import SeqIO
    from Bio.SeqUtils import gc_fraction

    with open_text(path) as handle:
        records = list(SeqIO.parse(handle, "fasta"))
    lengths = [len(r.seq) for r in records]
    if looks_protein(records):
        out = lengths_summary(lengths, "Sequences", "Total residues")
        out["Type"] = "Protein"
        counts = Counter(c for r in records for c in str(r.seq).upper() if c.isalpha())
        total = sum(counts.values())
        top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
        out["Top residues"] = ", ".join(f"{a} {100 * n / total:.1f}%" for a, n in top)
        return out, {}
    out = lengths_summary(lengths, "Sequences", "Total bp")
    out["N50"] = n50(lengths)  # as seqkit stats -a
    joined = "".join(str(r.seq) for r in records).upper()
    # BioPeek: G and C over every letter that is not N.
    not_n = sum(1 for c in joined if c != "N")
    gc = sum(1 for c in joined if c in "GC")
    out["GC %"] = 100 * gc / not_n if not_n else "N/A"
    also = {
        "GC % (Biopython gc_fraction, ambiguous='remove')": round(100 * gc_fraction(joined, "remove"), 2),
        "GC % (seqkit: G+C over all letters)": round(100 * gc / len(joined), 2) if joined else None,
    }
    return out, also


def fastq(path):
    from Bio import SeqIO

    lengths, means, q30_bases, bases = [], [], 0, 0  # means: exact, per read
    with open_text(path) as handle:
        for record in SeqIO.parse(handle, "fastq"):
            q = record.letter_annotations["phred_quality"]
            lengths.append(len(record.seq))
            if q:
                means.append(sum(q) / len(q))
            q30_bases += sum(1 for x in q if x >= 30)
            bases += len(q)
    out = lengths_summary(lengths, "Reads", "Total bp")
    out["Mean quality"] = sum(means) / len(means) if means else 0
    # Q30 bases: as seqkit stats -a (Q30(%)) and Illumina count it
    out["Q30 bases"] = 100 * q30_bases / bases if bases else 0
    # Q30+ reads: reads whose mean quality is 30 or more
    out["Q30+ reads"] = 100 * sum(1 for m in means if m >= 30) / len(means) if means else 0
    also = {}
    return out, also


def annotated(path, fmt):
    from Bio import SeqIO
    from Bio.SeqUtils import gc_fraction

    with open_text(path) as handle:
        records = list(SeqIO.parse(handle, fmt))
    features = [f for r in records for f in r.features if f.type != "source"]
    seq = "".join(str(r.seq) for r in records if r.seq is not None and _defined(r))
    out = {
        "Records": len(records),
        "Total length": sum(len(r.seq) for r in records),
        "Features": len(features),
        "Genes": sum(1 for f in features if f.type == "gene"),
        "CDS": sum(1 for f in features if f.type == "CDS"),
    }
    if seq:
        g = sum(1 for c in seq.upper() if c in "GC")
        acgt = sum(1 for c in seq.upper() if c in "ACGT")
        out["GC %"] = 100 * g / acgt if acgt else "N/A"
    first = records[0] if records else None
    if first is not None:
        out["Topology"] = first.annotations.get("topology", "linear")
        # Biopython keeps the last OS line of a record with two (EMBL lists
        # a plasmid's hosts that way); the record's own organism is the
        # first, which its first source feature names too.
        source = next((f for f in first.features if f.type == "source"), None)
        organism = (source.qualifiers.get("organism") or [None])[0] if source else None
        organism = organism or first.annotations.get("organism")
        if organism:
            out["Organism"] = organism
    also = {"GC % (Biopython gc_fraction)": round(100 * gc_fraction(seq), 2) if seq else None}
    return out, also


def _defined(record):
    try:
        bytes(record.seq)
        return True
    except Exception:
        return False


# ── Variants and alignments (the specifications) ───────────────────────

TRANSITIONS = {frozenset("AG"), frozenset("CT")}


def vcf(path):
    # Per record, as the Stats view counts them (the VCF 4.x specification's
    # terms): a record whose ALT is only "." or "*" has no variant allele;
    # with a symbolic (<DEL>) or breakend ALT it is "other"; with every
    # allele one base against a one-base REF a SNP; with any allele of
    # another length than REF an indel; else (MNPs) "other". Ti/Tv counts
    # each single-base A/C/G/T allele, as bcftools stats does.
    variants = snps = indels = other = meta = samples = ref_only = 0
    ts = tv = 0
    allele_snps = allele_indels = 0
    chroms = set()
    with open_text(path) as handle:
        for line in handle:
            line = line.rstrip("\r\n")
            if line.startswith("##"):
                meta += 1
                continue
            if line.startswith("#CHROM"):
                samples = max(0, len(line.split("\t")) - 9)
                continue
            if not line or line.startswith("#"):
                continue
            f = line.split("\t")
            if len(f) < 5:
                continue
            chroms.add(f[0])
            ref = f[3].upper()
            # ".", "*" and an ALT equal to REF are no variant (bcftools: no-ALT)
            alts = [a for a in f[4].upper().split(",") if a and a not in (".", "*", ref)]
            if not alts:
                ref_only += 1
                continue
            variants += 1
            if any(a.startswith("<") or "[" in a or "]" in a for a in alts):
                other += 1
            elif len(ref) == 1 and all(len(a) == 1 for a in alts):
                snps += 1
            elif any(len(a) != len(ref) for a in alts):
                indels += 1
            else:
                other += 1
            for a in alts:
                if a.startswith("<") or "[" in a or "]" in a:
                    continue
                if len(ref) == 1 and len(a) == 1:
                    allele_snps += 1
                    if a != ref and ref in "ACGT" and a in "ACGT":
                        if frozenset(ref + a) in TRANSITIONS:
                            ts += 1
                        else:
                            tv += 1
                elif len(a) != len(ref):
                    allele_indels += 1
    out = {
        "Variants": variants, "SNPs": snps, "Indels": indels, "Other": other,
        "Ti/Tv ratio": ts / tv if tv else "N/A",
        "Meta lines": meta, "Chromosomes": len(chroms),
    }
    if ref_only:
        out["No-variant records"] = ref_only
    if samples:
        out["Samples"] = samples
    also = {
        "bcftools stats 'number of SNPs:' (SNP alleles)": allele_snps,
        "bcftools stats 'number of indels:' (indel alleles)": allele_indels,
    }
    return out, also


def sam(path):
    alignments = mapped = unmapped = paired = header = 0
    secondary = supplementary = 0
    with open_text(path) as handle:
        for line in handle:
            line = line.rstrip("\r\n")
            if not line:
                continue
            if line.startswith("@"):
                header += 1
                continue
            flag = int(line.split("\t")[1])
            alignments += 1
            if flag & 4:
                unmapped += 1
            else:
                mapped += 1
            if flag & 1:
                paired += 1
            secondary += bool(flag & 256)
            supplementary += bool(flag & 2048)
    out = {
        "Alignments": alignments, "Mapped": mapped, "Unmapped": unmapped, "Paired": paired,
        "Map rate": 100 * mapped / alignments if alignments else 0,
        "Header lines": header,
    }
    primary = alignments - secondary - supplementary
    also = {
        "samtools flagstat: secondary": secondary,
        "samtools flagstat: supplementary": supplementary,
        "samtools flagstat: primary": primary,
    }
    return out, also


# ── Regions and annotations ────────────────────────────────────────────

def region_lines(path):
    with open_text(path) as handle:
        for line in handle:
            line = line.rstrip("\r\n")
            if not line or line.startswith("#") or line.startswith("track") or line.startswith("browser"):
                continue
            yield line.split("\t")


def union_bp(intervals):
    # bedtools merge: overlapping (and touching) intervals counted once.
    total = 0
    by_chrom = {}
    for chrom, start, end in intervals:
        by_chrom.setdefault(chrom, []).append((start, end))
    for spans in by_chrom.values():
        spans.sort()
        cur_s, cur_e = spans[0]
        for s, e in spans[1:]:
            if s <= cur_e:
                cur_e = max(cur_e, e)
            else:
                total += cur_e - cur_s
                cur_s, cur_e = s, e
        total += cur_e - cur_s
    return total


def bed(path):
    rows = [f for f in region_lines(path) if len(f) >= 3]
    spans = [(f[0], int(f[1]), int(f[2])) for f in rows]
    sizes = [e - s for _, s, e in spans]
    out = {
        "Regions": len(rows),
        # Overlaps counted once: the length of bedtools merge's output
        "Total bp covered": union_bp(spans) if spans else 0,
        "Avg region size": sum(sizes) / len(sizes) if sizes else 0,
        "Chromosomes": len({c for c, _, _ in spans}),
    }
    also = {"Sum of region lengths (overlaps twice)": sum(sizes)}
    return out, also


def bedgraph(path):
    rows = [f for f in region_lines(path) if len(f) >= 4]
    spans = [(f[0], int(f[1]), int(f[2])) for f in rows]
    values = [float(f[3]) for f in rows]
    weighted = sum(v * (e - s) for v, (_, s, e) in zip(values, spans))
    width = sum(e - s for _, s, e in spans)
    out = {
        "Intervals": len(rows),
        "Total bp covered": union_bp(spans) if spans else 0,
        # Per base: each interval's value weighted by its width
        "Mean value": weighted / width if width else 0,
        "Min value": min(values) if values else 0,
        "Max value": max(values) if values else 0,
        "Chromosomes": len({c for c, _, _ in spans}),
    }
    also = {"Mean of interval values (unweighted)": sum(values) / len(values) if values else None}
    return out, also


def peaks(path, narrow):
    rows = [f for f in region_lines(path) if len(f) >= 9]
    widths = [int(f[2]) - int(f[1]) for f in rows]
    signal = [float(f[6]) for f in rows]
    out = {
        "Peaks": len(rows),
        "Median width": statistics.median(widths) if widths else 0,
        "Total bp covered": union_bp([(f[0], int(f[1]), int(f[2])) for f in rows]) if rows else 0,
        "Mean signal": sum(signal) / len(signal) if signal else 0,
        "Chromosomes": len({f[0] for f in rows}),
    }
    q = [float(f[8]) for f in rows]
    # qValue is -log10(q); q < 0.05 is -log10 q > 1.30103; -1 means none.
    if any(v >= 0 for v in q):
        out["q < 0.05"] = sum(1 for v in q if v >= 0 and v > -math.log10(0.05))
    return out, {}


def gff(path):
    types = Counter()
    chroms = set()
    with open_text(path) as handle:
        for line in handle:
            line = line.rstrip("\r\n")
            if line.startswith("##FASTA"):
                break
            if not line or line.startswith("#"):
                continue
            f = line.split("\t")
            if len(f) < 9:
                continue
            types[f[2]] += 1
            chroms.add(f[0])
    out = {"Features": sum(types.values()), "Chromosomes": len(chroms)}
    # the five most common types, as the Stats view shows them
    for name, n in sorted(types.items(), key=lambda kv: -kv[1])[:5]:
        out[name] = n
    return out, {}


# ── Tables (pandas) ─────────────────────────────────────────────────────

def table(path, sep):
    import pandas as pd

    frame = pd.read_csv(path, sep=sep, keep_default_na=False, na_values=[], dtype=str)
    out = {"Rows": len(frame), "Columns": frame.shape[1]}
    for column in frame.columns:
        values = frame[column]
        numbers = pd.to_numeric(values.replace("", None), errors="coerce")
        sample = values.head(100)
        sample_numbers = pd.to_numeric(sample.replace("", None), errors="coerce")
        # BioPeek: a number column when over 70% of its first 100 cells are numbers.
        if sample_numbers.notna().sum() > len(sample) * 0.7 and numbers.notna().any():
            out[f"{column} (mean)"] = float(numbers.mean())
    return out, {}


# ── Structures (Biopython) ──────────────────────────────────────────────

def structure(path, cif):
    from Bio.PDB import MMCIFParser, PDBParser
    from Bio.PDB.Polypeptide import is_aa

    parser = MMCIFParser(QUIET=True) if cif else PDBParser(QUIET=True)
    try:
        model = next(iter(parser.get_structure("s", path)))
    except KeyError as missing:
        # Biopython's structure reader needs every _atom_site column; read
        # the table itself (Biopython's CIF reader) when one is left out.
        if not cif:
            raise
        return cif_table(path, missing)
    atoms = list(model.get_atoms())
    out = {
        "Chains": len(list(model.get_chains())),
        "Amino acids": sum(1 for r in model.get_residues() if is_aa(r, standard=False)),
        "Atoms": len(atoms),
    }
    if atoms:
        out["Mean B-factor"] = sum(a.get_bfactor() for a in atoms) / len(atoms)
    return out, {"Biopython keeps one atom per alternate location": None}


def cif_table(path, missing):
    from Bio.Data.PDBData import protein_letters_3to1_extended
    from Bio.PDB.MMCIF2Dict import MMCIF2Dict

    d = MMCIF2Dict(path)
    col = lambda name: d.get("_atom_site." + name)
    n = len(col("id"))
    models = col("pdbx_PDB_model_num") or ["1"] * n
    first = models[0]
    keep = [i for i in range(n) if models[i] == first]
    chain = col("auth_asym_id") or col("label_asym_id")
    seq = col("auth_seq_id") or col("label_seq_id")
    comp = col("auth_comp_id") or col("label_comp_id")
    ins = col("pdbx_PDB_ins_code") or ["?"] * n
    b = col("B_iso_or_equiv")
    residues = {(chain[i], seq[i], ins[i]) for i in keep if comp[i].upper() in protein_letters_3to1_extended}
    out = {
        "Chains": len({chain[i] for i in keep}),
        "Amino acids": len(residues),
        "Atoms": len(keep),
    }
    if b:
        out["Mean B-factor"] = sum(float(b[i]) for i in keep) / len(keep)
    return out, {f"read as a table: the file has no _atom_site column {missing}": None}


def reference(path):
    kind = kind_of(path)
    if kind is None:
        return {"error": "not a format this script knows"}
    run = {
        "fasta": lambda: fasta(path),
        "fastq": lambda: fastq(path),
        "vcf": lambda: vcf(path),
        "sam": lambda: sam(path),
        "bed": lambda: bed(path),
        "bedgraph": lambda: bedgraph(path),
        "narrowpeak": lambda: peaks(path, True),
        "broadpeak": lambda: peaks(path, False),
        "gff": lambda: gff(path),
        "gtf": lambda: gff(path),
        "csv": lambda: table(path, ","),
        "tsv": lambda: table(path, "\t"),
        "genbank": lambda: annotated(path, "genbank"),
        "embl": lambda: annotated(path, "embl"),
        "pdb": lambda: structure(path, False),
        "cif": lambda: structure(path, True),
    }[kind]
    try:
        figures, also = run()
    except Exception as e:  # a file the library cannot read is a finding too
        return {"kind": kind, "error": f"{type(e).__name__}: {e}"}
    return {"kind": kind, "figures": figures, "also": also}


def versions():
    import platform

    import Bio
    import pandas
    return {"python": platform.python_version(), "biopython": Bio.__version__, "pandas": pandas.__version__}


def sha256(path):
    # Of the file with CRLF line ends read as LF (git gives Windows
    # checkouts CRLF), so the sum is the same on every system; a compressed
    # file as it is.
    import hashlib

    with open(path, "rb") as f:
        data = f.read()
    if not path.endswith(".gz"):
        data = data.replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


def main():
    # "_reference" says what made the figures; each file carries its sha256
    result = {"_reference": versions()}
    for path in sys.argv[1:]:
        entry = reference(path)
        entry["sha256"] = sha256(path)
        result[os.path.basename(path)] = entry
    json.dump(result, sys.stdout, indent=2, default=str)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
