// Brings this app's saved data over from its old address, biolang.dev.
//
// Browsers keep saved data per address, so an app that moves to its own
// subdomain would otherwise start empty. The first time the app opens here,
// it loads https://biolang.dev/moved/export.html in a hidden frame; that page
// sends back this app's data (and only this app's), the app saves it here, and
// the old copy is cleared. Nothing leaves the browser: the two pages talk to
// each other directly, and both belong to biolang.dev.
//
// Rules:
// - It runs once. A flag records that the move is done (or that there was
//   nothing to move); without an answer it tries again next time, three times
//   at most.
// - It never overwrites: a setting already saved here wins, and a table that
//   already has rows here is left alone.
// - It never loses: the old copy is cleared only when everything in it is
//   here. If something could not be saved (the browser's storage is full,
//   say), the old copy stays and the next visit tries again.
//
// The same file is used by BioPeek and BioKhoj; the other half is moved/export.js
// on biolang.dev (biolang-website).
(function (root) {
  "use strict";

  var OLD_ORIGIN = "https://biolang.dev";
  // Only the apps' real new addresses take part. A local or self-hosted copy
  // has nothing at biolang.dev to collect, and does not ask.
  var NEW_ORIGINS = ["https://peek.biolang.dev", "https://khoj.biolang.dev"];
  var PROTOCOL = "biolang-move/1";
  var FLAG = "moved-from-biolang-dev";
  var TRIES = "moved-from-biolang-dev-tries";
  var MAX_TRIES = 3;

  function read(key) {
    try { return root.localStorage.getItem(key); } catch (e) { return null; }
  }
  function write(key, value) {
    try { root.localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function request(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  // Opens the database as it already is here, or creates it with the old
  // copy's version and tables when it does not exist yet.
  function openDatabase(dump) {
    return new Promise(function (resolve, reject) {
      var existing = root.indexedDB.open(dump.name);
      var created = false;
      existing.onupgradeneeded = function (e) {
        // Version 0: the database is new. Undo the empty one; it is made
        // again below at the right version.
        created = true;
        e.target.transaction.abort();
      };
      existing.onsuccess = function () { resolve(existing.result); };
      existing.onerror = function (e) {
        if (!created) { reject(existing.error); return; }
        e.preventDefault(); // the abort above, not a failure
        var fresh = root.indexedDB.open(dump.name, dump.version);
        fresh.onupgradeneeded = function () {
          var db = fresh.result;
          dump.stores.forEach(function (s) {
            if (db.objectStoreNames.contains(s.name)) return;
            var store = db.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement });
            s.indexes.forEach(function (i) {
              store.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
            });
          });
        };
        fresh.onsuccess = function () { resolve(fresh.result); };
        fresh.onerror = function () { reject(fresh.error); };
      };
    });
  }

  // Saves one database's rows; returns how many rows it saved and whether any
  // table had to be left out.
  function importDatabase(dump) {
    return openDatabase(dump).then(function (db) {
      var saved = 0, skipped = false;
      var chain = Promise.resolve();
      dump.stores.forEach(function (s) {
        chain = chain.then(function () {
          if (!s.rows.length) return;
          if (!db.objectStoreNames.contains(s.name)) { skipped = true; return; }
          var tx = db.transaction(s.name, "readwrite");
          var store = tx.objectStore(s.name);
          return request(store.count()).then(function (n) {
            if (n > 0) { skipped = true; tx.abort(); return; }
            s.rows.forEach(function (r) {
              if (store.keyPath === null) store.put(r.value, r.key);
              else store.put(r.value);
            });
            return new Promise(function (resolve, reject) {
              tx.oncomplete = function () { saved += s.rows.length; resolve(); };
              tx.onerror = tx.onabort = function () { reject(tx.error); }; // a full disk aborts without an error
            });
          });
        });
      });
      return chain.then(function () {
        db.close();
        return { saved: saved, skipped: skipped };
      }, function (err) { db.close(); throw err; });
    });
  }

  function importAll(keys, dumps) {
    var saved = 0, skipped = false, failed = false;
    Object.keys(keys || {}).forEach(function (k) {
      if (read(k) === null && write(k, keys[k])) saved++;
      var here = read(k);
      if (here === null) failed = true;
      // Another value here wins; "theme" is not cleared at the old address.
      else if (here !== keys[k] && k !== "theme") skipped = true;
    });
    var chain = Promise.resolve();
    dumps.forEach(function (dump) {
      chain = chain.then(function () {
        return importDatabase(dump).then(function (r) {
          saved += r.saved;
          skipped = skipped || r.skipped;
        });
      });
    });
    return chain.then(function () { return { saved: saved, skipped: skipped, failed: failed }; });
  }

  // Resolves with { moved, saved, reason }; never rejects, so an app can
  // always start afterwards.
  function run(options) {
    options = options || {};
    var page = options.page || OLD_ORIGIN + "/moved/export.html";
    var waitMs = options.waitMs || 3000;
    if (NEW_ORIGINS.indexOf(root.location.origin) < 0) return Promise.resolve({ moved: false, reason: "not a moved app's address" });
    if (read(FLAG)) return Promise.resolve({ moved: false, reason: "already checked" });
    if (!root.indexedDB || typeof root.postMessage !== "function") return Promise.resolve({ moved: false, reason: "unsupported" });
    // Offline (an installed app opened without a connection): there is no one
    // to ask, and waiting would only delay the app. This does not use a try.
    if (root.navigator && root.navigator.onLine === false) return Promise.resolve({ moved: false, reason: "offline" });
    var tries = Number(read(TRIES)) || 0;
    if (tries >= MAX_TRIES) {
      write(FLAG, "gave up");
      return Promise.resolve({ moved: false, reason: "gave up" });
    }
    write(TRIES, String(tries + 1));

    return new Promise(function (resolve) {
      var frame = root.document.createElement("iframe");
      frame.hidden = true;
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.title = "Moving saved data from biolang.dev";
      frame.src = page;
      var keys = {}, dumps = [], timer = null, outcome = null, ready = false;

      function finish(result) {
        clearTimeout(timer);
        root.removeEventListener("message", onMessage);
        frame.remove();
        resolve(result);
      }
      function wait(ms, reason) {
        clearTimeout(timer);
        timer = setTimeout(function () { finish(outcome || { moved: false, reason: reason }); }, ms);
      }
      function send(part) {
        frame.contentWindow.postMessage({ type: PROTOCOL, part: part }, OLD_ORIGIN);
      }
      function onMessage(e) {
        if (e.origin !== OLD_ORIGIN || e.source !== frame.contentWindow) return;
        var m = e.data;
        if (!m || m.type !== PROTOCOL) return;
        if (m.part === "ready") {
          ready = true;
          send("send");
          wait(20000, "the old address stopped answering"); // a large history takes a moment
        } else if (m.part === "keys") {
          keys = m.keys || {};
        } else if (m.part === "database") {
          dumps.push(m.database);
        } else if (m.part === "error") {
          finish({ moved: false, reason: m.message || "the old address could not read its data" });
        } else if (m.part === "done") {
          importAll(keys, dumps).then(function (r) {
            if (r.failed) { // keep the old copy, and try again next time
              finish({ moved: r.saved > 0, saved: r.saved, cleared: false, reason: "could not save everything here" });
              return;
            }
            write(FLAG, "1");
            if (r.saved === 0) { finish({ moved: false, saved: 0, reason: "nothing to move" }); return; }
            outcome = { moved: true, saved: r.saved, cleared: false };
            if (r.skipped) { finish(outcome); return; } // keep the old copy: not all of it came over
            send("clear");
            wait(10000, "");
          }, function (err) {
            finish({ moved: false, reason: "could not save here: " + (err && err.message) });
          });
        } else if (m.part === "cleared") {
          outcome.cleared = true;
          finish(outcome);
        }
      }

      root.addEventListener("message", onMessage);
      wait(waitMs, "the old address did not answer");
      // The old page says "ready" while it loads, so a frame that has loaded
      // without saying it holds an error page: no connection, or no page.
      frame.addEventListener("load", function () {
        if (!ready) wait(500, "the old address did not answer");
      });
      (root.document.body || root.document.documentElement).appendChild(frame);
    });
  }

  root.BiolangMove = { run: run, PROTOCOL: PROTOCOL, FLAG: FLAG, OLD_ORIGIN: OLD_ORIGIN };
})(window);
