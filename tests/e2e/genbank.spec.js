// @ts-check
// GenBank and EMBL: a row per feature, record stats, the feature map
// (a ring for a circular record, a line otherwise) and the exports.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const { openViewer, loadFixture, switchView } = require('./helpers');

async function statValue(page, label) {
  const card = page.locator('.vw-stat-card', { has: page.locator('.vw-stat-label', { hasText: new RegExp('^' + label + '$') }) }).first();
  return (await card.locator('.vw-stat-value').textContent() || '').trim();
}

async function rowCells(page, rowText) {
  return (await page.locator('#vw-content tbody tr', { hasText: rowText }).first().locator('td').allTextContents()).map((t) => t.trim());
}

test.describe('GenBank and EMBL', () => {
  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  test('GenBank: a row per feature, with parts, strands and qualifiers', async ({ page }) => {
    await loadFixture(page, 'sample.gb');
    await expect(page.locator('#vw-format-chip')).toHaveText('GenBank');
    await expect(page.locator('#vw-content tbody tr')).toHaveCount(6);
    // A feature across the origin of the circular record: 560..600 then 1..30
    const ori = await rowCells(page, 'rep_origin');
    expect(ori).toEqual(expect.arrayContaining(['560', '30', '→ +', '71', 'ori', 'join(560..600,1..30)']));
    // A location over two lines, joined
    expect(await rowCells(page, 'misc_feature')).toEqual(expect.arrayContaining(['300', '380', '62', 'join(300..330,350..380)']));
    // complement() is the reverse strand; a qualifier over two lines is joined
    const prom = await rowCells(page, 'promoter');
    expect(prom).toEqual(expect.arrayContaining(['← -', 'lac promoter']));
    expect(prom.join(' ')).toContain('note=a promoter on the reverse strand');
    // A qualifier that comes twice: both values, without their quotes
    const cds = (await rowCells(page, 'CDS')).join(' ');
    expect(cds).toContain('GeneID:1001; UniProtKB/Swiss-Prot:P62593');
    await expect(page.locator('.vw-table thead th', { hasText: 'translation' })).toHaveCount(1);
  });

  test('GenBank: record stats and a circular map', async ({ page }) => {
    await loadFixture(page, 'sample.gb');
    await switchView(page, 'stats');
    expect(await statValue(page, 'Records')).toBe('1');
    expect(await statValue(page, 'Total length')).toMatch(/^600$/);
    expect(await statValue(page, 'Features')).toBe('5');
    expect(await statValue(page, 'Genes')).toBe('1');
    expect(await statValue(page, 'CDS')).toBe('1');
    expect(await statValue(page, 'GC %')).toBe('48.7');
    expect(await statValue(page, 'Topology')).toBe('circular');
    const map = page.locator('svg.vw-circular-map');
    await expect(map).toBeVisible();
    // Five features (not source), each an arc with a tooltip; labels for named ones
    await expect(map.locator('path')).toHaveCount(5);
    await expect(map.locator('path title').first()).toContainText('pTEST1:');
    await expect(map.locator('text', { hasText: 'ampR' }).first()).toBeVisible();
    await expect(map.locator('text', { hasText: 'pTEST1' })).toHaveCount(1);
  });

  test('EMBL: read the same way, with a linear map', async ({ page }) => {
    await loadFixture(page, 'sample.embl');
    await expect(page.locator('#vw-format-chip')).toHaveText('EMBL');
    await expect(page.locator('#vw-content tbody tr')).toHaveCount(3);
    expect(await rowCells(page, 'testB')).toEqual(expect.arrayContaining(['160', '230', '← -', '71', 'test protein B']));
    await switchView(page, 'stats');
    expect(await statValue(page, 'GC %')).toBe('47.1');
    expect(await statValue(page, 'Topology')).toBe('linear');
    const map = page.locator('svg.vw-feature-map').first();
    await expect(map).toBeVisible();
    await expect(page.locator('svg.vw-circular-map')).toHaveCount(0);
    await expect(map.locator('polygon')).toHaveCount(2);
  });

  test('a GenBank file under another name is known by its LOCUS line', async ({ page }) => {
    const path = require('path');
    const text = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.gb'));
    await page.locator('#vw-file-input').setInputFiles({ name: 'plasmid.txt', mimeType: 'text/plain', buffer: text });
    await expect(page.locator('#vw-format-chip')).toHaveText('GenBank');
  });

  test('exports the sequence as FASTA and the features as GFF3', async ({ page }) => {
    await loadFixture(page, 'sample.gb');
    for (const [label, check] of [
      ['Sequence as FASTA', (t) => {
        const lines = t.trim().split('\n');
        expect(lines[0]).toMatch(/^>pTEST1 Test plasmid pTEST1/);
        expect(lines.slice(1).join('')).toMatch(/^[ACGT]{600}$/);
      }],
      ['Features as GFF3', (t) => {
        expect(t).toContain('##gff-version 3');
        expect(t).toContain('##sequence-region pTEST1 1 600');
        // The split feature has a line per part; the CDS keeps its product
        expect(t).toMatch(/pTEST1\tGenBank\tmisc_feature\t300\t330\t/);
        expect(t).toMatch(/pTEST1\tGenBank\tmisc_feature\t350\t380\t/);
        expect(t).toMatch(/\tCDS\t10\t120\t\.\t\+\t\.\tID=f3;Name=ampR;product=beta-lactamase/);
      }],
    ]) {
      await page.locator('#vw-export-btn').click();
      const download = page.waitForEvent('download');
      await page.locator('#vw-export-menu div', { hasText: new RegExp('^' + label + '$') }).click();
      const d = await download;
      check(fs.readFileSync(await d.path(), 'utf8'));
    }
  });
});
