// @ts-check
// Layout: for each format, at a wide and a narrow window, in each view and
// each menu, nothing sits outside the window, no control's text is cut off
// without an ellipsis, chart labels stay inside their charts, and stat
// values fit their cards.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');

const FILES = ['sample.vcf', 'sample.gb', 'sample.embl', 'sample.fasta', 'sample.fastq', 'sample.gff', 'sample.gtf',
  'sample.bed', 'sample.bedgraph', 'sample.narrowPeak', 'sample.sam', 'sample.csv', 'protein.faa'];
const WIDTHS = [1280, 800];

// Problems on the page as it is now, described for a person.
function audit() {
  const issues = [];
  const vw = window.innerWidth, vh = window.innerHeight;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  };
  const name = (el) => (el.id ? '#' + el.id : el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : el.tagName.toLowerCase()) +
    ' "' + (el.textContent || el.value || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 30) + '"';
  // Inside a part of the page that scrolls sideways (the table, the tab row)
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if ((ox === 'auto' || ox === 'scroll') && p.scrollWidth > p.clientWidth) return true;
    }
    return false;
  };
  const controls = 'button, .vw-tbtn, .vw-chip, input, select, .vw-tab, [role="menuitem"], #vw-export-menu > div, .vw-ctx-item';
  document.querySelectorAll(controls).forEach((el) => {
    if (!shown(el) || el.closest('.vw-table')) return;
    const r = el.getBoundingClientRect();
    // Below the fold only matters for menus and popups; the page scrolls
    let fixed = false;
    for (let p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).position === 'fixed') { fixed = true; break; }
    if ((r.right > vw + 1 || r.left < -1 || (fixed && r.bottom > vh + 1)) && !inScroller(el)) issues.push(`outside the window: ${name(el)} (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT') return;
    const cs = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 2 && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto') issues.push(`text cut off: ${name(el)}`);
  });
  document.querySelectorAll('.vw-stat-value').forEach((el) => {
    if (shown(el) && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis') issues.push(`stat value doesn't fit: ${name(el)}`);
  });
  document.querySelectorAll('svg').forEach((svg) => {
    if (!shown(svg) || svg.closest('button, .vw-tbtn')) return;
    const vb = svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width ? svg.viewBox.baseVal : null;
    const W = vb ? vb.width : parseFloat(svg.getAttribute('width')), H = vb ? vb.height : parseFloat(svg.getAttribute('height'));
    if (!W || !H) return;
    const x0 = vb ? vb.x : 0, y0 = vb ? vb.y : 0;
    svg.querySelectorAll('text').forEach((t) => {
      if (!t.textContent.trim()) return;
      let b;
      try { b = t.getBBox(); } catch (e) { return; }
      if (b.width === 0) return;
      if (b.x < x0 - 1 || b.x + b.width > x0 + W + 1 || b.y < y0 - 1 || b.y + b.height > y0 + H + 1) {
        const card = svg.closest('.vw-stat-card');
        const where = card && card.querySelector('.vw-stat-label') ? card.querySelector('.vw-stat-label').textContent.trim() : (svg.getAttribute('class') || 'chart');
        issues.push(`chart label outside "${where}": "${t.textContent.trim().slice(0, 30)}"`);
      }
    });
  });
  return [...new Set(issues)];
}

for (const width of WIDTHS) {
  for (const file of FILES) {
    test(`${file} at ${width}px: views and menus fit`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await openViewer(page);
      await loadFixture(page, file);
      const found = [];
      const check = async (where) => { for (const i of await page.evaluate(audit)) found.push(`${where}: ${i}`); };
      const close = async () => {
        await page.keyboard.press('Escape');
        await page.mouse.click(2, 795);
      };

      for (const view of ['table', 'stats', 'raw']) {
        await page.locator(`#vw-view-${view}`).click();
        await page.waitForTimeout(250);
        await check(view);
      }
      await page.locator('#vw-view-table').click();

      // Menus from the toolbar, the last column and the last cell
      const more = page.locator('#vw-more-btn');
      const openMore = async () => { if (await more.isVisible()) await more.click(); };
      if (await more.isVisible()) {
        await page.locator('#vw-find-btn').click();
        await check('search boxes');
        await page.locator('#vw-find-btn').click();
      }
      await openMore();
      await check('More');
      await page.locator('#vw-export-btn').click();
      await check('Export menu');
      await close();
      await openMore();
      if (await page.locator('#vw-view-menu-btn').isVisible()) {
        await page.locator('#vw-view-menu-btn').click();
        await check('Display menu');
        await close();
      }
      await page.locator('#vw-help-btn').click();
      await check('Help menu');
      await close();
      const icons = page.locator('.vw-table thead th .col-filter-icon:visible');
      if (await icons.count()) {
        const last = icons.last();
        await last.scrollIntoViewIfNeeded();
        await last.click();
        await check('column menu (last column)');
        await close();
      }
      const cells = page.locator('.vw-table tbody tr:first-child td');
      if (await cells.count()) {
        const box = await cells.last().boundingBox();
        if (box) {
          const x = Math.min(box.x + box.width - 4, width - 4);
          await page.mouse.click(x, box.y + box.height / 2, { button: 'right' });
          await check('cell menu (last cell)');
          await close();
        }
      }
      expect(found).toEqual([]);
    });
  }
}
