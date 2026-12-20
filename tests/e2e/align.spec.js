// Multiple sequence alignments in the Align view. The figures are checked
// in tests/unit/msa.test.js and against Biopython in scripts/check-msa.mjs.
const { test, expect } = require('@playwright/test');
const { openViewer, lowContrastText, setTheme } = require('./helpers');

const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const CLUSTAL = text('small.aln', 'CLUSTAL W (1.83) multiple sequence alignment\n\n\n' +
  'seq1      MKV-LAGDE\nseq2      MKI-LAGDE\nseq3      MKVQLSGDK\n          **: *:**:\n');

async function open(page, file) {
  await page.locator('#vw-file-input').setInputFiles([file]);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('a Clustal file: its table, its figures, and the Align view', async ({ page }) => {
  await open(page, CLUSTAL);
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(3);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText('Agrees with BioPeek\'s in every column')).toBeVisible();
  await page.locator('#vw-view-align').click();
  await expect(page.locator('.vw-msa-canvas')).toBeVisible();
  await expect(page.locator('.vw-msa-status')).toContainText('3 sequences, 9 columns');
  await page.getByLabel('Go to a column or a sequence').fill('6');
  await page.getByLabel('Go to a column or a sequence').press('Enter');
  await expect(page.locator('.vw-msa-status')).toContainText('Column 6: A 2, S 1; consensus A in 67%, Clustal mark :');
  await page.getByLabel('Go to a column or a sequence').fill('seq3');
  await page.getByLabel('Go to a column or a sequence').press('Enter');
  await expect(page.locator('.vw-msa-status')).toHaveText('seq3');
  await expect(page.getByLabel('Colour scheme')).toHaveValue('zappo');
  await page.getByLabel('Colour scheme').selectOption('taylor');
  // The key 0 comes back to it
  await page.locator('#vw-view-table').click();
  await page.keyboard.press('0');
  await expect(page.locator('.vw-msa-canvas')).toBeVisible();
  await expect(page.getByLabel('Colour scheme')).toHaveValue('taylor');
});

test('the Align view reads well on dark and light', async ({ page }) => {
  await open(page, CLUSTAL);
  await page.locator('#vw-view-align').click();
  for (const dark of [true, false]) {
    await setTheme(page, dark);
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  }
});

test('a Stockholm file shows its #=GC lines; an aligned FASTA gets the view, an unaligned one does not', async ({ page }) => {
  await open(page, text('s.sto', '# STOCKHOLM 1.0\n#=GF ID test\ns1  AC.GU\ns2  AC-GA\n#=GC SS_cons <<.>>\n//\n'));
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText('Stockholm ID')).toBeVisible();
  await page.locator('#vw-view-align').click();
  await expect(page.locator('.vw-msa-status')).toContainText('2 sequences, 5 columns');
  await page.locator('#vw-file-input').setInputFiles([text('a.fa', '>a\nAC-GT\n>b\nACTGT\n')]);
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await expect(page.locator('#vw-view-align')).toBeVisible();
  await page.locator('#vw-file-input').setInputFiles([text('b.fa', '>a\nACGT\n>b\nACGTT\n')]);
  await expect(page.locator('.vw-tab')).toHaveCount(3);
  await expect(page.locator('#vw-view-align')).toBeHidden();
});

test('an alignment saves as aligned FASTA', async ({ page }) => {
  await open(page, CLUSTAL);
  await page.locator('#vw-export-btn').click();
  const wait = page.waitForEvent('download');
  await page.getByText('Alignment as FASTA (gaps kept)').click();
  const d = await wait;
  const body = require('node:fs').readFileSync(await d.path(), 'utf8');
  expect(body).toBe('>seq1\nMKV-LAGDE\n>seq2\nMKI-LAGDE\n>seq3\nMKVQLSGDK');
});
