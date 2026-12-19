// @ts-check
// A file too large to load whole is read a page at a time: Load All Records
// indexes where its records start, and each page is read from the file. Find
// in the whole file brings the records that match into a table of their own.
// The size at which this starts (450 MB) is set lower here, so the files
// made for the test (about 12 MB, in a temporary folder) are paged.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer } = require('./helpers');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { window.BIOPEEK_LOAD_WHOLE_LIMIT = 1024 * 1024; });
});

const N = 300000;
let dir;
const files = {};
test.beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-paged-'));
  const vcf = ['##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n'];
  for (let i = 0; i < N; i++) vcf.push(`chr${1 + (i % 22)}\t${1000 + i}\tid${i + 1}\tA\t${i % 1000 === 7 ? 'T' : 'G'}\t50\tPASS\t${i % 1000 === 7 ? 'GENE=NEEDLE' : 'GENE=hay'}\n`);
  files.vcf = path.join(dir, 'paged.vcf');
  fs.writeFileSync(files.vcf, vcf.join(''));
  const fq = [];
  for (let i = 0; i < 70000; i++) fq.push(`@read${i + 1} sample\nACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACGTACG\n+\nIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII\n`);
  files.fastq = path.join(dir, 'paged.fastq');
  fs.writeFileSync(files.fastq, fq.join(''));
  const csv = ['name,value,group\n'];
  for (let i = 0; i < 800000; i++) csv.push(`row${i + 1},${i},g${i % 5}\n`);
  files.csv = path.join(dir, 'paged.csv');
  fs.writeFileSync(files.csv, csv.join(''));
});
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function openPaged(page, file) {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file);
  await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
  await page.getByRole('button', { name: 'Load All Records' }).click();
  await expect(page.locator('#vw-paged-info')).toBeVisible({ timeout: 60000 });
}
const info = (page) => page.locator('#vw-paged-info');
const firstRow = (page) => page.evaluate(() => Array.from(document.querySelector('#vw-content tbody tr').children).map((td) => td.textContent.trim()));

test('a VCF too large to load whole is read a page at a time', async ({ page }) => {
  await openPaged(page, files.vcf);
  await expect(info(page)).toHaveText(/^Records 1–100 of 300,000, read from the file a page at a time/);
  expect((await firstRow(page)).slice(0, 4)).toEqual(['1', 'chr1', '1,000', 'id1']);
  await page.getByRole('button', { name: 'Next ▶' }).click();
  await expect(info(page)).toHaveText(/^Records 101–200 of 300,000/);
  expect((await firstRow(page))[3]).toBe('id101');
  await page.getByPlaceholder('Go to record').fill('123457');
  await page.getByPlaceholder('Go to record').press('Enter');
  // A page starts at a multiple of the page size, so 123,457 is on 123,401's
  await expect(info(page)).toHaveText(/^Records 123,401–123,500 of 300,000/);
  expect((await firstRow(page)).slice(0, 4)).toEqual(['123401', 'chr3', '124,400', 'id123401']);
  await page.getByRole('button', { name: 'Last ⏭' }).click();
  await expect(info(page)).toHaveText(/^Records 299,901–300,000 of 300,000/);
  await expect(page.locator('#vw-content tbody tr')).toHaveCount(100);
  await page.getByRole('button', { name: '⏮ First' }).click();
  await expect(info(page)).toHaveText(/^Records 1–100 of/);
});

test('find in the whole file shows every record that matches, as a table of its own', async ({ page }) => {
  await openPaged(page, files.vcf);
  await page.locator('#vw-search').fill('NEEDLE');
  await page.locator('#vw-search').press('Enter');
  await page.getByRole('button', { name: /Find “NEEDLE” in the whole file/ }).click();
  await expect(page.getByText('300 records containing “NEEDLE”, found in the whole of paged.vcf.')).toBeVisible({ timeout: 60000 });
  await page.locator('#vw-view-stats').click();
  const variants = page.locator('.vw-stat-card').filter({ has: page.locator('.vw-stat-label', { hasText: /^Variants$/ }) });
  await expect(variants.locator('.vw-stat-value')).toHaveText('300');
});

test('a FASTQ is paged by its four-line records', async ({ page }) => {
  await openPaged(page, files.fastq);
  await expect(info(page)).toHaveText(/of 70,000,/);
  await page.getByPlaceholder('Go to record').fill('50001');
  await page.getByPlaceholder('Go to record').press('Enter');
  await expect(info(page)).toHaveText(/^Records 50,001–50,100 of 70,000/);
  expect((await firstRow(page))[1]).toBe('read50001');
});

test('a CSV keeps its header on every page', async ({ page }) => {
  await openPaged(page, files.csv);
  await expect(info(page)).toHaveText(/of 800,000,/);
  await page.getByRole('button', { name: 'Last ⏭' }).click();
  await expect(info(page)).toHaveText(/^Records 799,901–800,000/);
  await expect(page.locator('#vw-content thead')).toContainText('value');
  expect((await firstRow(page)).slice(0, 2)).toEqual(['799901', 'row799901']);
});
