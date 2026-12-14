// @ts-check
// The pictures of the guide, taken from the web app (npm run build first).
// They go to output/; scripts/guide-pictures.py makes the guide's WebP files.
const { test, expect } = require('@playwright/test');
const path = require('path');
const {
  loadFixture: loadFile,
  switchView,
  getVisibleRowCount,
  FIXTURES_DIR,
} = require('../e2e/helpers');

// GUIDE_THEME=light takes the light ones, into output/light.
const LIGHT = process.env.GUIDE_THEME === 'light';
const OUTPUT_DIR = path.resolve(__dirname, 'output', LIGHT ? 'light' : '');
const WEB_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'web', 'index.html').replace(/\\/g, '/');

async function openViewer(page) {
  if (LIGHT) await page.addInitScript(() => localStorage.setItem('theme', 'light'));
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
