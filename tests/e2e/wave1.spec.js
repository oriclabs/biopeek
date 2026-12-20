// Wave 1: what a figure means, a chart's bar opening its rows, VCF
// annotations and quick filters, plots for recognised tables, and Sanger
// trace files.
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { openDisplayMenu } = require('./helpers');

const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });

async function open(page, one) {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles(one);
  await expect(page.locator('.vw-tab')).toHaveCount(1);
}

test('a figure says what it is, how it is worked out and what it was checked against', async ({ page }) => {
  await open(page, file('a.fasta', '>a\nACGTACGTNN\n>b\nGGGCCC\n'));
  await page.locator('#vw-view-stats').click();
  const about = page.getByRole('button', { name: 'About Sequences' });
  await expect(about).toHaveAttribute('aria-expanded', 'false');
  await about.click();
  await expect(about).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('#' + await about.getAttribute('aria-controls'));
  await expect(panel).toContainText('What');
  await expect(panel).toContainText('Agrees with');
  await expect(panel).toContainText('seqkit');
  await expect(panel).toContainText('Covers');
  await about.click();
  await expect(panel).toBeHidden();
  // a chart has one too, beside its Save PNG
  await expect(page.getByRole('button', { name: 'About Length Distribution' })).toBeVisible();
});

test('a bar of a chart opens its rows in the table, and goes back', async ({ page }) => {
  const rows = ['name,score'];
  for (let i = 0; i < 40; i++) rows.push(`g${i},${i < 30 ? 1 : 100}`);
  await open(page, file('scores.csv', rows.join('\n') + '\n'));
  await page.locator('#vw-view-stats').click();
  const bars = page.locator('.vw-pickable');
  await expect(bars.first()).toBeVisible();
  // the tallest bar holds the 30 scores of 1
  const first = bars.first();
  await expect(first).toHaveAttribute('role', 'button');
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#vw-view-table')).toHaveClass(/active/);
  await expect(page.locator('.vw-picked-bar')).toContainText('30 rows');
  await page.getByRole('button', { name: 'Back to the stats' }).click();
  await expect(page.locator('#vw-view-stats')).toHaveClass(/active/);
});

const VCF = [
  '##fileformat=VCFv4.2',
  '##INFO=<ID=CSQ,Number=.,Type=String,Description="Consequence annotations from Ensembl VEP. Format: Allele|Consequence|IMPACT|SYMBOL|Gene|Feature_type|Feature|BIOTYPE|EXON|INTRON|HGVSc|HGVSp">',
  '##INFO=<ID=CLNSIG,Number=.,Type=String,Description="Clinical significance">',
  '##INFO=<ID=DP,Number=1,Type=Integer,Description="Depth">',
  '##INFO=<ID=AF,Number=A,Type=Float,Description="Allele frequency">',
  '##FORMAT=<ID=GT,Number=1,Type=String,Description="Genotype">',
  '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tS1\tS2',
  '17\t100\t.\tC\tT\t50\tPASS\tDP=30;AF=0.5;CLNSIG=Pathogenic;CSQ=T|intron_variant|MODIFIER|TP53|E1|Transcript|T1|pc||1/2||,T|stop_gained|HIGH|TP53|E1|Transcript|T2|pc|3/9||T2:c.1C>T|P2:p.Arg1Ter\tGT\t0/1\t0/0',
  '17\t200\t.\tAT\tA\t12\tLowQual\tDP=.;AF=0.1,0.2;CLNSIG=Benign;CSQ=-|frameshift_variant|HIGH|BRCA1|E2|Transcript|T3|pc|2/5||c.2del|p.X\tGT\t1/1\t0/1',
  '17\t300\t.\tG\tA\t99\tPASS\tDP=12;CLNSIG=Likely_pathogenic;CSQ=A|synonymous_variant|LOW|BRCA1|E2|Transcript|T3|pc|4/5||c.3G>A|p.=\tGT\t0/0\t1/1',
].join('\n') + '\n';

test('quick filters narrow a VCF, and Expand INFO gives each record its most severe annotation', async ({ page }) => {
  await open(page, file('ann.vcf', VCF));
  const chip = (name) => page.locator('.vw-quick-bar').getByRole('button', { name, exact: true });
  const shown = page.locator('#vw-count-chip');
  await expect(chip('High impact')).toBeVisible();
  await expect(chip('Pathogenic')).toBeVisible();
  await chip('PASS').click();
  await expect(chip('PASS')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
  await chip('High impact').click();
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(1);
  await page.locator('.vw-quick-bar').getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(3);
  await chip('Pathogenic').click(); // Pathogenic and Likely_pathogenic
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(2);
  await page.locator('.vw-quick-bar').getByRole('button', { name: 'Clear' }).click();
  await page.getByLabel('Sample').selectOption({ label: 'S2' });
  await page.getByLabel('Genotype').selectOption('het');
  await expect(page.locator('.vw-table tbody tr')).toHaveCount(1);
  await expect(page.locator('.vw-table tbody tr')).toContainText('200');
  await page.getByLabel('Sample').selectOption({ label: 'Any sample' });
  await expect(shown).toBeVisible();

  await openDisplayMenu(page);
  await page.locator('#vw-info-btn').click();
  const head = page.locator('.vw-table thead');
  for (const name of ['INFO_DP', 'INFO_AF', 'Gene', 'Consequence', 'Impact', 'HGVS.c', 'HGVS.p', 'Annotations']) await expect(head).toContainText(name);
  const first = page.locator('.vw-table tbody tr').first();
  await expect(first).toContainText('stop_gained');
  await expect(first).toContainText('T2:c.1C>T');
  // . and a list for each allele stay as written
  await expect(page.locator('.vw-table tbody tr').nth(1)).toContainText('0.1,0.2');
  // a second time adds nothing
  await openDisplayMenu(page);
  await page.locator('#vw-info-btn').click();
  await expect(page.getByRole('status').filter({ hasText: 'INFO is already in columns' })).toBeVisible();
});

test('differential expression results get a volcano and an MA plot, with thresholds to change', async ({ page }) => {
  const rows = ['"","baseMean","log2FoldChange","lfcSE","stat","pvalue","padj"'];
  const genes = [['UP1', 500, 3, 1e-20], ['UP2', 80, 1.5, 0.001], ['DN1', 300, -2.5, 1e-8], ['NS1', 50, 0.2, 0.6], ['NS2', 60, 0.8, 0.01], ['NA1', 0, 'NA', 'NA']];
  genes.forEach(([g, m, l, p]) => rows.push(`"${g}",${m},${l},0.1,1,${p},${p}`));
  await open(page, file('de.csv', rows.join('\n') + '\n'));
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-recognised')).toContainText('differential expression');
  const volcano = page.locator('.vw-stat-card', { hasText: 'Volcano Plot' });
  await expect(volcano.locator('canvas')).toBeVisible();
  const figure = (card, label) => card.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  await expect(figure(volcano, 'Up')).toHaveText('2');
  await expect(figure(volcano, 'Down')).toHaveText('1');
  await expect(figure(volcano, 'Left out')).toHaveText('1');
  await page.getByLabel('|log2 fold change| at least').fill('2');
  await page.getByLabel('|log2 fold change| at least').press('Enter');
  await expect(figure(page.locator('.vw-stat-card', { hasText: 'Volcano Plot' }), 'Up')).toHaveText('1');
  await expect(page.locator('.vw-stat-card', { hasText: 'MA Plot' }).locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Not this kind of table' }).click();
  await expect(page.locator('.vw-recognised')).toHaveCount(0);
});

// A small ABIF file, as tests/unit/abif.test.js builds it
function abif(entries) {
  const data = [], dir = [];
  let at = 34;
  for (const [name, num, type, size, bytes] of entries) {
    const e = Buffer.alloc(28);
    e.write(name, 0, 'latin1'); e.writeInt32BE(num, 4); e.writeInt16BE(type, 8); e.writeInt16BE(size, 10);
    e.writeInt32BE(bytes.length / size, 12); e.writeInt32BE(bytes.length, 16);
    if (bytes.length <= 4) Buffer.from(bytes).copy(e, 20); else { e.writeInt32BE(at, 20); data.push(Buffer.from(bytes)); at += bytes.length; }
    dir.push(e);
  }
  const head = Buffer.alloc(34);
  head.write('ABIF', 0, 'latin1'); head.writeInt16BE(101, 4); head.writeInt32BE(entries.length, 18); head.writeInt32BE(at, 26);
  return Buffer.concat([head, ...data, ...dir]);
}
const shorts = (list) => { const b = Buffer.alloc(list.length * 2); list.forEach((x, i) => b.writeInt16BE(x, i * 2)); return b; };

test('a Sanger trace opens in the Trace view, with its read in the table and as FASTQ', async ({ page }) => {
  const seq = 'TTGACCATGGCATTACGGATCCAGTACGTA', n = seq.length, points = n * 12 + 20;
  const q = Array.from({ length: n }, (_, i) => (i < 3 || i > n - 4 ? 8 : 40));
  const trace = (base) => shorts(Array.from({ length: points }, (_, p) => { const b = Math.round((p - 10) / 12); return seq[b] === base && Math.abs(p - 10 - b * 12) < 4 ? 900 : 20; }));
  const buffer = abif([
    ['PBAS', 2, 2, 1, Buffer.from(seq, 'latin1')], ['PCON', 2, 2, 1, Buffer.from(q)], ['PLOC', 2, 4, 2, shorts(Array.from({ length: n }, (_, i) => 10 + i * 12))],
    ['FWO_', 1, 2, 1, Buffer.from('GATC', 'latin1')], ['DATA', 9, 4, 2, trace('G')], ['DATA', 10, 4, 2, trace('A')], ['DATA', 11, 4, 2, trace('T')], ['DATA', 12, 4, 2, trace('C')],
    ['SMPL', 1, 18, 1, Buffer.from('\x06clone7', 'latin1')],
  ]);
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles({ name: 'clone7.ab1', mimeType: 'application/octet-stream', buffer });
  await expect(page.locator('#vw-view-trace')).toBeVisible();
  await expect(page.locator('#vw-view-trace')).toHaveClass(/active/);
  await expect(page.locator('.vw-trace-canvas')).toBeVisible();
  await expect(page.locator('.vw-trace-legend')).toContainText('trimming drops');
  await page.getByLabel('Find a base number or a sequence').fill('GGATCC');
  await page.getByLabel('Find a base number or a sequence').press('Enter');
  await expect(page.locator('.vw-trace-found')).toContainText('Base 17');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Whole read' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('clone7.fastq');
  await page.locator('#vw-view-table').click();
  await expect(page.locator('#vw-count-chip')).toContainText(String(n));
  await page.locator('#vw-view-stats').click();
  await expect(page.locator('.vw-stat-card', { hasText: 'Sample' })).toContainText('clone7');
  await page.locator('#vw-view-raw').click();
  await expect(page.locator('.vw-raw')).toContainText('@clone7');
});

test('a file that says ABIF but is cut short is refused with a reason', async ({ page }) => {
  await page.goto(WEB_URL);
  await page.locator('#vw-file-input').setInputFiles({ name: 'cut.ab1', mimeType: 'application/octet-stream', buffer: Buffer.from('ABIF\x00\x65') });
  await expect(page.locator('body')).toContainText('Not a readable trace file');
});
