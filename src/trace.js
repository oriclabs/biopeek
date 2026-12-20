// The chromatogram of a Sanger read (src/abif.js reads the file): the four
// traces, each base call at its peak with its quality as a bar, and the
// ends Mott trimming would drop shaded. It scrolls sideways; only the part
// in view is drawn. A fragment analysis file (.fsa, no base calls) shows
// its dye channels.
(function(root) {
  "use strict";

  // Base colours as most trace viewers draw them (G is the page's ink)
  var BASE = { A: "#2ca02c", C: "#1f77b4", T: "#d62728" };
  var DYES = ["#1f77b4", "#2ca02c", "#e6b800", "#d62728", "#ff7f0e"];

  function mount(container, opts) {
    var r = opts.read, state = opts.state || {}, doc = container.ownerDocument;
    var css = root.getComputedStyle(doc.documentElement);
    var ink = css.getPropertyValue("--vw-text").trim() || "#222", dim = css.getPropertyValue("--vw-text-dim").trim() || "#777";
    var line = css.getPropertyValue("--vw-border").trim() || "#ccc";
    var points = r.channels.length ? r.channels[0].data.length : 0;
    var top = 0;
    r.channels.forEach(function(c) { for (var i = 0; i < c.data.length; i++) if (c.data[i] > top) top = c.data[i]; });
    // G is drawn in the page's ink; dyes of a fragment file in turn
    var colour = function(name, k) { return BASE[name] || (name === "G" ? ink : DYES[k % DYES.length]); };
    state.zoom = state.zoom || 2;
    state.height = state.height || 1;

    var wrap = doc.createElement("div");
    wrap.className = "vw-trace";
    var bar = doc.createElement("div");
    bar.className = "vw-trace-bar";
    var button = function(label, title, fn) {
      var b = doc.createElement("button");
      b.type = "button"; b.className = "vw-tbtn"; b.textContent = label; b.title = title;
      b.addEventListener("click", fn);
      bar.appendChild(b);
      return b;
    };
    button("\u2212", "Zoom out", function() { setZoom(state.zoom / 1.5); });
    button("+", "Zoom in", function() { setZoom(state.zoom * 1.5); });
    button("Taller", "Make the peaks taller", function() { state.height = Math.min(16, state.height * 1.5); draw(); });
    button("Shorter", "Make the peaks shorter", function() { state.height = Math.max(0.25, state.height / 1.5); draw(); });
    var findLabel = doc.createElement("label");
    findLabel.textContent = "Find ";
    var find = doc.createElement("input");
    find.type = "search";
    find.placeholder = r.fragment ? "" : "base or sequence";
    find.setAttribute("aria-label", "Find a base number or a sequence");
    find.disabled = r.fragment;
    findLabel.appendChild(find);
    bar.appendChild(findLabel);
    var found = doc.createElement("span");
    found.className = "vw-trace-found";
    found.setAttribute("aria-live", "polite");
    bar.appendChild(found);
    if (!r.fragment) {
      button("FASTA", "Save the read as FASTA (the trimmed part)", function() {
        var seq = r.sequence.substring(r.trim[0], r.trim[1]);
        opts.save(new Blob([">" + opts.name + " trimmed " + (r.trim[0] + 1) + "-" + r.trim[1] + "\n" + seq.replace(/(.{70})/g, "$1\n").replace(/\n$/, "") + "\n"], { type: "text/plain" }), base(opts.name) + ".trimmed.fasta");
      });
      button("FASTQ", "Save the read with its qualities (the trimmed part)", function() {
        opts.save(new Blob([opts.fastq(true)], { type: "text/plain" }), base(opts.name) + ".trimmed.fastq");
      });
      button("Whole read", "Save the whole read as FASTQ, untrimmed", function() {
        opts.save(new Blob([opts.fastq(false)], { type: "text/plain" }), base(opts.name) + ".fastq");
      });
    }
    wrap.appendChild(bar);

    var legend = doc.createElement("div");
    legend.className = "vw-trace-legend";
    var names = r.channels.map(function(c, k) { return [c.name, colour(c.name, k)]; });
    legend.innerHTML = names.map(function(n) { return '<span><i style="background:' + n[1] + '"></i>' + escapeText(n[0]) + "</span>"; }).join("") +
      (r.fragment ? "" : '<span class="vw-trace-note">Bars: quality of each base. Shaded: the ends trimming drops (' + (r.trim[0]) + " and " + (r.sequence.length - r.trim[1]) + " bases).</span>");
    wrap.appendChild(legend);

    var scroller = doc.createElement("div");
    scroller.className = "vw-trace-scroll";
    scroller.tabIndex = 0;
    scroller.setAttribute("role", "img");
    scroller.setAttribute("aria-label", r.fragment ? "Dye channels of " + opts.name : "Chromatogram of " + opts.name + ": " + r.sequence.length + " bases");
    var spacer = doc.createElement("div");
    spacer.className = "vw-trace-spacer";
    var canvas = doc.createElement("canvas");
    canvas.className = "vw-trace-canvas";
    scroller.appendChild(canvas);
    scroller.appendChild(spacer);
    wrap.appendChild(scroller);
    container.appendChild(wrap);

    var H = 260, dpr = root.devicePixelRatio || 1, g = canvas.getContext("2d");
    function width() { return Math.max(200, scroller.clientWidth); }
    function setZoom(z, keep) {
      var mid = (scroller.scrollLeft + width() / 2) / state.zoom;
      state.zoom = Math.max(0.05, Math.min(12, z));
      spacer.style.width = Math.ceil(points * state.zoom) + "px";
      scroller.scrollLeft = (keep !== undefined ? keep : mid) * state.zoom - width() / 2;
      draw();
    }
    function draw() {
      var w = width(), x0 = scroller.scrollLeft / state.zoom, x1 = x0 + w / state.zoom;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(H * dpr);
      canvas.style.width = w + "px"; canvas.style.height = H + "px";
      canvas.style.left = scroller.scrollLeft + "px";
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, H);
      var traceTop = r.fragment ? 8 : 44, traceBottom = H - 22, span = traceBottom - traceTop;
      var X = function(p) { return (p - x0) * state.zoom; };
      var Y = function(v) { return traceBottom - Math.min(span, v / (top || 1) * span * state.height); };
      // the ends trimming drops
      if (!r.fragment && r.peaks.length) {
        g.fillStyle = dim; g.globalAlpha = 0.12;
        var trimStartAt = r.trim[0] > 0 ? (r.peaks[r.trim[0] - 1] + r.peaks[r.trim[0]]) / 2 : 0;
        var trimEndAt = r.trim[1] < r.peaks.length ? (r.peaks[r.trim[1] - 1] + r.peaks[r.trim[1]]) / 2 : points;
        if (r.trim[1] <= r.trim[0]) { trimStartAt = points; trimEndAt = points; }
        if (trimStartAt > x0) g.fillRect(0, 0, X(trimStartAt), H);
        if (trimEndAt < x1) g.fillRect(X(trimEndAt), 0, w - X(trimEndAt), H);
        g.globalAlpha = 1;
      }
      // the traces
      var from = Math.max(0, Math.floor(x0) - 1), to = Math.min(points - 1, Math.ceil(x1) + 1);
      var step = Math.max(1, Math.floor(1 / state.zoom));
      r.channels.forEach(function(c, k) {
        g.strokeStyle = colour(c.name, k);
        g.lineWidth = 1.2;
        g.beginPath();
        for (var i = from; i <= to; i += step) {
          var v = c.data[i];
          if (step > 1) for (var j = i + 1; j < Math.min(i + step, to + 1); j++) if (c.data[j] > v) v = c.data[j];
          if (i === from) g.moveTo(X(i), Y(v)); else g.lineTo(X(i), Y(v));
        }
        g.stroke();
      });
      g.strokeStyle = line;
      g.beginPath(); g.moveTo(0, traceBottom + 0.5); g.lineTo(w, traceBottom + 0.5); g.stroke();
      // base calls, their qualities and numbers
      if (!r.fragment) {
        var room = state.zoom * (r.peaks.length > 1 ? (r.peaks[r.peaks.length - 1] - r.peaks[0]) / (r.peaks.length - 1) : 10);
        g.textAlign = "center"; g.textBaseline = "top";
        g.font = (room >= 9 ? "600 12px " : "600 9px ") + "ui-monospace, monospace";
        for (var b = 0; b < r.peaks.length; b++) {
          var p = r.peaks[b];
          if (p < x0 - 5 || p > x1 + 5) continue;
          var x = X(p), q = r.qualities[b] || 0, ch = r.sequence.charAt(b);
          g.fillStyle = dim; g.globalAlpha = 0.35;
          var qh = Math.min(60, q) / 60 * 22;
          g.fillRect(x - Math.max(1, room * 0.35), 26 - qh, Math.max(2, room * 0.7), qh);
          g.globalAlpha = 1;
          if (room >= 5) { g.fillStyle = BASE[ch] || ink; g.fillText(ch, x, 28); }
          if (state.mark && b >= state.mark[0] && b < state.mark[1]) {
            g.fillStyle = "rgba(255, 200, 0, 0.25)"; g.fillRect(x - room / 2, 0, room, H - 22);
          }
          if ((b + 1) % 10 === 0 && room * 10 >= 30) { g.fillStyle = dim; g.font = "10px system-ui, sans-serif"; g.fillText(String(b + 1), x, traceBottom + 4); g.font = (room >= 9 ? "600 12px " : "600 9px ") + "ui-monospace, monospace"; }
        }
      } else {
        g.fillStyle = dim; g.font = "10px system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "top";
        var tick = Math.pow(10, Math.ceil(Math.log10(60 / state.zoom)));
        for (var t = Math.ceil(x0 / tick) * tick; t < x1; t += tick) g.fillText(String(t), X(t), traceBottom + 4);
      }
    }
    // a base number, or a sequence (and its reverse complement)
    find.addEventListener("keydown", function(e) {
      if (e.key !== "Enter") return;
      var v = find.value.trim().toUpperCase();
      if (!v) { state.mark = null; found.textContent = ""; draw(); return; }
      var at = -1, len = 1;
      if (/^\d+$/.test(v)) { at = Math.min(r.sequence.length, Math.max(1, Number(v))) - 1; }
      else {
        var from = state.mark && state.mark.query === v ? state.mark[0] + 1 : 0;
        at = r.sequence.toUpperCase().indexOf(v, from);
        if (at < 0) at = r.sequence.toUpperCase().indexOf(v);
        if (at < 0) { var rc = revcomp(v); at = r.sequence.toUpperCase().indexOf(rc); if (at >= 0) found.textContent = "Found as its reverse complement"; }
        len = v.length;
      }
      if (at < 0) { found.textContent = "Not in this read"; state.mark = null; draw(); return; }
      if (!/reverse/.test(found.textContent)) found.textContent = "Base " + (at + 1) + (len > 1 ? "\u2013" + (at + len) : "") + ", quality " + r.qualities[at];
      state.mark = [at, at + len]; state.mark.query = v;
      setZoom(Math.max(state.zoom, 2), r.peaks[at]);
    });
    scroller.addEventListener("scroll", function() { state.scroll = scroller.scrollLeft; draw(); });
    scroller.addEventListener("keydown", function(e) {
      if (e.key === "ArrowRight") { scroller.scrollLeft += 60; e.preventDefault(); }
      else if (e.key === "ArrowLeft") { scroller.scrollLeft -= 60; e.preventDefault(); }
      else if (e.key === "+" || e.key === "=") setZoom(state.zoom * 1.5);
      else if (e.key === "-") setZoom(state.zoom / 1.5);
    });
    // the base under the pointer, as a tooltip
    scroller.addEventListener("mousemove", function(e) {
      if (r.fragment || !r.peaks.length) return;
      var rect = scroller.getBoundingClientRect(), p = (scroller.scrollLeft + e.clientX - rect.left) / state.zoom;
      var lo = 0, hi = r.peaks.length - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (r.peaks[mid] < p) lo = mid + 1; else hi = mid; }
      if (lo > 0 && Math.abs(r.peaks[lo - 1] - p) < Math.abs(r.peaks[lo] - p)) lo--;
      scroller.title = "Base " + (lo + 1) + ": " + r.sequence.charAt(lo) + ", quality " + r.qualities[lo] + (lo < r.trim[0] || lo >= r.trim[1] ? " (trimmed)" : "");
    });
    var resize = function() { draw(); };
    root.addEventListener("resize", resize);
    spacer.style.width = Math.ceil(points * state.zoom) + "px";
    // start where trimming starts, or where the person left it
    scroller.scrollLeft = state.scroll !== undefined ? state.scroll : r.peaks.length && r.trim[0] > 0 ? Math.max(0, r.peaks[r.trim[0]] * state.zoom - 40) : 0;
    draw();
    return { destroy: function() { root.removeEventListener("resize", resize); } };
  }

  function base(name) { return String(name).replace(/\.(ab1|abi|ab|fsa)$/i, ""); }
  function revcomp(s) { return s.split("").reverse().map(function(c) { return { A: "T", C: "G", G: "C", T: "A" }[c] || "N"; }).join(""); }
  function escapeText(s) { return String(s).replace(/[&<>"]/g, function(c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  var api = { mount: mount };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekTrace = api;
})(typeof window !== "undefined" ? window : this);
