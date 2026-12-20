// The figures under BioPeek's plots for recognised tables (volcano, MA,
// Manhattan, QQ), against those R gives for the same file.
//
//   node scripts/check-plots.mjs FILE REFERENCE.json [--shot OUT.png]
//
// REFERENCE.json maps a plot's title to its figures, as they are labelled
// under the plot: { "Volcano Plot": { "Up": 528, ... }, "QQ Plot": {
// "λ (genomic inflation)": 1.02 } }. Numbers within 0.001 agree. The file is
// opened in the built viewer (dist/web, npm run build), in the Stats view;
// when only part of it is loaded, Compute Full-File Stats is run first, so
// the plots cover the whole file.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const at = args.indexOf("--shot");
const shot = at >= 0 ? args.splice(at, 2)[1] : null;
const [file, refFile] = args;
const reference = JSON.parse(fs.readFileSync(refFile, "utf8"));
const WEB_URL = "file:///" + path.join(root, "dist", "web", "index.html").replace(/\\/g, "/");

const browser = await chromium.launch();
let checked = 0, differ = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const problems = [];
  page.on("pageerror", (e) => problems.push(String(e.message || e)));
  await page.goto(WEB_URL);
  await page.locator("#vw-file-input").setInputFiles(file);
  await page.locator("#vw-view-stats").click();
  await page.locator(".vw-plot-figures").first().waitFor({ timeout: 5 * 60 * 1000 });
  const compute = page.getByRole("button", { name: "Compute Full-File Stats" });
  if (await compute.count()) {
    await compute.click();
    await page.locator(".vw-stat-label", { hasText: "(whole file)" }).filter({ has: page.locator("xpath=..//canvas") }).first()
      .or(page.locator(".vw-stat-card:has(canvas) .vw-stat-label", { hasText: "(whole file)" }).first()).waitFor({ timeout: 30 * 60 * 1000 });
  }
  const shown = await page.evaluate(() => {
    const out = {};
    for (const dl of document.querySelectorAll(".vw-plot-figures")) {
      const card = dl.closest(".vw-stat-card"), title = card.querySelector(".vw-stat-label").textContent.replace(/\s*\(.*$/, "");
      const figures = {}, dts = dl.querySelectorAll("dt");
      dts.forEach((dt) => { figures[dt.textContent] = dt.nextElementSibling.textContent; });
      out[title] = figures;
    }
    out._note = (document.querySelector(".vw-recognised p") || {}).textContent || "";
    out._scope = [...document.querySelectorAll(".vw-stat-card:has(canvas) .vw-stat-label")].map((l) => l.textContent).join("; ");
    return out;
  });
  console.log(`${path.basename(file)}: ${shown._note}\n  plots: ${shown._scope}`);
  for (const [plot, figures] of Object.entries(reference)) {
    for (const [label, want] of Object.entries(figures)) {
      checked++;
      const got = shown[plot] && shown[plot][label];
      const num = got === undefined ? NaN : Number(String(got).replace(/,/g, ""));
      const ok = typeof want === "number" ? Math.abs(num - want) <= 1e-3 * Math.max(1, Math.abs(want)) : got === want;
      if (!ok) differ++;
      console.log(`${ok ? "AGREE  " : "DIFFERS"} ${plot}: ${label}  BioPeek ${got}, reference ${want}`);
    }
  }
  if (shot) await page.locator(".vw-stats-grid, .vw-content").first().screenshot({ path: shot });
  if (problems.length) console.log("page errors: " + problems.slice(0, 3).join("; "));
} finally {
  await browser.close();
}
console.log(`\n${checked} figures checked: ${checked - differ} agree, ${differ} differ.`);
process.exitCode = differ ? 1 : 0;
