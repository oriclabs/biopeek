// Genome tracks: the open files with positions, on one axis. What is worked
// out from the files is checked in tests/unit/tracks.test.js.
const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const { openViewer, loadFixture, lowContrastText, setTheme } = require('./helpers');

const BAM = path.join(__dirname, '..', 'fixtures', 'bam', 'many.bam');
const text = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
const vcf = (header = '') => text('v.vcf', `##fileformat=VCFv4.2\n${header}#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n` +
  '1\t30020\trs1\tA\tG\t5\tPASS\t.\n1\t30050\trs2\tAC\tA\t5\tPASS\t.\n1\t30090\t.\tA\tATTT\t5\tq10\t.\n');
const gff = text('g.gff3', '##gff-version 3\n#!genome-build toy1\n##sequence-region chr1 1 60000\n' +
  'chr1\tt\tgene\t30001\t31000\t.\t+\t.\tID=g1;Name=ABC1\nchr1\tt\tmRNA\t30001\t31000\t.\t+\t.\tID=t1;Parent=g1;Name=ABC1-201\n' +
  'chr1\tt\texon\t30001\t30200\t.\t+\t.\tParent=t1\nchr1\tt\texon\t30801\t31000\t.\t+\t.\tParent=t1\nchr2\tt\tgene\t500\t900\t.\t-\t.\tID=g2;Name=XYZ9\n');

async function openAll(page, list) {
  for (const [i, files] of list.entries()) {
    await page.locator('#vw-file-input').setInputFiles(files);
    await expect(page.locator('.vw-tab')).toHaveCount(i + 1);
  }
  await page.locator('#vw-view-tracks').click();
  await expect(page.locator('.vw-tk-place')).not.toBeEmpty();
}
const info = (page, name) => page.locator('.vw-tk-row').filter({ has: page.getByText(name, { exact: true }) }).locator('.vw-tk-info');
const place = (page) => page.locator('.vw-tk-place');
async function goTo(page, where) {
  await page.locator('.vw-tk-go').fill(where);
  await page.locator('.vw-tk-go').press('Enter');
}
/** Clicks a base's middle on a track, `y` pixels down. */
async function clickAt(page, name, share, y) {
  const canvas = page.locator('.vw-tk-row').filter({ has: page.getByText(name, { exact: true }) }).locator('canvas');
  const box = await canvas.boundingBox();
  await canvas.click({ position: { x: box.width * share, y } });
}

test.beforeEach(async ({ page }) => { await openViewer(page); });

test('files share one axis, each under its own name for the sequence', async ({ page }) => {
  await openAll(page, [[BAM], vcf('##reference=file:///d/hg19.fa\n##contig=<ID=1,length=61000>\n'), text('r.bed', 'chr1\t30010\t30150\tpeakA\n'), gff]);
  await goTo(page, '1:30,000-30.1k');
  await expect(place(page)).toContainText('chr1:30,000-30,100 (101 bp)');
  await expect(info(page, 'many.bam')).toContainText(/^Depth up to 5, \d+ reads$/); // samtools depth: 5 at most here
  await expect(info(page, 'v.vcf')).toContainText('Named 1 here. 3 variants');
  await expect(info(page, 'r.bed')).toContainText('1 record');
  await expect(page.locator('.vw-tk-asm')).toHaveText(['Assembly: toy1', 'Assembly: hg19.fa', 'Assembly not stated', 'Assembly: toy1']);
  await expect(page.locator('.vw-tk-notice')).toContainText('60,000 in many.bam, g.gff3; 61,000 in v.vcf');
  await goTo(page, 'chr2');
  await expect(info(page, 'v.vcf')).toHaveText('No chr2 in this file');
  await expect(page.locator('.vw-tk-notice')).toBeHidden();
});

test('a gene is found by name, and a click leads to its row', async ({ page }) => {
  await openAll(page, [text('r.bed', 'chr1\t1\t50\ta\n'), gff]);
  await page.locator('.vw-tk-go').pressSequentially('xy');
  await page.getByRole('option', { name: /XYZ9/ }).click();
  await expect(place(page)).toContainText('chr2:');
  await goTo(page, 'abc1');
  await expect(place(page)).toContainText('chr1:29,701-31,300');
  await expect(page.locator('.vw-tk-detail')).toContainText('ABC1 (gene), chr1:30,001-31,000, from g.gff3');
  await expect(info(page, 'g.gff3')).toHaveText('1 record'); // the transcript, with its exons
  await clickAt(page, 'g.gff3', 0.3, 6);
  await expect(page.locator('.vw-tk-detail')).toContainText('ABC1-201 (mRNA)');
  await page.getByRole('button', { name: 'Show in table' }).click();
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await expect(page.locator('.vw-detail-panel')).toContainText('Record #2');
  await page.locator('#vw-view-tracks').click();
  await goTo(page, 'no-such-gene');
  await expect(page.getByText('No region, gene or record called no-such-gene')).toBeVisible();
});

test('reads come through the index, and one can be opened in the table', async ({ page }) => {
  await openAll(page, [[BAM, BAM + '.bai']]);
  await goTo(page, 'chr2:20,000-20,050');
  await expect(info(page, 'many.bam')).toContainText(/^Depth up to \d+, \d+ reads?$/);
  await clickAt(page, 'many.bam', 0.5, 60);
  const what = await page.locator('.vw-tk-detail span').textContent();
  const name = what.split(',')[0];
  await page.getByRole('button', { name: 'Show in table' }).click();
  await expect(page.locator('.vw-detail-panel')).toContainText(name);
  await expect(page.locator('.vw-bam-bar')).toContainText('overlap chr2:');
});

test('the keyboard and the mouse move and zoom', async ({ page }) => {
  await openAll(page, [vcf('##contig=<ID=1,length=61000>\n')]);
  await goTo(page, '1:30,001-30,100');
  await page.locator('.vw-tk-area').focus();
  await page.keyboard.press('-');
  await expect(place(page)).toContainText('(200 bp)');
  await page.keyboard.press('+');
  await expect(place(page)).toContainText('(100 bp)');
  await page.keyboard.press('ArrowLeft');
  await expect(place(page)).toContainText('1:29,981-30,080');
  const canvas = page.locator('.vw-tk-row:not(.vw-tk-ruler):not(.vw-tk-refrow) canvas').first(), box = await canvas.boundingBox();
  await page.mouse.move(box.x + 100, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 100 + box.width / 2, box.y + 5, { steps: 3 });
  await page.mouse.up();
  await expect(place(page)).toContainText('1:29,931-30,030');
  await page.mouse.move(box.x + box.width / 2, box.y + 5);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Control');
  await expect(place(page)).not.toContainText('(100 bp)');
  await page.keyboard.press('Home');
});

test('signal, the picture, and files with no positions', async ({ page }) => {
  const rows = Array.from({ length: 40 }, (_, i) => `chr1\t${i * 10}\t${i * 10 + 10}\t${i - 20}`).join('\n');
  await openAll(page, [text('s.bedgraph', rows + '\n')]);
  await expect(info(page, 's.bedgraph')).toContainText('40 intervals, -20 to 19');
  await page.getByRole('button', { name: 'Save the tracks as a picture' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'PNG', exact: true }).click()]);
  expect(download.suggestedFilename()).toMatch(/^chr1.*\.png$/);
  expect(fs.readFileSync(await download.path()).subarray(1, 4).toString()).toBe('PNG');
  await loadFixture(page, 'sample.csv');
  await expect(page.locator('#vw-view-tracks')).toBeHidden();
  await page.keyboard.press('5');
  await expect(page.locator('.vw-tk')).toHaveCount(0);
});

test('a pixel over two intervals names both, with their own values', async ({ page }) => {
  // the boundary at 1,003 falls inside a pixel at any width of this view
  await openAll(page, [text('two.bedgraph', 'chr1\t0\t1003\t2\nchr1\t1003\t3000\t8\n')]);
  await goTo(page, 'chr1:1-3000');
  const row = page.locator('.vw-tk-row').filter({ has: page.getByText('two.bedgraph', { exact: true }) });
  const box = await row.locator('canvas').boundingBox(), tip = page.locator('.vw-tk-tip');
  const seen = [];
  const at = box.x + box.width * 1003 / 3000;
  for (let dx = -3; dx <= 3; dx++) {
    await page.mouse.move(at + dx, box.y + box.height / 2);
    if (await tip.isVisible()) seen.push(await tip.textContent());
  }
  expect(seen.some((s) => /of 2 intervals: 2 \(1\u20131,003\), 8 \(1,004\u20133,000\)/.test(s)), seen.join(' | ')).toBe(true);
  // away from the ends, one interval and its own value
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await expect(tip).toContainText(/^(Mean value|Value) 2 at /);
});

for (const dark of [true, false]) {
  test(`text contrast, ${dark ? 'dark' : 'light'} theme`, async ({ page }) => {
    await setTheme(page, dark);
    await openAll(page, [[BAM], vcf('##contig=<ID=1,length=61000>\n'), gff]);
    await page.locator('.vw-tk-go').pressSequentially('abc');
    await expect(page.locator('.vw-tk-option').first()).toBeVisible();
    await page.keyboard.press('ArrowDown');
    expect(await page.evaluate(lowContrastText)).toEqual([]);
  });
}

const bg = (name, v) => text(name, `chr1\t0\t100\t${v}\nchr1\t100\t200\t${v / 2}\n`);
const names = (page) => page.locator('.vw-tk-row .vw-tk-name').allTextContents();

test('tracks move, hide and come back, and keep their order between visits', async ({ page }) => {
  await openAll(page, [vcf(), text('r.bed', '1\t30010\t30150\tpeakA\n')]);
  expect(await names(page)).toEqual(['v.vcf', 'r.bed']);
  await page.getByRole('button', { name: 'Move r.bed up' }).click();
  expect(await names(page)).toEqual(['r.bed', 'v.vcf']);
  await expect(page.getByRole('button', { name: 'Move r.bed up' })).toBeFocused();
  await page.getByRole('button', { name: 'Hide v.vcf' }).click();
  await expect(page.locator('.vw-tk-row', { hasText: 'v.vcf' })).toBeHidden();
  await page.locator('#vw-view-table').click();
  await page.locator('#vw-view-tracks').click();
  expect(await names(page)).toEqual(['r.bed', 'v.vcf']);
  await expect(page.locator('.vw-tk-row', { hasText: 'v.vcf' })).toBeHidden();
  await page.getByRole('button', { name: 'Show the hidden tracks again' }).click();
  await expect(page.locator('.vw-tk-row', { hasText: 'v.vcf' })).toBeVisible();
  await page.getByLabel('Colour of r.bed').fill('#cc0000');
  await expect(page.getByLabel('Colour of r.bed')).toHaveValue('#cc0000');
});

test('signal tracks on one scale, when asked', async ({ page }) => {
  await openAll(page, [bg('a.bedgraph', 10), bg('b.bedgraph', 2)]);
  await goTo(page, 'chr1:1-200');
  await expect(info(page, 'b.bedgraph')).toContainText('0 to 2');
  await page.getByRole('button', { name: 'Draw every signal track on one value scale' }).click();
  await expect(info(page, 'b.bedgraph')).toContainText('scale 0 to 10, shared');
  await expect(page.getByRole('button', { name: 'Draw every signal track on one value scale' })).toHaveAttribute('aria-pressed', 'true');
});

test('a named region comes back from the list, and is drawn on the ruler', async ({ page }) => {
  await openAll(page, [vcf('##contig=<ID=1,length=61000>\n')]);
  await goTo(page, '1:30,001-30,100');
  await page.getByRole('button', { name: /Give the region shown a name/ }).click();
  await page.locator('dialog .vw-ask-field').fill('Promoter A');
  await page.locator('dialog').getByRole('button', { name: 'Name it' }).click();
  await expect(page.getByLabel('Named regions')).toContainText('Promoter A');
  await goTo(page, '1:1-100');
  await page.getByLabel('Named regions').selectOption({ label: 'Promoter A \u2013 1:30,001-30,100' });
  await expect(place(page)).toContainText('1:30,001-30,100');
  await page.getByRole('button', { name: "Forget the chosen region's name" }).click();
  await expect(page.getByLabel('Named regions')).toBeHidden();
});

test('an open FASTA is the reference: its bases at base zoom, and mismatches of reads without an MD tag', async ({ page }) => {
  const ref = 'ACGTACGTACGGTTAACCGGTTAAACCCGGGTTTAAACCCGGGTT';
  await openAll(page, [text('ref.fa', '>chr1 toy\n' + ref + '\n'),
    text('r.sam', `@SQ\tSN:chr1\tLN:${ref.length}\nq1\t0\tchr1\t1\t60\t12M\t*\t0\t0\tACGTACGTACGA\t*\n`)]);
  await goTo(page, 'chr1:1-30');
  await expect(page.locator('.vw-tk-refrow')).toBeVisible();
  await expect(info(page, 'r.sam')).toContainText('against the open reference');
  await expect(info(page, 'r.sam')).not.toContainText('no MD tag');
});

test('files that state different assemblies are said to before anything is read', async ({ page }) => {
  await openAll(page, [vcf('##reference=GRCh38\n'), text('a.gff3', '##gff-version 3\n#!genome-build GRCh37.p13\n1\tt\tgene\t30001\t31000\t.\t+\t.\tID=g1\n')]);
  await expect(page.locator('.vw-tk-asmnote')).toContainText('These files state different assemblies: GRCh38 (v.vcf); GRCh37.p13 (a.gff3)');
});
