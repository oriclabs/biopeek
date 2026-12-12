#!/usr/bin/env python3
"""Makes the BAM fixtures in tests/fixtures/bam, with what samtools says about
each one beside it. Needs pysam (any recent version):

    python3 tests/fixtures/make-bam.py tests/fixtures/bam

The files are made up; no real reads are in them. tests/unit/bam.test.js
compares BioPeek's reader with the .sam and .json files written here.
"""
import array
import gzip
import hashlib
import json
import os
import random
import sys

import pysam

out = sys.argv[1]
rnd = random.Random(7)
HEADER = {
    "HD": {"VN": "1.6", "SO": "coordinate"},
    "SQ": [{"LN": 60000, "SN": "chr1", "AS": "toy1"}, {"LN": 40000, "SN": "chr2", "AS": "toy1"},
           {"LN": 5000, "SN": "HLA-A*01:01:01:01", "AS": "toy1"}],
    "RG": [{"ID": "rg1", "SM": "sample one"}],
    "PG": [{"ID": "make-bam", "PN": "make-bam.py"}],
    "CO": ["Made-up reads for BioPeek's tests"],
}


def seq(n):
    return "".join(rnd.choice("ACGT") for _ in range(n))


def read(header, name, flag, tid, pos, cigar, s, q=None, mapq=60, mate=(-1, -1), tlen=0, tags=()):
    a = pysam.AlignedSegment(header)
    a.query_name, a.flag, a.reference_id, a.reference_start = name, flag, tid, pos
    a.mapping_quality, a.cigarstring = mapq, cigar
    a.next_reference_id, a.next_reference_start, a.template_length = mate[0], mate[1], tlen
    a.query_sequence = s
    if s and q is not None:
        a.query_qualities = array.array("B", q)
    a.set_tags(list(tags))
    return a


def describe(path, region_list=()):
    """What samtools says: the whole file as SAM, flagstat, and regions."""
    info = {"flagstat": json.loads(pysam.samtools.flagstat("-O", "json", path)), "regions": {}}
    for r in region_list:
        info["regions"][r] = pysam.samtools.view(path, r).splitlines()
    return pysam.samtools.view("-h", "--no-PG", path), info


def save(name, reads, header, index=True, regions=()):
    path = os.path.join(out, name)
    with pysam.AlignmentFile(path, "wb", header=header) as f:
        for r in reads:
            f.write(r)
    if index:
        pysam.index(path)
    sam, info = describe(path, regions)
    with open(path[:-4] + ".sam", "w", newline="\n") as f:
        f.write(sam)
    with open(path[:-4] + ".json", "w", newline="\n") as f:
        json.dump(info, f, indent=1)
        f.write("\n")


h = pysam.AlignmentHeader.from_dict(HEADER)
q40 = lambda n: [rnd.randint(2, 41) for _ in range(n)]
every_tag = [
    ("XA", "Q", "A"),
    ("Xc", -100, "c"), ("XC", 200, "C"), ("Xs", -30000, "s"), ("XS", 60000, "S"),
    ("Xi", -2000000000, "i"), ("XI", 4000000000, "I"),
    ("Xf", 3.14159265, "f"), ("Xg", 1e-7, "f"), ("Xh", 2500000.0, "f"), ("Xz", 0.0, "f"), ("Xn", -0.5, "f"),
    ("XZ", "words with spaces, and: colons", "Z"), ("YZ", "", "Z"), ("XH", "1AE301", "H"),
    ("Ba", array.array("b", [-1, 0, 1])), ("Bb", array.array("B", [0, 255])),
    ("Bc", array.array("h", [-300, 300])), ("Bd", array.array("H", [65535])),
    ("Be", array.array("i", [-70000, 70000])), ("Bf", array.array("I", [4294967295])),
    ("Bg", array.array("f", [0.1, 1e10, -2.5])),
]
cases = [
    read(h, "every_tag", 0, 0, 99, "20M", seq(20), q40(20), tags=every_tag),
    read(h, "every_cigar_op", 16, 0, 149, "3H4S10M2I5M3D6M50N8M1P4=2X5S2H", seq(46), q40(46), tags=[("NM", 7)]),
    read(h, "no_qualities", 0, 0, 199, "10M", seq(10)),
    read(h, "odd_length", 0, 0, 209, "7M", "ACGTNRY", q40(7), mapq=0),
    read(h, "iupac", 0, 0, 219, "16M", "=ACMGRSVTWYHKDBN", q40(16)),
    read(h, "no_sequence", 256, 0, 229, "12M", None),
    read(h, "pair1", 99, 0, 299, "10M", seq(10), q40(10), mate=(0, 399), tlen=110),
    read(h, "pair1", 147, 0, 399, "10M", seq(10), q40(10), mate=(0, 299), tlen=-110),
    read(h, "mate_elsewhere", 65, 0, 499, "10M", seq(10), q40(10), mate=(1, 9), mapq=3),
    read(h, "duplicate", 1024, 0, 599, "10M", seq(10), q40(10)),
    read(h, "qc_failed", 512, 0, 599, "10M", seq(10), q40(10)),
    read(h, "supplementary", 2048, 0, 699, "5H10M", seq(10), q40(10), tags=[("SA", "chr2,1,+,5M,60,0;")]),
    read(h, "mapped_with_lost_mate", 73, 0, 799, "10M", seq(10), q40(10), mate=(0, 799)),
    read(h, "lost_mate", 133, 0, 799, None, seq(10), q40(10), mapq=0, mate=(0, 799)),
    read(h, "long_jump", 0, 0, 999, "10M20000N10M", seq(20), q40(20)),
    read(h, "mate_elsewhere", 129, 1, 9, "10M", seq(10), q40(10), mate=(0, 499)),
    read(h, "colon_reference", 0, 2, 50, "10M", seq(10), q40(10)),
    read(h, "unplaced", 4, -1, -1, None, seq(12), q40(12), mapq=0, tags=[("RG", "rg1")]),
    read(h, "*", 4, -1, -1, None, None, mapq=0),
]
save("cases.bam", cases, h, regions=["chr1:100-119", "chr1:120-149", "chr1:800-809", "chr1:15000-15001", "chr1:21010-21010",
                                     "chr2", "HLA-A*01:01:01:01", "chr1:59000-60000"])

# Enough reads for several compressed blocks and every level of the index.
# Bases come from made-up chromosomes, so the file compresses well, and a
# read differs from its chromosome at some known places.
ref = [seq(60000), seq(40000)]


def from_reference(tid, start, cigar):
    s, pos, n = "", start, ""
    for c in cigar:
        if c.isdigit():
            n += c
            continue
        k, n = int(n), ""
        if c == "M":
            s += ref[tid][pos:pos + k]
        elif c in "IS":
            s += "A" * k
        if c in "MDN":
            pos += k
    return s


many = []
for i in range(6000):
    tid = 0 if i < 4000 else 1
    start = (i * 14) if tid == 0 else (i - 4000) * 18
    cig = rnd.choice(["60M", "60M", "60M", "30M2D30M", "20M5I35M", "25M300N35M", "10S50M"])
    flag = rnd.choice([0, 16, 99, 147, 1024, 256])
    s = from_reference(tid, start, cig)
    if i % 10 == 0:
        s = s[:40] + ("C" if s[40] == "A" else "A") + s[41:]
    many.append(read(h, "r%05d" % i, flag, tid, start, cig, s, [38] * 60, mapq=rnd.randint(0, 60),
                     mate=(tid, start) if flag & 1 else (-1, -1), tags=[("NM", rnd.randint(0, 5)), ("AS", rnd.randint(30, 60))]))
many += [read(h, "u%03d" % i, 4, -1, -1, None, seq(60), [20] * 60, mapq=0) for i in range(50)]
path = os.path.join(out, "many.bam")
fasta = os.path.join(out, "many.fa")
with open(fasta, "w", newline="\n") as f:
    f.write("".join(">%s\n%s\n" % (n, r) for n, r in zip(["chr1", "chr2", "HLA-A*01:01:01:01"], ref + ["A" * 5000])))
with pysam.AlignmentFile(path + ".tmp", "wb", header=h) as f:
    for r in many:
        f.write(r)
# The MD tag (where a read differs from its reference), worked out by samtools
with open(path, "wb") as f:
    f.write(pysam.samtools.calmd("-b", "--no-PG", path + ".tmp", fasta, catch_stdout=True))
for n in (path + ".tmp", fasta, fasta + ".fai"):
    os.remove(n)
pysam.index(path)
sam, info = describe(path, ["chr1:1-1", "chr1:16380-16390", "chr1:30000-30100", "chr1:55000-60000", "chr2:20000-20050"])
info["regions"] = {k: [len(v), hashlib.sha256("\n".join(v).encode()).hexdigest()] for k, v in info["regions"].items()}
info["sam_sha256"] = hashlib.sha256(sam.encode()).hexdigest()
info["records"] = len(many)
# Depth at each base of a region: samtools leaves out duplicates and
# secondary, failed and unmapped reads
info["depth"] = {"chr1:30001-30200": [int(l.split("\t")[2]) for l in
                 pysam.samtools.depth("-a", "-r", "chr1:30001-30200", path).splitlines()]}
# All of chr1's depth, and each mismatch as pysam finds it from the MD tag
whole = [l.split("\t")[2] for l in pysam.samtools.depth("-a", "-r", "chr1", path).splitlines()]
info["depth_chr1_sha256"] = hashlib.sha256("\n".join(whole).encode()).hexdigest()
wrong = []
for a in pysam.AlignmentFile(path).fetch(until_eof=True):
    if not a.is_unmapped:
        for q, r, base in a.get_aligned_pairs(with_seq=True):
            if q is not None and base is not None and base.islower():
                wrong.append("%s:%d%s" % (a.query_name, r, a.query_sequence[q]))
info["mismatches"] = [len(wrong), hashlib.sha256("\n".join(wrong).encode()).hexdigest()]
with open(os.path.join(out, "many.json"), "w", newline="\n") as f:
    json.dump(info, f)
    f.write("\n")

# A header and no reads
save("header-only.bam", [], h)

# A CIGAR with more parts than fit BAM's 16-bit count (kept in a CG tag)
lh = pysam.AlignmentHeader.from_dict({"HD": {"VN": "1.6"}, "SQ": [{"SN": "c", "LN": 200000}]})
ops = 70000
long_read = read(lh, "long", 0, 0, 10, "1M1I" * (ops // 2), "AC" * (ops // 2), None, tags=[("NM", 35000), ("CO", "after it")])
path = os.path.join(out, "long-cigar.bam")
with pysam.AlignmentFile(path, "wb", header=lh) as f:
    f.write(long_read)
sam = pysam.samtools.view("-h", "--no-PG", path)
with open(os.path.join(out, "long-cigar.json"), "w", newline="\n") as f:
    json.dump({"sam_sha256": hashlib.sha256(sam.encode()).hexdigest(), "cigar_parts": ops}, f, indent=1)
    f.write("\n")

# A bgzip-compressed VCF longer than one 64 KB block
lines = ["##fileformat=VCFv4.2", "##contig=<ID=chr1,length=60000>", "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO"]
for i in range(5000):
    lines.append("chr1\t%d\trs%d\t%s\t%s\t50\tPASS\tDP=30" % (i * 10 + 1, i, "ACGT"[i % 4], "CGTA"[i % 4]))
with pysam.BGZFile(os.path.join(out, "variants.vcf.gz"), "w") as f:
    f.write(("\n".join(lines) + "\n").encode())

print("pysam", pysam.__version__, "samtools", pysam.version.__samtools_version__)
for n in sorted(os.listdir(out)):
    print(n, os.path.getsize(os.path.join(out, n)))
