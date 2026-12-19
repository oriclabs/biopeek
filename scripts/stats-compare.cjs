// How a figure the Stats view shows is compared with a reference figure.
// Shared by scripts/check-stats.mjs and tests/e2e/stats-reference.spec.js.

// "12,345" "50.0%" "4.00" -> the number and how many decimals were shown.
function shownNumber(text) {
  const t = String(text).trim().replace(/,/g, "").replace(/%$/, "");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) return null;
  const decimals = (t.split(/[eE]/)[0].split(".")[1] || "").length;
  return { value: Number(t), decimals };
}

// Counts must be equal; other numbers equal at the precision shown (half a
// unit of the last decimal shown); text must be the same. A reference
// number given as text (as a tool printed it) sets the precision when it
// has fewer decimals.
function agree(shown, expected) {
  const a = shownNumber(shown), b = shownNumber(expected);
  if (a && b) {
    // A reference given as printed text is compared at its own precision
    // too, whichever is coarser
    const decimals = typeof expected === "string" ? Math.min(a.decimals, b.decimals) : a.decimals;
    const tolerance = 0.5 * Math.pow(10, -decimals) + 1e-9 * Math.abs(b.value);
    return Math.abs(a.value - b.value) <= tolerance;
  }
  return String(shown).trim() === String(expected).trim();
}

// The label and value of every card of the Stats view now shown.
// Runs in the page: [label, shown] of every Stats card, and of each line of
// a BAM file's read counts table ("Read counts: Duplicates"; the failed-QC
// column as "Read counts, failed QC: ..."), its percentage left out.
function readCards() {
  const cards = [...document.querySelectorAll("#vw-content .vw-stat-card")]
    .map((c) => [c.querySelector(".vw-stat-label")?.textContent?.trim(), c.querySelector(".vw-stat-value")?.textContent?.trim()])
    .filter(([label, value]) => label && value != null);
  for (const tr of document.querySelectorAll("#vw-content .vw-bam-counts tbody tr")) {
    const [name, passed, failed] = [...tr.cells].map((td) => td.textContent.trim());
    cards.push(["Read counts: " + name, passed.replace(/\s*\(.*\)$/, "")]);
    if (failed !== undefined) cards.push(["Read counts, failed QC: " + name, failed]);
  }
  return cards;
}

// Runs in the page: each chart's title and the data its marks carry in
// their tooltips ("[10, 20): 31" for a histogram bar, "chr1: 120 (4.0%)"
// for a bar, "Pos 12: mean Q35.2" for a per-base quality bar).
function readCharts() {
  const out = {};
  for (const card of document.querySelectorAll("#vw-content .vw-stat-card")) {
    const svg = card.querySelector("svg");
    const title = card.querySelector(".vw-stat-label")?.textContent?.trim();
    if (!svg || !title) continue;
    out[title] = [...svg.querySelectorAll("title")].map((t) => t.textContent.trim()).filter((t) => /: /.test(t));
  }
  return out;
}

const number = (text) => Number(String(text).replace(/,/g, ""));

// Compares a chart's marks with a reference: { type: "histogram", counts:
// { value: n } } (each bar's count is the values in its range), { type:
// "bars", counts: { label: n } }, or { type: "means", values: { position:
// mean }, decimals } (per-position means as shown). Returns the marks
// checked and those that differ.
// A chart that says it is sampled ("10,000 of 235,527 records, sampled")
// is compared by each bar's share: within three standard errors of the
// reference's share, plus half a percent.
function chartAgree(marks, spec, sampled) {
  const bad = [];
  let checked = 0;
  if (spec.type === "histogram") {
    // The reference values binned as BioPeek bins them (svgHistogram: as
    // many equal bins from the smallest value to the largest as there are
    // bars, the last one closed), then compared bar by bar. spec.round
    // rounds the values first, as BioPeek holds them (GC % to 0.1).
    const r = spec.round !== undefined ? Math.pow(10, spec.round) : 0;
    const values = Object.entries(spec.counts).map(([v, n]) => [r ? Math.round(Number(v) * r) / r : Number(v), n]);
    const total = values.reduce((a, [, n]) => a + n, 0);
    const shown = marks.map((m) => m.match(/: ([\d,]+)$/)).filter(Boolean).map((m) => number(m[1]));
    if (!shown.length) return { checked: 0, bad };
    const min = Math.min(...values.map(([v]) => v)), max = Math.max(...values.map(([v]) => v));
    const bins = min === max ? 1 : shown.length;
    const binW = min === max ? 1 : (max - min) / bins;
    const want = new Array(bins).fill(0);
    for (const [v, n] of values) want[min === max ? 0 : Math.min(Math.floor((v - min) / binW), bins - 1)] += n;
    if (bins !== shown.length) bad.push(`${shown.length} bars, reference values make ${bins}`);
    const shownTotal = shown.reduce((a, n) => a + n, 0);
    shown.forEach((n, i) => {
      checked++;
      if (sampled) {
        const p = want[i] / total, got = n / shownTotal;
        if (Math.abs(got - p) > 3 * Math.sqrt(p * (1 - p) / shownTotal) + 0.005) bad.push(`${marks[i]} (${(got * 100).toFixed(2)}%, reference ${(p * 100).toFixed(2)}%)`);
      } else if (want[i] !== n) bad.push(`${marks[i]} (reference ${want[i]})`);
    });
    if (!sampled && shownTotal !== total) bad.push(`bars hold ${shownTotal} values, reference ${total}`);
  } else if (spec.type === "bars") {
    for (const mark of marks) {
      const m = mark.match(/^(.*): ([\d,]+)(?: \(|$)/);
      if (!m || !(m[1] in spec.counts)) continue;
      checked++;
      if (number(m[2]) !== spec.counts[m[1]]) bad.push(`${mark} (reference ${spec.counts[m[1]]})`);
    }
  } else if (spec.type === "means") {
    const tolerance = 0.5 * Math.pow(10, -(spec.decimals ?? 1)) + 1e-9;
    for (const mark of marks) {
      const m = mark.match(/^Pos (\d+): mean Q([\d.]+)$/);
      if (!m || !(m[1] in spec.values)) continue;
      checked++;
      if (Math.abs(Number(m[2]) - spec.values[m[1]]) > tolerance) bad.push(`${mark} (reference ${spec.values[m[1]].toFixed(3)})`);
    }
  }
  return { checked, bad };
}

module.exports = { shownNumber, agree, readCards, readCharts, chartAgree };
