// BioPeek Chrome Extension — Background Service Worker
// Handles context menus and viewer tab management.
//
// It does not listen to downloads. Chrome lets one extension name each
// download, so a listener that answers for every file competes with download
// managers and earns the user a warning; BioPeek opens files from the
// right-click menu and the popup instead.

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

chrome.runtime.onInstalled.addListener(function () {
  // Right-click on links
  chrome.contextMenus.create({
    id: "biopeek-open-link",
    title: "Open in BioPeek",
    contexts: ["link"],
    targetUrlPatterns: BIO_EXTENSIONS.flatMap(function (ext) {
      return [
        "*://*/*" + ext,
        "*://*/*" + ext + "?*",
        "*://*/*" + ext + ".gz",
        "*://*/*" + ext.toUpperCase(),
      ];
    })
  });

  // Right-click on page (for any link not caught by patterns)
  chrome.contextMenus.create({
    id: "biopeek-open-page",
    title: "Open current page in BioPeek",
    contexts: ["page"],
    documentUrlPatterns: BIO_EXTENSIONS.flatMap(function (ext) {
      return ["*://*/*" + ext, "*://*/*" + ext + "?*"];
    })
  });

  // Right-click on selected text (analyze as sequence)
  chrome.contextMenus.create({
    id: "biopeek-analyze-selection",
    title: "Analyze selection in BioPeek",
    contexts: ["selection"]
  });
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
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
  var viewerUrl = chrome.runtime.getURL("viewer.html") + "?url=" + encodeURIComponent(url);
  chrome.tabs.create({ url: viewerUrl });
}

function openTextInViewer(text) {
  // Store text in session storage, open viewer, it will pick it up
  chrome.storage.session.set({ pendingText: text }, function () {
    chrome.tabs.create({ url: chrome.runtime.getURL("viewer.html") + "?source=clipboard" });
  });
}

// Messages from BioPeek's own popup and viewer
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg.type === "open-viewer") {
    chrome.tabs.create({ url: chrome.runtime.getURL("viewer.html") });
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
// Chrome also refuses messages from any extension not listed under
// externally_connectable in the manifest; the check below is the same list,
// kept here so a manifest edit alone cannot widen it.
var BIOGIST_IDS = [
  "degdkeiicghnkmgocjkpafjijacgeomd", // Chrome Web Store
  "lfehcnajbejpckdcinlgjdjdnhfjbdph"  // Edge Add-ons
];

chrome.runtime.onMessageExternal.addListener(function (msg, sender, sendResponse) {
  if (!sender || BIOGIST_IDS.indexOf(sender.id) === -1) return;
  if (!msg || msg.type !== "open-url" || !/^https?:\/\//i.test(String(msg.url || ""))) {
    sendResponse({ ok: false, error: "BioPeek opens http(s) links only" });
    return;
  }
  openUrlInViewer(msg.url);
  sendResponse({ ok: true });
});
