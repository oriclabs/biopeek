// @ts-check
const { test, expect } = require('@playwright/test');
const {
  openViewer,
  loadFixture,
  getFormatBadge,
  getRecordCount,
  getTableHeaders,
  getCellText,
  getVisibleRowCount,
} = require('./helpers');

test.describe('File loading — format detection and parsing', () => {

  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('loads FASTA file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.fasta');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('fasta');

    const count = await getRecordCount(page);
    expect(count).toContain('3');

    const headers = await getTableHeaders(page);
    // FASTA typically has: id, description, sequence, length columns
    expect(headers.some(h => h.toLowerCase().includes('id') || h.toLowerCase().includes('name'))).toBeTruthy();
    expect(headers.some(h => h.toLowerCase().includes('seq') || h.toLowerCase().includes('sequence'))).toBeTruthy();
  });

  test('warns about a FASTA record only when it has no sequence or its ID is taken', async ({ page }) => {
    // One description far longer than the rest, and one sequence far shorter.
    const records = Array.from({ length: 8 }, (_, i) => `>s${i} gene ${i}\n${'ACGT'.repeat(50)}\n`);
    records.push(`>long ${'a description of many words '.repeat(6)}\n${'ACGT'.repeat(50)}\n`, '>MT small\nACGT\n');
    const load = (name, text) => page.locator('#vw-file-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await loadFixture(page, 'sample.fasta');
    await load('good.fasta', records.join(''));
    await expect(page.locator('#vw-file-tabs, body').first()).toContainText('good.fasta');
    await expect(page.locator('.row-anomaly')).toHaveCount(0);

    await load('bad.fasta', `${records.join('')}>empty\n>s0 again\nACGT\n`);
    await expect(page.locator('.row-anomaly')).toHaveCount(2);
  });

  test('warns about a FASTQ read only when its bases and qualities differ in length', async ({ page }) => {
    await loadFixture(page, 'sample.fastq');
    await expect(page.locator('.row-anomaly')).toHaveCount(0);
    await expect(page.locator('#vw-validation-panel')).toHaveCount(0);

    await page.locator('#vw-file-input').setInputFiles({
      name: 'short.fastq', mimeType: 'text/plain', buffer: Buffer.from('@good\nACGT\n+\nIIII\n@short\nACGT\n+\nIII\n'),
    });
    await expect(page.locator('.row-anomaly')).toHaveCount(1);
    await expect(page.locator('#vw-validation-panel')).toContainText('1 data anomalies');
  });

  test('loads FASTQ file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.fastq');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('fastq');

    const count = await getRecordCount(page);
    expect(count).toContain('3');

    const headers = await getTableHeaders(page);
    expect(headers.some(h => h.toLowerCase().includes('id') || h.toLowerCase().includes('name'))).toBeTruthy();
    expect(headers.some(h => h.toLowerCase().includes('seq') || h.toLowerCase().includes('sequence'))).toBeTruthy();
    expect(headers.some(h => h.toLowerCase().includes('qual') || h.toLowerCase().includes('quality'))).toBeTruthy();
  });

  test('loads VCF file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('vcf');

    const count = await getRecordCount(page);
    expect(count).toContain('5');

    const headers = await getTableHeaders(page);
    // VCF standard columns
    expect(headers).toEqual(expect.arrayContaining(
      expect.arrayContaining ? ['CHROM', 'POS', 'REF', 'ALT'].map(c =>
        expect.stringContaining(c)
      ) : []
    ));
    // Simpler check: at least CHROM and POS present
    const joinedHeaders = headers.join(' ').toUpperCase();
    expect(joinedHeaders).toContain('CHROM');
    expect(joinedHeaders).toContain('POS');

    // Spot check first row
    const rows = await getVisibleRowCount(page);
    expect(rows).toBe(5);
  });

  test('loads BED file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.bed');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('bed');

    const count = await getRecordCount(page);
    expect(count).toContain('5');

    const headers = await getTableHeaders(page);
    const joinedHeaders = headers.join(' ').toLowerCase();
    expect(joinedHeaders).toContain('chrom');
    expect(joinedHeaders).toContain('start');
    expect(joinedHeaders).toContain('end');
  });

  test('loads GFF file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.gff');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('gff');

    const count = await getRecordCount(page);
    expect(count).toContain('5');

    const headers = await getTableHeaders(page);
    const joinedHeaders = headers.join(' ').toLowerCase();
    expect(joinedHeaders).toContain('source');
    expect(joinedHeaders).toContain('type');
  });

  test('loads CSV file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.csv');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('csv');

    const count = await getRecordCount(page);
    expect(count).toContain('5');

    const headers = await getTableHeaders(page);
    expect(headers).toContain('gene_id');
    expect(headers).toContain('gene_name');
    expect(headers).toContain('chrom');
    expect(headers).toContain('expression');
  });

  test('loads TSV file with correct format and record count', async ({ page }) => {
    await loadFixture(page, 'sample.tsv');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('tsv');

    const count = await getRecordCount(page);
    expect(count).toContain('5');

    const headers = await getTableHeaders(page);
    expect(headers).toContain('id');
    expect(headers).toContain('chrom');
    expect(headers).toContain('gene');
    expect(headers).toContain('effect');
  });

  test('loads large CSV file (1000 rows) with pagination', async ({ page }) => {
    await loadFixture(page, 'sample_large.csv');

    const format = await getFormatBadge(page);
    expect(format.toLowerCase()).toBe('csv');

    const count = await getRecordCount(page);
    // The viewer groups thousands, so compare without separators.
    expect(count.replace(/,/g, '')).toContain('1000');

    // With pageSize=100 default, should show 100 rows
    const rows = await getVisibleRowCount(page);
    expect(rows).toBeLessThanOrEqual(100);
    expect(rows).toBeGreaterThan(0);
  });

});
