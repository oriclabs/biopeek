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

module.exports = { shownNumber, agree, readCards };
