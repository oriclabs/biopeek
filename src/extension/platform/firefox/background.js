// BioPeek — Firefox Background Script
// Uses browser.* namespace (Firefox MV3)
// Handles context menus and viewer tab management. Like the Chrome build it
// does not watch downloads; files are opened from the right-click menu and
// the popup.

const BIO_EXTENSIONS = [
  ".fasta", ".fa", ".fna", ".faa",
  ".fastq", ".fq",
  ".vcf",
  ".bed", ".bedgraph", ".bedGraph", ".bdg", ".narrowPeak", ".narrowpeak", ".broadPeak", ".broadpeak",
  ".gff", ".gff3", ".gtf",
  ".sam", ".bam",
  ".pdb", ".cif", ".mmcif",
  ".gb", ".gbk", ".gbff", ".genbank", ".embl",
  ".csv", ".tsv"
];

// ── Context Menu ──────────────────────────────────────────────────

browser.runtime.onInstalled.addListener(function () {
  // Right-click on links
  browser.contextMenus.create({
    id: "biopeek-open-link",
    title: "Open in BioPeek",
    contexts: ["link"],
    targetUrlPatterns: BIO_EXTENSIONS.flatMap(function (ext) {
      return [
        "*://*/*" + ext,
        "*://*/*" + ext + "?*",
        "*://*/*" + ext + ".gz",
        "*://*/*" + ext.toUpperCase()
      ];
    })
  });

  // Right-click on page (for any link not caught by patterns)
  browser.contextMenus.create({
    id: "biopeek-open-page",
    title: "Open current page in BioPeek",
    contexts: ["page"],
    documentUrlPatterns: BIO_EXTENSIONS.flatMap(function (ext) {
      return ["*://*/*" + ext, "*://*/*" + ext + "?*"];
    })
  });

  // Right-click on selected text (analyze as sequence)
  browser.contextMenus.create({
    id: "biopeek-analyze-selection",
    title: "Analyze selection in BioPeek",
    contexts: ["selection"]
  });
});

browser.contextMenus.onClicked.addListener(function (info, tab) {
  if (info.menuItemId === "biopeek-open-link") {
    openUrlInViewer(info.linkUrl);
  } else if (info.menuItemId === "biopeek-open-page") {
    openUrlInViewer(info.pageUrl);
  } else if (info.menuItemId === "biopeek-analyze-selection") {
    openTextInViewer(info.selectionText);
  }
});

// ── Viewer Tab Management ─────────────────────────────────────────

function openUrlInViewer(url) {
  var viewerUrl = browser.runtime.getURL("viewer.html") + "?url=" + encodeURIComponent(url);
  browser.tabs.create({ url: viewerUrl });
}

function openTextInViewer(text) {
  browser.storage.session.set({ pendingText: text }).then(function () {
    browser.tabs.create({ url: browser.runtime.getURL("viewer.html") + "?source=clipboard" });
  });
}

// Messages from BioPeek's own popup and viewer
browser.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg.type === "open-viewer") {
    browser.tabs.create({ url: browser.runtime.getURL("viewer.html") });
    sendResponse({ ok: true });
  } else if (msg.type === "open-viewer-url") {
    openUrlInViewer(msg.url);
    sendResponse({ ok: true });
  }
});

// ── BioGist hand-off ──────────────────────────────────────────────
// BioGist finds links to data files on a page and sends one here to open in
// the viewer. Only BioGist may ask (by its store ids; the Edge store gives it
// a different id from the Chrome Web Store), and only for an http(s) URL. The
// viewer then loads the URL as it does any URL the user gives it.
// Firefox does not support externally_connectable, so this check is what
// keeps other extensions out.
var BIOGIST_IDS = [
  "biogist@oriclabs.com"
];

browser.runtime.onMessageExternal.addListener(function (msg, sender, sendResponse) {
  if (!sender || BIOGIST_IDS.indexOf(sender.id) === -1) return;
  if (!msg || msg.type !== "open-url" || !/^https?:\/\//i.test(String(msg.url || ""))) {
    sendResponse({ ok: false, error: "BioPeek opens http(s) links only" });
    return;
  }
  openUrlInViewer(msg.url);
  sendResponse({ ok: true });
});
