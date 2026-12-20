// @ts-check
// Compute Full-File Stats draws the charts and the variant counts again from
// the whole file, not from the preview, and says so in each chart's title.
// A compressed file is read through its decompressor. The files are made
// here, in a temporary folder, and removed afterwards.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { openViewer } = require('./helpers');

// 300,000 records (about 12 MB, over the 10 MB at which a file opens as a
// preview): every third an insertion, the others A>G (transition) and A>C
// (transversion) in turn, over 22 chromosomes.
const RECORDS = 300000;
const HEADER = '##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n';
function vcfText() {
  const parts = [HEADER];
  for (let i = 0; i < RECORDS; i++) {
    const alt = i % 3 === 0 ? 'AT' : i % 3 === 1 ? 'C' : 'G';
    parts.push(`chr${1 + (i % 22)}\t${1000 + i * 10}\trs${i}\tA\t${alt}\t50\tPASS\tDP=${i % 500}\n`);
  }
  return parts.join('');
}

let dir, plain, gz;
test.beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-whole-'));
  const text = vcfText();
  plain = path.join(dir, 'many.vcf');
  gz = path.join(dir, 'many.vcf.gz');
  fs.writeFileSync(plain, text);
  fs.writeFileSync(gz, zlib.gzipSync(text, { level: 1 }));
});
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function card(page, label) {
  const c = page.locator('.vw-stat-card').filter({ has: page.locator('.vw-stat-label', { hasText: new RegExp('^' + label + '$') }) });
  return (await c.locator('.vw-stat-value').first().textContent()).trim();
}

async function computeWhole(page, file) {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file);
  await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
  if (file.endsWith('.gz')) {
    // Counting the rest of a compressed file runs first
    await expect(page.getByText(/Counting the rest/)).toHaveCount(0, { timeout: 60000 });
  }
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText(/^Variants by Chromosome \(first [0-9,]+ records\)$/)).toBeVisible();
  await page.getByRole('button', { name: 'Compute Full-File Stats' }).click();
  await expect(page.getByText('Variants by Chromosome (whole file)')).toBeVisible({ timeout: 60000 });
}

for (const kind of ['plain', 'gzip']) {
  test(`a ${kind} VCF's charts and counts come from the whole file once computed`, async ({ page }) => {
    await computeWhole(page, kind === 'plain' ? plain : gz);
    await expect(page.getByText('Variant Types (whole file)')).toBeVisible();
    await expect(page.getByText('Variants along Chromosomes (whole file)')).toBeVisible();
    expect(await card(page, 'Variants')).toBe(String(RECORDS));
    expect(await card(page, 'SNPs')).toBe(String(RECORDS * 2 / 3));
    expect(await card(page, 'Indels')).toBe(String(RECORDS / 3));
    expect(await card(page, 'Ti/Tv ratio')).toBe('1.00');
    expect(await card(page, 'Chromosomes')).toBe('22');
    // Every record is on the position track: its bins add up to all of them
    const titles = await page.locator('.vw-position-track title').allTextContents();
    const placed = titles.reduce((n, t) => n + Number((t.match(/— ([0-9,]+) variants/) || [0, '0'])[1].replace(/,/g, '')), 0);
    expect(placed).toBe(RECORDS);
    // The per-column table covers every row too
    await expect(page.getByText(`Full-File Stats — ${RECORDS.toLocaleString('en-US')} total rows`)).toBeVisible();
  });
}

test('the card says which charts cover the whole file', async ({ page }) => {
  await computeWhole(page, plain);
  await expect(page.getByText(/the figures above and the charts that say so cover the whole file/)).toBeVisible();
});
