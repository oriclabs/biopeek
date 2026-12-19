// The annotation BioPeek's Expand INFO shows for each VCF record (its most
// severe: viewer-core.js vcfWorstAnnotation) against the one bcftools
// +split-vep -s worst picks (scripts/annotation-reference.py).
//
//   node scripts/check-annotations.mjs annotations.json [--root WSL_ROOT=WINDOWS_ROOT]
//
// Each record's consequence and gene are compared, in file order. The
// paths in the reference may be WSL ones (/mnt/d/...); they are read as
// Windows paths (d:/...).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import readline from "node:readline";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../src/viewer-core.js");
const reference = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const local = (p) => p.replace(/^\/mnt\/([a-z])\//, (_, d) => d + ":/");
let files = 0, records = 0, differ = 0;

for (const [name, ref] of Object.entries(reference)) {
  if (name.startsWith("_")) continue;
  if (ref.error) { console.log(`skipped ${name}: bcftools could not read it (${ref.error})`); continue; }
  files++;
  const file = local(ref.path);
  let input = fs.createReadStream(file);
  if (/\.(gz|bgz)$/.test(file)) input = input.pipe(zlib.createGunzip());
  const meta = [], at = {}, picked = {}, problems = [];
  let formats = null, compared = 0, bad = 0;
  for (const tag of Object.keys(ref.fields)) { at[tag] = 0; picked[tag] = 0; }
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (line.startsWith("##")) { meta.push(line); continue; }
    if (line.startsWith("#")) { formats = core.vcfAnnotationFormat(core.vcfInfoDefs(meta)); continue; }
    if (!line) continue;
    const r = line.split("\t", 8), key = r.slice(0, 2).concat(r.slice(3, 5)).join(":");
    for (const fm of formats) {
      const want = ref.fields[fm.id];
      if (!want) continue;
      const a = core.vcfWorstAnnotation(core.infoValue(r[7], fm.id), fm);
      // bcftools leaves out records with no consequence
      if (!a || !a.consequence) continue;
      picked[fm.id]++;
      const row = want.rows[at[fm.id]++];
      compared++;
      const got = [key, a.consequence.replace(/, /g, "&"), want["gene field"] ? a.gene : ""];
      // bcftools writes . for a field that is empty
      if (row && row[2] === ".") row[2] = "";
      if (!row || row[0] !== got[0] || row[1] !== got[1] || row[2] !== got[2]) {
        bad++;
        if (problems.length < 5) problems.push(`${fm.id} ${key}: BioPeek ${got[1]} ${got[2]}, bcftools ${row ? row.slice(1).join(" ") : "(none)"}${row && row[0] !== key ? " at " + row[0] : ""}`);
      }
    }
  }
  for (const [tag, want] of Object.entries(ref.fields)) {
    if (picked[tag] !== want.rows.length) { bad++; problems.push(`${tag}: BioPeek picked ${picked[tag]} records, bcftools ${want.rows.length}`); }
  }
  records += compared;
  differ += bad;
  console.log(`${bad ? "DIFFERS" : "AGREE  "} ${name}  (${compared.toLocaleString()} records: ${Object.keys(ref.fields).join(", ")})`);
  problems.forEach((p) => console.log("          " + p));
}
console.log(`\n${records.toLocaleString()} records' annotations compared in ${files} files: ${(records - differ).toLocaleString()} agree, ${differ} differ.`);
process.exitCode = differ ? 1 : 0;
