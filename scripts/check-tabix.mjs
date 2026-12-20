// BioPeek's tabix reader (src/tabix.js) against `tabix` itself
// (scripts/tabix-reference.py): the same regions of the same files, read
// through each file's .tbi and its .csi.
//
//   node scripts/check-tabix.mjs tabix.json
//
// WSL paths in the reference (/mnt/d/...) are read as Windows ones (d:/...).

import fs from "node:fs";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const tabix = require("../src/tabix.js");
const bam = require("../src/bam.js");
const reference = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const local = (p) => p.replace(/^\/mnt\/([a-z])\//, (_, d) => d + ":/");

function source(file) {
  const fd = fs.openSync(file, "r"), size = fs.fstatSync(fd).size;
  return { size, read: async (start, end) => { const b = Buffer.alloc(end - start); fs.readSync(fd, b, 0, end - start, start); return new Uint8Array(b.buffer, b.byteOffset, b.length); } };
}
async function inflate(file) {
  // the index is itself BGZF: its blocks, decompressed, as bytes
  const src = source(file), rd = bam.blockReader(src, 0), parts = [];
  let part, n = 0;
  while ((part = await rd.next())) { parts.push(part.data); n += part.data.length; }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

let checked = 0, differ = 0;
for (const [name, ref] of Object.entries(reference)) {
  if (name.startsWith("_")) continue;
  const file = local(ref.path), src = source(file);
  for (const ext of [".tbi", ".csi"]) {
    if (!fs.existsSync(file + ext)) continue;
    const index = tabix.parseIndex(await inflate(file + ext));
    const problems = [];
    const sameNames = JSON.stringify(index.names) === JSON.stringify(ref.names);
    checked++;
    if (!sameNames) { differ++; problems.push(`names: ${index.names.slice(0, 5)} vs ${ref.names.slice(0, 5)}`); }
    for (const [region, want] of Object.entries(ref.regions)) {
      checked++;
      const r = tabix.parseRegion(region), t0 = Date.now();
      const got = await tabix.region(src, index, r.name, r.start, r.end);
      const sha = crypto.createHash("sha256").update(got.lines.join("\n")).digest("hex");
      const ok = got.lines.length === want.lines && sha === want.sha256 && !got.problem;
      if (!ok) { differ++; problems.push(`${region}: BioPeek ${got.lines.length} lines${got.problem ? " (" + got.problem + ")" : ""}, tabix ${want.lines}; first ${String(got.lines[0]).slice(0, 60)} | ${String(want.first).slice(0, 60)}`); }
      else problems.push(`ok ${region}: ${want.lines} lines in ${Date.now() - t0} ms`);
    }
    const bad = problems.filter((p) => !p.startsWith("ok ")).length;
    console.log(`${bad ? "DIFFERS" : "AGREE  "} ${name} through ${ext}`);
    problems.forEach((p) => console.log("          " + p));
  }
}
console.log(`\n${checked} checks: ${checked - differ} agree, ${differ} differ.`);
process.exitCode = differ ? 1 : 0;
