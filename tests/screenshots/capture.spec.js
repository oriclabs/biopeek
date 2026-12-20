// @ts-check
// The pictures of the guide, taken from the web app (npm run build first).
// They go to output/; scripts/guide-pictures.py makes the guide's WebP files.
const { test, expect } = require('@playwright/test');
const path = require('path');
const {
  loadFixture: loadFile,
  switchView,
  getVisibleRowCount,
  openDisplayMenu,
  FIXTURES_DIR,
} = require('../e2e/helpers');

// GUIDE_THEME=light takes the light ones, into output/light.
const LIGHT = process.env.GUIDE_THEME === 'light';
const OUTPUT_DIR = path.resolve(__dirname, 'output', LIGHT ? 'light' : '');
const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');

async function openViewer(page) {
  // light, and no "BioPeek was updated" notice over the picture
  if (LIGHT) await page.addInitScript((v) => { localStorage.setItem('theme', 'light'); localStorage.setItem('vw-last-version', v); }, require('../../package.json').version);
  await page.goto(WEB_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#vw-drop-zone', { state: 'visible', timeout: 10000 });
  await expect(page.locator('#vw-theme-toggle')).toHaveAttribute('aria-label', /^Switch to /);
}
const BAM = path.join(FIXTURES_DIR, 'bam', 'many.bam');
const shot = (page, name) => page.screenshot({ path: path.join(OUTPUT_DIR, name + '.png'), fullPage: false });
const file = (name, body) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(body) });
async function openFiles(page, list) {
  for (const [i, files] of list.entries()) {
    await page.locator('#vw-file-input').setInputFiles(files);
    await expect(page.locator('.vw-tab')).toHaveCount(i + 1);
  }
}
/** The app's own example of a format, if it has one: its files have more to show. */
async function loadFixture(page, name) {
  const example = page.locator(`.vw-example-btn[data-example="${name.split('.').pop()}"]`);
  if (!(await example.count())) return loadFile(page, name);
  await example.click();
  await expect(page.locator('.vw-tab')).toHaveCount(1);
  await page.waitForTimeout(300);
}
/** Made-up sequences of different lengths and GC contents. */
function exampleSequences() {
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 24 }, (_, k) => {
    const gc = 0.3 + 0.4 * random(), length = 180 + Math.floor(900 * random());
    const bases = Array.from({ length }, () => (random() < gc ? 'GC' : 'AT')[random() < 0.5 ? 0 : 1]).join('');
    return `>contig_${k + 1} example sequence\n${bases}\n`;
  }).join('');
}
/** Made-up cells in six groups, the same ones each time. */
function exampleCells() {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const groups = [['T cells', -6, 4, 1.5, 700], ['B cells', 5, 7, 1, 380], ['NK cells', -8, -2, 0.9, 260],
    ['Monocytes', 4, -5, 1.4, 520], ['Dendritic cells', 8, -1, 0.7, 140], ['Platelets', -1, -8, 0.5, 80]];
  const lines = ['cell,UMAP_1,UMAP_2,cell_type,n_genes'];
  for (const [name, x, y, wide, count] of groups) for (let i = 0; i < count; i++) {
    lines.push([`cell_${lines.length}`, (x + wide * normal()).toFixed(3), (y + wide * normal()).toFixed(3), name, Math.round(1200 + 300 * normal())].join(','));
  }
  return lines.join('\n') + '\n';
}

/** A seeded random number source: the same pictures each time. */
function seeded(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
/** Made-up DESeq2 results: most genes unchanged, some up or down. */
function exampleResults() {
  const random = seeded(23);
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const lines = ['"","baseMean","log2FoldChange","lfcSE","stat","pvalue","padj"'];
  for (let i = 1; i <= 3000; i++) {
    const changed = random() < 0.08, lfc = changed ? (random() < 0.55 ? 1 : -1) * (1 + 3 * random()) : 0.35 * normal();
    const mean = Math.exp(2 + 6 * random()), se = 0.15 + 0.5 / Math.sqrt(mean / 20);
    const z = lfc / se, p = Math.min(1, Math.exp(-0.717 * Math.abs(z) - 0.416 * z * z));
    lines.push(`"GENE${i}",${mean.toFixed(2)},${lfc.toFixed(4)},${se.toFixed(4)},${z.toFixed(3)},${p.toExponential(3)},${Math.min(1, p * 40).toExponential(3)}`);
  }
  return lines.join('\n') + '\n';
}
/** Made-up reads whose quality falls along the read. */
function exampleReads(seed, top, count) {
  const random = seeded(seed * 97);
  let out = '';
  for (let i = 0; i < count; i++) {
    const length = 100 - Math.floor(random() * (seed === 2 ? 30 : 6));
    let bases = '', quals = '';
    for (let j = 0; j < length; j++) {
      bases += 'ACGT'[Math.floor(random() * 4)];
      const q = Math.max(2, Math.min(40, Math.round(top + 8 - j * (seed === 2 ? 0.16 : 0.06) - 6 * random())));
      quals += String.fromCharCode(33 + q);
    }
    out += `@read${i + 1}\n${bases}\n+\n${quals}\n`;
  }
  return out;
}
/** Made-up kinase-like sequences, each a few changes and gaps from one. */
function exampleAlignment() {
  const random = seeded(5);
  const root = 'MGNKCSRPKRVSEKLGTFQVTYLGKGAFGEVWLAKHKSTGKEYAVKVIDKKQLRAAREVEILKRLDHPNIVKLHEVFEDDHLYLVMELCSGGELFD';
  const aa = 'ACDEFGHIKLMNPQRSTVWY';
  const names = ['SRC_HUMAN', 'YES_HUMAN', 'FYN_HUMAN', 'LCK_HUMAN', 'HCK_HUMAN', 'LYN_HUMAN', 'BLK_HUMAN', 'FGR_HUMAN', 'SRC_CHICK', 'FYN_XENLA', 'SRC_DROME', 'CSK_HUMAN'];
  const rows = names.map((n, k) => [n, root.split('').map((c, i) => (i > 3 && i < 9 && k % 3 === 2) ? '-' : random() < 0.06 + k * 0.012 ? aa[Math.floor(random() * 20)] : c).join('')]);
  let out = 'CLUSTAL W (1.83) multiple sequence alignment\n\n\n';
  for (let at = 0; at < root.length; at += 60) {
    for (const [n, s] of rows) out += n.padEnd(16) + s.slice(at, at + 60) + '\n';
    out += ' '.repeat(16) + root.slice(at, at + 60).split('').map((_, i) => { const col = rows.map((r) => r[1][at + i]); return col.every((c) => c === col[0]) ? '*' : ' '; }).join('') + '\n\n';
  }
  return out;
}
/** A made-up Sanger trace (ABIF), as tests/unit/abif.test.js builds them. */
function exampleTrace() {
  const random = seeded(3);
  const seq = 'NNTGACCATGGCATTACGGATCCAGTACGTAGGCTTAACGATCGATCCGTAGCATGCAAGTCCTAGGATCCGATTACAGCTAGNN'.replace(/N/g, () => 'ACGT'[Math.floor(random() * 4)]);
  const n = seq.length, step = 12, points = n * step + 24;
  const q = Array.from({ length: n }, (_, i) => Math.round(i < 6 || i > n - 7 ? 6 + 8 * random() : 32 + 8 * random()));
  const shorts = (list) => { const b = Buffer.alloc(list.length * 2); list.forEach((x, i) => b.writeInt16BE(Math.max(0, Math.min(32000, Math.round(x))), i * 2)); return b; };
  const heights = seq.split('').map(() => 600 + 700 * random());
  const trace = (base) => shorts(Array.from({ length: points }, (_, p) => {
    let v = 15 + 25 * random();
    for (let b = Math.max(0, Math.floor((p - 12) / step) - 1); b <= Math.min(n - 1, Math.floor((p - 12) / step) + 1); b++) {
      const d = p - 12 - b * step;
      v += (seq[b] === base ? heights[b] : 0.08 * heights[b]) * Math.exp(-d * d / 8);
    }
    return v;
  }));
  const entries = [
    ['PBAS', 2, 2, 1, Buffer.from(seq, 'latin1')], ['PCON', 2, 2, 1, Buffer.from(q)], ['PLOC', 2, 4, 2, shorts(Array.from({ length: n }, (_, i) => 12 + i * step))],
    ['FWO_', 1, 2, 1, Buffer.from('GATC', 'latin1')], ['DATA', 9, 4, 2, trace('G')], ['DATA', 10, 4, 2, trace('A')], ['DATA', 11, 4, 2, trace('T')], ['DATA', 12, 4, 2, trace('C')],
    ['SMPL', 1, 18, 1, Buffer.from('\x06clone7', 'latin1')],
  ];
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
/** Made-up VEP-annotated variants in two samples. */
function exampleAnnotatedVcf() {
  const random = seeded(17);
  const kinds = [['missense_variant', 'MODERATE'], ['synonymous_variant', 'LOW'], ['stop_gained', 'HIGH'], ['intron_variant', 'MODIFIER'], ['frameshift_variant', 'HIGH'], ['splice_region_variant', 'LOW'], ['3_prime_UTR_variant', 'MODIFIER']];
  const genes = [['TP53', 17, 7668000], ['BRCA1', 17, 43045000], ['BRCA2', 13, 32315000], ['PTEN', 10, 87863000], ['KRAS', 12, 25205000]];
  const sig = ['Pathogenic', 'Benign', 'Likely_pathogenic', 'Uncertain_significance', 'Likely_benign'];
  const lines = ['##fileformat=VCFv4.2',
    '##INFO=<ID=CSQ,Number=.,Type=String,Description="Consequence annotations from Ensembl VEP. Format: Allele|Consequence|IMPACT|SYMBOL|Gene|Feature_type|Feature|BIOTYPE|EXON|INTRON|HGVSc|HGVSp">',
    '##INFO=<ID=CLNSIG,Number=.,Type=String,Description="Clinical significance">',
    '##INFO=<ID=DP,Number=1,Type=Integer,Description="Depth">', '##INFO=<ID=AF,Number=A,Type=Float,Description="Allele frequency">',
    '##FORMAT=<ID=GT,Number=1,Type=String,Description="Genotype">', '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tTUMOR\tNORMAL'];
  const gts = ['0/1', '0/0', '1/1'];
  const records = [];
  for (let i = 0; i < 40; i++) {
    const [gene, chrom, base] = genes[i % genes.length], pos = base + Math.floor(random() * 80000);
    const [kind, impact] = kinds[Math.floor(random() * kinds.length)], ref = 'ACGT'[i % 4], alt = 'ACGT'[(i + 1 + (i % 3)) % 4];
    const qual = Math.round(10 + 90 * random()), filter = qual < 30 ? 'LowQual' : 'PASS';
    const p = Math.floor(random() * 400) + 1;
    const csq = `${alt}|${kind}|${impact}|${gene}|ENSG0000${10000 + i}|Transcript|ENST0000${20000 + i}|protein_coding|${1 + (i % 9)}/11||c.${p * 3}${ref}>${alt}|p.${kind === 'synonymous_variant' ? '=' : 'Arg' + p + (kind === 'stop_gained' ? 'Ter' : 'His')}`;
    records.push([chrom, pos, `rs${100000 + i * 37}`, ref, alt, qual, filter, `DP=${20 + Math.floor(random() * 80)};AF=${random().toFixed(2)};CLNSIG=${sig[Math.floor(random() * sig.length)]};CSQ=${csq}`, 'GT', gts[i % 3], gts[(i + 1) % 2]]);
  }
  records.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return lines.concat(records.map((r) => r.join('\t'))).join('\n') + '\n';
}

test.describe('Documentation screenshots', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test.beforeEach(async ({ page }) => {
    await openViewer(page);
  });

  // ── Landing & File Loading ──────────────────────────────────────────

  test('capture: landing page', async ({ page }) => {
    // Dismiss experimental banner if present
    const banner = page.locator('#vw-experimental-dismiss');
    if (await banner.isVisible().catch(() => false)) {
      await banner.click();
      await page.waitForTimeout(200);
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'landing.png'), fullPage: false });
  });

  test('capture: loading VCF', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'loading-vcf.png'), fullPage: false });
  });

  test('capture: loading FASTA', async ({ page }) => {
    await openFiles(page, [file('example.fasta', exampleSequences())]);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'loading-fasta.png'), fullPage: false });
  });

  test('capture: loading FASTQ', async ({ page }) => {
    await loadFixture(page, 'sample.fastq');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'loading-fastq.png'), fullPage: false });
  });

  test('capture: loading BED', async ({ page }) => {
    await loadFixture(page, 'sample.bed');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'loading-bed.png'), fullPage: false });
  });

  test('capture: loading CSV', async ({ page }) => {
    await loadFixture(page, 'sample.csv');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'loading-csv.png'), fullPage: false });
  });

  // ── View Modes ──────────────────────────────────────────────────────

  test('capture: table view', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await switchView(page, 'table');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'view-table.png'), fullPage: false });
  });

  test('capture: stats view', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await page.keyboard.press('2');
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'view-stats.png'), fullPage: false });
  });

  test('capture: raw view', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await page.keyboard.press('3');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'view-raw.png'), fullPage: false });
  });

  // ── Table Features ──────────────────────────────────────────────────

  test('capture: sort ascending', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Find and click the QUAL column header
    const headers = await page.locator('.vw-table th').allTextContents();
    const qualIdx = headers.findIndex(h => h.includes('QUAL'));
    expect(qualIdx).toBeGreaterThan(-1);

    await page.locator(`.vw-table th:nth-child(${qualIdx + 1})`).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'sort-ascending.png'), fullPage: false });
  });

  test('capture: sort descending', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    const headers = await page.locator('.vw-table th').allTextContents();
    const qualIdx = headers.findIndex(h => h.includes('QUAL'));
    expect(qualIdx).toBeGreaterThan(-1);

    // Click twice for descending
    await page.locator(`.vw-table th:nth-child(${qualIdx + 1})`).click();
    await page.waitForTimeout(300);
    await page.locator(`.vw-table th:nth-child(${qualIdx + 1})`).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'sort-descending.png'), fullPage: false });
  });

  test('capture: search filter', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    await page.locator('#vw-search').fill('PASS');
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'search-filter.png'), fullPage: false });
  });

  test('capture: column stats', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await page.locator('.vw-table th', { hasText: 'QUAL' }).click({ button: 'right' });
    await page.getByText('Column stats', { exact: true }).click();
    await expect(page.locator('#vw-col-sidebar')).toBeInViewport();
    await page.waitForTimeout(600);
    await shot(page, 'column-stats');
  });

  test('capture: row detail panel', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Enable detail mode
    await page.locator('#vw-view-menu-btn').click(); // in the Display menu
    await page.locator('#vw-detail-toggle').click();
    await page.mouse.click(5, 5);
    await page.waitForTimeout(300);

    // Click first data row
    await page.locator('.vw-table tbody tr:first-child').click();
    await page.waitForTimeout(500);

    // Wait for detail panel to appear
    const detailPanel = page.locator('.vw-detail-panel');
    await expect(detailPanel).toBeVisible({ timeout: 5000 });

    await page.screenshot({ path: path.join(OUTPUT_DIR, 'row-detail.png'), fullPage: false });
  });

  // ── Toolbar Features ────────────────────────────────────────────────

  test('capture: light theme', async ({ page }) => {
    test.skip(LIGHT, 'has its theme already');
    await loadFixture(page, 'sample.vcf');

    // Switch to light theme
    await page.locator('#vw-theme-toggle').click();
    await page.waitForTimeout(500);

    await page.screenshot({ path: path.join(OUTPUT_DIR, 'theme-light.png'), fullPage: false });
  });

  test('capture: dark theme', async ({ page }) => {
    test.skip(LIGHT, 'has its theme already');
    await loadFixture(page, 'sample.vcf');
    await page.waitForTimeout(300);

    // Dark is the default
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'theme-dark.png'), fullPage: false });
  });

  test('capture: bookmarks', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Enable bookmark mode
    await page.locator('#vw-view-menu-btn').click(); // in the Display menu
    await page.locator('#vw-bookmark-toggle').click();
    await page.mouse.click(5, 5);
    await page.waitForTimeout(300);

    // Star some rows if bookmark stars are visible
    const stars = page.locator('.bookmark-star');
    const starCount = await stars.count();
    if (starCount >= 3) {
      await stars.nth(0).click();
      await page.waitForTimeout(150);
      await stars.nth(2).click();
      await page.waitForTimeout(150);
      await stars.nth(4).click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(150);
    } else if (starCount > 0) {
      await stars.first().click();
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'bookmarks.png'), fullPage: false });
  });

  test('capture: split view', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Click split view toggle
    await page.locator('#vw-split-toggle').click();
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'split-view.png'), fullPage: false });
  });

  test('capture: keyboard help overlay', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Press ? to open help
    await page.keyboard.press('?');
    await page.waitForTimeout(500);

    const helpOverlay = page.locator('.vw-help-overlay');
    await expect(helpOverlay).toBeVisible({ timeout: 5000 });

    await page.screenshot({ path: path.join(OUTPUT_DIR, 'keyboard-help.png'), fullPage: false });
  });

  // ── Column Interactions ─────────────────────────────────────────────

  test('capture: multi-tab view', async ({ page }) => {
    // Load first file
    await loadFixture(page, 'sample.vcf');

    // Load second file
    const fileInput = page.locator('#vw-file-input');
    await fileInput.setInputFiles(path.join(FIXTURES_DIR, 'sample.csv'));
    await page.waitForTimeout(800);

    // Verify two tabs are present
    const tabs = page.locator('.vw-tab');
    expect(await tabs.count()).toBe(2);

    await page.screenshot({ path: path.join(OUTPUT_DIR, 'multi-tab.png'), fullPage: false });
  });

  // ── Context Menus ───────────────────────────────────────────────────

  test('capture: header context menu', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Right-click a column header (skip the # row-number column)
    const secondHeader = page.locator('.vw-table th:nth-child(2)');
    await secondHeader.click({ button: 'right' });
    await page.waitForTimeout(500);

    // Check if context menu appeared
    const ctxMenu = page.locator('#vw-ctx-menu, .vw-ctx-menu');
    const menuVisible = await ctxMenu.isVisible().catch(() => false);

    if (menuVisible) {
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'header-menu.png'), fullPage: false });
    } else {
      // Fallback: capture the page as-is after right-click attempt
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'header-menu.png'), fullPage: false });
    }
  });

  test('capture: cell context menu', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');

    // Right-click a data cell
    const firstCell = page.locator('.vw-table tbody tr:first-child td:nth-child(2)');
    await firstCell.click({ button: 'right' });
    await page.waitForTimeout(500);

    // Check if context menu appeared
    const ctxMenu = page.locator('#vw-ctx-menu, .vw-ctx-menu');
    const menuVisible = await ctxMenu.isVisible().catch(() => false);

    if (menuVisible) {
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'cell-menu.png'), fullPage: false });
    } else {
      // Fallback: capture the page as-is
      await page.screenshot({ path: path.join(OUTPUT_DIR, 'cell-menu.png'), fullPage: false });
    }
  });

  // ── Files with views of their own ───────────────────────────────────

  test('capture: BAM', async ({ page }) => {
    await openFiles(page, [[BAM, BAM + '.bai']]);
    await page.waitForTimeout(500);
    await shot(page, 'loading-bam');
  });

  test('capture: genome tracks', async ({ page }) => {
    const genes = '##gff-version 3\n##sequence-region chr1 1 60000\n' + [
      ['gene', 30021, 30900, 'ID=g1;Name=GENE1'], ['mRNA', 30021, 30900, 'ID=t1;Parent=g1;Name=GENE1-201'],
      ['exon', 30021, 30260, 'Parent=t1'], ['CDS', 30080, 30260, 'Parent=t1'],
      ['exon', 30480, 30620, 'Parent=t1'], ['CDS', 30480, 30620, 'Parent=t1'],
      ['exon', 30760, 30900, 'Parent=t1'], ['CDS', 30760, 30830, 'Parent=t1'],
    ].map(([kind, start, end, notes]) => `chr1\texample\t${kind}\t${start}\t${end}\t.\t+\t.\t${notes}`).join('\n') + '\n';
    const signal = Array.from({ length: 60 }, (_, i) => `chr1\t${30000 + i * 20}\t${30020 + i * 20}\t${(8 + 7 * Math.sin(i / 5)).toFixed(1)}`).join('\n') + '\n';
    await openFiles(page, [
      [BAM, BAM + '.bai'], file('genes.gff3', genes),
      file('regions.bed', 'chr1\t30060\t30300\tregion_1\nchr1\t30460\t30640\tregion_2\n'), file('signal.bedgraph', signal),
    ]);
    await page.locator('#vw-view-tracks').click();
    await page.locator('.vw-tk-go').fill('chr1:30,000-31,000');
    await page.locator('.vw-tk-go').press('Enter');
    await page.mouse.move(5, 780);
    await page.waitForTimeout(1200);
    await shot(page, 'view-tracks');
  });

  test('capture: 3D structure', async ({ page }) => {
    await openFiles(page, [path.join(FIXTURES_DIR, 'structures', '1CRN.pdb')]);
    await page.locator('#vw-view-structure').click();
    await expect(page.locator('.vw-3d-stage')).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
    await page.waitForTimeout(1000);
    await shot(page, 'view-3d');
  });

  test('capture: scatter plot', async ({ page }) => {
    await openFiles(page, [file('example-cells.csv', exampleCells())]);
    await page.locator('#vw-view-scatter').click();
    await expect(page.locator('.vw-tk-detail')).toContainText('points');
    await page.waitForTimeout(800);
    await shot(page, 'view-scatter');
  });

  test('capture: GenBank feature map', async ({ page }) => {
    await loadFixture(page, 'sample.gb');
    await page.keyboard.press('2');
    await page.waitForTimeout(800);
    await page.locator('#vw-content').evaluate((e) => { for (const x of [e, ...e.querySelectorAll('*')]) if (x.scrollHeight > x.clientHeight + 60 && /auto|scroll/.test(getComputedStyle(x).overflowY)) x.scrollTop = 230; });
    await page.waitForTimeout(300);
    await shot(page, 'genbank-map');
  });

  test('capture: FASTQ quality', async ({ page }) => {
    await loadFixture(page, 'sample.fastq');
    await page.keyboard.press('2');
    await page.waitForTimeout(800);
    await shot(page, 'fastq-stats');
  });

  // ── The views of wave 1 to 4 ───────────────────────────────────────

  test('capture: volcano plot', async ({ page }) => {
    await openFiles(page, [file('deseq2-results.csv', exampleResults())]);
    await page.locator('#vw-view-stats').click();
    const volcano = page.locator('.vw-stat-card', { hasText: 'Volcano Plot' });
    await expect(volcano.locator('canvas')).toBeVisible();
    await page.locator('.vw-recognised').evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.mouse.move(5, 780);
    await page.waitForTimeout(800);
    await shot(page, 'view-plots');
  });

  test('capture: compare files', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles([
      file('sample_A.fastq', exampleReads(1, 32, 300)), file('sample_B.fastq', exampleReads(2, 30, 300)),
    ]);
    await expect(page.locator('.vw-tab')).toHaveCount(2);
    // no GC% column for these pictures: each file offers one, the last
    // replacing the first, so say No until no offer is left
    const offer = page.locator('#vw-gc-offer');
    await expect(async () => {
      if (await offer.count()) await offer.getByRole('button', { name: 'No', exact: true }).click();
      await page.waitForTimeout(400);
      await expect(offer).toHaveCount(0, { timeout: 100 });
    }).toPass({ timeout: 10000 });
    await page.locator('#vw-view-compare').click();
    await expect(page.locator('.vw-compare-table').first()).toBeVisible();
    await page.locator('.vw-compare-table').first().evaluate((e) => e.scrollIntoView({ block: 'start' }));
    await page.mouse.move(5, 780);
    await page.waitForTimeout(1000);
    await shot(page, 'view-compare');
  });

  test('capture: alignment', async ({ page }) => {
    await openFiles(page, [file('kinases.aln', exampleAlignment())]);
    await page.locator('#vw-view-align').click();
    await expect(page.locator('.vw-msa-canvas')).toBeVisible();
    await page.mouse.move(5, 780);
    await page.waitForTimeout(800);
    await shot(page, 'view-align');
  });

  test('capture: tree', async ({ page }) => {
    await openFiles(page, [file('vertebrates.nwk', '(((((Homo_sapiens:0.0067,Pan_troglodytes:0.0072)100:0.0021,Gorilla_gorilla:0.0089)100:0.0098,Pongo_abelii:0.0183)100:0.0287,Macaca_mulatta:0.0380)100:0.1004,((Mus_musculus:0.0841,Rattus_norvegicus:0.0880)100:0.1720,Oryctolagus_cuniculus:0.2010)87:0.0247,((Bos_taurus:0.1310,Sus_scrofa:0.1150)98:0.0320,(Canis_familiaris:0.1080,Felis_catus:0.0970)100:0.0410)95:0.0190,(Gallus_gallus:0.4100,Taeniopygia_guttata:0.3900)100:0.2100);\n')]);
    await page.locator('#vw-view-tree').click();
    await expect(page.locator('.vw-tree-area svg .vw-tree-label').first()).toBeVisible();
    await page.mouse.move(5, 780);
    await page.waitForTimeout(800);
    await shot(page, 'view-tree');
  });

  test('capture: Sanger trace', async ({ page }) => {
    await page.locator('#vw-file-input').setInputFiles({ name: 'clone7.ab1', mimeType: 'application/octet-stream', buffer: exampleTrace() });
    await expect(page.locator('.vw-trace-canvas')).toBeVisible();
    await page.mouse.move(5, 780);
    await page.waitForTimeout(800);
    await shot(page, 'view-trace');
  });

  test('capture: variant annotations', async ({ page }) => {
    await openFiles(page, [file('annotated.vcf', exampleAnnotatedVcf())]);
    await page.locator('.vw-quick-bar').getByRole('button', { name: 'PASS', exact: true }).click();
    await openDisplayMenu(page);
    await page.locator('#vw-info-btn').click();
    await expect(page.locator('.vw-table thead')).toContainText('Consequence');
    await page.keyboard.press('Escape');
    await page.locator('body').click({ position: { x: 640, y: 790 } }).catch(() => {});
    const close = page.locator('.vw-validation-header button');
    if (await close.count()) await close.first().click().catch(() => {});
    // the columns Expand INFO adds
    await page.locator('.vw-table thead th', { hasText: 'Gene' }).first().evaluate((e) => e.scrollIntoView({ inline: 'center', block: 'nearest' }));
    await page.mouse.move(5, 780);
    await page.waitForTimeout(3500); // the toast has gone
    await shot(page, 'vcf-annotations');
  });

  test('capture: export menu', async ({ page }) => {
    await loadFixture(page, 'sample.vcf');
    await page.locator('#vw-export-btn').click();
    await page.waitForTimeout(400);
    await shot(page, 'export-menu');
  });
});

test.describe('On a phone', () => {
  test.use({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  for (const [name, key] of [['phone-table', null], ['phone-stats', '#vw-view-stats'], ['phone-more', '#vw-more-btn']]) {
    test(`capture: ${name}`, async ({ page }) => {
      await openViewer(page);
      await loadFixture(page, 'sample.vcf');
      if (key) await page.locator(key).tap();
      await page.waitForTimeout(700);
      await shot(page, name);
    });
  }
});
