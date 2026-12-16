// @ts-check
// A VCF keeps FORMAT and its samples; the record drawer decodes the chosen
// sample's GT, DP, GQ and AD; and genome browser links go to the file's own
// assembly, or ask for it, with BED's coordinates moved to 1-based.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer, loadFixture, openDisplayMenu } = require('./helpers');

test('a VCF keeps its samples, set apart from the site fields', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'samples.vcf');
  const heads = await page.locator('.vw-table thead tr').first().locator('th').allTextContents();
  const names = heads.map((h) => h.replace(/[\u21C5\u25B2\u25BC\u2460-\u2468]/g, '').trim());
  expect(names).toEqual(expect.arrayContaining(['INFO', 'FORMAT', 'NA001', 'NA002']));
  await expect(page.locator('.vw-table thead th.vw-sample-start')).toHaveCount(1);
  await expect(page.locator('.vw-table thead th.vw-sample-start')).toContainText('FORMAT');
  // The record shorter than the header gets "." for its missing sample
  const last = page.locator('.vw-table tbody tr').nth(3);
  await expect(last).toContainText('0/0:12');
});

test('the record drawer decodes the chosen sample', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'samples.vcf');
  await openDisplayMenu(page);
  await page.locator('#vw-detail-toggle').click();
  await page.mouse.click(5, 5);
  await page.locator('.vw-table tbody tr').nth(1).click();
  const drawer = page.locator('.vw-detail-panel');
  await expect(drawer.locator('.vw-detail-section')).toHaveCount(2);
  await expect(drawer.locator('.vw-detail-section').first()).toContainText('Site');
  const gt = drawer.locator('.vw-vcf-sample-fields [data-key="GT"]');
  await expect(gt).toContainText('1|2 (het, two ALT alleles, T|G (phased))');
  await expect(drawer.locator('.vw-vcf-sample-fields [data-key="AD"]')).toContainText('C 2, T 9, G 11');
  await drawer.locator('#vw-vcf-sample').selectOption({ label: 'NA002' });
  await expect(gt).toContainText('0|0 (hom ref, C|C (phased))');
  // The choice is kept when stepping to the next record
  await drawer.getByRole('button', { name: 'Next record' }).click();
  await expect(page.locator('.vw-detail-panel #vw-vcf-sample')).toHaveValue('10');
  await expect(page.locator('.vw-detail-panel .vw-vcf-sample-fields [data-key="DP"]')).toContainText('missing');
});

test('exporting as VCF keeps the samples, and not an expanded INFO column', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'samples.vcf');
  await openDisplayMenu(page);
  await page.locator('#vw-info-btn').click();
  await page.locator('#vw-export-btn').click();
  const download = page.waitForEvent('download');
  await page.locator('#vw-export-menu div').filter({ hasText: 'Export as VCF' }).first().click();
  const file = await (await download).path();
  const lines = fs.readFileSync(String(file), 'utf8').split('\n');
  expect(lines[0]).toBe('#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tNA001\tNA002');
  expect(lines[1]).toBe('chr1\t1000\trs1\tA\tG\t50\tPASS\tDP=30\tGT:AD:DP:GQ\t0/1:10,12:22:99\t1/1:0,15:15:45');
  expect(lines[3]).toBe('chr2\t500\t.\tG\tA\t20.5\tLowQual\tDP=5\tGT:AD:DP:GQ\t./.:.:.:.\t0/1:3,2');
});

async function linksOpened(page) {
  await page.evaluate(() => {
    // @ts-ignore
    window.__opened = [];
    // @ts-ignore
    window.open = (url) => { window.__opened.push(url); return null; };
  });
}

test('a file that names its assembly links to it, BED start made 1-based', async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-asm-'));
  const file = path.join(dir, 'peaks.bed');
  fs.writeFileSync(file, 'track name=peaks db=hg19\nchr1\t1000\t5000\tp1\t10\t+\n');
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file);
  await page.waitForSelector('.vw-table tbody tr');
  await linksOpened(page);
  await page.locator('.vw-table tbody tr').first().locator('td').nth(2).click({ button: 'right' });
  await page.getByText('Open in UCSC Browser').click();
  await page.locator('.vw-table tbody tr').first().locator('td').nth(2).click({ button: 'right' });
  await page.getByText('View in Ensembl').click();
  // @ts-ignore
  const opened = await page.evaluate(() => window.__opened);
  expect(opened).toEqual([
    'https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg19&position=chr1%3A1001-5000',
    'https://grch37.ensembl.org/Homo_sapiens/Location/View?r=1%3A1001-5000',
  ]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a file that does not say asks once, and remembers the answer', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.vcf');
  await linksOpened(page);
  const cell = page.locator('.vw-table tbody tr').first().locator('td').nth(2);
  await cell.click({ button: 'right' });
  await page.getByText('Open in UCSC Browser').click();
  const ask = page.locator('dialog.vw-assembly-ask');
  await expect(ask).toBeVisible();
  await ask.locator('#vw-asm-pick').selectOption('mm39');
  await ask.getByRole('button', { name: 'Open link' }).click();
  await cell.click({ button: 'right' });
  await page.getByText('View in Ensembl').click();
  await expect(page.locator('dialog.vw-assembly-ask')).toHaveCount(0);
  // @ts-ignore
  const opened = await page.evaluate(() => window.__opened);
  expect(opened).toEqual([
    'https://genome.ucsc.edu/cgi-bin/hgTracks?db=mm39&position=chr1%3A10542-10542',
    'https://www.ensembl.org/Mus_musculus/Location/View?r=1%3A10542-10542',
  ]);
});
