// The toolbar fits the window, shows only what the current view can use,
// the start screen opens examples, and charts draw a whole ring.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, getRecordCount, VIEWER_URL } = require('./helpers');

/** Visible toolbar controls whose right edge is past the window. */
function controlsOffScreen() {
  const out = [];
  for (const el of document.querySelectorAll('#vw-toolbar button, #vw-toolbar input, #vw-toolbar select')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || getComputedStyle(el).visibility === 'hidden') continue;
    if (el.closest('#vw-view-menu') && getComputedStyle(document.getElementById('vw-view-menu')).display === 'none') continue;
    if (r.right > window.innerWidth + 0.5 || r.left < -0.5) out.push(`${el.id || el.textContent.trim()} at ${Math.round(r.left)}-${Math.round(r.right)}`);
  }
  return out;
}

async function showView(page, view) {
  await page.locator(`#vw-view-${view}`).click();
  await page.waitForTimeout(400);
}

for (const width of [1440, 1280, 1024, 800]) {
  test(`${width}px: every toolbar control is inside the window`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openViewer(page);
    await loadFixture(page, 'sample.vcf');
    expect(await page.evaluate(controlsOffScreen)).toEqual([]);
    if (width <= 1100) { // Export is behind More there
      await page.locator('#vw-more-btn').click();
      expect(await page.evaluate(controlsOffScreen)).toEqual([]);
    }
    await expect(page.locator('#vw-export-btn')).toBeInViewport();
    await expect(page.locator('#vw-theme-toggle')).toBeInViewport();
  });
}

test('display options are in the Display menu, and still work there', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const menu = page.locator('#vw-view-menu');
  await expect(menu).toBeHidden();
  await expect(page.locator('#vw-wrap-toggle')).toBeHidden();

  await page.locator('#vw-view-menu-btn').click();
  await expect(menu).toBeVisible();
  for (const id of ['vw-numfmt-toggle', 'vw-wrap-toggle', 'vw-rownum-toggle', 'vw-fullscreen-btn', 'vw-transpose-btn', 'vw-pin-toggle']) {
    await expect(menu.locator(`#${id}`)).toBeVisible();
  }
  // Transpose from the menu: fields become rows.
  await menu.locator('#vw-transpose-btn').click();
  await expect(page.locator('#vw-content')).toContainText('Transpose View');
});

test('on Stats and Raw, controls that only act on the table are hidden; they come back on Table', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const tableOnly = ['#vw-views-btn', '#vw-vcf-filter-btn', '#vw-coord-input', '#vw-split-toggle'];
  for (const sel of tableOnly) await expect(page.locator(sel)).toBeVisible();

  for (const view of ['stats', 'raw']) {
    await showView(page, view);
    for (const sel of tableOnly) await expect(page.locator(sel)).toBeHidden();
    await page.locator('#vw-view-menu-btn').click();
    for (const id of ['vw-wrap-toggle', 'vw-transpose-btn', 'vw-pin-toggle', 'vw-split-toggle']) await expect(page.locator(`#${id}`)).toBeHidden();
    // What every view can use stays.
    await expect(page.locator('#vw-fullscreen-btn')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 890);
    await expect(page.locator('#vw-export-btn')).toBeVisible();
  }

  await showView(page, 'table');
  for (const sel of tableOnly) await expect(page.locator(sel)).toBeVisible();
});

test('a VCF of one variant type still draws its Variant Types ring', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf'); // five SNPs, no indels
  await showView(page, 'stats');
  const ring = page.locator('.vw-stats-container svg path, #vw-content svg path').first();
  const box = await page.evaluate(() => {
    const card = [...document.querySelectorAll('#vw-content *')].find((el) => el.children.length && /^Variant Types/i.test(el.textContent.trim()) && el.querySelector('svg path'));
    const path = card && card.querySelector('svg path');
    if (!path) return null;
    const b = path.getBBox();
    return { w: Math.round(b.width), h: Math.round(b.height) };
  });
  expect(box).not.toBeNull();
  // A full ring of radius 70 is 140 across; the broken arc drew nothing.
  expect(box.w).toBeGreaterThan(130);
  expect(box.h).toBeGreaterThan(130);
  await expect(ring).toBeVisible();
});

test('the start screen opens example files', async ({ page }) => {
  await openViewer(page);
  const examples = page.locator('.vw-examples');
  await expect(examples).toBeVisible();

  await page.getByRole('button', { name: 'Variants (VCF)' }).click();
  await expect(page.locator('#vw-workspace')).toHaveClass(/active/);
  await expect(page.locator('.vw-tab', { hasText: 'example-variants.vcf' })).toBeVisible();
  expect(await getRecordCount(page)).toMatch(/^10 records/);
  await showView(page, 'stats');
  await expect(page.locator('#vw-content')).toContainText(/Indels\s*5/);
});

for (const [label, name, records] of [['Reads (FASTQ)', 'example-reads.fastq', 6], ['Regions (BED)', 'example-exons.bed', 8], ['Gene model (GFF)', 'example-TP53.gff3', 8]]) {
  test(`the ${label} example opens`, async ({ page }) => {
    await openViewer(page);
    await page.getByRole('button', { name: label }).click();
    await expect(page.locator('.vw-tab', { hasText: name })).toBeVisible();
    expect(await getRecordCount(page)).toMatch(new RegExp(`^${records} records`));
  });
}

// ── Theme switch and help: at the end of the toolbar, and on the start screen ──

/** Runs in the page: contrast of a button's icon against the button. */
function iconContrast(id) {
  const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = (c) => {
    const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const el = document.getElementById(id);
  const a = lum(getComputedStyle(el).color), b = lum(getComputedStyle(el).backgroundColor);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('help and the theme switch end the title bar, not the toolbar', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const ids = await page.evaluate(() => [...document.querySelector('.ext-header').lastElementChild.querySelectorAll('button')].map((b) => b.id));
  expect(ids).toEqual(['vw-help-btn', 'vw-theme-toggle']);
  const right = (await page.locator('#vw-theme-toggle').boundingBox()).x + (await page.locator('#vw-theme-toggle').boundingBox()).width;
  expect(page.viewportSize().width - right).toBeLessThan(24);
  await expect(page.locator('#vw-toolbar .vw-theme-btn')).toHaveCount(0);
});

test('the theme switch shows the theme it switches to, and the choice is kept', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const btn = page.locator('#vw-theme-toggle');
  const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  const other = dark ? 'light' : 'dark';
  await expect(btn).toHaveAttribute('aria-label', `Switch to ${other} theme`);
  await expect(btn.locator(dark ? '.vw-ico-sun' : '.vw-ico-moon')).toBeVisible();
  // Measure settled colours: buttons fade between themes.
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
  for (const d of [true, false]) {
    await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), d);
    const box = await btn.locator('svg:visible').boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(16);
    expect(await page.evaluate(iconContrast, 'vw-theme-toggle')).toBeGreaterThanOrEqual(3);
  }
  await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark);

  await btn.click();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!dark);
  await expect(btn).toHaveAttribute('aria-label', `Switch to ${dark ? 'dark' : 'light'} theme`);
  await expect(btn.locator(dark ? '.vw-ico-moon' : '.vw-ico-sun')).toBeVisible();

  await page.reload();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!dark);
});

test('the start screen has the theme switch and help before any file is open', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 700 });
  await openViewer(page);
  const toggle = page.locator('#vw-theme-toggle');
  await expect(toggle).toBeInViewport();
  const before = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await toggle.click();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!before);
  await page.locator('#vw-help-btn').click();
  await expect(page.getByRole('menu', { name: 'Help' })).toBeVisible();
});

test('the help menu lists shortcuts, guide, what\'s new, a problem report and About', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const help = page.getByRole('button', { name: 'Help', exact: true });
  await expect(help).toHaveAttribute('aria-expanded', 'false');
  await help.click();
  await expect(help).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: 'Help' });
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveText(['Keyboard shortcuts?', 'User guide', 'What\u2019s new in v1.4.1', 'Report a problem', 'About BioPeek']);
  await expect(menu.getByRole('menuitem', { name: 'User guide' })).toHaveAttribute('href', 'help.html');
  await expect(menu.getByRole('menuitem', { name: /What.s new/ })).toHaveAttribute('href', 'help.html#recent-changes');
  await expect(menu.getByRole('menuitem', { name: 'Report a problem' })).toHaveAttribute('href', 'https://github.com/oriclabs/biopeek/issues');
  for (const box of await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(24);
  // Inside the window, under the button.
  const m = await menu.boundingBox();
  expect(m.x + m.width).toBeLessThanOrEqual(page.viewportSize().width);

  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(help).toBeFocused();
  await expect(help).toHaveAttribute('aria-expanded', 'false');

  await help.click();
  await page.mouse.click(400, 400);
  await expect(menu).toHaveCount(0);

  await help.click();
  await menu.getByRole('menuitem', { name: 'Keyboard shortcuts' }).click();
  await expect(page.locator('.vw-help-overlay')).toBeVisible();
});

test('About shows the version and says where data goes', async ({ page }) => {
  await openViewer(page);
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await page.getByRole('menuitem', { name: 'About BioPeek' }).click();
  const about = page.getByRole('dialog', { name: /BioPeek/ });
  await expect(about).toBeVisible();
  await expect(about).toContainText('v1.4.1');
  await expect(about).toContainText('Your files stay on your computer');
  await expect(about).toContainText('AllOrigins');
  await expect(about.getByRole('link', { name: 'MIT licence' })).toHaveAttribute('href', /LICENSE$/);
  await expect(about.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(about).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Help', exact: true })).toBeFocused();
});

test('the user guide has the What\'s new anchor the menu links to', async ({ page }) => {
  await page.goto(VIEWER_URL.replace('viewer.html', 'help.html#recent-changes'));
  await expect(page.locator('#recent-changes')).toHaveText('Recent Changes');
});

// ── Summary beside the table (was Split View, inside the Display menu) ──

test('Summary sits next to the views and shows the summary beside the table', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const toggle = page.getByRole('button', { name: 'Summary' });
  expect(await page.evaluate(() => document.getElementById('vw-split-toggle').previousElementSibling.matches('.vw-tbtn[data-view]'))).toBe(true);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.vw-split-right')).toContainText('Summary');
  await expect(page.locator('.vw-split-left .vw-table tbody tr')).toHaveCount(5);
});

test('the S key toggles the summary, but not while typing in search', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await page.mouse.click(5, 890);
  await page.keyboard.press('s');
  await expect(page.locator('.vw-split-right')).toBeVisible();
  await page.locator('#vw-search').fill('');
  await page.locator('#vw-search').press('s');
  await expect(page.locator('#vw-search')).toHaveValue('s');
  await expect(page.locator('.vw-split-right')).toBeVisible();
  await page.locator('#vw-search').fill('');
  await page.mouse.click(5, 890);
  await page.keyboard.press('s');
  await expect(page.locator('.vw-split-right')).toHaveCount(0);
});

test('the summary choice is remembered for the next file', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await page.getByRole('button', { name: 'Summary' }).click();
  await page.reload();
  await loadFixture(page, 'sample.vcf');
  await expect(page.locator('.vw-split-right')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Summary' })).toHaveAttribute('aria-pressed', 'true');
});

// ── The web version, which stands alone at peek.biolang.dev ──
const WEB_URL = 'file:///' + require('node:path').resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');

test('the web version has its own theme switch on the start screen and the toolbar, kept in step', async ({ page }) => {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-drop-zone')).toBeVisible();
  // Really shown, not just laid out: the shared stylesheet hides a page until
  // it is marked loaded, and Playwright counts opacity 0 as visible.
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('vw-app')).opacity)).toBe('1');
  const start = page.locator('#vw-theme-toggle-start');
  await expect(start).toBeInViewport();
  const before = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await start.click();
  expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!before);
  const label = `Switch to ${before ? 'dark' : 'light'} theme`;
  await expect(start).toHaveAttribute('aria-label', label);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', label);

  await page.locator('#vw-file-input').setInputFiles(require('node:path').resolve(__dirname, '..', 'fixtures', 'sample.vcf'));
  await page.waitForSelector('#vw-workspace.active');
  const ends = await page.evaluate(() => {
    const help = document.getElementById('vw-help-btn');
    return [help.nextElementSibling && help.nextElementSibling.id, help.parentElement.lastElementChild.id];
  });
  expect(ends).toEqual(['vw-theme-toggle', 'vw-theme-toggle']);
  await expect(page.locator('#vw-theme-toggle')).toBeVisible();
  expect(errors).toEqual([]);
});

test('icon buttons show a tooltip, and keep their title', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  const tip = page.locator('.vw-tip.open'), shot = page.locator('#vw-screenshot-btn');
  await shot.hover();
  await expect(tip).toHaveText('Save a picture of this view');
  await expect(shot).toHaveAttribute('title', ''); // not the browser's own as well
  await page.locator('.vw-tab-close').hover();
  await expect(tip).toHaveText('Close');
  await expect(shot).toHaveAttribute('title', 'Save a picture of this view');
  await page.locator('#vw-theme-toggle').hover();
  await expect(tip).toHaveText('Switch to light theme');
  await page.locator('#vw-theme-toggle').click();
  await expect(tip).toHaveCount(0);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('title', 'Switch to dark theme');
  // Words on the button already say it
  await page.locator('#vw-view-stats').hover();
  await page.waitForTimeout(400);
  await expect(tip).toHaveCount(0);
  await page.locator('#vw-screenshot-btn').focus();
  await page.keyboard.press('Tab');
  await expect(tip).toHaveText('Copy a link to share this file');
});
