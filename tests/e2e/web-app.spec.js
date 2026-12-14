// The web version as peek.biolang.dev serves it: it starts whatever the
// browser does with saved data, and it works offline once opened.
// Moved here from biolang-website's tests with the web version itself.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.resolve(__dirname, '..', '..', 'dist', 'web');
const WEB_URL = 'file:///' + path.join(WEB, 'index.html').replace(/\\/g, '/');
const FASTA = { name: 'two.fa', mimeType: 'text/plain', buffer: Buffer.from('>a\nACGT\n>b\nGGCC\n') };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

async function opensAFile(page) {
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  await page.locator('#vw-file-input').setInputFiles(FASTA);
  await expect(page.locator('#vw-count-chip')).toContainText('2');
}

test('BioPeek starts when its saved settings are damaged', async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('vw-saved-views', '{not json'); } catch (e) { /* first load only */ }
  });
  await opensAFile(page);
});

test('BioPeek starts when the browser refuses storage', async ({ page }) => {
  await page.addInitScript(() => {
    const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
    Storage.prototype.getItem = refuse;
    Storage.prototype.setItem = refuse;
    Storage.prototype.removeItem = refuse;
  });
  await opensAFile(page);
  // Changing a setting, which is saved, must not throw either.
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.locator('#vw-theme-toggle').click();
  expect(errors).toEqual([]);
});

test('once opened, BioPeek works offline and keeps the interpreter', async ({ browser }) => {
  const context = await browser.newContext();
  let offline = false;
  await context.route('https://peek.biolang.dev/**', (route) => {
    if (offline) return route.abort('internetdisconnected');
    let rel = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    const file = path.join(WEB, rel);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
  });
  await context.route((url) => url.protocol.startsWith('http') && url.hostname !== 'peek.biolang.dev', (r) => r.abort());
  const page = await context.newPage();
  await page.goto('https://peek.biolang.dev/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(async () => !!(await caches.match('/wasm/bl_wasm_bg.wasm'))), { timeout: 30000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 10000 }).toBe(true);

  offline = true;
  // Playwright's offline mode leaves navigator.onLine true; say it as a
  // browser without a connection does.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }));
  const tries = await page.evaluate(() => localStorage.getItem('moved-from-biolang-dev-tries'));
  const started = Date.now();
  await page.reload();
  // The viewer has started when it has labelled the theme switch.
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  expect(Date.now() - started).toBeLessThan(2500); // no wait for biolang.dev while offline
  expect(await page.evaluate(() => localStorage.getItem('moved-from-biolang-dev-tries'))).toBe(tries); // and no try used
  await page.locator('#vw-file-input').setInputFiles(FASTA);
  await expect(page.locator('#vw-count-chip')).toContainText('2');
  // The 3D library, first needed now, was kept too
  await page.locator('#vw-file-input').setInputFiles(path.join(__dirname, '..', 'fixtures', 'structures', '1CRN.pdb'));
  await page.locator('#vw-view-structure').click();
  await expect(page.locator('.vw-3d-stage')).toHaveAttribute('data-ready', 'true', { timeout: 20000 });
  await context.close();
});

test('Help offers Install BioPeek after the install bar is dismissed', async ({ page }) => {
  await page.goto(WEB_URL);
  const help = page.locator('.vw-help-btn:visible').first();
  // Not installable: no menu item.
  await help.click();
  await expect(page.getByRole('menuitem', { name: 'Install BioPeek' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  // The browser offers to install; the user closes the notice.
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = () => { window.__prompted = true; };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
  });
  const notice = page.locator('#vw-install-notice');
  await expect(notice).toContainText('Install BioPeek');
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('vw-install-dismissed'))).toBe('1');
  await help.click();
  await page.getByRole('menuitem', { name: 'Install BioPeek' }).click();
  expect(await page.evaluate(() => window.__prompted)).toBe(true);
});

test('an update shows a corner notice, not a bar that pushes the page down', async ({ page }) => {
  // From a web address, as for a visitor: on a busy machine a file: page has
  // come back from a reload without what it had stored.
  const site = 'https://peek.test/';
  await page.route(site + '**', (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname).slice(1) || 'index.html';
    return name !== 'sw.js' && fs.existsSync(path.join(WEB, name)) ? route.fulfill({ path: path.join(WEB, name) }) : route.fulfill({ status: 404, body: '' });
  });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('theme', 'dark');
      localStorage.setItem('vw-last-version', '1.0.0');
      sessionStorage.setItem('seeded', '1');
    }
  });
  await page.goto(site);
  const notice = page.locator('#vw-update-notice');
  await expect(notice).toContainText(/BioPeek was updated to v\d+\.\d+\.\d+\./);
  await expect(notice.getByRole('link', { name: 'What\u2019s new' })).toHaveAttribute('href', /#recent-changes$/);
  expect(await notice.evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
  // Seen: not shown again on the next visit.
  await page.reload();
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  const stored = await page.evaluate(() => `${localStorage.getItem('vw-last-version')}, seeded ${sessionStorage.getItem('seeded')}`);
  await expect(page.locator('#vw-update-notice'), `stored: ${stored}`).toHaveCount(0);
});

test('notices show one at a time', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('vw-last-version', '1.0.0');
  });
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-update-notice')).toBeVisible();
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = () => {};
    e.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(e);
  });
  await expect(page.locator('.vw-notice')).toHaveCount(1);
  await page.locator('#vw-update-notice').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#vw-install-notice')).toBeVisible();
});

test('the web app has text size controls that are remembered', async ({ page }) => {
  await opensAFile(page);
  await page.locator('#vw-view-menu-btn').click();
  await page.locator('#zoom-in').click();
  await expect(page.locator('#zoom-label')).toHaveText('110%');
  expect(await page.evaluate(() => document.body.style.zoom)).toBe('1.1');
  await page.reload();
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  expect(await page.evaluate(() => document.body.style.zoom)).toBe('1.1');
});

test('the tab row starts with the name and ends with help and the theme switch, however many tabs', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto(WEB_URL);
  await expect(page.locator('.vw-start-brand')).toHaveText('BioPeek');
  const files = Array.from({ length: 15 }, (_, i) => ({ ...FASTA, name: `sequences_${i + 1}.fa` }));
  await page.locator('#vw-file-input').setInputFiles(files);
  await expect(page.locator('.vw-tab')).toHaveCount(15);
  const row = page.locator('#vw-tabs');
  await expect(row.locator('.vw-brand')).toHaveText('BioPeek');
  const ids = await row.locator('.vw-tabs-end button').evaluateAll((bs) => bs.map((b) => b.id));
  expect(ids).toEqual(['vw-help-btn', 'vw-theme-toggle']);
  await expect(page.locator('#vw-toolbar #vw-help-btn')).toHaveCount(0);
  // Scrolled to the far end of the tabs: name and buttons are still in view
  await row.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  for (const sel of ['.vw-brand', '#vw-help-btn', '#vw-theme-toggle']) await expect(row.locator(sel)).toBeInViewport({ ratio: 1 });
  const brand = await row.locator('.vw-brand').boundingBox();
  expect(brand.x).toBeLessThan(10);
  const theme = await page.locator('#vw-theme-toggle').boundingBox();
  expect(800 - (theme.x + theme.width)).toBeLessThan(16);
});

// Holds the viewer's script back, as a slow connection would
async function slowStart(page) {
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  await page.route('**/viewer.js?*', async (route) => { await wait; await route.continue(); });
  const asked = page.waitForRequest('**/viewer.js?*'); // by then the page is all there
  await page.goto(WEB_URL, { waitUntil: 'commit' });
  await asked;
  await expect(page.locator('#vw-drop-zone')).toBeVisible();
  return release;
}

test('a file chosen while the web app is still loading opens once, when it has loaded', async ({ page }) => {
  const release = await slowStart(page);
  await page.locator('#vw-file-input').setInputFiles(FASTA);
  release();
  await expect(page.locator('#vw-count-chip')).toContainText('2');
  await page.waitForTimeout(500);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
});

test('a file dropped while the web app is still loading opens when it has loaded', async ({ page }) => {
  const release = await slowStart(page);
  await page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File(['>a\nACGT\n>b\nGGCC\n'], 'two.fa'));
    document.getElementById('vw-drop-zone').dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
  });
  release();
  await expect(page.locator('#vw-count-chip')).toContainText('2');
  await page.waitForTimeout(500);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
});
