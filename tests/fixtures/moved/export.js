// Hands an app's saved data to the app's new address.
//
// BioPeek and BioKhoj moved from biolang.dev to their own subdomains. Browsers
// keep saved data per address, so on its first visit the moved app opens this
// page in a hidden frame and asks for its data. This page answers only those
// apps, each with only its own data, and clears that data once the app says it
// is saved. Nothing is sent to a server: the two pages talk to each other in
// the browser.
//
// The other half is move-from-biolang-dev.js in each app's repository.
(function () {
  "use strict";

  var PROTOCOL = "biolang-move/1";

  // send: the settings to hand over. clear: the ones to remove afterwards;
  // "theme" is the whole site's setting, so it is shared but not removed.
  var APPS = {
    "https://peek.biolang.dev": {
      send: /^(vw-|theme$)/,
      clear: /^vw-/,
      databases: ["BioPeekHistory"]
    },
    "https://khoj.biolang.dev": {
      send: /^biokhoj-/,
      clear: /^biokhoj-/,
      databases: ["BioKhojDB"]
    }
  };

  var status = document.getElementById("status");
  function say(text) { if (status) status.textContent = text; }

  if (window.parent === window) {
    say("This page hands saved data to BioPeek and BioKhoj at their new addresses. Open the app itself: https://peek.biolang.dev or https://khoj.biolang.dev.");
    return;
  }

  function request(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function storageKeys(pattern) {
    var keys = [];
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (pattern.test(k)) keys.push(k);
      }
    } catch (e) { /* storage blocked: nothing to hand over */ }
    return keys;
  }

  // Opens a database only if it exists; never creates one.
  function openExisting(name) {
    return new Promise(function (resolve, reject) {
      var created = false;
      var req = indexedDB.open(name);
      req.onupgradeneeded = function (e) {
        created = true;
        e.target.transaction.abort();
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function (e) {
        if (created) { e.preventDefault(); resolve(null); } else reject(req.error);
      };
    });
  }

  // The database's version, tables, indexes and rows: enough to rebuild it.
  function dump(name) {
    return openExisting(name).then(function (db) {
      if (!db) return null;
      var names = Array.prototype.slice.call(db.objectStoreNames);
      var out = { name: name, version: db.version, stores: [] };
      if (!names.length) { db.close(); return out; }
      var tx = db.transaction(names, "readonly");
      return Promise.all(names.map(function (storeName) {
        var store = tx.objectStore(storeName);
        var indexes = Array.prototype.map.call(store.indexNames, function (n) {
          var i = store.index(n);
          return { name: i.name, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry };
        });
        return Promise.all([request(store.getAllKeys()), request(store.getAll())]).then(function (r) {
          out.stores.push({
            name: storeName,
            keyPath: store.keyPath,
            autoIncrement: store.autoIncrement,
            indexes: indexes,
            rows: r[0].map(function (key, n) { return { key: key, value: r[1][n] }; })
          });
        });
      })).then(function () { db.close(); return out; });
    });
  }

  function remove(name) {
    return new Promise(function (resolve) {
      var req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = req.onblocked = function () { resolve(); };
    });
  }

  window.addEventListener("message", function (e) {
    var app = APPS[e.origin];
    var m = e.data;
    if (!app || e.source !== window.parent || !m || m.type !== PROTOCOL) return;
    function reply(part, extra) {
      var msg = { type: PROTOCOL, part: part };
      for (var k in extra) msg[k] = extra[k];
      e.source.postMessage(msg, e.origin);
    }

    if (m.part === "send") {
      var keys = {};
      storageKeys(app.send).forEach(function (k) { keys[k] = localStorage.getItem(k); });
      reply("keys", { keys: keys });
      var chain = Promise.resolve();
      app.databases.forEach(function (name) {
        chain = chain.then(function () {
          return dump(name).then(function (d) { if (d) reply("database", { database: d }); });
        });
      });
      chain.then(function () { reply("done"); }, function (err) {
        reply("error", { message: String(err && err.message || err) });
      });
    } else if (m.part === "clear") {
      storageKeys(app.clear).forEach(function (k) {
        try { localStorage.removeItem(k); } catch (err) { /* nothing to remove */ }
      });
      Promise.all(app.databases.map(remove)).then(function () { reply("cleared"); });
    }
  });

  say("Handing saved data to the app…");
  window.parent.postMessage({ type: PROTOCOL, part: "ready" }, "*");
})();
