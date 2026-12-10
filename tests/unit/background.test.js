// BioPeek — background tests for the BioGist hand-off, run against the real
// Chrome and Firefox background scripts with a stand-in extension API.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const PLATFORM = path.join(__dirname, "..", "..", "src", "extension", "platform");

function event() {
  const listeners = [];
  return { listeners, addListener: (fn) => listeners.push(fn) };
}

function loadBackground(platform) {
  const created = [];
  const api = {
    runtime: {
      onInstalled: event(),
      onMessage: event(),
      onMessageExternal: event(),
      getURL: (p) => "chrome-extension://biopeek-test/" + p
    },
    contextMenus: { create() {}, onClicked: event() },
    tabs: { create(props) { created.push(props.url); return Promise.resolve({}); } },
    storage: {
      session: { set(items, cb) { if (cb) cb(); return Promise.resolve(); } },
      local: { set() { throw new Error("BioPeek should not write to storage.local on start-up"); } }
    },
    downloads: new Proxy({}, { get() { throw new Error("BioPeek should not use the downloads API"); } })
  };
  const sandbox = { console };
  sandbox[platform === "chrome" ? "chrome" : "browser"] = api;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(PLATFORM, platform, "background.js"), "utf8"), sandbox);

  // Delivers a message from another extension and returns BioPeek's reply.
  const external = (msg, sender) => {
    let reply;
    api.runtime.onMessageExternal.listeners.forEach((fn) => fn(msg, sender, (r) => { reply = r; }));
    return reply;
  };
  return { api, created, external, sandbox };
}

const BIOGIST = {
  chrome: ["degdkeiicghnkmgocjkpafjijacgeomd", "lfehcnajbejpckdcinlgjdjdnhfjbdph"],
  firefox: ["biogist@oriclabs.com"]
};

for (const platform of ["chrome", "firefox"]) {
  test(`${platform}: BioGist can open a file URL in the viewer`, () => {
    for (const id of BIOGIST[platform]) {
      const bg = loadBackground(platform);
      const reply = bg.external({ type: "open-url", url: "https://example.org/data/sample.vcf" }, { id });
      assert.deepStrictEqual(JSON.parse(JSON.stringify(reply)), { ok: true });
      assert.deepStrictEqual(bg.created, ["chrome-extension://biopeek-test/viewer.html?url=" + encodeURIComponent("https://example.org/data/sample.vcf")]);
    }
  });

  test(`${platform}: other extensions are ignored`, () => {
    const bg = loadBackground(platform);
    const reply = bg.external({ type: "open-url", url: "https://example.org/x.vcf" }, { id: "someotherextensionid" });
    assert.strictEqual(reply, undefined);
    assert.deepStrictEqual(bg.created, []);
    assert.strictEqual(bg.external({ type: "open-url", url: "https://example.org/x.vcf" }, {}), undefined);
  });

  test(`${platform}: only http(s) URLs and the open-url message are accepted`, () => {
    const id = BIOGIST[platform][0];
    for (const msg of [
      { type: "open-url", url: "javascript:alert(1)" },
      { type: "open-url", url: "file:///etc/passwd" },
      { type: "open-url" },
      { type: "fetch-for-viewer", url: "https://example.org/x.vcf" }
    ]) {
      const bg = loadBackground(platform);
      const reply = bg.external(msg, { id });
      assert.strictEqual(reply.ok, false, JSON.stringify(msg));
      assert.deepStrictEqual(bg.created, []);
    }
  });

  test(`${platform}: the internal fetch-for-viewer path, which claimed to bypass CORS, is gone`, () => {
    const bg = loadBackground(platform);
    let replied = false;
    bg.api.runtime.onMessage.listeners.forEach((fn) => fn({ type: "fetch-for-viewer", url: "https://example.org/x.vcf" }, {}, () => { replied = true; }));
    assert.strictEqual(replied, false);
    assert.deepStrictEqual(bg.created, []);
  });
}

test("chrome: the background's BioGist ids match externally_connectable in the manifest", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLATFORM, "chrome", "manifest.json"), "utf8"));
  const bg = loadBackground("chrome");
  assert.deepStrictEqual([...vm.runInContext("BIOGIST_IDS", bg.sandbox)], manifest.externally_connectable.ids);
});
