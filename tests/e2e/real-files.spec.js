// @ts-check
// Real files, largest first: open each one, time the load, press every
// view, toolbar button, Display, Export, Help, column and cell menu item,
// and for large files the full-file stats and loading every record.
// Fails on any uncaught or console error; writes a line per file to a report.
//
// Opt-in, as the files are not in the repository:
//   BIOPEEK_REAL_DATA=D:/work/bio/data/biopeek-real \
//   BIOPEEK_REAL_REPORT=report.jsonl npx playwright test tests/e2e/real-files.spec.js --workers=1
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openViewer } = require('./helpers');

const DIR = process.env.BIOPEEK_REAL_DATA;
const REPORT = process.env.BIOPEEK_REAL_REPORT;
const GB = 1024 ** 3;
// Loading every record keeps the parsed file in the tab: allow it only
// while the machine keeps this much free after a generous estimate.
const KEEP_FREE = 1.5 * GB;

const files = DIR && fs.existsSync(DIR)
  ? fs.readdirSync(DIR).map((n) => ({ name: n, size: fs.statSync(path.join(DIR, n)).size }))
    .filter((f) => f.size > 0 && !/\.(jsonl|md|log|png)$/.test(f.name)).sort((a, b) => b.size - a.size)
  : [];

test.skip(!files.length, 'Set BIOPEEK_REAL_DATA to a folder of real files');
// No step may wait for ever: a stuck one is reported and the run moves on.
test.use({ actionTimeout: 15000 });

const SKIP_IDS = new Set(['vw-open-btn', 'vw-add-tab', 'vw-clear-history', 'vw-view-menu-btn', 'vw-export-btn', 'vw-help-btn']);

async function tidy(page) {
  // Fullscreen hides the toolbar; leave it the way a user would
  const exitFs = page.locator('#vw-exit-fs-btn');
  if (await exitFs.isVisible().catch(() => false)) await exitFs.click({ timeout: 5000 }).catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => {
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    ['vw-export-menu', 'vw-col-filter', 'vw-ctx-menu', 'vw-highlight-dialog', 'vw-diff-overlay',
      'vw-fastq-qc-panel', 'vw-vcf-density-panel', 'vw-vcf-filter-panel', 'vw-help-menu']
      .forEach((id) => { const el = document.getElementById(id); if (el) el.remove(); });
    document.querySelectorAll('.vw-help-backdrop, .vw-help-overlay, .vw-modal-backdrop').forEach((el) => el.remove());
    const vm = document.getElementById('vw-view-menu');
    if (vm) vm.style.display = 'none';
  }).catch(() => {});
}

function mb(n) { return Math.round(n / 1048576 * 10) / 10; }

for (const file of files) {
  test(`${file.name} (${mb(file.size)} MB)`, async ({ page }) => {
    test.setTimeout(Number(process.env.BIOPEEK_REAL_TIMEOUT || 20 * 60) * 1000);
    const report = { file: file.name, mb: mb(file.size), errors: [], slow: [], skipped: [] };
    const write = () => { if (REPORT) fs.appendFileSync(REPORT, JSON.stringify(report) + '\n'); };
    if (os.freemem() < KEEP_FREE) {
      report.skipped.push(`whole file: only ${mb(os.freemem())} MB free`);
      write();
      test.skip(true, 'not enough free memory');
    }
    let current = 'loading';
    page.on('pageerror', (e) => report.errors.push(`${current}: ${e.message}`));
    page.on('console', (m) => {
      // The interpreter can't load from file:// (the extension uses chrome-extension://)
      if (m.type() === 'error' && !/Failed to load resource|net::ERR_|from origin 'null' has been blocked by CORS/.test(m.text())) report.errors.push(`${current}: console: ${m.text().slice(0, 300)}`);
    });
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    page.on('popup', (p) => p.close().catch(() => {}));
    page.on('crash', () => report.errors.push(`${current}: the tab crashed`));

    const heap = () => page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null)).catch(() => null);
    const timed = async (label, fn) => {
      if (process.env.BIOPEEK_REAL_TRACE) console.log(`  ${new Date().toISOString().slice(11, 19)} ${file.name}: ${label}`);
      const t0 = Date.now();
      await fn();
      const ms = Date.now() - t0;
      if (ms > 2000) report.slow.push(`${label}: ${(ms / 1000).toFixed(1)} s`);
      return ms;
    };

    let clicked = 0;
    try {
    await openViewer(page);
    const full = path.join(DIR, file.name);
    report.loadMs = await timed('open', async () => {
      await page.locator('#vw-file-input').setInputFiles(full);
      await expect(page.locator('.vw-tab')).toHaveCount(1, { timeout: 10 * 60 * 1000 });
      await expect(page.locator('#vw-loading-overlay')).toBeHidden({ timeout: 10 * 60 * 1000 }).catch(() => {});
    });
    report.format = (await page.locator('#vw-format-chip').textContent().catch(() => '') || '').trim();
    report.records = (await page.locator('#vw-count-chip').textContent().catch(() => '') || '').trim();
    report.preview = await page.locator('text=/preview mode|Partial Load/i').first().isVisible().catch(() => false);
    report.heapMbAfterOpen = await heap();
    // A second copy (small files only) so Diff and Merge show
    if (file.size < 20 * 1048576) {
      await page.locator('#vw-file-input').setInputFiles(full);
      await expect(page.locator('.vw-tab')).toHaveCount(2, { timeout: 120000 });
    }

    async function click(label, locator, timeout = 10000) {
      current = label;
      if (!(await locator.isVisible().catch(() => false))) return false;
      try {
        await timed(label, async () => {
          await locator.click({ timeout });
          await page.waitForTimeout(150);
        });
        clicked++;
        return true;
      } catch (e) {
        report.errors.push(`${label}: could not click (${String(e.message).split('\n')[0]})`);
        return false;
      }
    }

    for (const v of ['table', 'stats', 'raw', 'console', 'table']) await click(`view ${v}`, page.locator(`#vw-view-${v}`));

    const ids = await page.evaluate(() => Array.from(document.querySelectorAll('#vw-toolbar button[id], #vw-view-menu button[id]')).map((b) => b.id));
    for (const id of ids) {
      if (SKIP_IDS.has(id)) continue;
      for (let round = 0; round < 2; round++) {
        const inMenu = await page.evaluate((i) => !!document.getElementById(i)?.closest('#vw-view-menu'), id);
        if (inMenu && !(await page.locator('#vw-view-menu').isVisible())) {
          if (!(await page.locator('#vw-view-menu-btn').isVisible())) break;
          await page.locator('#vw-view-menu-btn').click({ timeout: 5000 }).catch(() => {});
        }
        await click(`#${id}${round ? ' (again)' : ''}`, page.locator(`#${id}`));
        await tidy(page);
        await click('back to table', page.locator('#vw-view-table'));
      }
    }

    // Export menu items (rows of the menu, not its preview warning)
    const exportItem = () => page.locator('#vw-export-menu > div').filter({ hasNotText: /^Preview mode/ });
    await page.locator('#vw-export-btn').click({ timeout: 10000 });
    const exportLabels = (await exportItem().allTextContents()).map((t) => t.trim());
    await tidy(page);
    for (const label of exportLabels) {
      await page.locator('#vw-export-btn').click({ timeout: 10000 });
      const download = page.waitForEvent('download', { timeout: 60000 }).catch(() => null);
      if (await click(`Export: ${label}`, exportItem().filter({ hasText: label }).first())) {
        const d = await download;
        if (!d && !/selected/i.test(label)) report.skipped.push(`Export: ${label}: no download`);
      }
      await tidy(page);
    }

    await page.locator('#vw-help-btn').click({ timeout: 10000 });
    const helpButtons = (await page.locator('#vw-help-menu button[role="menuitem"]').allTextContents()).map((t) => t.trim());
    await tidy(page);
    for (const name of helpButtons) {
      await page.locator('#vw-help-btn').click({ timeout: 10000 });
      await click(`Help: ${name}`, page.locator('#vw-help-menu button[role="menuitem"]', { hasText: name }));
      await tidy(page);
    }

    const filterIcon = page.locator('.vw-table th .col-filter-icon:visible').first();
    if (await filterIcon.isVisible().catch(() => false)) {
      await filterIcon.click({ timeout: 10000 });
      const labels = (await page.locator('#vw-col-filter button').allTextContents()).map((t) => t.trim()).filter(Boolean);
      await tidy(page);
      for (const label of labels) {
        await filterIcon.click({ timeout: 10000 });
        const item = page.locator('#vw-col-filter button', { hasText: label }).first();
        if (await item.isDisabled().catch(() => false)) { await tidy(page); continue; }
        await click(`Column menu: ${label}`, item);
        await tidy(page);
        await click('back to table', page.locator('#vw-view-table'));
      }
    }

    const cell = page.locator('.vw-table tbody td').nth(2);
    if (await cell.isVisible().catch(() => false)) {
      await cell.click({ button: 'right' });
      const ctx = '#vw-ctx-menu button, #vw-ctx-menu [role="menuitem"], #vw-ctx-menu .vw-ctx-item';
      const n = await page.locator(ctx).count();
      await tidy(page);
      for (let i = 0; i < n; i++) {
        await cell.click({ button: 'right' });
        const item = page.locator(ctx).nth(i);
        await click(`Cell menu: ${((await item.textContent()) || '').trim().slice(0, 40)}`, item);
        await tidy(page);
        await click('back to table', page.locator('#vw-view-table'));
      }
    }

    // Large files: stats over the whole file, then every record if memory allows
    await click('view stats', page.locator('#vw-view-stats'));
    const fullStats = page.getByRole('button', { name: 'Compute Full-File Stats' });
    if (await fullStats.isVisible().catch(() => false)) {
      current = 'full-file stats';
      report.fullStatsMs = await timed('full-file stats', async () => {
        await fullStats.click();
        await expect(page.locator('text=/Full-File Stats — /')).toBeVisible({ timeout: 15 * 60 * 1000 });
      });
      report.fullStatsRows = ((await page.locator('text=/Full-File Stats — /').first().textContent()) || '').trim();
    }
    await click('back to table', page.locator('#vw-view-table'));
    const loadAll = page.getByRole('button', { name: /^(Load All Records|Load Full File)$/ }).first();
    if (await loadAll.isVisible().catch(() => false)) {
      // Parsed rows take several times the file's size in the tab.
      const need = file.size * 8 + KEEP_FREE;
      if (os.freemem() < need) {
        report.skipped.push(`load every record: would need about ${mb(file.size * 8)} MB, ${mb(os.freemem())} MB free`);
      } else {
        current = 'load every record';
        report.loadAllMs = await timed('load every record', async () => {
          await loadAll.click();
          await expect(loadAll).toBeHidden({ timeout: 15 * 60 * 1000 });
          await expect(page.locator('#vw-loading-overlay')).toBeHidden({ timeout: 15 * 60 * 1000 }).catch(() => {});
        });
        report.recordsAfterLoadAll = (await page.locator('#vw-count-chip').textContent().catch(() => '') || '').trim();
        report.heapMbAfterLoadAll = await heap();
        await click('view stats after loading all', page.locator('#vw-view-stats'), 120000);
        await click('back to table', page.locator('#vw-view-table'), 120000);
      }
    }

    } catch (e) {
      report.errors.push(`stopped at "${current}": ${String(e.message).split('\n')[0]}`);
    }
    report.clicked = clicked;
    write();
    expect(report.errors, `errors with ${file.name}`).toEqual([]);
  });
}
