// Save menus: every chart as a PNG, a PNG twice as large, and (for charts
// drawn as SVG) an SVG with the theme's colours written in.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const { openViewer, loadFixture, setTheme } = require('./helpers');

const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
/** A PNG's width and height, from its header */
const size = (file) => { const b = fs.readFileSync(file); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
async function save(page, menuButton, item) {
  await menuButton.click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: item, exact: true }).click()]);
  return download;
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a Stats chart: PNG, a larger PNG, and SVG with its colours; the menu works by keyboard', async ({ page }) => {
  await setTheme(page, 'dark');
  await page.locator('#vw-file-input').setInputFiles([text('t.csv', 'g,a,b\nx,1,2\ny,2,4\nx,3,5\ny,4,9\nx,5,9\ny,6,13\n')]);
  await page.locator('#vw-view-stats').click();
  const card = page.locator('[data-chart="groups"]');
  const button = card.getByRole('button', { name: 'Save ▾' });
  const png = await save(page, button, 'PNG');
  expect(png.suggestedFilename()).toBe('box_plot_of_a_by_g.png');
  const large = await save(page, button, 'PNG, twice as large (for print)');
  expect(large.suggestedFilename()).toBe('box_plot_of_a_by_g_large.png');
  const [w2, h2] = size(await png.path()), [w4, h4] = size(await large.path());
  expect([w4, h4]).toEqual([2 * w2, 2 * h2]);
  const svg = fs.readFileSync(await (await save(page, button, 'SVG (to edit)')).path(), 'utf8');
  expect(svg).toContain('<svg');
  expect(svg).not.toContain('var(--');
  expect(svg).toMatch(/<rect width="100%" height="100%" fill="[^"]+"/);
  // Keyboard: Enter opens it on the first choice, Down moves, Escape closes
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'PNG', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'PNG, twice as large (for print)' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
});

test('a canvas plot (volcano) is drawn again at the larger size', async ({ page }) => {
  const rows = ['gene,baseMean,log2FoldChange,lfcSE,stat,pvalue,padj'];
  for (let i = 0; i < 60; i++) rows.push(`G${i},${100 + i},${(i % 7) - 3},0.2,1,${Math.pow(10, -(i % 9))},${Math.pow(10, -(i % 8))}`);
  await page.locator('#vw-file-input').setInputFiles([text('de.csv', rows.join('\n') + '\n')]);
  await page.locator('#vw-view-stats').click();
  const card = page.locator('.vw-stat-card', { hasText: 'Volcano Plot' });
  const [w2] = size(await (await save(page, card.getByRole('button', { name: 'Save ▾' }), 'PNG')).path());
  const [w4] = size(await (await save(page, card.getByRole('button', { name: 'Save ▾' }), 'PNG, twice as large (for print)')).path());
  expect(w4).toBe(2 * w2);
});

test('Tracks, the alignment and the tree save at both sizes; the tree as SVG too', async ({ page }) => {
  await page.locator('#vw-file-input').setInputFiles([text('a.aln', 'CLUSTAL W (1.83) multiple sequence alignment\n\n\nseq1      MKV-LAGDE\nseq2      MKI-LAGDE\n')]);
  await page.locator('#vw-view-align').click();
  const alnSave = page.getByRole('button', { name: 'Save what is in view as a picture' });
  const [a2] = size(await (await save(page, alnSave, 'PNG')).path());
  const [a4] = size(await (await save(page, alnSave, 'PNG, twice as large (for print)')).path());
  expect(a4).toBe(2 * a2);

  await page.locator('#vw-file-input').setInputFiles([text('t.nwk', '((A:1,B:2):1,C:3);\n')]);
  await page.locator('#vw-view-tree').click();
  const treeSave = page.getByRole('button', { name: 'Save the tree as SVG or as a PNG picture' });
  expect(fs.readFileSync(await (await save(page, treeSave, 'SVG (to edit)')).path(), 'utf8')).toContain('<svg');
  const [t2] = size(await (await save(page, treeSave, 'PNG')).path());
  const [t4] = size(await (await save(page, treeSave, 'PNG, twice as large (for print)')).path());
  expect(t4).toBe(2 * t2);

  await page.locator('#vw-file-input').setInputFiles([text('r.bed', 'chr1\t100\t500\tone\nchr1\t800\t900\ttwo\n')]);
  await page.locator('#vw-view-tracks').click();
  await expect(page.locator('.vw-tk-place')).not.toBeEmpty();
  const tkSave = page.getByRole('button', { name: 'Save the tracks as a picture' });
  const [k2, kh2] = size(await (await save(page, tkSave, 'PNG')).path());
  const [k4, kh4] = size(await (await save(page, tkSave, 'PNG, twice as large (for print)')).path());
  expect([k4, kh4]).toEqual([2 * k2, 2 * kh2]);
});
