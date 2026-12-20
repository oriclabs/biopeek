import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import test from "node:test";

const exists = (path) => access(new URL(path, import.meta.url));

test("build emits every supported target", async () => {
  await Promise.all([
    exists("../dist/web/index.html"),
    exists("../dist/web/viewer.js"),
    exists("../dist/web/viewer-core.js"),
    exists("../dist/extension/chrome/manifest.json"),
    exists("../dist/extension/firefox/manifest.json"),
    exists("../dist/extension/edge/manifest.json")
  ]);
});

test("browser packages use the same product version", async () => {
  const manifests = await Promise.all(["chrome", "firefox", "edge"].map(async browser =>
    JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8"))
  ));
  assert.deepEqual(new Set(manifests.map(x => x.version)), new Set(["1.6.3"]));
});

test("browser packages contain every runtime entry point", async () => {
  const files = ["background.js", "viewer.html", "viewer.js", "viewer-core.js", "popup.html", "popup.js", "icons/icon16.png", "icons/icon48.png", "icons/icon128.png", "wasm/bl_wasm_bg.wasm"];
  await Promise.all(["chrome", "firefox", "edge"].flatMap(browser =>
    files.map(file => exists(`../dist/extension/${browser}/${file}`))
  ));
});

// Chrome lets only one extension name a download. Registering
// onDeterminingFilename and answering with a filename made BioPeek compete
// for every download in the browser, video files included, and Chrome showed
// the user a warning naming BioPeek as the extension that lost.
test("no browser package competes to name downloads", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    const source = await readFile(new URL(`../dist/extension/${browser}/background.js`, import.meta.url), "utf8");
    assert.ok(!source.includes("onDeterminingFilename"), `${browser} background registers onDeterminingFilename`);
  }
});

const BROWSERS = ["chrome", "firefox", "edge"];
const manifestOf = async (browser) =>
  JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8"));

// BioPeek opens its pages in its own tabs, which needs no web-accessible
// resources. Listing them for <all_urls> let any site load
// chrome-extension://<id>/viewer.html and so detect that BioPeek is installed.
test("no browser package exposes files to web pages", async () => {
  for (const browser of BROWSERS) {
    assert.equal((await manifestOf(browser)).web_accessible_resources, undefined, browser);
  }
});

// The built-in example VCF is sorted and declares its contigs, so bcftools can
// index it (a reader comparing it with bcftools found chr7 out of order).
test("the built-in example VCF is sorted, with its contigs declared", async () => {
  const src = await readFile(new URL("../src/viewer.js", import.meta.url), "utf8");
  const at = src.indexOf('vcf: { name: "example-variants.vcf", text: ');
  const q = src.indexOf('"', src.indexOf("text: ", at));
  let i = q + 1;
  while (!(src[i] === '"' && src[i - 1] !== "\\")) i++;
  const lines = JSON.parse(src.slice(q, i + 1)).split("\n").filter(Boolean);
  const contigs = lines.filter((l) => l.startsWith("##contig=")).map((l) => /ID=([^,>]+)/.exec(l)[1]);
  const records = lines.filter((l) => !l.startsWith("#")).map((l) => l.split("\t"));
  assert.equal(records.length, 10);
  const order = [];
  for (const [chrom, pos] of records) {
    assert.ok(contigs.includes(chrom), `${chrom} has a ##contig line`);
    if (order.at(-1)?.chrom !== chrom) { assert.ok(!order.some((o) => o.chrom === chrom), `${chrom} in one block`); order.push({ chrom, pos: 0 }); }
    assert.ok(Number(pos) >= order.at(-1).pos, `${chrom}:${pos} after ${order.at(-1).pos}`);
    order.at(-1).pos = Number(pos);
  }
  assert.deepEqual(order.map((o) => o.chrom), contigs, "records follow the contig order");
});

// Every permission must be used: the Chrome Web Store rejected 1.6.1 for
// asking for activeTab, which nothing used (the right-click menu gets the
// link, page and selection from contextMenus itself).
test("the extensions ask only for the permissions they use", async () => {
  for (const browser of BROWSERS) {
    const m = await manifestOf(browser);
    assert.deepEqual([...m.permissions].sort(), ["contextMenus", "storage"], browser);
    assert.equal(m.host_permissions, undefined, browser);
    assert.equal(m.optional_permissions, undefined, browser);
  }
});

// Chrome dropped the downloads permission and listener in 38c3db3; Firefox
// matches it.
test("no browser package asks for the downloads permission or watches downloads", async () => {
  for (const browser of BROWSERS) {
    const m = await manifestOf(browser);
    assert.ok(!m.permissions.includes("downloads"), browser);
    const source = await readFile(new URL(`../dist/extension/${browser}/background.js`, import.meta.url), "utf8");
    assert.ok(!/\bdownloads\.on/.test(source), `${browser} background listens to downloads`);
  }
});

test("manifests name Oric Labs as author, carry no email address and link to biolang.dev", async () => {
  for (const browser of BROWSERS) {
    const text = await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8");
    const m = JSON.parse(text);
    assert.equal(m.author, "Oric Labs", browser);
    assert.ok(!/@[a-z0-9-]+\.(com|org|net|io)\b/i.test(text.replace(/"id": "[^"]+@oriclabs\.com"/, "")), `${browser} manifest has an email address`);
    assert.equal(m.homepage_url, "https://peek.biolang.dev/", browser);
  }
});

test("shipped files point at biolang.dev, not the lang.bio redirect", async () => {
  for (const file of ["chrome/viewer.js", "chrome/help.html", "chrome/popup.html", "chrome/viewer.html", "chrome/background.js", "firefox/background.js"]) {
    const text = await readFile(new URL(`../dist/extension/${file}`, import.meta.url), "utf8");
    assert.ok(!/\blang\.bio\b/.test(text), `${file} mentions lang.bio`);
  }
});

// Only BioGist may hand BioPeek a URL; Chrome enforces the manifest list.
test("Chromium packages accept external messages from BioGist only", async () => {
  for (const browser of ["chrome", "edge"]) {
    assert.deepEqual((await manifestOf(browser)).externally_connectable, {
      ids: ["degdkeiicghnkmgocjkpafjijacgeomd", "lfehcnajbejpckdcinlgjdjdnhfjbdph"]
    });
  }
});

// The viewer calls these exports of the BioLang WASM glue (wasm-loader.js and
// the inline loader in viewer.js); a rebuilt bl_wasm.js must still have them.
test("the bundled BioLang WASM glue exports what the viewer calls", async () => {
  const glue = await readFile(new URL("../dist/extension/chrome/wasm/bl_wasm.js", import.meta.url), "utf8");
  // and readers-worker.js: the R and cell readers through evaluate and
  // export_variable, BCF and CRAM through the pieces streams
  for (const name of ["init", "evaluate", "reset", "export_variable", "clear_files", "cram_to_sam",
    "pieces_open", "pieces_next", "pieces_info", "pieces_sites_only", "pieces_close"]) {
    assert.match(glue, new RegExp(`export function ${name}\\(`), name);
  }
  assert.match(glue, /export default __wbg_init|export \{[^}]*__wbg_init as default/);
  const loader = await readFile(new URL("../dist/extension/chrome/wasm-loader.js", import.meta.url), "utf8");
  assert.match(loader, /mod\.default\(\)/);
  assert.match(loader, /mod\.init\(\)/);
});

// BioPeek bundles BioLang's "readers" WASM build (biolang's
// wasm-targets.json): the core build its console needs (the language,
// tables, statistics and sequences) with bl-bio's file readers, h5ad and R
// files and the pieces streams, which readers-worker.js uses to open BCF,
// CRAM, AnnData, 10x .h5 and R files. The build labels the module in a
// "biolang-build" custom section; this keeps a full build, an unlabelled
// one, or a core build without the readers, from being bundled by mistake.
test("the bundled BioLang WASM is the labelled readers build", async () => {
  const bytes = await readFile(new URL("../src/extension/common/wasm/bl_wasm_bg.wasm", import.meta.url));
  const sections = WebAssembly.Module.customSections(new WebAssembly.Module(bytes), "biolang-build");
  assert.equal(sections.length, 1, "the module has no biolang-build label; build it with biolang's scripts/build-wasm.mjs --target readers");
  const label = JSON.parse(new TextDecoder().decode(sections[0]));
  assert.equal(label.target, "readers", "build it with biolang's scripts/build-wasm.mjs --target readers");
  const info = JSON.parse(await readFile(new URL("../src/extension/common/wasm/build-info.json", import.meta.url), "utf8"));
  assert.deepEqual(info, label, "build-info.json describes a different build from the module");
});

// The icons users already have, from the live 1.3.0 store package. A new
// version must not change the product's icon by accident: if the change is
// meant, update these hashes in the same commit.
const STORE_ICONS = {
  "icons/icon16.png": "9cd26bd67a2cbdba5e333f961f8c7b166c59bebeee93a7d6dbf352b0ce2e989a",
  "icons/icon48.png": "395f7a8e70c3e36add7d6f7271b5be0a34a810451e9e7c5fd26ae75ab6ac0709",
  "icons/icon128.png": "c6f08d0ee223ed1f4cc730c53302d7b6941cd0f003200b3baf2f38b25dba15dd"
};

test("browser packages keep the published store icons", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    for (const [file, sha256] of Object.entries(STORE_ICONS)) {
      const bytes = await readFile(new URL(`../dist/extension/${browser}/${file}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, `${browser} ${file}`);
    }
  }
});

const PAGES = ["popup.html", "viewer.html"];

test("extension pages take their version label from the manifest", async () => {
  for (const page of PAGES) {
    const html = await readFile(new URL(`../dist/extension/chrome/${page}`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /(BioPeek|BioGist|BioKhoj)?\s*<span>v\d+\.\d+|\b(BioPeek|BioGist|BioKhoj) v\d+\.\d+/, page);
  }
});

test("the web viewer stands alone at peek.biolang.dev, with its own theme switch", async () => {
  // It used to sit inside a biolang.dev page whose header had the switch.
  const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /data-component=|src="main\.js"/);
  assert.equal(html.match(/class="vw-tbtn vw-icon-btn vw-theme-btn"/g).length, 2); // start screen and toolbar
  await assert.rejects(exists("../dist/web/main.js"));
});

test("the web viewer's version matches the package", async () => {
  // The web build has no manifest: About and the update banner use CURRENT_VERSION.
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const js = await readFile(new URL("../src/viewer.js", import.meta.url), "utf8");
  assert.equal(js.match(/var CURRENT_VERSION = "([^"]+)"/)[1], pkg.version);
});

test("no page loads anything from another site", async () => {
  // About promises data leaves only on request: no remote fonts, scripts or styles at load.
  const remote = /<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=["']https?:|@import\s+url\(\s*["']?https?:|url\(\s*["']?https?:\/\/fonts\./i;
  for (const dir of ["../dist/extension/chrome/", "../dist/extension/firefox/", "../dist/web/"]) {
    for (const name of (await readdir(new URL(dir, import.meta.url))).filter(n => n.endsWith(".html") || n.endsWith(".css"))) {
      const text = await readFile(new URL(dir + name, import.meta.url), "utf8");
      const found = text.match(remote);
      assert.equal(found, null, `${dir}${name}: ${found && found[0]}`);
    }
  }
});

test("the web build works offline: the worker caches files that exist, under this release's name", async () => {
  const sw = await readFile(new URL("../dist/web/sw.js", import.meta.url), "utf8");
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(sw, new RegExp(`const CACHE_NAME = "biopeek-web-${version.replace(/\./g, "\\.")}-([0-9a-f]{10})";`));
  // The page and the worker ask for the files of this build, so a browser
  // that keeps them for hours never shows an old one.
  const build = sw.match(/const CACHE_NAME = "[^"]*-([0-9a-f]{10})"/)[1];
  const page = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  for (const name of ["views.css", "assets/styles.css", "zoom-controls.js", "move-from-biolang-dev.js"]) {
    assert.ok(page.includes(`"${name}?v=${build}"`), `index.html asks for ${name} of this build`);
    assert.ok(sw.includes(`"${name}?v=${build}"`), `sw.js keeps ${name} of this build`);
  }
  assert.ok(page.includes(`s.src = src + "?v=${build}"`));
  const scripts = JSON.parse(page.match(/var scripts = (\[[^\]]*\]);/)[1]);
  for (const name of scripts) assert.ok(sw.includes(`"${name}?v=${build}"`), `sw.js keeps ${name} of this build`);
  const lists = [...sw.matchAll(/const (SHELL|TOOLS) = \[([^\]]+)\]/g)];
  assert.equal(lists.length, 2);
  for (const [, , body] of lists) {
    for (const [, file] of body.matchAll(/"([^"]+)"/g)) {
      await exists(`../dist/web/${file === "./" ? "index.html" : file}`);
    }
  }
});

test("the 3D library is in the web build and every extension, with its licences and no eval", async () => {
  const web = await readFile(new URL("../dist/web/3dmol.js", import.meta.url), "utf8");
  for (const build of ["web", "extension/chrome", "extension/firefox", "extension/edge"]) {
    const library = await readFile(new URL(`../dist/${build}/3dmol.js`, import.meta.url), "utf8");
    assert.match(library.slice(0, 2000), /3Dmol/i, build);
    assert.equal(library, web, `${build}: the same 3Dmol.js as the web app's`);
    // an extension's policy forbids eval, and the stores' checks flag it
    assert.doesNotMatch(library, /[^A-Za-z0-9_$.]eval\(|new Function\(/, build);
    const licences = await readFile(new URL(`../dist/${build}/3dmol-licences.txt`, import.meta.url), "utf8");
    assert.match(licences, /3Dmol\.js/);
    assert.match(licences, /Redistribution and use in source and binary forms/);
    assert.match(licences, /one change/);
    await exists(`../dist/${build}/structure.js`);
  }
});

test("only the web build takes a file from a message", async () => {
  await exists("../dist/web/receive-file.js");
  for (const browser of ["chrome", "firefox", "edge"]) {
    await assert.rejects(exists(`../dist/extension/${browser}/receive-file.js`));
    const page = await readFile(new URL(`../dist/extension/${browser}/viewer.html`, import.meta.url), "utf8");
    assert.doesNotMatch(page, /receive-file/);
    const viewer = await readFile(new URL(`../dist/extension/${browser}/viewer.js`, import.meta.url), "utf8");
    assert.doesNotMatch(viewer, /(window|self)\.addEventListener\(["']message/);
  }
});

test("the web page brings data over from biolang.dev before the viewer starts", async () => {
  const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  const mover = html.indexOf('src="move-from-biolang-dev.js?v=');
  assert.ok(mover > 0);
  const run = html.indexOf("BiolangMove.run()");
  assert.ok(run > mover);
  assert.ok(html.indexOf("move.then(start, start)") > run, "start runs when the move has ended, either way");
  assert.equal(html.split("start()").length, 2, "start is declared, and called from nowhere else");
  assert.match(html.slice(html.indexOf("scripts = ["), html.indexOf("];", html.indexOf("scripts = ["))), /"viewer\.js"$/);
  assert.ok(!/<script src="viewer\.js/.test(html), "viewer.js must wait for the move");
  // The extension has nothing to move.
  await assert.rejects(exists("../dist/extension/chrome/move-from-biolang-dev.js"));
});
