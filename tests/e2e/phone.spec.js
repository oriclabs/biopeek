// BioPeek on a phone: a header of two rows, whose other controls are behind
// Search and More, and nothing that runs off the side.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const BAM = path.resolve(__dirname, '..', 'fixtures', 'bam', 'many.bam');
const VCF = path.resolve(__dirname, '..', 'fixtures', 'bam', 'variants.vcf.gz');

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openFiles(page, files) {
  await page.goto(WEB_URL);
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
  await page.locator('#vw-file-input').setInputFiles(files);
  await expect(page.locator('.vw-tab')).toHaveCount(files.length);
  await expect(page.locator('#vw-count-chip')).toContainText('5,000');
}
// Nearly all of it: scrolling stops at whole pixels, and text widths differ between systems
const SEEN = { ratio: 0.98 };
const bottom = (page, selector) => page.locator(selector).evaluate((e) => e.getBoundingClientRect().bottom);

test('the header is two rows, and the open file and view are in sight', async ({ page }) => {
  await openFiles(page, [BAM, VCF]);
  expect(await bottom(page, '#vw-toolbar')).toBeLessThan(100);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.locator('.vw-tab.active')).toBeInViewport(SEEN);
  await page.locator('#vw-view-tracks').tap();
  await expect(page.locator('.vw-tk-area')).toBeVisible();
  await expect(page.locator('#vw-view-tracks')).toBeInViewport(SEEN);
  await expect(page.locator('.vw-tk-go')).toBeVisible();
  expect((await page.locator('.vw-tk-go').boundingBox()).width).toBeGreaterThan(140);
});

test('every control in the header is large enough for a finger', async ({ page }) => {
  await openFiles(page, [VCF]);
  for (const open of [null, '#vw-more-btn', '#vw-find-btn']) {
    if (open) await page.locator(open).tap();
    const small = await page.locator('#vw-toolbar button:visible, #vw-toolbar input:visible').evaluateAll((list) => list
      .map((e) => [e.id || e.textContent, e.getBoundingClientRect()]).filter(([, r]) => r.height < 40 || r.width < 40).map(([name]) => name));
    expect(small).toEqual([]);
  }
});

test('More opens the other actions, and closes after one, outside it and with Escape', async ({ page }) => {
  await openFiles(page, [VCF]);
  const more = page.locator('#vw-more-btn'), actions = page.locator('#vw-actions');
  await expect(actions).toBeHidden();
  await more.tap();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#vw-export-btn')).toBeInViewport(SEEN);
  await expect(page.locator('#vw-share-btn')).toBeInViewport(SEEN);
  await page.locator('#vw-view-menu-btn').tap();
  await expect(page.locator('#vw-heatmap-toggle')).toBeVisible();
  await expect(actions).toBeVisible();
  await page.locator('#vw-export-btn').tap();
  await expect(actions).toBeHidden();
  await expect(page.locator('#vw-export-menu')).toBeInViewport(SEEN);
  await more.tap();
  await page.keyboard.press('Escape');
  await expect(actions).toBeHidden();
  await expect(more).toBeFocused();
  await more.tap();
  await page.locator('.vw-footer').tap();
  await expect(actions).toBeHidden();
});

test('a search still shows that it is on when its boxes are closed', async ({ page }) => {
  await openFiles(page, [VCF]);
  const find = page.locator('#vw-find-btn');
  await expect(page.locator('#vw-search')).toBeHidden();
  await find.tap();
  await expect(page.locator('#vw-search')).toBeFocused();
  await page.locator('#vw-search').fill('rs77');
  await find.tap();
  await expect(page.locator('#vw-search')).toBeHidden();
  await expect(find).toHaveClass(/active/);
  await expect(page.locator('.vw-table tbody tr').first()).toContainText('rs77');
});

test('the pages can be turned, and no page button is cut off', async ({ page }) => {
  await openFiles(page, [VCF]);
  const bar = page.locator('.vw-pagination');
  const cut = await bar.locator(':scope > *:visible').evaluateAll((list) => list.filter((e) => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth; }).length);
  expect(cut).toBe(0);
  await bar.getByText('Next').tap();
  await expect(bar).toContainText('Page 2 of 50');
});

test('a wider screen has no phone buttons', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFiles(page, [VCF]);
  await expect(page.locator('.vw-phone-btn:visible')).toHaveCount(0);
  await expect(page.locator('#vw-export-btn')).toBeVisible();
  await expect(page.locator('#vw-search')).toBeVisible();
});

for (const width of [641, 768, 1024, 1100]) {
  test(`a window of ${width} px has the two-row header too`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openFiles(page, [VCF]);
    expect(await bottom(page, '#vw-toolbar')).toBeLessThan(100);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.locator('#vw-more-btn').tap();
    await expect(page.locator('#vw-export-btn')).toBeInViewport(SEEN);
    expect((await page.locator('#vw-actions').boundingBox()).width).toBeLessThanOrEqual(400);
    await page.locator('#vw-find-btn').tap();
    await expect(page.locator('#vw-actions')).toBeHidden();
    await expect(page.locator('#vw-search')).toBeVisible();
  });
}

test('Ctrl+K and Ctrl+E open what they reach', async ({ page }) => {
  await openFiles(page, [VCF]);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('combobox', { name: 'Search the table, or type a command' })).toBeFocused();
  await page.keyboard.press('Enter'); // its first entry: search the table
  await expect(page.locator('#vw-search')).toBeFocused();
  await expect(page.locator('#vw-search')).toBeInViewport(SEEN);
  await page.keyboard.press('Control+e');
  await expect(page.locator('#vw-export-menu')).toBeInViewport(SEEN);
});

test('the page is as high as the window in sight, so the title row cannot slide under the address bar', async ({ page }) => {
  await openFiles(page, [VCF]);
  // This browser has no address bar that comes and goes, so look at the rule too
  expect(fs.readFileSync(path.resolve(__dirname, '..', '..', 'dist', 'web', 'views.css'), 'utf8')).toMatch(/^body \{ height: 100dvh !important; \}/m);
  await page.evaluate(() => window.scrollTo(0, 50));
  await page.locator('#vw-find-btn').tap();
  await page.locator('#vw-search').fill('chr1');
  expect(await page.locator('.vw-tabs').evaluate((e) => e.getBoundingClientRect().top)).toBe(0);
  expect(await page.evaluate(() => [document.body.offsetHeight === innerHeight, scrollY])).toEqual([true, 0]);
});

test('the start screen begins below the name, and is in the middle when there is room', async ({ page }) => {
  const places = () => page.evaluate(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect(), zone = document.getElementById('vw-drop-zone');
    const shown = [...zone.children].filter((e) => e.offsetHeight && getComputedStyle(e).position !== 'absolute').map((e) => e.getBoundingClientRect());
    return { name: box('.vw-start-brand').bottom, first: shown[0].top, below: zone.getBoundingClientRect().bottom - shown[shown.length - 1].bottom, scroll: zone.scrollTop };
  });
  await page.goto(WEB_URL);
  const small = await places();
  expect(small.scroll).toBe(0);
  expect(small.first).toBeGreaterThan(small.name);
  await page.setViewportSize({ width: 1280, height: 2000 });
  const large = await places();
  // in the middle: as much room above as below (the start table grows with
  // each format, so no fixed height)
  expect(large.first - large.name).toBeGreaterThan(250);
  expect(Math.abs((large.first - large.name) - large.below)).toBeLessThan(large.name + 60);
});

test('stats fit a phone: figures in two columns, and a block for each column', async ({ page }) => {
  await openFiles(page, [VCF]);
  await page.locator('[data-view="stats"]').first().tap();
  await expect(page.locator('.vw-column-stats')).toBeVisible();
  expect(await page.evaluate(() => [...document.querySelectorAll('.vw-stats *')].filter((e) => !e.closest('svg') && e.getBoundingClientRect().right > innerWidth + 1).length)).toBe(0);
  const pos = page.locator('.vw-column-stats tbody tr', { hasText: 'POS' });
  await expect(pos.locator('[data-label="Median"]')).toBeVisible();
  expect(await pos.locator('[data-label="Median"]').evaluate((e) => getComputedStyle(e, '::before').content)).toBe('"Median"');
});

test('one column\u2019s stats come up from below, and a tap on the table closes them', async ({ page }) => {
  await openFiles(page, [VCF]);
  await page.locator('#vw-content th .col-filter-icon').nth(1).tap();
  await page.getByText('Column stats', { exact: true }).first().tap();
  const sheet = page.locator('#vw-col-sidebar.open');
  await expect(sheet).toBeVisible();
  const box = await sheet.evaluate((e) => new Promise((r) => setTimeout(() => { const b = e.getBoundingClientRect(); r([b.left, Math.round(b.right) === innerWidth, b.top > innerHeight * 0.35]); }, 500)));
  expect(box).toEqual([0, true, true]);
  await page.touchscreen.tap(150, 250);
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('#vw-content tr.selected')).toHaveCount(0);
});

for (const name of ['sample.vcf', 'sample.narrowPeak', 'sample.gb', 'sample.fastq', 'sample.sam', 'sample.csv']) {
  test(`chart text can be read on a phone: ${name}`, async ({ page }) => {
    await page.goto(WEB_URL);
    await page.locator('#vw-file-input').setInputFiles(path.resolve(__dirname, '..', 'fixtures', name));
    await expect(page.locator('.vw-tab')).toHaveCount(1);
    await page.locator('[data-view="stats"]').first().tap();
    await expect(page.locator('.vw-chart-save').first()).toBeVisible();
    const sizes = await page.evaluate(() => [...document.querySelectorAll('.vw-stats svg[viewBox] text')].map((t) => {
      const svg = t.ownerSVGElement;
      return parseFloat(getComputedStyle(t).fontSize) * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    }));
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(10);
  });
}

test('scrolled to its right end, the table has room there and keeps the # heading', async ({ page }) => {
  await openFiles(page, [VCF]);
  await page.locator('.vw-table-wrap').evaluate((e) => { e.scrollLeft = 99999; });
  expect(await page.evaluate(() => {
    const corner = document.querySelector('.vw-table thead th').getBoundingClientRect();
    const last = document.querySelector('.vw-table tbody tr td:last-child');
    return [document.elementFromPoint(corner.left + 8, corner.top + 12).textContent.trim(), getComputedStyle(last).paddingRight, Math.round(corner.left)];
  })).toEqual(['#', '24px', 0]);
});
