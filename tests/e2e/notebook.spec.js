// Export, then BioLang notebook (.bln): a version 1 notebook that reads the
// file by name, gives the records the table shows and works the figures out
// again. scripts/check-notebooks.mjs runs the cells of these notebooks in
// BioLang's full WASM build.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');

const OUT = process.env.BIOPEEK_NOTEBOOKS || '';

async function notebook(page, as) {
  await page.locator('#vw-export-btn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#vw-export-menu div').filter({ hasText: 'BioLang notebook (.bln)' }).click()]);
  const text = fs.readFileSync(await download.path(), 'utf8');
  if (OUT && as) fs.writeFileSync(path.join(OUT, as), text);
  return { name: download.suggestedFilename(), text };
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

for (const name of ['sample.vcf', 'sample.csv', 'sample.fasta', 'sample.fastq', 'sample.gff', 'sample.sam', 'sample.bed', 'sample.tsv']) {
  test(`${name}: a version 1 notebook with the file's SHA-256`, async ({ page }) => {
    await loadFixture(page, name);
    const { name: saved, text } = await notebook(page, name + '.bln');
    expect(saved).toBe(name.replace(/\.[^.]+$/, '') + '.bln');
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'fixtures', name))).digest('hex');
    expect(text.startsWith('---\nbln: 1\n')).toBe(true);
    expect(text).toContain('SHA-256 `' + sha + '`');
    // key: value lines only, as BioLang 1.9 reads front matter too
    const front = text.split('\n---\n')[0].split('\n').slice(1);
    for (const line of front) expect(line).toMatch(/^[a-z]+: \S/);
    expect(text).toContain('```bl\n# The records BioPeek shows for ' + name);
    expect(text).toContain('## BioPeek\'s figures');
  });
}

test('a filtered and sorted table gives the same records in the notebook', async ({ page }) => {
  await loadFixture(page, 'sample.vcf');
  await page.locator('#vw-search').fill('chr1');
  await page.waitForTimeout(400);
  const shown = await page.locator('.vw-table tbody tr').count();
  const { text } = await notebook(page);
  // INFO is not in read_vcf's records, so a search over every column cannot be written in BioLang
  expect(text).toContain(`The table showed ${shown} of 5 records, with its filters, search and order. This cell cannot give exactly the same ones`);
  await page.locator('#vw-search').fill('');
  await loadFixture(page, 'sample.csv');
  await page.locator('#vw-search').fill('chr17');
  await page.waitForTimeout(400);
  const kept = await page.locator('.vw-table tbody tr').count();
  await page.locator('.vw-table th').filter({ hasText: /^expression/ }).click();
  const csv = await notebook(page, 'sample.csv.filtered.bln');
  expect(csv.text).toContain(`The table showed ${kept} of 5 records, with its filters, search and order. This cell gives the same ones, in the same order.`);
  expect(csv.text).toMatch(/\|> filter\(/);
  expect(csv.text).toMatch(/\|> sort_by\(/);
});

test('Ctrl+K lists the notebook', async ({ page }) => {
  await loadFixture(page, 'sample.bed');
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('notebook');
  await expect(page.getByRole('option').nth(1)).toContainText('BioLang notebook');
});
