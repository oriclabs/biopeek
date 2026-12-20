// The FASTQ QC Summary: its GC content covers every read loaded (G and C of
// A, C, G and T, as FastQC counts), and its median read quality is the
// middle of the reads' mean qualities, the mean of the middle two for an
// even number of reads.
const { test, expect } = require('@playwright/test');
const { openViewer } = require('./helpers');

test('GC of every read, and the median of an even number of reads', async ({ page }) => {
  await openViewer(page);
  // 5,000 reads of A at Q40, then 5,000 of GGNN at Q10: GC is the G of the
  // A, C, G and T (10,000 of 30,000), the median quality (40 + 10) / 2
  const reads = [];
  for (let i = 0; i < 5000; i++) reads.push('@a' + i + '\nAAAA\n+\nIIII');
  for (let i = 0; i < 5000; i++) reads.push('@g' + i + '\nGGNN\n+\n++++');
  await page.locator('#vw-file-input').setInputFiles({ name: 'mixed.fastq', mimeType: 'text/plain', buffer: Buffer.from(reads.join('\n') + '\n') });
  await expect(page.locator('#vw-format-chip')).toContainText('FASTQ');
  await page.locator('#vw-fastq-qc-btn').click();
  const panel = page.locator('#vw-fastq-qc-panel');
  await expect(panel.locator('tr', { hasText: 'GC content' })).toContainText('33.3%');
  await expect(panel.locator('tr', { hasText: 'Median quality' })).toContainText('Q25.0');
  await expect(panel.locator('tr', { hasText: 'Total reads' })).toContainText('10,000');
});
