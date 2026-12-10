import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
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
  assert.deepEqual(new Set(manifests.map(x => x.version)), new Set(["1.4.0"]));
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
    assert.equal(m.homepage_url, "https://biolang.dev/viewer", browser);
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
  for (const name of ["init", "evaluate", "reset"]) {
    assert.match(glue, new RegExp(`export function ${name}\\(`), name);
  }
  assert.match(glue, /export default __wbg_init|export \{[^}]*__wbg_init as default/);
  const loader = await readFile(new URL("../dist/extension/chrome/wasm-loader.js", import.meta.url), "utf8");
  assert.match(loader, /mod\.default\(\)/);
  assert.match(loader, /mod\.init\(\)/);
});

// BioPeek bundles BioLang's slim "core" WASM build (biolang's
// wasm-targets.json): the language, tables, statistics and sequences its
// console needs, at about 40% of the full module. The build labels the module
// in a "biolang-build" custom section; this keeps a full build, or an
// unlabelled one, from being bundled by mistake.
test("the bundled BioLang WASM is the labelled core build", async () => {
  const bytes = await readFile(new URL("../src/extension/common/wasm/bl_wasm_bg.wasm", import.meta.url));
  const sections = WebAssembly.Module.customSections(new WebAssembly.Module(bytes), "biolang-build");
  assert.equal(sections.length, 1, "the module has no biolang-build label; build it with biolang's scripts/build-wasm.mjs --target core");
  const label = JSON.parse(new TextDecoder().decode(sections[0]));
  assert.equal(label.target, "core");
  const info = JSON.parse(await readFile(new URL("../src/extension/common/wasm/build-info.json", import.meta.url), "utf8"));
  assert.deepEqual(info, label, "build-info.json describes a different build from the module");
});
