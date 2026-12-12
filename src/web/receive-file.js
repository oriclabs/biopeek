// Takes one file from BioLang Studio, when Studio opened this page for it
// ("biopeek-open/1"). In the web app only. How it goes:
//
//   Studio opens    https://peek.biolang.dev/?open=message
//   this page says  { type: "biopeek-open/1", part: "ready" }
//   Studio sends    { type: "biopeek-open/1", part: "file", name, text }, or buffer in place of text
//   this page says  { ..., part: "opened" }, or { ..., part: "error", message }
//
// Everything stays between two pages in the same browser. A file is taken
// only from the window that opened this one, only while that window shows one
// of the sites below, and only once; it is then treated as a dropped file.
(function (root) {
  "use strict";

  var TYPE = "biopeek-open/1";
  var ORIGINS = ["https://studio.biolang.dev", "https://biolang.dev"];
  var LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;
  var MAX_BYTES = 300 * 1024 * 1024;

  // A copy of BioPeek being developed on this computer (and only that) also
  // takes files from a Studio being developed on it.
  function allowed(origin, here) {
    return ORIGINS.indexOf(origin) !== -1 || (LOCAL.test(here) && LOCAL.test(origin));
  }

  function isBuffer(v) { return Object.prototype.toString.call(v) === "[object ArrayBuffer]"; }

  // { name, data } for a message that holds a file, or { error }.
  function check(data, max) {
    max = max || MAX_BYTES;
    if (typeof data.name !== "string") return { error: "The file has no name." };
    // As a file's own name: without folders or control characters
    var name = data.name.slice(0, 4096).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, "").trim();
    if (!name || name === "." || name === "..") return { error: "The file has no name." };
    if (name.length > 255) return { error: "The file's name is too long." };
    var hasText = data.text !== undefined, hasBuffer = data.buffer !== undefined;
    if (hasText === hasBuffer) return { error: "Send the file as either text or buffer." };
    if (hasText && typeof data.text !== "string") return { error: "The file's text is not text." };
    if (hasBuffer && !isBuffer(data.buffer)) return { error: "The file's buffer is not an ArrayBuffer." };
    var size = hasText ? data.text.length : data.buffer.byteLength;
    if (!size) return { error: "The file is empty." };
    if (size > max) return { error: "The file is larger than " + Math.round(max / 1024 / 1024) + " MB. Save it and open it in BioPeek from disk." };
    return { name: name, data: hasText ? data.text : data.buffer };
  }

  // Waits for the file. `open(File)` gives a promise: kept when the file is
  // shown, broken with an Error that says why not. Returns false when this
  // page was not opened to receive one.
  function listen(win, open, done) {
    if (new URLSearchParams(win.location.search).get("open") !== "message") return false;
    var from = win.opener;
    if (!from || from === win) { done("missing"); return true; }
    function onMessage(e) {
      var d = e.data;
      if (e.source !== from || !allowed(e.origin, win.location.origin)) return;
      if (!d || typeof d !== "object" || d.type !== TYPE || d.part !== "file") return;
      win.removeEventListener("message", onMessage);
      // A reload should not wait for a second file
      try { win.history.replaceState(null, "", win.location.pathname); } catch (x) { /* a page without an address */ }
      function answer(part, message) {
        var m = { type: TYPE, part: part };
        if (message) m.message = message;
        try { from.postMessage(m, e.origin); } catch (x) { /* it has been closed */ }
      }
      var file = check(d);
      if (file.error) { answer("error", file.error); done("refused", file.error); return; }
      open(new win.File([file.data], file.name)).then(function () { answer("opened"); done("opened"); }, function (err) { answer("error", String(err && err.message || err).slice(0, 500)); done("failed"); });
    }
    win.addEventListener("message", onMessage);
    // To whichever page opened this one, as there is nothing in it to keep
    from.postMessage({ type: TYPE, part: "ready" }, "*");
    return true;
  }

  var api = { TYPE: TYPE, MAX_BYTES: MAX_BYTES, allowed: allowed, check: check, listen: listen };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekReceive = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
