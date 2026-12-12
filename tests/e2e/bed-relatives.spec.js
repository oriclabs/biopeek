// @ts-check
// bedGraph and ENCODE narrowPeak/broadPeak: detection, columns, stats and
// the position track; and the track for BED, GFF and VCF.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture, switchView } = require('./helpers');

async function statValue(page, label) {
  const card = page.locator('.vw-stat-card', { has: page.locator('.vw-stat-label', { hasText: new RegExp('^' + label + '$') }) }).first();
  return (await card.locator('.vw-stat-value').textContent() || '').trim();
}

test.describe('BED relatives', () => {
  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('bedGraph: named columns, value stats and a signal track', async ({ page }) => {
    await loadFixture(page, 'sample.bedgraph');
    await expect(page.locator('#vw-format-chip')).toHaveText('bedGraph');
    await expect(page.locator('.vw-table thead th')).toContainText(['chrom', 'start', 'end', 'value']);
    await switchView(page, 'stats');
    expect(await statValue(page, 'Intervals')).toBe('5');
    expect(await statValue(page, 'Total bp covered')).toMatch(/^4,?200$/);
    // (2.5×1000 + 10×2000 − 1.5×500 + 4×500 + 0×200) / 4200
    expect(await statValue(page, 'Mean value')).toBe('5.655');
    expect(await statValue(page, 'Min value')).toBe('-1.5');
    expect(await statValue(page, 'Max value')).toBe('10');
    const track = page.locator('.vw-stat-card', { hasText: 'Signal along Chromosomes' }).locator('svg.vw-position-track');
    await expect(track).toBeVisible();
    // chr1, chr2, chrX in that order
    await expect(track.locator('text')).toContainText(['chr1', 'chr2', 'chrX']);
    // The negative interval is drawn in red
    expect(await track.locator('rect[fill="#dc2626"]').count()).toBeGreaterThan(0);
  });

  test('narrowPeak: peak columns, widths, q-values and a peak track', async ({ page }) => {
    await loadFixture(page, 'sample.narrowPeak');
    await expect(page.locator('#vw-format-chip')).toHaveText('narrowPeak');
    await expect(page.locator('.vw-table thead th')).toContainText(['signalValue', 'pValue', 'qValue', 'peak']);
    await switchView(page, 'stats');
    expect(await statValue(page, 'Peaks')).toBe('4');
    expect(await statValue(page, 'Median width')).toBe('373');
    expect(await statValue(page, 'Mean signal')).toBe('83.7');
    expect(await statValue(page, 'q < 0.05')).toBe('2');
    await expect(page.locator('.vw-stat-card', { hasText: 'Peaks along Chromosomes' }).locator('svg.vw-position-track')).toBeVisible();
    await expect(page.locator('.vw-stat-card', { hasText: 'q-value Distribution' })).toBeVisible();
  });

  test('broadPeak is named and has no peak column', async ({ page }) => {
    await loadFixture(page, 'sample.broadPeak');
    await expect(page.locator('#vw-format-chip')).toHaveText('broadPeak');
    await expect(page.locator('.vw-table thead th', { hasText: /^peak/ })).toHaveCount(0);
  });

  test('a narrowPeak file with another name is known by its columns', async ({ page }) => {
    const fs = require('fs');
    const path = require('path');
    const text = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.narrowPeak'));
    await page.locator('#vw-file-input').setInputFiles({ name: 'peaks.txt', mimeType: 'text/plain', buffer: text });
    await expect(page.locator('#vw-format-chip')).toHaveText('narrowPeak');
  });

  test('plain BED, GFF and VCF get a position track too', async ({ page }) => {
    for (const [file, title] of [['sample.bed', 'Regions along Chromosomes'], ['sample.gff', 'Features along Chromosomes'], ['sample.vcf', 'Variants along Chromosomes']]) {
      await loadFixture(page, file);
      await switchView(page, 'stats');
      await expect(page.locator('.vw-stat-card', { hasText: title }).locator('svg.vw-position-track rect').first()).toBeVisible();
      await switchView(page, 'table');
    }
  });
});
