// VCF annotations (VEP's CSQ, SnpEff's ANN), genotypes and the quick
// filters. Run with: node --test tests/unit/vcf-annotations.test.js

const { test } = require("node:test");
const assert = require("node:assert");
const core = require("../../src/viewer-core.js");

const META = [
  '##INFO=<ID=CSQ,Number=.,Type=String,Description="Consequence annotations from Ensembl VEP. Format: Allele|Consequence|IMPACT|SYMBOL|Gene|Feature_type|Feature|BIOTYPE|EXON|INTRON|HGVSc|HGVSp">',
  "##INFO=<ID=ANN,Number=.,Type=String,Description=\"Functional annotations: 'Allele | Annotation | Annotation_Impact | Gene_Name | Gene_ID | Feature_Type | Feature_ID | Transcript_BioType | Rank | HGVS.c | HGVS.p | cDNA.pos / cDNA.length | CDS.pos / CDS.length | AA.pos / AA.length | Distance | ERRORS / WARNINGS / INFO' \">",
  '##INFO=<ID=AF,Number=A,Type=Float,Description="Allele frequency, with a comma, and an \\"escaped\\" quote">',
  "##INFO=<ID=DB,Number=0,Type=Flag,Description=\"dbSNP\">",
];

test("INFO definitions, with quoted descriptions that hold commas and escaped quotes", () => {
  const d = core.vcfInfoDefs(META);
  assert.deepEqual(d.AF, { number: "A", type: "Float", description: 'Allele frequency, with a comma, and an "escaped" quote' });
  assert.equal(d.DB.type, "Flag");
});

test("VEP and SnpEff field lists come from their header lines", () => {
  const f = core.vcfAnnotationFormat(core.vcfInfoDefs(META));
  assert.deepEqual(f.map((x) => x.id), ["CSQ", "ANN"]);
  assert.equal(f[0].fields[3], "SYMBOL");
  assert.equal(f[1].fields[2], "Annotation_Impact");
  assert.equal(f[1].fields.length, 16);
});

test("the most severe annotation is kept; ties keep the first", () => {
  const [csq, ann] = core.vcfAnnotationFormat(core.vcfInfoDefs(META));
  const v = "T|intron_variant|MODIFIER|TP53|ENSG1|Transcript|ENST1|protein_coding||5/10||," +
    "T|stop_gained&splice_region_variant|HIGH|TP53|ENSG1|Transcript|ENST2|protein_coding|7/11||ENST2:c.637C>T|ENSP2:p.Arg213Ter," +
    "T|missense_variant|MODERATE|TP53|ENSG1|Transcript|ENST3|protein_coding|7/11||c.1|p.1";
  const a = core.vcfWorstAnnotation(v, csq);
  assert.deepEqual([a.gene, a.consequence, a.impact, a.hgvsc, a.hgvsp, a.transcript, a.count],
    ["TP53", "stop_gained, splice_region_variant", "HIGH", "ENST2:c.637C>T", "ENSP2:p.Arg213Ter", "ENST2", 3]);
  const s = core.vcfWorstAnnotation("A|missense_variant|MODERATE|BRCA1|ENSG2|transcript|ENST9|protein_coding|5/23|c.181T>G|p.Cys61Gly|181/7088|181/5592|61/1863||", ann);
  assert.deepEqual([s.gene, s.consequence, s.impact, s.hgvsc, s.hgvsp], ["BRCA1", "missense_variant", "MODERATE", "c.181T>G", "p.Cys61Gly"]);
  assert.equal(core.vcfWorstAnnotation(".", csq), null);
});

test("genotypes: phased or not, missing, more than two alleles", () => {
  const g = core.genotypeOf;
  assert.deepEqual(["0/0", "0|1", "1|0", "1/1", "2/2", "1/2", "./.", ".", "0/.", "1", "0:35:99"].map(g),
    ["hom-ref", "het", "het", "hom-alt", "hom-alt", "het", "", "", "", "hom-alt", "hom-ref"]);
});

test("quick filters", () => {
  const rows = [
    ["1", 10, ".", "A", "G", 50, "PASS", "CLNSIG=Pathogenic", "GT", "0/1"],
    ["1", 20, ".", "AT", "A", 12, "LowQual", "CLNSIG=Conflicting_classifications_of_pathogenicity", "GT", "1/1"],
    ["1", 30, ".", "C", "T", ".", "PASS", "CLNSIG=Likely_pathogenic", "GT", "0/0"],
    ["1", 40, ".", "C", ".", 99, "PASS", "CLNSIG=Benign", "GT", "./."],
  ].map((row, idx) => ({ row, idx }));
  const shown = (quick) => core.filterView({ quick }, rows).map((x) => x.row[1]);
  assert.deepEqual(shown([{ id: "pass" }]), [10, 30, 40]);
  assert.deepEqual(shown([{ id: "qual30" }]), [10, 40]);
  assert.deepEqual(shown([{ id: "snp" }]), [10, 30]);
  assert.deepEqual(shown([{ id: "indel" }]), [20]);
  assert.deepEqual(shown([{ id: "pathogenic" }]), [10, 30]);
  assert.deepEqual(shown([{ id: "gt", col: 9, want: "het" }]), [10]);
  assert.deepEqual(shown([{ id: "pass" }, { id: "snp" }, { id: "qual30" }]), [10]);
});

test("severity follows bcftools' scale: a splice donor outranks a frameshift, a new term outranks both", () => {
  const fmt = { id: "CSQ", fields: ["Allele", "Consequence", "IMPACT", "SYMBOL"] };
  assert.equal(core.vcfWorstAnnotation("A|frameshift_variant|HIGH|G1,A|splice_donor_variant|HIGH|G2", fmt).gene, "G2");
  assert.equal(core.vcfWorstAnnotation("A|intron_variant&non_coding_transcript_variant|MODIFIER|G1,A|upstream_gene_variant|MODIFIER|G2", fmt).gene, "G1");
  assert.equal(core.vcfWorstAnnotation("A|missense_variant|MODERATE|G1,A|some_new_term|MODIFIER|G2", fmt).gene, "G2");
});

test("bcftools csq's BCSQ: its gene, transcript and changes", () => {
  const defs = core.vcfInfoDefs(['##INFO=<ID=BCSQ,Number=.,Type=String,Description="Haplotype-aware consequence annotation from BCFtools/csq, see http://samtools.github.io/bcftools/howtos/csq-calling.html for details. Format: Consequence|gene|transcript|biotype|strand|amino_acid_change|dna_change">']);
  const [fmt] = core.vcfAnnotationFormat(defs);
  const a = core.vcfWorstAnnotation("missense|OR4F5|ENST00000335137|protein_coding|+|113E>A|69428T>G", fmt);
  assert.deepEqual([a.gene, a.consequence, a.transcript, a.hgvsp, a.hgvsc], ["OR4F5", "missense", "ENST00000335137", "113E>A", "69428T>G"]);
});
