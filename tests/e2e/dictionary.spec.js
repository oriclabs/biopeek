// Column headers say what each column means, with the file's own header
// definitions (a VCF's ##INFO, ##FILTER and ##FORMAT lines).
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, openDisplayMenu } = require('./helpers');

const titleOf = (page, name) => page.locator('.vw-table th').filter({ hasText: new RegExp('^' + name) }).first().getAttribute('title');

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('VCF headers carry the specification and the file\'s definitions', async ({ page }) => {
  const vcf = '##fileformat=VCFv4.2\n##INFO=<ID=DP,Number=1,Type=Integer,Description="Read depth">\n##FILTER=<ID=LowQual,Description="Quality below 50">\n##FORMAT=<ID=GT,Number=1,Type=String,Description="Genotype">\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tS1\nchr1\t100\t.\tA\tG\t60\tPASS\tDP=20\tGT\t0/1\nchr1\t200\t.\tC\tT\t20\tLowQual\tDP=5\tGT\t1/1\n';
  await page.locator('#vw-file-input').setInputFiles({ name: 'defs.vcf', mimeType: 'text/plain', buffer: Buffer.from(vcf) });
  await page.locator('#vw-format-chip').waitFor();
  expect(await titleOf(page, 'POS')).toContain('counted from 1');
  const filter = await titleOf(page, 'FILTER');
  expect(filter).toContain('PASS when every filter passed');
  expect(filter).toContain("This file's filters:\nLowQual: Quality below 50");
  expect(await titleOf(page, 'FORMAT')).toContain('GT: Genotype');
  await openDisplayMenu(page);
  await page.locator('#vw-info-btn').click();
  const th = page.locator('.vw-table th').filter({ hasText: /^INFO_DP/ }).first();
  expect(await th.getAttribute('title')).toMatch(/^DP: .+the file's ##INFO line/);
});

test('BED and GFF say how they count', async ({ page }) => {
  await loadFixture(page, 'sample.bed');
  expect(await titleOf(page, 'start')).toContain('counted from 0');
  await loadFixture(page, 'sample.gff');
  expect(await titleOf(page, 'start')).toContain('counted from 1');
});
