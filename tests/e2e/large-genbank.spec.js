// @ts-check
// A GenBank file larger than BioPeek reads at first (50 MB) is shown from its
// start. Load Full File then reads the file itself, not again the part
// already read, or, when the file is too large to hold, says so instead of
// calling the part the whole file. The whole-file pass gives a GenBank
// file's figures, not a column table of 0 rows. The sizes are set lower
// here, so the file made for the test (about 700 KB) is read in part.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer } = require('./helpers');

const RECORDS = 40, GENES = 200, FEATURES = RECORDS * (GENES + 1);
const SAM_READS = 6000;
let dir, file, samFile;
test.beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'biopeek-gbff-'));
  const out = [];
  const seq = 'acgtacgtac';
  for (let r = 1; r <= RECORDS; r++) {
    const len = 3000;
    out.push(`LOCUS       REC${r}                  ${len} bp    DNA     linear   CON 01-JAN-2000\nDEFINITION  Test record ${r}.\nACCESSION   REC${r}\nVERSION     REC${r}.1\nFEATURES             Location/Qualifiers\n     source          1..${len}\n                     /organism="Test organism"\n`);
    for (let g = 0; g < GENES; g++) out.push(`     gene            ${10 + g * 10}..${15 + g * 10}\n                     /gene="g${r}_${g}"\n`);
    out.push('ORIGIN\n');
    for (let i = 1; i <= len; i += 60) out.push(`${String(i).padStart(9)} ${[seq, seq, seq, seq, seq, seq].join(' ')}\n`);
    out.push('//\n');
  }
  file = path.join(dir, 'large.gbff');
  fs.writeFileSync(file, out.join(''));
  // A SAM file: read in part, and paged when it is too large to hold
  const sam = ['@HD\tVN:1.6\tSO:coordinate\n@SQ\tSN:chr1\tLN:1000000\n'];
  for (let i = 0; i < SAM_READS; i++) sam.push(`r${i + 1}\t0\tchr1\t${100 + i}\t60\t50M\t*\t0\t0\t${'ACGTACGTAC'.repeat(5)}\t${'I'.repeat(50)}\n`);
  samFile = path.join(dir, 'large.sam');
  fs.writeFileSync(samFile, sam.join(''));
});
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

async function openInPart(page, loadWholeLimit, lines = 2000) {
  await page.addInitScript(([limit, n]) => {
    window.BIOPEEK_MAX_PREVIEW = 200 * 1024;
    window.BIOPEEK_MAX_PREVIEW_BYTES = 100 * 1024;
    window.BIOPEEK_MAX_PREVIEW_LINES = n;
    window.BIOPEEK_LOAD_WHOLE_LIMIT = limit;
  }, [loadWholeLimit, lines]);
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file);
  await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
}
const banner = (page) => page.locator('.vw-preview-banner').first();
const records = (page) => page.evaluate(() => document.body.innerText.match(/([0-9,]+) records/)[1]);

test('Load Full File reads the whole file, not again the part read first', async ({ page }) => {
  await openInPart(page, 100 * 1024 * 1024);
  // The banner says how much was read, not a line total of the part
  await expect(banner(page)).toContainText('lines of the first 200.0 KB of ');
  await expect(banner(page)).not.toContainText('total');
  await page.getByRole('button', { name: 'Load Full File' }).click();
  // Every feature, the source features too, is a row of the table
  await expect.poll(() => records(page), { timeout: 30000 }).toBe(FEATURES.toLocaleString('en-US'));
  await expect(page.locator('.vw-preview-banner')).toHaveCount(0);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText(/records loaded — stats above cover the whole file/)).toBeVisible();
});

test('a file read in part within the line limit still offers Load Full File', async ({ page }) => {
  // The first 200 KB hold fewer lines than the line limit: no line cut
  await openInPart(page, 100 * 1024 * 1024, 100000);
  await expect(banner(page)).toContainText('of the first 200.0 KB of ');
  await page.getByRole('button', { name: 'Load Full File' }).click();
  await expect.poll(() => records(page), { timeout: 30000 }).toBe(FEATURES.toLocaleString('en-US'));
  await expect(page.locator('.vw-preview-banner')).toHaveCount(0);
});

test('a whole read that fails keeps the preview and Load Full File, also after another view', async ({ page }) => {
  await openInPart(page, 100 * 1024 * 1024);
  const shown = await records(page);
  // The next read of the file fails
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function () {
      FileReader.prototype.readAsText = read;
      setTimeout(() => { if (this.onerror) this.onerror(new ProgressEvent('error')); }, 0);
    };
  });
  await page.getByRole('button', { name: 'Load Full File' }).click();
  await expect(page.getByText(/Could not read the whole file/)).toBeVisible();
  expect(await records(page)).toBe(shown);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText(/Partial Load \(first 200\.0 KB of /)).toBeVisible();
  await page.locator('#vw-view-table').click();
  await expect(banner(page)).toContainText('preview mode');
  // Tried again, it reads the whole file
  await page.getByRole('button', { name: 'Load Full File' }).click();
  await expect.poll(() => records(page), { timeout: 30000 }).toBe(FEATURES.toLocaleString('en-US'));
});

test('a file paged after being read in part shows only the paged banner', async ({ page }) => {
  await page.addInitScript(() => {
    window.BIOPEEK_MAX_PREVIEW = 200 * 1024;
    window.BIOPEEK_MAX_PREVIEW_BYTES = 100 * 1024;
    window.BIOPEEK_MAX_PREVIEW_LINES = 500;
    window.BIOPEEK_LOAD_WHOLE_LIMIT = 300 * 1024;
  });
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(samFile);
  await page.waitForSelector('#vw-workspace.active', { timeout: 30000 });
  await expect(banner(page)).toContainText('Load Full File reads it a page at a time');
  await page.getByRole('button', { name: 'Load Full File' }).click();
  await expect(page.locator('#vw-paged-info')).toContainText(`of ${SAM_READS.toLocaleString('en-US')}`, { timeout: 30000 });
  await expect(page.getByText('preview mode')).toHaveCount(0);
  await expect(page.locator('.vw-preview-banner')).toHaveCount(1);
});

test('a GenBank file too large to hold says so, and its whole-file figures are not a table of 0 rows', async ({ page }) => {
  await openInPart(page, 300 * 1024);
  await expect(banner(page)).toContainText('too large to load whole in a browser');
  await expect(page.getByRole('button', { name: 'Load Full File' })).toBeHidden();
  const shown = await records(page);
  expect(Number(shown.replace(/,/g, ''))).toBeLessThan(FEATURES);
  await page.locator('#vw-view-stats').click();
  await expect(page.getByText(/Partial Load \(first 200\.0 KB of /)).toBeVisible();
  await page.getByRole('button', { name: 'Compute Full-File Stats' }).click();
  await expect(page.locator('.vw-fullstats-note')).toContainText('Whole file read', { timeout: 30000 });
  await expect(page.getByText(/0 total rows/)).toHaveCount(0);
  // The cards count every feature in the whole file (source features are
  // the records themselves, and are not counted as features)
  await expect(page.locator('.vw-stat-card', { hasText: /^\s*Features/i }).first()).toContainText(String(RECORDS * GENES));
  await expect(page.locator('.vw-stat-card', { hasText: /^\s*Records/i }).first()).toContainText(String(RECORDS));
});
