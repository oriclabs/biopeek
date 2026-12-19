"""Each record's most severe annotation, as bcftools +split-vep -s worst picks it.

    python3 scripts/annotation-reference.py FILE.vcf[.gz]... > annotations.json
    node scripts/check-annotations.mjs annotations.json

For every annotation field of each VCF (VEP's CSQ or gnomAD's vep, SnpEff's
ANN, bcftools csq's BCSQ): CHROM, POS, REF, ALT, the consequence and the
gene of the annotation bcftools picks, one row per record that has one.
BioPeek's Expand INFO picks one too (viewer-core.js vcfWorstAnnotation);
check-annotations.mjs compares the two.

bcftools is found on PATH, or in the folder BIOTOOLS names.
"""

import json
import os
import re
import shutil
import subprocess
import sys

BIN = os.environ.get("BIOTOOLS", "")
GENE = ["SYMBOL", "Gene_Name", "gene", "Gene"]


def bcftools():
    path = os.path.join(BIN, "bcftools") if BIN else shutil.which("bcftools")
    if not path or not os.path.exists(path):
        raise RuntimeError("bcftools not found (set BIOTOOLS to its folder)")
    return path


def run(*args):
    done = subprocess.run(args, capture_output=True, text=True)
    if done.returncode != 0:
        raise RuntimeError((done.stderr.strip().splitlines() or ["failed"])[-1])
    return done.stdout


def annotation_fields(path):
    """{id: [field, ...]} from the header's INFO lines that list a Format."""
    header = run(bcftools(), "view", "-h", path)
    out = {}
    for m in re.finditer(r'##INFO=<ID=([^,]+),.*?Type=String,.*?Description="(.*)">', header):
        desc = m.group(2)
        f = re.search(r"Format:\s*'?([^'\"]+?)'?\s*$", desc) or re.search(r"annotations:\s*'([^']+)'", desc, re.I)
        if not f or "|" not in f.group(1):
            continue
        fields = [x.strip() for x in f.group(1).split("|")]
        if "Consequence" in fields or "Annotation" in fields:
            out[m.group(1)] = fields
    return out


def worst(path, tag, fields):
    csq = "Consequence" if "Consequence" in fields else "Annotation"
    gene = next((g for g in GENE if g in fields), None)
    fmt = "%CHROM\t%POS\t%REF\t%ALT\t%" + csq + ("\t%" + gene if gene else "") + "\n"
    text = run(bcftools(), "+split-vep", "-a", tag, "--consequence-field", csq, "-s", "worst", "-f", fmt, path)
    rows = []
    for line in text.splitlines():
        parts = line.split("\t")
        rows.append([":".join(parts[:4]), parts[4], parts[5] if gene and len(parts) > 5 else ""])
    return {"consequence field": csq, "gene field": gene, "rows": rows}


def main():
    result = {"_reference": run(bcftools(), "--version").splitlines()[0] + " +split-vep -s worst"}
    for path in sys.argv[1:]:
        name = os.path.basename(path)
        try:
            tags = annotation_fields(path)
            result[name] = {"path": path, "fields": {tag: worst(path, tag, fields) for tag, fields in tags.items()}}
        except RuntimeError as e:
            result[name] = {"path": path, "error": str(e)}
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()
