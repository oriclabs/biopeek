// Statistics on the Stats view, against values worked out by hand from the
// files themselves.
const { test, expect } = require('@playwright/test');
const { openViewer, loadFixture } = require('./helpers');

async function openStats(page) {
  await page.locator('#vw-view-stats').click();
  await page.waitForTimeout(500);
  return (await page.locator('#vw-content').innerText()).replace(/\s+/g, ' ');
}

async function loadText(page, name, text) {
  await page.locator('#vw-file-input').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  await page.waitForSelector('#vw-workspace.active');
  await page.waitForTimeout(300);
}

test('FASTA: the GC distribution has the sequences in it', async ({ page }) => {
  await openViewer(page);
  await loadFixture(page, 'sample.fasta'); // three sequences, each 50% GC
  const text = await openStats(page);
  expect(text).toMatch(/GC % 50\.0%/);
  const chart = await page.evaluate(() => {
    const heading = [...document.querySelectorAll('#vw-content *')].find((el) => el.childElementCount === 0 && /^GC Content Distribution$/i.test(el.textContent.trim()));
    let card = heading;
    while (card && !card.querySelector('svg')) card = card.parentElement;
    if (!card) return null;
    const bars = [...card.querySelectorAll('svg rect')].filter((r) => Number(r.getAttribute('height')) > 0);
    // the count axis: its labels end at the axis (the value axis's are centred)
    const ticks = [...card.querySelectorAll('svg text[text-anchor="end"]')].map((t) => t.textContent).filter((t) => /^\d+$/.test(t));
    return { bars: bars.length, ticks };
  });
  expect(chart).not.toBeNull();
  expect(chart.bars).toBe(1);            // all three in the 50% bin
  expect(chart.ticks).toEqual(['0', '1', '2', '3']); // whole counts, none repeated
});

test('VCF: a gVCF-style file does not count no-variant records as SNPs', async ({ page }) => {
  await openViewer(page);
  const rows = [
    ['chr1', 100, 'A', 'G'], ['chr1', 200, 'C', 'A'], ['chr1', 300, 'T', '.'], ['chr1', 400, 'G', '.'],
    ['chr1', 500, 'A', 'AT'], ['chr1', 600, 'N', '<DEL>'],
  ].map(([c, p, r, a]) => `${c}\t${p}\t.\t${r}\t${a}\t50\tPASS\t.`).join('\n');
  await loadText(page, 'gvcf-like.vcf', '##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n' + rows + '\n');
  const text = await openStats(page);
  expect(text).toMatch(/VARIANTS 4 /i);
  expect(text).toMatch(/SNPS 2 /i);
  expect(text).toMatch(/INDELS 1 /i);
  expect(text).toMatch(/OTHER 1 /i);
  expect(text).toMatch(/TI\/TV RATIO 1\.00/i);
  expect(text).toMatch(/NO-VARIANT RECORDS 2/i);
});

test('BED: overlapping regions are covered once', async ({ page }) => {
  await openViewer(page);
  await loadText(page, 'overlap.bed', 'chr1\t100\t200\na\nchr1\t150\t300\nchr2\t0\t50\n'.replace('a\n', ''));
  const text = await openStats(page);
  expect(text).toMatch(/REGIONS 3 /i);
  expect(text).toMatch(/TOTAL BP COVERED 250 /i); // 100-300 on chr1, 0-50 on chr2
});
