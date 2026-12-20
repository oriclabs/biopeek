// Newick and Nexus trees in the Tree view. The figures are checked in
// tests/unit/tree.test.js and against Bio.Phylo in scripts/check-tree.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer, lowContrastText, setTheme } = require('./helpers');

const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const NWK = text('t.nwk', '((Homo_sapiens:0.1,Pan_troglodytes:0.12)99:0.3,(Mus_musculus:0.4,Rattus_norvegicus:0.38)g__Muridae:0.2,Gallus_gallus:0.9);\n');

async function open(page, file) {
  await page.locator('#vw-file-input').setInputFiles([file]);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a Newick tree: a row per node, its figures, and the Tree view', async ({ page }) => {
  await open(page, NWK);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(8);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText('Support values', { exact: true })).toBeVisible();
  await page.locator('#vw-view-tree').click();
  await expect(page.locator('.vw-tree-area svg .vw-tree-label')).toHaveCount(5);
  await expect(page.locator('.vw-tree-status')).toContainText('5 tips');
  await page.getByLabel('Find tips and inner nodes by name').fill('muridae');
  await expect(page.locator('.vw-tree-status')).toHaveText('1 inner node (with its clade) matches \u201cmuridae\u201d');
  await expect(page.locator('.vw-tree-hit')).toHaveCount(1);
  await page.getByLabel('Find tips and inner nodes by name').fill('homo');
  await expect(page.locator('.vw-tree-status')).toHaveText('1 tip matches \u201chomo\u201d');
  await page.locator('.vw-tree-label', { hasText: 'Gallus_gallus' }).click();
  await expect(page.locator('.vw-tree-status')).toHaveText('Gallus_gallus, branch 0.9, from the root 0.9');
  await page.getByLabel('Layout').selectOption('cladogram');
  await expect(page.locator('.vw-tree-scale')).toHaveCount(0);
});

test('a Nexus file with several trees: each can be shown', async ({ page }) => {
  await open(page, text('t.nex', '#NEXUS\nbegin trees;\ntranslate 1 a, 2 b, 3 c;\ntree one = ((1,2),3);\ntree two = (1,(2,3));\nend;\n'));
  await page.locator('#vw-view-tree').click();
  await expect(page.getByLabel('Tree', { exact: true })).toHaveValue('0');
  await page.getByLabel('Tree', { exact: true }).selectOption('1');
  await expect(page.locator('.vw-tree-status')).toContainText('two: 3 tips');
});

test('the Tree view reads well on dark and light, and saves as Newick', async ({ page }) => {
  await open(page, NWK);
  await page.locator('#vw-view-tree').click();
  for (const dark of [true, false]) {
    await setTheme(page, dark);
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  }
  await page.locator('#vw-export-btn').click();
  const wait = page.waitForEvent('download');
  await page.getByText('Trees as Newick').click();
  const d = await wait;
  expect(d.suggestedFilename()).toBe('t.nwk');
  expect(require('node:fs').readFileSync(await d.path(), 'utf8')).toBe('((Homo_sapiens:0.1,Pan_troglodytes:0.12)99:0.3,(Mus_musculus:0.4,Rattus_norvegicus:0.38)g__Muridae:0.2,Gallus_gallus:0.9);');
});
