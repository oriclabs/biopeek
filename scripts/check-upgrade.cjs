// Upgrade check, run before each store release: `npm run check:upgrade`.
//
// Installs the live Chrome Web Store build, uses it the way a person would,
// then updates it to dist/extension/chrome in the same browser profile (same
// folder, so the same extension ID, as a store update keeps it) and reports
// any saved data that is gone or changed, plus whether the new version shows
// it. Needs network access to download the live package; not run in CI.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { chromium } = require("@playwright/test");

const NAME = "biopeek";
const STORE_ID = "dpeahehokmlmjabfladeafoidnfaodai";
const ROOT = path.resolve(__dirname, "..");
const NEW = path.join(ROOT, "dist", "extension", "chrome");
const FIXTURE = path.join(ROOT, "tests", "fixtures", "sample.vcf");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), NAME + "-upgrade-"));
const EXT = path.join(WORK, "ext"), USER = path.join(WORK, "profile");

// The live package, from Chrome's public update service: a CRX3 file, which is
// a header followed by a zip.
async function downloadLive() {
  const url = "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=131.0" +
    "&acceptformat=crx2,crx3&x=id%3D" + STORE_ID + "%26uc";
  const res = await fetch(url);
  if (!res.ok) throw new Error("Could not download the live package: HTTP " + res.status);
  const crx = Buffer.from(await res.arrayBuffer());
  if (crx.toString("latin1", 0, 4) !== "Cr24") throw new Error("Not a CRX file");
  const zip = crx.subarray(12 + crx.readUInt32LE(8));
  const dir = path.join(WORK, "live");
  unzip(zip, dir);
  return dir;
}

// Minimal zip reader (stored and deflated entries), so the check needs no
// extra dependency.
function unzip(buf, dir) {
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = buf.readUInt16LE(p + 10), size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extra = buf.readUInt16LE(p + 30), comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const file = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extra + comment;
    if (file.endsWith("/")) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    const target = path.join(dir, file);
    if (!target.startsWith(dir + path.sep)) throw new Error("Unsafe path in package: " + file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, method === 8 ? zlib.inflateRawSync(data) : data);
  }
}

function install(from) {
  fs.rmSync(EXT, { recursive: true, force: true });
  fs.cpSync(from, EXT, { recursive: true });
  const file = path.join(EXT, "manifest.json");
  const m = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  delete m.update_url;
  fs.writeFileSync(file, JSON.stringify(m, null, 2));
  return m.version;
}

async function launch() {
  const ctx = await chromium.launchPersistentContext(USER, { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  // Offline: every outside request gets an empty answer.
  await ctx.route(/^https?:\/\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  return { ctx, sw, id: new URL(sw.url()).host };
}

async function snapshot(ctx, id, sw, pageName) {
  const local = await sw.evaluate(() => chrome.storage.local.get(null));
  const p = await ctx.newPage();
  await p.goto(`chrome-extension://${id}/${pageName}`);
  await p.waitForTimeout(800);
  const origin = await p.evaluate(async () => {
    const ls = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); ls[k] = localStorage.getItem(k); }
    const dbs = {};
    for (const d of (await indexedDB.databases())) {
      dbs[d.name] = await new Promise((res) => { const r = indexedDB.open(d.name); r.onsuccess = () => { const db = r.result; const out = { version: db.version, stores: {} };
        const names = [...db.objectStoreNames]; if (!names.length) { db.close(); return res(out); }
        const tx = db.transaction(names); let left = names.length;
        names.forEach((s) => { const q = tx.objectStore(s).getAll(); q.onsuccess = () => { out.stores[s] = q.result; if (--left === 0) { db.close(); res(out); } }; }); };
        r.onerror = () => res("error"); });
    }
    return { localStorage: ls, indexedDB: dbs };
  });
  await p.close();
  return { storageLocal: local, ...origin };
}

const STEPS = {
  biopeek: {
    page: "viewer.html",
    async useOld(ctx, id) {
      const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/viewer.html`);
      await p.locator("#vw-file-input").setInputFiles(FIXTURE);
      await p.waitForSelector(".vw-tab", { timeout: 15000 });
      await p.locator("#vw-theme-toggle").click();
      await p.waitForTimeout(1500); await p.close();
    },
    async checkNew(ctx, id, before) {
      const p = await ctx.newPage(); await p.goto(`chrome-extension://${id}/viewer.html`); await p.waitForTimeout(1500);
      const dark = await p.evaluate(() => document.documentElement.classList.contains("dark"));
      const wantDark = (before.localStorage.theme || before.localStorage["vw-theme"]) !== "light";
      const recent = await p.locator("#vw-recent-list").innerText().catch(() => "");
      await p.close();
      return { "theme kept": dark === wantDark, "recent file listed": /sample\.vcf/.test(recent) };
    },
  }
};

function lost(before, after, where, out) {
  if (before && typeof before === "object" && !Array.isArray(before)) {
    for (const k of Object.keys(before)) {
      if (!(k in (after || {}))) out.push(`${where}.${k}: missing after upgrade`);
      else lost(before[k], after[k], `${where}.${k}`, out);
    }
  } else if (Array.isArray(before)) {
    if (!Array.isArray(after) || after.length < before.length) out.push(`${where}: ${before.length} items before, ${Array.isArray(after) ? after.length : "none"} after`);
  } else if (JSON.stringify(before) !== JSON.stringify(after)) out.push(`${where}: ${JSON.stringify(before)?.slice(0, 60)} -> ${JSON.stringify(after)?.slice(0, 60)}`);
}



(async () => {
  const s = STEPS[NAME];
  const fromV = install(await downloadLive());
  let { ctx, sw, id } = await launch();
  await s.useOld(ctx, id, sw);
  const before = await snapshot(ctx, id, sw, s.page);
  await ctx.close();

  const toV = install(NEW);
  const next = await launch();
  const checks = await s.checkNew(next.ctx, next.id, before);
  const after = await snapshot(next.ctx, next.id, next.sw, s.page);
  await next.ctx.close();

  const changed = [];
  lost(before.storageLocal, after.storageLocal, "storage.local", changed);
  lost(before.localStorage, after.localStorage, "localStorage", changed);
  lost(before.indexedDB, after.indexedDB, "indexedDB", changed);
  console.log(`${NAME} ${fromV} (live) -> ${toV}, same extension ID: ${id === next.id}`);
  console.log("Saved by the live version:", Object.keys(before.storageLocal).concat(Object.keys(before.localStorage)).join(", ") || "nothing");
  console.log("Changed or gone after the update:", changed.length ? "\n  " + changed.join("\n  ") : "nothing");
  for (const [what, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  fs.rmSync(WORK, { recursive: true, force: true });
  const failed = id !== next.id || Object.values(checks).some((ok) => !ok);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
