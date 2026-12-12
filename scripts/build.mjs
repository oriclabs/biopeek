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
const VIEWER = ["viewer.js", "viewer-core.js", "bam.js", "tracks.js", "structure.js", "scatter.js", "views.css"];
const copyViewer = (to) => Promise.all(VIEWER.map((name) => copyFile(path.join(src, name), path.join(to, name))));
await copyViewer(web);
// The 3D library, in the web app only: the extensions stay small, and their
// 3D button opens the web app. Its licences go with it.
await copyFile(path.join(root, "node_modules", "3dmol", "build", "3Dmol-min.js"), path.join(web, "3dmol.js"));
await copyFile(path.join(src, "third-party", "3dmol-licences.txt"), path.join(web, "3dmol-licences.txt"));
await copyFile(path.join(src, "extension", "common", "zoom-controls.js"), path.join(web, "zoom-controls.js"));
// The guide, with its screenshots: the web app links to its own copy.
await copyFile(path.join(src, "extension", "common", "help.html"), path.join(web, "help.html"));
await copyTree(path.join(src, "extension", "common", "screenshots"), path.join(web, "screenshots"));
await copyTree(path.join(src, "extension", "common", "wasm"), path.join(web, "wasm"));

// The offline worker's cache is named after the release, so an update
// replaces the old copy instead of mixing files from two releases.
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const sw = path.join(web, "sw.js");
await writeFile(sw, (await readFile(sw, "utf8")).replaceAll("__BIOPEEK_VERSION__", version));

for (const browser of ["chrome", "firefox", "edge"]) {
  const platform = browser === "edge" ? "chrome" : browser;
  const out = path.join(dist, "extension", browser);
  await copyTree(path.join(src, "extension", "common"), out);
  await copyViewer(out);
  await copyTree(path.join(src, "extension", "platform", platform), out);
}

console.log("Built BioPeek web, Chrome, Firefox, and Edge outputs in dist/");

