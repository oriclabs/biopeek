// @ts-check
// The BioLang console runs the bundled WASM (BioLang's slim "core" build).
// These run what the help page and the console's own hint suggest, plus the
// statistics and sequence calls a viewer user reaches for, so a build that
// leaves out something the console needs fails here.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const { loadFixture, switchView } = require('./helpers');

// The other specs open the viewer from file://, where a browser will not load
// the WASM glue (an ES module); the console needs the viewer served over HTTP.
const ROOT = path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp' };
let server;
let base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((resolve) => server.close(resolve)));

async function openViewer(page) {
  await page.goto(`${base}/viewer.html`, { waitUntil: 'domcontentloaded' });
}

async function run(page, code) {
  const input = page.locator('#vw-console-input');
  await input.fill(code);
  await input.press('Enter');
  const last = page.locator('#vw-console-output span').last();
  await expect(last).not.toHaveText('bl> ' + code, { timeout: 15000 });
  return { text: (await last.textContent()) || '', color: await last.evaluate((el) => el.style.color) };
}

test.describe('BioLang console', () => {
  test('runs table, statistics and sequence code on the loaded file', async ({ page }) => {
    await openViewer(page);
    // Loaded with CRLF line endings whatever the checkout has: a file saved on
    // Windows once left "\r" on the last column's name, so r.pvalue failed.
    const csv = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'sample.csv'), 'utf8').replace(/\r?\n/g, '\r\n');
    await page.locator('#vw-file-input').setInputFiles({ name: 'sample.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.waitForSelector('#vw-workspace.active', { timeout: 15000 });
    await page.waitForSelector('.vw-tab', { timeout: 10000 });
    await switchView(page, 'console');
    await expect(page.locator('#vw-console-output')).toContainText('rows into data', { timeout: 30000 });

    for (const [code, expected] of [
      ['data |> head(2) |> nrow()', '2'],
      ['nrow(data |> filter(|r| r.pvalue < 0.01)) > 0', 'true'],
      ['round(mean(col(data, "expression")), 3) > 0', 'true'],
      ['gc_content(dna("ATGCGC"))', '0.6666666666666666'],
      ['reverse_complement(dna("ATGC"))', 'DNA(GCAT)'],
      ['ttest([1, 2, 3, 4], [2, 3, 4, 5, 9]).pvalue < 1', 'true'],
    ]) {
      const result = await run(page, code);
      expect(result.text, code).toBe(expected);
      expect(result.color, code).not.toContain('red');
    }
  });

  test('a builtin this build leaves out is an ordinary error', async ({ page }) => {
    await openViewer(page);
    await loadFixture(page, 'sample.csv');
    await switchView(page, 'console');
    await expect(page.locator('#vw-console-output')).toContainText('rows into data', { timeout: 30000 });
    const result = await run(page, 'sc_qc_metrics(1)');
    expect(result.text).toContain('undefined');
    expect(result.color).toContain('red');
  });

  test('starter lines run on every format, and tables come back as tables with a chart', async ({ page }) => {
    await openViewer(page);
    for (const name of ['sample.vcf', 'sample.gff', 'sample.sam', 'sample.fastq', 'sample.fasta', 'sample.bed', 'sample.csv']) {
      await loadFixture(page, name);
      await switchView(page, 'console');
      await expect(page.locator('#vw-console-output')).toContainText('rows into data', { timeout: 30000 });
      const starters = page.getByRole('group', { name: 'Starter lines' }).getByRole('button');
      const n = await starters.count();
      expect(n, name).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < n; i++) {
        const before = await page.locator('#vw-console-output > *').count();
        await starters.nth(i).click();
        await expect.poll(() => page.locator('#vw-console-output > *').count(), { timeout: 15000 }).toBeGreaterThan(before + 1);
        const last = page.locator('#vw-console-output > *').last();
        const color = await last.evaluate((el) => el.style.color || '');
        expect(color, name + ': ' + (await starters.nth(i).textContent()) + ' gave ' + (await last.textContent())).not.toContain('red');
      }
      await page.locator('.vw-tab-close').first().click();
    }
  });

  test('filtered holds the rows the table shows; a result opens as a tab', async ({ page }) => {
    await openViewer(page);
    await loadFixture(page, 'sample.vcf');
    const total = await page.locator('.vw-table tbody tr').count();
    await page.locator('#vw-search').fill('chr1');
    await page.waitForTimeout(400);
    const shown = await page.locator('.vw-table tbody tr').count();
    expect(shown).toBeLessThan(total);
    await switchView(page, 'console');
    await expect(page.locator('#vw-console-output')).toContainText('into filtered', { timeout: 30000 });
    expect((await run(page, 'filtered |> nrow()')).text).toBe(String(shown));
    await page.locator('#vw-console-input').fill('data |> value_counts("CHROM")');
    await page.locator('#vw-console-input').press('Enter');
    const result = page.locator('.vw-console-result').last();
    await expect(result.locator('table th').first()).toHaveText('value');
    await result.getByRole('button', { name: 'Chart' }).click();
    await expect(result.locator('.vw-console-chart svg')).toBeVisible();
    await result.getByRole('button', { name: 'Open as a tab' }).click();
    await expect(page.locator('.vw-tab')).toHaveCount(2);
    await expect(page.locator('.vw-table thead')).toContainText('count');
  });
});
