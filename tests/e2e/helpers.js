// Shared helpers for BioPeek E2E tests
const path = require('path');

const VIEWER_URL = 'file:///' + path.resolve(__dirname, '..', '..', 'dist', 'extension', 'chrome', 'viewer.html').replace(/\\/g, '/');
const FIXTURES_DIR = path.resolve(__dirname, '..', 'fixtures');

/**
 * Navigate to viewer and wait for it to be ready.
 */
async function openViewer(page) {
  await page.goto(VIEWER_URL, { waitUntil: 'domcontentloaded' });
  // Wait for the drop zone to be visible (app initialized)
  await page.waitForSelector('#vw-drop-zone', { state: 'visible', timeout: 10000 });
}

/**
 * Load a fixture file into the viewer by setting the file input.
 * Returns after the workspace and table are rendered.
 */
async function loadFixture(page, fileName) {
  const filePath = path.join(FIXTURES_DIR, fileName);
  const fileInput = page.locator('#vw-file-input');
  await fileInput.setInputFiles(filePath);

  // Wait for workspace to become active
  await page.waitForSelector('#vw-workspace.active', { timeout: 15000 });
  // Wait for a tab to appear
  await page.waitForSelector('.vw-tab', { timeout: 10000 });
  // Wait for format chip to update (signals parsing is done)
  await page.waitForFunction(() => {
    const chip = document.getElementById('vw-format-chip');
    return chip && chip.textContent !== 'FASTA' || document.querySelector('.vw-tab');
  }, { timeout: 10000 });
  // Small delay for rendering
  await page.waitForTimeout(300);
}

/**
 * Open the toolbar's Display menu, where display options live.
 */
async function openDisplayMenu(page) {
  if (!(await page.locator('#vw-view-menu').isVisible())) await page.locator('#vw-view-menu-btn').click();
}

/**
 * Get the format badge text from the toolbar.
 */
async function getFormatBadge(page) {
  return await page.locator('#vw-format-chip').textContent();
}

/**
 * Get the record count text from the toolbar.
 */
async function getRecordCount(page) {
  return await page.locator('#vw-count-chip').textContent();
}

/**
 * Get the footer row count text.
 */
async function getFooterRows(page) {
  return await page.locator('#vw-footer-rows').textContent();
}

/**
 * Get all visible table header texts (excluding the row-number column '#').
 */
async function getTableHeaders(page) {
  const headers = await page.locator('.vw-table th').allTextContents();
  // Clean up sort arrows and whitespace
  return headers.map(h => h.replace(/[▲▼↕⇅]/g, '').trim()).filter(h => h !== '#' && h !== '');
}

/**
 * Get the text content of a specific table cell by row and column index.
 * Row 0 is the first data row, col 0 is the first column after '#'.
 */
async function getCellText(page, row, col) {
  // +1 for the row-number column (#), +1 because nth-child is 1-based
  const colSelector = col + 2;
  const rowSelector = row + 1; // tbody rows are 1-based
  const cell = page.locator(`.vw-table tbody tr:nth-child(${rowSelector}) td:nth-child(${colSelector})`);
  return (await cell.textContent()).trim();
}

/**
 * Get the number of visible table rows.
 */
async function getVisibleRowCount(page) {
  return await page.locator('.vw-table tbody tr').count();
}

/**
 * Switch to a view mode by clicking the toolbar button.
 * @param {'table'|'stats'|'raw'|'console'} viewName
 */
async function switchView(page, viewName) {
  await page.locator(`#vw-view-${viewName}`).click();
  await page.waitForTimeout(300);
}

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

module.exports = {
  lowContrastText,
  setTheme,
  openDisplayMenu,
  VIEWER_URL,
  FIXTURES_DIR,
  openViewer,
  loadFixture,
  getFormatBadge,
  getRecordCount,
  getFooterRows,
  getTableHeaders,
  getCellText,
  getVisibleRowCount,
  switchView,
};
