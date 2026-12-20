// What BioPeek's 3D view draws, against RCSB's figures for the entry.
//
//   node scripts/check-3d.mjs DIR published.json [--shots OUT]
//
// published.json is scripts/published-stats.py's output (its structure
// entries). Each PDB or mmCIF file is opened in the built viewer
// (dist/web, npm run build) and shown in 3D; the 3Dmol model it draws is read from the
// page: its atoms, its polymer chains and its polymer residues, which must
// be RCSB's deposited counts of one model. With --shots, the picture is
// saved beside RCSB's own image of the entry, for a person to compare.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const at = args.indexOf("--shots");
const shots = at >= 0 ? args.splice(at, 2)[1] : null;
const [dir, refFile] = args;
const reference = JSON.parse(fs.readFileSync(refFile, "utf8"));
const entries = Object.entries(reference).filter(([, e]) => e.kind === "structure");
if (shots) fs.mkdirSync(shots, { recursive: true });

const WEB_URL = "file:///" + path.join(root, "dist", "web", "index.html").replace(/\\/g, "/");

// Catch the 3Dmol viewer BioPeek creates
// (3Dmol's bundle sets window["3Dmol"], and $3Dmol to the same)
// (3Dmol's bundle sets window["3Dmol"] and $3Dmol; its exports cannot be
// redefined, so the page is given a proxy of it)
const hook = () => {
  const store = {}, proxies = new WeakMap();
  const wrap = (v) => {
    if (!v || typeof v !== "object" || proxies.has(v)) return proxies.get(v) || v;
    const p = new Proxy(v, {
      get(target, key) {
        const f = Reflect.get(target, key);
        if (key !== "createViewer" || typeof f !== "function") return f;
        return function(...a) { const viewer = f.apply(target, a); (window.__viewers ||= []).push(viewer); return viewer; };
      },
    });
    proxies.set(v, p);
    return p;
  };
  for (const name of ["3Dmol", "$3Dmol"]) {
    Object.defineProperty(window, name, { configurable: true, get() { return store[name]; }, set(v) { store[name] = wrap(v); } });
  }
};

const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
let compared = 0, differ = 0, failed = 0;
try {
  for (const [name, ref] of entries) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.addInitScript(hook);
    await page.goto(WEB_URL);
    await page.locator("#vw-file-input").setInputFiles(path.join(dir, name));
    await page.locator("#vw-view-structure").click();
    const problems = [];
    page.on("pageerror", (e) => problems.push(String(e.message || e)));
    page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
    // ready, or failed, as the e2e tests wait for it
    const stage = page.locator(".vw-3d-stage[data-ready]");
    await stage.waitFor({ timeout: 5 * 60 * 1000 });
    await page.waitForFunction(() => document.querySelector(".vw-3d-stage").dataset.ready !== "", null, { timeout: 5 * 60 * 1000 }).catch(() => {});
    const state = await stage.getAttribute("data-ready");
    if (state !== "true") {
      failed++;
      console.log(`DIFFERS ${name}  the 3D view did not draw (${state}): ${(await page.locator(".vw-3d-stage").innerText()).slice(0, 200)} ${problems.slice(0, 3).join("; ")}`);
      await page.close();
      continue;
    }
    await page.waitForTimeout(1500);
    const drawn = await page.evaluate(() => {
      const v = window.__viewers.at(-1), atoms = v.getModel().selectedAtoms({});
      const polymer = atoms.filter((a) => !a.hetflag);
      return {
        atoms: atoms.length,
        chains: new Set(polymer.map((a) => a.chain)).size,
        residues: new Set(polymer.map((a) => a.chain + ":" + a.resi + ":" + (a.icode || ""))).size,
        models: v.getModels().length,
      };
    });
    const f = ref.figures;
    const want = { atoms: f.Atoms, chains: f.Chains };
    if (f["Amino acids"] !== undefined) want.residues = f["Amino acids"];
    const bad = Object.entries(want).filter(([k, v]) => drawn[k] !== v).map(([k, v]) => `${k}: drawn ${drawn[k]}, RCSB ${v}`);
    compared += Object.keys(want).length;
    differ += bad.length;
    console.log(`${bad.length ? "DIFFERS" : "ok     "} ${name}  drawn: ${drawn.atoms} atoms, ${drawn.chains} polymer chains, ${drawn.residues} polymer residues`);
    for (const b of bad) console.log(`          ${b}`);
    if (shots) {
      const id = name.split(".")[0].toLowerCase();
      await page.locator(".vw-3d-canvas").screenshot({ path: path.join(shots, `${name}.biopeek.png`) });
      const img = path.join(shots, `${id}.rcsb.jpeg`);
      if (!fs.existsSync(img)) {
        const r = await fetch(`https://cdn.rcsb.org/images/structures/pdb/pdb_0000${id}_assembly-1.jpeg`);
        if (r.ok) fs.writeFileSync(img, Buffer.from(await r.arrayBuffer()));
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`\n${compared} figures compared: ${compared - differ} agree, ${differ} differ.` + (failed ? ` ${failed} files not drawn.` : ""));
process.exit(differ || failed ? 1 : 0);
