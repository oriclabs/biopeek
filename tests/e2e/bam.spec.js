// BAM files in the viewer: whole, large, damaged, and by region through the
// index. tests/unit/bam.test.js checks the decoding itself against samtools;
// tests/fixtures/make-bam.py made the files.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { openViewer, loadFixture, lowContrastText, setTheme } = require('./helpers');

const DIR = path.join(__dirname, '..', 'fixtures', 'bam');
const file = (name) => path.join(DIR, name);
const bytes = (name) => fs.readFileSync(file(name));
const asFile = (name, buffer) => ({ name, mimeType: 'application/octet-stream', buffer });
const many = JSON.parse(fs.readFileSync(file('many.json'), 'utf8'));

// many.bam's reads 17 times over: 102,850 reads, past the first 100,000.
// The header has its own block; samtools ends the file with an empty one.
function longBam() {
  const b = bytes('many.bam');
  const firstBlock = b.readUInt16LE(16) + 1;
  const reads = b.subarray(firstBlock, b.length - 28);
  return Buffer.concat([b.subarray(0, firstBlock), ...Array(17).fill(reads), b.subarray(b.length - 28)]);
}

const passed17 = (key) => 17 * many.flagstat['QC-passed reads'][key];

const chip = (page) => page.locator('#vw-count-chip');
const bar = (page) => page.locator('.vw-bam-bar');
async function goTo(page, place) {
  await page.locator('#vw-coord-input').fill(place);
  await page.keyboard.press('Enter');
}
async function exportAs(page, label) {
  await page.locator('#vw-export-btn').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#vw-export-menu').getByText(label, { exact: true }).click()]);
  return { name: download.suggestedFilename(), text: fs.readFileSync(await download.path(), 'utf8') };
}

test.describe('BAM', () => {
  test.beforeEach(async ({ page }) => { await openViewer(page); });

  test('opens in the SAM table, with its tags, and exports what samtools writes', async ({ page }) => {
    await loadFixture(page, 'bam/cases.bam');
    await expect(page.locator('#vw-format-chip')).toHaveText('BAM');
    await expect(chip(page)).toContainText('19 records');
    await expect(bar(page)).toHaveCount(0);
    const first = page.locator('tr[data-record-idx="0"]');
    await expect(first).toContainText('every_tag');
    await expect(page.locator('.vw-table thead')).toContainText('TAGS');

    const saved = await exportAs(page, 'Export as SAM');
    expect(saved.name).toBe('cases.sam');
    expect(saved.text).toBe(fs.readFileSync(file('cases.sam'), 'utf8'));

    await page.locator('#vw-view-raw').click();
    await expect(page.locator('.vw-raw')).toContainText('@SQ');
    await expect(page.locator('.vw-bam-note')).toContainText('written as SAM');
  });

  test('counts reads as samtools flagstat does', async ({ page }) => {
    await loadFixture(page, 'bam/many.bam');
    await page.locator('#vw-view-stats').click();
    const passed = many.flagstat['QC-passed reads'];
    const row = (name) => page.locator('.vw-bam-table tr').filter({ has: page.getByText(name, { exact: true }) }).locator('td').nth(1);
    await expect(row('Total')).toHaveText(passed.total.toLocaleString('en-US'));
    await expect(row('Secondary')).toHaveText(String(passed.secondary));
    await expect(row('Duplicates')).toHaveText(String(passed.duplicates));
    await expect(row('Mapped')).toHaveText(`${passed.mapped.toLocaleString('en-US')} (${passed['mapped %']}%)`);
    await expect(page.getByText('Alignments along Chromosomes')).toBeVisible();
  });

  test('with its index, a region is read from its place in the file', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles([file('many.bam.bai'), file('many.bam')]);
    await expect(page.locator('.vw-tab')).toHaveCount(1);
    await goTo(page, '1:30,000-30.1k'); // the file says chr1
    await expect(bar(page)).toContainText(`${many.regions['chr1:30000-30100'][0]} reads overlap chr1:30,000-30,100.`);
    await expect(page.locator('#vw-coord-input')).toHaveValue('chr1:30,000-30,100');
    await expect(chip(page)).toContainText(`${many.regions['chr1:30000-30100'][0]} of 6,050 records`);
    await goTo(page, 'chr9:5');
    await expect(page.getByText('This file has no sequence named chr9')).toBeVisible();
    await goTo(page, '');
    await expect(chip(page)).toContainText('6,050 records');
    await expect(bar(page)).toHaveCount(0);
  });

  test('the index can come later; one for another file is refused', async ({ page }) => {
    await loadFixture(page, 'bam/many.bam');
    await page.locator('#vw-file-input').setInputFiles({ name: 'many.bam.bai', mimeType: '', buffer: bytes('cases.bam.bai') }); // the same sequences
    await expect(page.getByText('This index is for another file')).toBeVisible();
    await page.locator('#vw-file-input').setInputFiles(file('many.bam.bai'));
    await expect(page.getByText('Index added to many.bam')).toBeVisible();
    await goTo(page, 'chr2:20000-20050');
    await expect(bar(page)).toContainText('8 reads overlap');
  });

  test('a large file opened alone asks once for its index', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles(asFile('long.bam', longBam()));
    const ask = page.getByRole('dialog', { name: 'Add the index for long.bam?' });
    await expect(ask).toBeVisible({ timeout: 30000 });
    const chooser = page.waitForEvent('filechooser');
    await ask.getByRole('button', { name: 'Choose index file' }).click();
    await (await chooser).setFiles(asFile('long.bai', bytes('many.bam.bai')));
    await expect(page.getByText('Index added to long.bam')).toBeVisible();

    // Don't ask again: kept for the next visit.
    await page.locator('#vw-file-input').setInputFiles(asFile('second.bam', longBam()));
    const again = page.getByRole('dialog', { name: 'Add the index for second.bam?' });
    await expect(again).toBeVisible({ timeout: 30000 });
    await again.getByLabel("Don't ask again").check();
    await again.getByRole('button', { name: 'Continue without' }).click();
    await page.reload();
    await page.locator('#vw-file-input').setInputFiles(asFile('third.bam', longBam()));
    await expect(bar(page)).toContainText('Add the .bai index', { timeout: 30000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a large file says it is partly loaded, and can be read in full', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles(asFile('long.bam', longBam()));
    const ask = page.getByRole('dialog', { name: 'Add the index for long.bam?' });
    await expect(ask).toBeVisible({ timeout: 30000 });
    await ask.getByRole('button', { name: 'Continue without' }).click();
    await expect(ask).toHaveCount(0);
    await expect(bar(page)).toContainText('Showing the first 100,000 reads', { timeout: 30000 });
    await expect(bar(page)).toContainText('Add the .bai index');
    await expect(page.locator('#vw-footer, .vw-footer').first()).toContainText('PREVIEW');
    await page.locator('#vw-view-stats').click();
    await expect(page.locator('.vw-stats')).toContainText('cover the 100,000 loaded reads');
    await expect(page.locator('.vw-bam-table')).toContainText('102,850'); // counted from the whole file
    // and the figures at the top become the whole file's, as flagstat gives them
    const card = (label) => page.locator('.vw-stat-card').filter({ has: page.locator('.vw-stat-label', { hasText: new RegExp('^' + label + '$') }) }).locator('.vw-stat-value');
    await expect(card('Alignments')).toHaveText('102850');
    await expect(card('Mapped')).toHaveText(String(passed17('mapped')));
    await expect(card('Paired')).toHaveCount(0); // flagstat's pairs are of primary reads; this file has secondary ones
    await expect(page.locator('.vw-stats')).toContainText("the read counts at the top, which are the whole file's");
    await page.getByRole('button', { name: 'Read up to 1,000,000' }).click();
    await expect(chip(page)).toContainText('102,850 records', { timeout: 30000 });
    await expect(bar(page)).toHaveCount(0);
  });

  test('empty, cut short, damaged and mislabelled files', async ({ page }) => {
    const input = page.locator('#vw-file-input');
    await input.setInputFiles(file('header-only.bam'));
    await expect(chip(page)).toContainText('0 records');

    const b = bytes('many.bam');
    await input.setInputFiles(asFile('cut.bam', b.subarray(0, 100000)));
    await expect(bar(page)).toContainText('This file is damaged: the file stops in the middle of a compressed block');
    await expect(bar(page)).toContainText('before that');
    await input.setInputFiles(asFile('no-end.bam', b.subarray(0, b.length - 28)));
    await expect(bar(page)).toContainText('no end marker');
    await expect(chip(page)).toContainText('6,050 records');

    await input.setInputFiles(asFile('zero.bam', Buffer.alloc(0)));
    await expect(page.getByText('Could not open this BAM file')).toBeVisible();
    await input.setInputFiles(asFile('text.bam', Buffer.from('not a bam at all\n')));
    await expect(page.getByText('Could not open this BAM file').last()).toBeVisible();
    await expect(page.locator('.vw-tab')).toHaveCount(3);
  });

  test('a BAM opens under another name; an index alone says what it needs', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles(asFile('reads.txt', bytes('cases.bam')));
    await expect(page.locator('#vw-format-chip')).toHaveText('BAM');
    await page.reload();
    await page.locator('#vw-file-input').setInputFiles(file('many.bam.bai'));
    await expect(page.getByText('An index without its BAM file')).toBeVisible();
  });

  for (const dark of [true, false]) {
    test(`text contrast, ${dark ? 'dark' : 'light'} theme`, async ({ page }) => {
      await setTheme(page, dark);
      await page.locator('#vw-file-input').setInputFiles([asFile('long.bam', longBam()), asFile('long.bam.bai', bytes('many.bam.bai'))]);
      await expect(bar(page)).toBeVisible({ timeout: 30000 });
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.locator('#vw-view-stats').click();
      await expect(page.locator('.vw-bam-table')).toBeVisible();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.locator('#vw-view-raw').click();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.locator('#vw-file-input').setInputFiles(asFile('cut.bam', bytes('many.bam').subarray(0, 100000)));
      await expect(bar(page)).toContainText('damaged');
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }
});

test('a bgzip VCF longer than one block opens', async ({ page }) => {
  await openViewer(page);
  await page.locator('#vw-file-input').setInputFiles(file('variants.vcf.gz'));
  await expect(chip(page)).toContainText('5,000 records');
});

test('a region shows the rows that overlap it, and an empty box every row', async ({ page }) => {
  await openViewer(page);
  const bed = 'chr1\t0\t100\ta\nchr1\t50\t5000\tb\nchr1\t6000\t7000\tc\nchr2\t0\t9000\td\n';
  await page.locator('#vw-file-input').setInputFiles({ name: 'r.bed', mimeType: 'text/plain', buffer: Buffer.from(bed) });
  await goTo(page, '1:1k-6,000');
  const rows = page.locator('tr[data-record-idx]');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('b');
  await goTo(page, 'chr2');
  await expect(rows).toContainText(['d']);
  await goTo(page, '');
  await expect(rows).toHaveCount(4);
});

test('merging SAM files keeps their header and tags', async ({ page }) => {
  await openViewer(page);
  const input = page.locator('#vw-file-input');
  const sam = (name) => ({ name: `${name}.sam`, mimeType: 'text/plain',
    buffer: Buffer.from(`@HD\tVN:1.6\n@SQ\tSN:chr1\tLN:1000\n@RG\tID:${name}\n${name}\t0\tchr1\t5\t60\t4M\t*\t0\t0\tACGT\tIIII\tRG:Z:${name}\n`) });
  await input.setInputFiles(sam('one'));
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await input.setInputFiles(sam('two'));
  await expect(page.locator('.vw-tab')).toHaveCount(2);
  await page.locator('#vw-merge-btn').click();
  await expect(page.locator('.vw-tab')).toHaveCount(3);
  await expect(chip(page)).toContainText('2 records');
  await expect(page.locator('.vw-table tbody')).toContainText('RG:Z:two');
  const saved = await exportAs(page, 'Export as SAM');
  expect(saved.text.split('\n').filter((l) => l.startsWith('@'))).toEqual(['@HD\tVN:1.6', '@SQ\tSN:chr1\tLN:1000', '@RG\tID:two', '@RG\tID:one']);
});
