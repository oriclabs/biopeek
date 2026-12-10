// @ts-check
// Every piece of text on BioPeek's pages must reach WCAG AA contrast against
// the background it is drawn on: 4.5:1, or 3:1 for large text. Measured on
// the rendered page, in both themes, with a file loaded.
const { test, expect } = require('@playwright/test');
const path = require('node:path');
const { openViewer, loadFixture } = require('./helpers');

const page_url = (name) =>
  'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome', name).replace(/\\/g, '/');

/** Runs in the page: text whose contrast is under WCAG AA. */
function lowContrastText() {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const background = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== 'none' && !s.backgroundImage.startsWith('url(')) return null; // a gradient: not measurable
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of stack.reverse()) bg = blend(c, bg);
    return bg;
  };
  const failures = [];
  for (const el of document.querySelectorAll('body *')) {
    const box = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (box.width === 0 || box.height === 0 || s.visibility === 'hidden' || Number(s.opacity) <= 0.1) continue;
    // Chart labels count too: SVG text is coloured by its fill.
    const inSvg = !!el.closest('svg');
    if (el.closest('[aria-hidden="true"]') || (inSvg && !['text', 'tspan'].includes(el.tagName))) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    if (!text) continue;
    const fg = parse(inSvg ? s.fill : s.color);
    const bg = background(el);
    if (!fg || !bg) continue;
    const [hi, lo] = [lum(blend(fg, bg)), lum(bg)].sort((a, b) => b - a);
    const ratio = (hi + 0.05) / (lo + 0.05);
    const size = parseFloat(s.fontSize);
    const need = size >= 24 || (Number(s.fontWeight) >= 700 && size >= 18.66) ? 3 : 4.5;
    if (ratio < need) failures.push(`"${text.slice(0, 30)}" ${ratio.toFixed(2)}:1 (${s.color})`);
  }
  return failures;
}

// Transitions are switched off so colours are measured as they end up, not mid-fade.
const setTheme = (page, dark) =>
  page.evaluate((d) => {
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }';
    document.head.appendChild(style);
    document.documentElement.classList.toggle('dark', d);
  }, dark);

test.describe('Text contrast (WCAG AA)', () => {
  for (const dark of [true, false]) {
    const theme = dark ? 'dark' : 'light';

    test(`viewer before a file is opened, ${theme} theme`, async ({ page }) => {
      await openViewer(page);
      await setTheme(page, dark);
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });

    for (const fixture of ['sample.vcf', 'sample.fasta', 'sample.fastq', 'sample.bed', 'sample.gff', 'sample.csv']) {
      test(`viewer with ${fixture}, ${theme} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, fixture);
        await setTheme(page, dark);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }
  }

  // The other views, and a file large enough to open as a preview: its
  // banner and the Stats card are amber or cyan text on a tinted background.
  for (const dark of [true, false]) {
    const theme = dark ? 'dark' : 'light';

    for (const view of ['stats', 'raw', 'console']) {
      test(`${view} view with sample.vcf, ${theme} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, 'sample.vcf');
        await setTheme(page, dark);
        await page.locator(`#vw-view-${view}`).click();
        await page.waitForTimeout(500);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }

    test(`a large file's banner and Stats card, ${theme} theme`, async ({ page }) => {
      const lines = ['id,gene,score,note'];
      for (let i = 0; i < 30000; i++) lines.push(`${i},G${i % 500},${(i % 1000) / 10},${'x'.repeat(380)}`);
      await openViewer(page);
      await setTheme(page, dark);
      await page.locator('#vw-file-input').setInputFiles({ name: 'big.csv', mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n') + '\n') });
      await expect(page.getByRole('button', { name: 'Load All Records' })).toBeVisible({ timeout: 30000 });
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.locator('#vw-view-stats').click();
      await expect(page.getByText(/^Partial Load/)).toBeVisible();
      expect(await page.evaluate(lowContrastText)).toEqual([]);
      await page.getByRole('button', { name: 'Load All Records' }).click();
      await expect(page.getByText(/^Loaded in full/)).toBeVisible({ timeout: 60000 });
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }

  for (const dark of [true, false]) {
    // Menus and dialogs, one at a time, with a file open.
    const popups = {
      'Display menu': async (page) => { await page.locator('#vw-view-menu-btn').click(); await expect(page.locator('#vw-view-menu')).toBeVisible(); },
      'Export menu': async (page) => { await page.locator('#vw-export-btn').click(); await page.waitForTimeout(300); },
      'Help menu': async (page) => { await page.locator('#vw-help-btn').click(); await expect(page.getByRole('menu', { name: 'Help' })).toBeVisible(); },
      'About dialog': async (page) => {
        await page.locator('#vw-help-btn').click();
        await page.getByRole('menuitem', { name: 'About BioPeek' }).click();
        await page.waitForTimeout(300);
      },
      'NCBI dialog': async (page) => { await page.locator('#vw-ncbi-toolbar-btn').click(); await expect(page.locator('#vw-ncbi-modal-fetch')).toBeVisible(); },
    };
    for (const [name, open] of Object.entries(popups)) {
      test(`${name}, ${dark ? 'dark' : 'light'} theme`, async ({ page }) => {
        await openViewer(page);
        await loadFixture(page, 'sample.vcf');
        await setTheme(page, dark);
        await open(page);
        expect(await page.evaluate(lowContrastText)).toEqual([]);
      });
    }
  }

  for (const name of ['popup.html', 'help.html']) {
    test(`${name}`, async ({ page }) => {
      await page.goto(page_url(name));
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }
});
