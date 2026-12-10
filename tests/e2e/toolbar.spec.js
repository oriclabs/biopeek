// The toolbar fits the window, shows only what the current view can use,
// the start screen opens examples, and charts draw a whole ring.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, getRecordCount } = require('./helpers');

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
  const tableOnly = ['#vw-views-btn', '#vw-vcf-filter-btn', '#vw-coord-input'];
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
