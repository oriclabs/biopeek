import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const exists = (path) => access(new URL(path, import.meta.url));

test("build emits every supported target", async () => {
  await Promise.all([
    exists("../dist/web/index.html"),
    exists("../dist/web/viewer.js"),
    exists("../dist/extension/chrome/manifest.json"),
    exists("../dist/extension/firefox/manifest.json"),
    exists("../dist/extension/edge/manifest.json")
  ]);
});

test("browser packages use the same product version", async () => {
  const manifests = await Promise.all(["chrome", "firefox", "edge"].map(async browser =>
    JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8"))
  ));
  assert.deepEqual(new Set(manifests.map(x => x.version)), new Set(["1.3.0"]));
});

test("browser packages contain every runtime entry point", async () => {
  const files = ["background.js", "viewer.html", "viewer.js", "popup.html", "popup.js", "icons/icon16.png", "icons/icon48.png", "icons/icon128.png", "wasm/bl_wasm_bg.wasm"];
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
