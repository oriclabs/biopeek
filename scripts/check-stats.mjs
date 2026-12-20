// Checks the figures of BioPeek's Stats view against figures computed
// independently (scripts/reference-stats.py: Biopython, pandas and the
// format specifications).
//
//   npm run build
//   node scripts/check-stats.mjs FILE_OR_FOLDER... [--json out.json] [--python python]
//
// Each file opens in the built web viewer (dist/web) in Chromium, as a
// person would open it; the Stats view's cards are read and compared with
// the reference figure of the same name. Numbers agree when they are equal
// to the precision BioPeek shows them. Prints one line per figure that
// differs, and a summary; exits 1 when any differs. A file too large to
// load whole is checked after Compute Full-File Stats (Count every read for
// a BAM file), so the figures are of the whole file.
//
// With --write-reference FILE, writes what the reference script gives for
// the files (the committed tests/reference/fixtures.json is made this way).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  const value = args[at + 1];
  args.splice(at, 2);
  return value;
};
const jsonOut = option("--json", null);
const python = option("--python", "python");
const writeReference = option("--write-reference", null);
// Figures made already, by scripts/tool-stats.py (samtools, bcftools,
// seqkit) or reference-stats.py, in place of running reference-stats.py
const referenceFile = option("--reference", null);

const KNOWN = /\.(fa|fasta|fna|faa|fas|fq|fastq|vcf|sam|bam|bed|bedgraph|bdg|narrowpeak|broadpeak|gff|gff3|gtf|csv|tsv|data|txt|gb|gbk|gbff|embl|pdb|ent|cif)(\.gz)?$/i;
let files = args.flatMap((given) => {
  const full = path.resolve(given);
  if (fs.statSync(full).isDirectory()) {
    return fs.readdirSync(full).filter((n) => KNOWN.test(n)).sort().map((n) => path.join(full, n));
  }
  return [full];
});
if (!files.length) {
  console.error("usage: node scripts/check-stats.mjs FILE_OR_FOLDER... [--json out.json] [--python python]");
  process.exit(2);
}

// ── Reference figures ──────────────────────────────────────────────────
let reference;
if (referenceFile) {
  reference = JSON.parse(fs.readFileSync(referenceFile, "utf8"));
  // only the files it has figures for
  files = files.filter((file) => (reference[path.basename(file)] || {}).figures);
} else {
  const ran = spawnSync(python, ["-I", path.join(root, "scripts", "reference-stats.py"), ...files], {
    encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  if (ran.status !== 0) {
    console.error(ran.stderr || "the reference script failed");
    process.exit(2);
  }
  reference = JSON.parse(ran.stdout);
}
if (writeReference) {
  fs.writeFileSync(writeReference, JSON.stringify(reference, null, 2) + "\n");
  console.log(`wrote ${writeReference}`);
  process.exit(0);
}

// ── Comparing one figure (scripts/stats-compare.cjs) ───────────────────
const { agree, readCards, readCharts, chartAgree } = createRequire(import.meta.url)("./stats-compare.cjs");

// ── The viewer ─────────────────────────────────────────────────────────
const web = path.join(root, "dist", "web");
if (!fs.existsSync(path.join(web, "index.html"))) {
  console.error("no dist/web: run npm run build first");
  process.exit(2);
}
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const wanted = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = path.join(web, path.normalize(wanted).replace(/^([/\\])+/, ""));
  if (!file.startsWith(web) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}/index.html`;

const browser = await chromium.launch();
const results = [];
let differ = 0, checked = 0;
try {
  for (const file of files) {
    const name = path.basename(file);
    const ref = reference[name] || {};
    if (name.startsWith("_")) continue;
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const problems = [];
    page.on("pageerror", (e) => problems.push(e.message));
    await page.goto(base);
    await page.locator("#vw-file-input").setInputFiles(file);
    await page.waitForSelector(".vw-tab", { timeout: 60000 });
    await page.waitForTimeout(500);
    // A partly read BAM file asks for its index: go on without it
    const skipIndex = page.locator(".vw-index-ask button[value=skip]");
    if (await skipIndex.count()) {
      await skipIndex.click();
      await page.waitForTimeout(300);
    }
    await page.keyboard.press("2");
    await page.waitForTimeout(800);
    const compute = page.getByRole("button", { name: "Compute Full-File Stats" });
    let whole = false;
    if (await compute.count()) {
      await compute.first().click();
      await page.waitForFunction(() => ![...document.querySelectorAll("#vw-content button")]
        .some((b) => /Compute Full-File Stats|Computing/.test(b.textContent) && b.offsetParent), null, { timeout: 30 * 60 * 1000, polling: 1000 });
      await page.waitForTimeout(800);
      whole = true;
    }
    // A BAM file read in part: its reads counted through the whole file
    const countReads = page.getByRole("button", { name: "Count every read" });
    if (await countReads.count()) {
      await countReads.first().click();
      await page.waitForFunction(() => document.querySelector(".vw-bam-counts table"), null, { timeout: 30 * 60 * 1000, polling: 1000 });
      await page.waitForTimeout(800);
      whole = true;
    }
    // A BAM file whose reference has charts: read every read (up to a
    // million), so the charts are the whole file's
    const readAll = page.getByRole("button", { name: /^Read up to/ });
    if (ref.charts && await readAll.count()) {
      await readAll.first().click();
      await page.waitForFunction(() => ![...document.querySelectorAll("#vw-content button")].some((b) => /^Read up to/.test(b.textContent)),
        null, { timeout: 30 * 60 * 1000, polling: 1000 });
      await page.keyboard.press("2");
      await page.waitForTimeout(1500);
      whole = true;
    }
    const cards = await page.evaluate(readCards);
    const charts = ref.charts ? await page.evaluate(readCharts) : {};
    const preview = await page.evaluate(() => /preview|of [\d,]+ records/i.test(document.getElementById("vw-count-chip")?.textContent || ""));
    await page.close();

    const row = { file: name, kind: ref.kind, preview, whole, problems, figures: [], notChecked: [], referenceOnly: [], also: ref.also || {} };
    if (ref.error) row.referenceError = ref.error;
    const expected = ref.figures || {};
    for (const [label, shown] of cards) {
      if (!(label in expected)) { row.notChecked.push(`${label}=${shown}`); continue; }
      const ok = agree(shown, expected[label]);
      row.figures.push({ label, shown, expected: expected[label], ok });
      checked++;
      if (!ok) differ++;
    }
    row.charts = [];
    for (const [name, spec] of Object.entries(ref.charts || {})) {
      const title = Object.keys(charts).find((t) => t.startsWith(name));
      if (!title) { row.referenceOnly.push("chart: " + name); continue; }
      const { checked: marks, bad } = chartAgree(charts[title], spec, /sampled/.test(title));
      row.charts.push({ chart: title, marks, bad });
      checked++;
      if (bad.length || !marks) differ++;
    }
    const shownLabels = new Set(cards.map(([l]) => l));
    for (const label of Object.keys(expected)) if (!shownLabels.has(label)) row.referenceOnly.push(label);
    results.push(row);

    const bad = row.figures.filter((f) => !f.ok);
    const chartsBad = row.charts.some((c) => c.bad.length || !c.marks);
    const head = `${bad.length || chartsBad ? "DIFFERS" : "ok     "} ${name}  (${row.figures.length} figures checked${whole ? "; whole file counted" : preview ? "; preview of a large file" : ""})`;
    console.log(head);
    for (const f of bad) console.log(`          ${f.label}: BioPeek ${f.shown}, reference ${f.expected}`);
    for (const c of row.charts) {
      console.log(`          chart ${c.chart}: ${c.marks} marks checked${c.bad.length ? ", " + c.bad.length + " differ" : c.marks ? ", all agree" : ", none could be read"}`);
      for (const b of c.bad.slice(0, 5)) console.log(`            ${b}`);
    }
    if (row.referenceError) console.log(`          reference could not read it: ${row.referenceError}`);
    for (const [key, d] of Object.entries(ref.disputed || {})) console.log(`          not compared, ${key}: ${d.why}`);
    for (const p of problems) console.log(`          page error: ${p}`);
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`\n${checked} figures checked in ${files.length} files: ${checked - differ} agree, ${differ} differ.`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results, null, 2) + "\n");
process.exit(differ ? 1 : 0);
