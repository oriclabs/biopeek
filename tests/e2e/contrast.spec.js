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
    if (el.closest('[aria-hidden="true"]') || el.closest('svg')) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
    if (!text) continue;
    const fg = parse(s.color);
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

  for (const name of ['popup.html', 'help.html']) {
    test(`${name}`, async ({ page }) => {
      await page.goto(page_url(name));
      expect(await page.evaluate(lowContrastText)).toEqual([]);
    });
  }
});
