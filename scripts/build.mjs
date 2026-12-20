import { createHash } from "node:crypto";
import { cp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const dist = path.join(root, "dist");

async function copyTree(from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

await rm(dist, { recursive: true, force: true });

const web = path.join(dist, "web");
await copyTree(path.join(src, "web"), web);
// The viewer's own files, the same in the web app and every extension.
const VIEWER = ["viewer.js", "viewer-core.js", "bam.js", "tracks.js", "structure.js", "scatter.js", "metrics.js", "plots.js", "abif.js", "trace.js", "tabix.js", "compare.js", "intersect.js", "bbi.js", "msa.js", "tree.js", "hits.js", "xlsx.js", "zstd.js", "parquet.js", "molecules.js", "mtx.js", "tablecharts.js", "readers.js", "readers-worker.js", "views.css"];
const copyViewer = (to) => Promise.all(VIEWER.map((name) => copyFile(path.join(src, name), path.join(to, name))));
await copyViewer(web);
// The 3D library, in the web app and every extension, with its licences.
// Its one eval (a callback given as text, which BioPeek never passes) is
// replaced by an error: an extension's policy forbids eval, and the stores'
// checks flag it. The build stops if 3Dmol.js no longer has exactly that one.
const THREEDMOL_EVAL = 'callback=eval("("+callback+")")';
const threeDmol = await (async () => {
  const text = await readFile(path.join(root, "node_modules", "3dmol", "build", "3Dmol-min.js"), "utf8");
  const evals = text.match(/[^A-Za-z0-9_$.]eval\(|new Function\(|[^A-Za-z0-9_$.]Function\("/g) || [];
  if (text.split(THREEDMOL_EVAL).length !== 2 || evals.length !== 1) throw new Error("3Dmol.js: expected one eval, as callback text; found " + evals.length);
  return text.replace(THREEDMOL_EVAL, 'callback=(function(){throw new Error("BioPeek: a 3Dmol callback given as text is not supported")})()');
})();
async function write3Dmol(to) {
  await writeFile(path.join(to, "3dmol.js"), threeDmol);
  await copyFile(path.join(src, "third-party", "3dmol-licences.txt"), path.join(to, "3dmol-licences.txt"));
}
await write3Dmol(web);
await copyFile(path.join(src, "extension", "common", "zoom-controls.js"), path.join(web, "zoom-controls.js"));
// The guide, with its screenshots: the web app links to its own copy.
await copyFile(path.join(src, "extension", "common", "help.html"), path.join(web, "help.html"));
await copyFile(path.join(src, "extension", "common", "help.js"), path.join(web, "help.js"));
await copyTree(path.join(src, "extension", "common", "screenshots"), path.join(web, "screenshots"));
await copyTree(path.join(src, "extension", "common", "wasm"), path.join(web, "wasm"));

// Browsers may keep the site's files for hours, so the page asks for its
// scripts and styles by the build they are from (?v=): an update shows at
// once, and files of two builds are never mixed. The offline worker's cache is
// named after the release and the build, and replaces the old copy.
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const hash = createHash("sha256");
const STAMPED = [...VIEWER, "zoom-controls.js", "move-from-biolang-dev.js", "receive-file.js", "assets/styles.css", "index.html", "sw.js"];
for (const name of STAMPED) hash.update(await readFile(path.join(web, name)));
const build = hash.digest("hex").slice(0, 10);
for (const name of ["index.html", "sw.js"]) {
  const file = path.join(web, name);
  await writeFile(file, (await readFile(file, "utf8")).replaceAll("__BIOPEEK_VERSION__", version).replaceAll("__BIOPEEK_BUILD__", build));
}

for (const browser of ["chrome", "firefox", "edge"]) {
  const platform = browser === "edge" ? "chrome" : browser;
  const out = path.join(dist, "extension", browser);
  await copyTree(path.join(src, "extension", "common"), out);
  await copyViewer(out);
  await write3Dmol(out);
  await copyTree(path.join(src, "extension", "platform", platform), out);
}

console.log("Built BioPeek web, Chrome, Firefox, and Edge outputs in dist/");

