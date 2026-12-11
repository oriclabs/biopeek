// Moving to peek.biolang.dev: on the first visit, saved settings and recent
// files come over from biolang.dev/viewer, and the old copy is cleared.
// Both addresses are served from local files, so this runs offline.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.resolve(__dirname, '..', '..', 'dist', 'web');
const MOVED = path.resolve(__dirname, '..', 'fixtures', 'moved');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

function serve(dir, prefix) {
  return (route) => {
    let rel = decodeURIComponent(new URL(route.request().url()).pathname).slice(prefix.length) || 'index.html';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(dir, rel);
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  };
}

async function setUp(browser) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('https://biolang.dev/viewer-old', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>old</title>' }));
  await context.route('https://biolang.dev/moved/**', serve(MOVED, '/moved/'));
  await context.route('https://peek.biolang.dev/**', serve(WEB, '/'));
  await context.route((url) => !/^https:\/\/(peek\.)?biolang\.dev\//.test(url.href) && url.protocol.startsWith('http'),
    (r) => r.abort());
  const old = await context.newPage();
  await old.goto('https://biolang.dev/viewer-old');
  return { context, old };
}

// What biolang.dev/viewer saved: settings, and one recent file with its contents.
async function seedOld(old) {
  await old.evaluate(() => new Promise((resolve, reject) => {
    localStorage.setItem('theme', 'light');
    localStorage.setItem('vw-heatmap', '0');
    localStorage.setItem('vw-saved-views', JSON.stringify({ 'my view': { sort: 2 } }));
    localStorage.setItem('unrelated-site-key', 'stays');
    const req = indexedDB.open('BioPeekHistory', 1);
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore('files', { keyPath: 'id' });
      s.createIndex('date', 'date', { unique: false });
    };
    req.onsuccess = () => {
      const tx = req.result.transaction('files', 'readwrite');
      tx.objectStore('files').put({ id: 'f1', name: 'old-sample.vcf', format: 'vcf', size: 40, rowCount: 1,
        date: Date.now() - 60000, stats: {}, content: '##fileformat=VCFv4.2\n#CHROM\tPOS\n1\t100\n' });
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }));
}

function oldState(old) {
  return old.evaluate(async () => ({
    keys: Object.keys(localStorage).sort(),
    databases: (await indexedDB.databases()).map((d) => d.name),
  }));
}

test('the first visit brings settings and recent files over, then clears the old copy', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  await seedOld(old);

  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('.vw-recent-name', { hasText: 'old-sample.vcf' })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  const moved = await page.evaluate(() => ({
    heatmap: localStorage.getItem('vw-heatmap'),
    views: localStorage.getItem('vw-saved-views'),
    unrelated: localStorage.getItem('unrelated-site-key'),
    flag: localStorage.getItem('moved-from-biolang-dev'),
  }));
  expect(moved).toEqual({ heatmap: '0', views: JSON.stringify({ 'my view': { sort: 2 } }), unrelated: null, flag: '1' });

  // The old copy: BioPeek's own settings and history are gone; the site's
  // theme and other sites' keys stay.
  expect(await oldState(old)).toEqual({ keys: ['theme', 'unrelated-site-key'], databases: [] });
  await context.close();
});

test('the recent file opens with its contents after the move', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  await seedOld(old);
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await page.locator('.vw-recent-item', { hasText: 'old-sample.vcf' }).click();
  await expect(page.locator('.vw-tab', { hasText: 'old-sample.vcf' })).toBeVisible({ timeout: 15000 });
  await context.close();
});

test('it asks only once, and never overwrites what is already here', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('#vw-drop-zone')).toBeVisible({ timeout: 15000 });
  // Nothing was there: checked, nothing moved.
  expect(await page.evaluate(() => localStorage.getItem('moved-from-biolang-dev'))).toBe('1');

  // Data saved at the old address afterwards is not fetched again.
  await seedOld(old);
  const asked = [];
  page.on('request', (r) => { if (r.url().startsWith('https://biolang.dev/moved/')) asked.push(r.url()); });
  await page.reload();
  await expect(page.locator('#vw-drop-zone')).toBeVisible({ timeout: 15000 });
  expect(asked).toEqual([]);
  expect((await oldState(old)).databases).toEqual(['BioPeekHistory']);
  await context.close();
});

test('history already here is kept, and then the old copy is kept too', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  await seedOld(old);
  const page = await context.newPage();
  // A file opened here before the move ran (simulated by writing it directly).
  await page.route('https://peek.biolang.dev/', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
  await page.goto('https://peek.biolang.dev/');
  await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('BioPeekHistory', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'id' }).createIndex('date', 'date');
    req.onsuccess = () => {
      const tx = req.result.transaction('files', 'readwrite');
      tx.objectStore('files').put({ id: 'n1', name: 'new-here.fasta', format: 'fasta', size: 10, rowCount: 1, date: Date.now(), stats: {}, content: '>a\nACGT\n' });
      tx.oncomplete = () => { req.result.close(); resolve(); };
    };
  }));
  await page.unroute('https://peek.biolang.dev/');
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('.vw-recent-name', { hasText: 'new-here.fasta' })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.vw-recent-name', { hasText: 'old-sample.vcf' })).toHaveCount(0);
  // Settings still came over (none were set here), but since the history
  // could not, the old copy is left in place.
  expect(await page.evaluate(() => localStorage.getItem('vw-heatmap'))).toBe('0');
  expect((await oldState(old)).databases).toEqual(['BioPeekHistory']);
  await context.close();
});

test('if biolang.dev does not answer, the viewer still starts and tries again next time', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('https://peek.biolang.dev/**', serve(WEB, '/'));
  await context.route((url) => !url.href.startsWith('https://peek.biolang.dev/') && url.protocol.startsWith('http'), (r) => r.abort());
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('#vw-drop-zone')).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => [localStorage.getItem('moved-from-biolang-dev'), localStorage.getItem('moved-from-biolang-dev-tries')]))
    .toEqual([null, '1']);
  await context.close();
});

test('an error page from biolang.dev ends the wait at once', async ({ browser }) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.route('https://peek.biolang.dev/**', serve(WEB, '/'));
  await context.route('https://biolang.dev/**', (r) => r.fulfill({ status: 404, contentType: 'text/html', body: '<!doctype html><p>Not found</p>' }));
  const page = await context.newPage();
  const started = Date.now();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('#vw-theme-toggle-start')).toHaveAttribute('aria-label', /^Switch to /);
  expect(Date.now() - started).toBeLessThan(2500);
  await context.close();
});

// The browser refuses to save one setting, as when its storage is full.
function refuse(context, key) {
  return context.addInitScript((key) => {
    if (location.hostname !== 'peek.biolang.dev') return;
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (k === key && !sessionStorage.getItem('room')) throw new DOMException('full', 'QuotaExceededError');
      return save.call(this, k, v);
    };
  }, key);
}

test('a setting that cannot be saved here keeps the old copy, and the next visit tries again', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  await seedOld(old);
  const before = await oldState(old);
  await refuse(context, 'vw-saved-views');
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('.vw-recent-name', { hasText: 'old-sample.vcf' })).toBeVisible({ timeout: 15000 });
  const here = () => page.evaluate(() => ['vw-heatmap', 'vw-saved-views', 'moved-from-biolang-dev'].map((k) => localStorage.getItem(k)));
  expect(await here()).toEqual(['0', null, null]);
  expect(await oldState(old)).toEqual(before);

  await page.evaluate(() => sessionStorage.setItem('room', '1'));
  await page.reload();
  await expect(page.locator('.vw-recent-name', { hasText: 'old-sample.vcf' })).toBeVisible({ timeout: 15000 });
  expect(await here()).toEqual(['0', JSON.stringify({ 'my view': { sort: 2 } }), '1']);
  await context.close();
});

test('a setting that differs here is kept, and so is the old copy', async ({ browser }) => {
  const { context, old } = await setUp(browser);
  await seedOld(old);
  await context.addInitScript(() => {
    if (location.hostname === 'peek.biolang.dev') localStorage.setItem('vw-saved-views', '{"new":1}');
  });
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await expect(page.locator('.vw-recent-name', { hasText: 'old-sample.vcf' })).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => localStorage.getItem('vw-saved-views'))).toBe('{"new":1}');
  expect((await oldState(old)).keys).toContain('vw-saved-views');
  await context.close();
});
