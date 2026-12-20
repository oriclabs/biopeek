// A scatter plot of a table's two number columns (UMAP, t-SNE, PCA, places on
// a slide), drawn with WebGL so that 500,000 points stay smooth, or on a
// plain canvas when WebGL is not there. Points chosen with a box or a lasso
// become the table's filter. The parts without a page in them are tested in
// Node by tests/unit/scatter.test.js.
(function(root) {
  "use strict";

  // ── Choosing columns ────────────────────────────────────────────

  var PAIRS = [
    [/umap/i, true], [/t-?_?sne/i, true], [/spatial|pxl_|^(array_)?(x|y)(_?(coord|centroid|position|pixel).*)?$|^(image)?(row|col)(_|$)|centroid|center_?[xy]/i, true],
    [/^(x_)?pca?[-_. ]?\d+$|^pc[-_. ]?\d+$|^(principal|component)/i, false], [/dim(ension)?[-_. ]?\d|phate|force|draw_graph|latent|mds|tsvd/i, true]
  ];

  function isNumber(v) { return typeof v === "number" ? isFinite(v) : v !== null && v !== undefined && v !== "" && isFinite(Number(v)); }

  // The columns that hold numbers, by what is in them (a sample of rows).
  function numberColumns(columns, rows) {
    var step = Math.max(1, Math.floor(rows.length / 500));
    return columns.map(function(_, c) { return c; }).filter(function(c) {
      var n = 0, good = 0;
      for (var i = 0; i < rows.length; i += step) {
        var v = rows[i][c];
        // The table holds NA in a column of numbers as NaN
        if (v === undefined || v === "" || v === null || v === "NA" || v === "NaN" || v !== v) continue;
        n++;
        if (typeof v === "number" || isNumber(v)) good++;
      }
      return n > 0 && good === n;
    });
  }

  // { x, y, equal }: the first two columns of a known kind of embedding, or
  // else the first two number columns that do not just count the rows.
  function choosePair(columns, rows, numbers) {
    for (var p = 0; p < PAIRS.length; p++) {
      var hits = numbers.filter(function(c) { return PAIRS[p][0].test(String(columns[c]).trim()); });
      if (hits.length >= 2) {
        // x before y and 1 before 2 whatever order the file has them in
        var key = function(c) { return String(columns[c]).toLowerCase().replace(/row/, "y").replace(/col(umn)?/, "x"); };
        var two = hits.slice(0, 2).sort(function(a, b) { return key(a) < key(b) ? -1 : 1; });
        // Places in a picture count down from its top
        return { x: two[0], y: two[1], equal: PAIRS[p][1], down: p === 2 && /pxl|pixel|centroid|center|spatial|row/i.test(String(columns[two[1]])), known: true };
      }
    }
    var counts = function(c) { for (var i = 1; i < Math.min(rows.length, 50); i++) if (Number(rows[i][c]) - Number(rows[i - 1][c]) !== 1) return false; return rows.length > 2; };
    var rest = numbers.filter(function(c) { return !counts(c); });
    return rest.length < 2 ? null : { x: rest[0], y: rest[1], equal: false, down: false, known: false };
  }

  var GROUPS = /cluster|leiden|louvain|cell[-_. ]?type|annotation|label|group|batch|sample|condition|donor|species|region|class|phase/i;

  // Whether a column is best shown as categories.
  function isCategory(name, rows, c, numeric) {
    if (!numeric) return true;
    var seen = new Set(), whole = true, step = Math.max(1, Math.floor(rows.length / 5000));
    for (var i = 0; i < rows.length; i += step) {
      var v = rows[i][c];
      if (!isNumber(v)) continue;
      if (Number(v) !== Math.floor(Number(v))) { whole = false; break; }
      seen.add(Number(v));
      if (seen.size > 100) break;
    }
    return whole && (GROUPS.test(name) ? seen.size <= 100 : seen.size <= 12);
  }

  function chooseColour(columns, rows, numbers) {
    var fits = columns.map(function(_, c) { return c; }).filter(function(c) {
      var numeric = numbers.indexOf(c) !== -1;
      if (!isCategory(columns[c], rows, c, numeric)) return false;
      var seen = new Set();
      for (var i = 0; i < Math.min(rows.length, 2000); i++) { seen.add(rows[i][c]); if (seen.size > 100) return false; }
      return seen.size > 1 && (seen.size < Math.min(rows.length, 2000) * 0.5);
    });
    return fits.filter(function(c) { return GROUPS.test(columns[c]); })[0] ?? fits.filter(function(c) { return numbers.indexOf(c) === -1; })[0] ?? -1;
  }

  // ── Points ──────────────────────────────────────────────────────

  // { n, xs, ys, at (each point's row), without, range } from the rows whose
  // numbers are in `indexes`. xs and ys stay as numbers of the file.
  function points(rows, indexes, x, y) {
    var n = indexes.length, xs = new Float64Array(n), ys = new Float64Array(n), at = new Int32Array(n), k = 0;
    var x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (var i = 0; i < n; i++) {
      var r = rows[indexes[i]], a = r[x], b = r[y];
      if (typeof a !== "number") a = isNumber(a) ? Number(a) : NaN;
      if (typeof b !== "number") b = isNumber(b) ? Number(b) : NaN;
      if (!isFinite(a) || !isFinite(b)) continue;
      xs[k] = a; ys[k] = b; at[k++] = indexes[i];
      if (a < x0) x0 = a;
      if (a > x1) x1 = a;
      if (b < y0) y0 = b;
      if (b > y1) y1 = b;
    }
    return { n: k, xs: xs.subarray(0, k), ys: ys.subarray(0, k), at: at.subarray(0, k), without: n - k, range: k ? [x0, x1, y0, y1] : [0, 1, 0, 1] };
  }

  // Which points are inside a polygon ([x, y] corners, in the file's
  // numbers), by the even-odd rule; a Uint8Array of 1 and 0.
  function inside(p, poly) {
    var out = new Uint8Array(p.n), m = poly.length, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, i;
    if (m < 3) return out;
    for (i = 0; i < m; i++) { x0 = Math.min(x0, poly[i][0]); x1 = Math.max(x1, poly[i][0]); y0 = Math.min(y0, poly[i][1]); y1 = Math.max(y1, poly[i][1]); }
    var px = Float64Array.from(poly, function(q) { return q[0]; }), py = Float64Array.from(poly, function(q) { return q[1]; });
    for (i = 0; i < p.n; i++) {
      var x = p.xs[i], y = p.ys[i];
      if (x < x0 || x > x1 || y < y0 || y > y1) continue;
      var odd = 0;
      for (var a = 0, b = m - 1; a < m; b = a++) {
        if ((py[a] > y) !== (py[b] > y) && x < (px[b] - px[a]) * (y - py[a]) / (py[b] - py[a]) + px[a]) odd ^= 1;
      }
      out[i] = odd;
    }
    return out;
  }
  function inBox(p, x0, x1, y0, y1) {
    var out = new Uint8Array(p.n);
    for (var i = 0; i < p.n; i++) if (p.xs[i] >= x0 && p.xs[i] <= x1 && p.ys[i] >= y0 && p.ys[i] <= y1) out[i] = 1;
    return out;
  }

  // Points sorted into squares, to find the one nearest the mouse.
  function grid(p) {
    var side = Math.max(1, Math.min(1024, Math.ceil(Math.sqrt(p.n / 2)))), r = p.range;
    var w = (r[1] - r[0]) / side || 1, h = (r[3] - r[2]) / side || 1;
    var cell = function(i) { return Math.min(side - 1, Math.floor((p.xs[i] - r[0]) / w)) + side * Math.min(side - 1, Math.floor((p.ys[i] - r[2]) / h)); };
    var first = new Int32Array(side * side + 1), i;
    for (i = 0; i < p.n; i++) first[cell(i) + 1]++;
    for (i = 0; i < side * side; i++) first[i + 1] += first[i];
    var fill = first.slice(), list = new Int32Array(p.n);
    for (i = 0; i < p.n; i++) list[fill[cell(i)]++] = i;
    return { side: side, w: w, h: h, first: first, list: list };
  }
  // The nearest shown point within dx, dy of a place, or -1.
  function nearest(p, g, x, y, dx, dy, shown) {
    var r = p.range, best = -1, d = 1;
    var c0 = Math.max(0, Math.floor((x - dx - r[0]) / g.w)), c1 = Math.min(g.side - 1, Math.floor((x + dx - r[0]) / g.w));
    var r0 = Math.max(0, Math.floor((y - dy - r[2]) / g.h)), r1 = Math.min(g.side - 1, Math.floor((y + dy - r[2]) / g.h));
    for (var row = r0; row <= r1; row++) for (var c = c0; c <= c1; c++) {
      var k = row * g.side + c;
      for (var j = g.first[k]; j < g.first[k + 1]; j++) {
        var i = g.list[j], ex = (p.xs[i] - x) / dx, ey = (p.ys[i] - y) / dy, e = ex * ex + ey * ey;
        if (e <= d && (!shown || shown(i))) { d = e; best = i; }
      }
    }
    return best;
  }

  // ── Colours ─────────────────────────────────────────────────────

  // Eight colours worked out so that any two stay apart for readers with
  // full, red-blind and green-blind sight, at 3:1 or more on the dark and the
  // light background; then each lighter and darker. Further categories are grey.
  var BASE = ["#1f6fb2", "#cc7f00", "#b91a7a", "#6c8ff6", "#8c5401", "#be7fb2", "#cc5561", "#3d40fe"];
  function mix(hex, to, t) {
    return "#" + [1, 3, 5].map(function(k) { var a = parseInt(hex.substr(k, 2), 16), b = parseInt(to.substr(k, 2), 16); return Math.round(a + (b - a) * t).toString(16).padStart(2, "0"); }).join("");
  }
  var PALETTE = BASE.concat(BASE.map(function(c) { return mix(c, "#ffffff", 0.35); }), BASE.map(function(c) { return mix(c, "#000000", 0.35); }));
  var GREY = "#8c8c8c";
  // For numbers: blue through grey to orange, as in the 3D view
  var RAMP = [[47, 111, 187], [96, 141, 186], [140, 140, 140], [196, 130, 50], [217, 95, 2]];
  function ramp(t) {
    t = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
    var i = Math.min(RAMP.length - 2, Math.floor(t)), f = t - i;
    return [0, 1, 2].map(function(k) { return Math.round(RAMP[i][k] + (RAMP[i + 1][k] - RAMP[i][k]) * f); });
  }

  // The categories of a column among the points, the most frequent first
  // (numbers in their own order), and which one each point is in.
  function categories(p, rows, c) {
    var ids = new Map(), list = [], of = new Uint16Array(p.n);
    for (var i = 0; i < p.n; i++) {
      var v = rows[p.at[i]][c], name = v === undefined || v === null || v === "" || v !== v ? "" : String(v), id = ids.get(name);
      if (id === undefined) { id = Math.min(list.length, 65535); ids.set(name, id); if (list.length < 65536) list.push({ name: name, count: 0 }); }
      list[id].count++;
      of[i] = id;
    }
    var order = list.map(function(_, k) { return k; }), numeric = list.every(function(x) { return x.name === "" || isNumber(x.name); });
    order.sort(function(a, b) {
      if ((list[a].name === "") !== (list[b].name === "")) return list[a].name === "" ? 1 : -1;
      return numeric && list.length <= PALETTE.length + 1 ? Number(list[a].name) - Number(list[b].name) : list[b].count - list[a].count || (list[a].name < list[b].name ? -1 : 1);
    });
    var place = new Uint16Array(list.length);
    order.forEach(function(k, i) { place[k] = i; });
    for (i = 0; i < p.n; i++) of[i] = place[of[i]];
    var sorted = order.map(function(k, i) { return { name: list[k].name || "(empty)", count: list[k].count, colour: list[k].name === "" || i >= PALETTE.length ? GREY : PALETTE[i] }; });
    return { list: sorted, of: of };
  }

  // A number column's colours: from its lowest value to its 99th percentile,
  // so that a few extreme values do not leave the rest one colour.
  function scale(p, rows, c) {
    var v = new Float64Array(p.n), good = [], i;
    for (i = 0; i < p.n; i++) { var x = rows[p.at[i]][c]; v[i] = isNumber(x) ? Number(x) : NaN; }
    var sorted = v.filter(isFinite).sort(), n = sorted.length;
    if (!n) return { values: v, low: 0, high: 1, max: 1, empty: p.n };
    var high = sorted[Math.min(n - 1, Math.ceil(n * 0.99) - 1)], max = sorted[n - 1];
    if (high <= sorted[0]) high = max;
    return { values: v, low: sorted[0], high: high, max: max, empty: p.n - n };
  }

  var api = { numberColumns: numberColumns, choosePair: choosePair, isCategory: isCategory, chooseColour: chooseColour, points: points, inside: inside, inBox: inBox, grid: grid, nearest: nearest, categories: categories, scale: scale, ramp: ramp, PALETTE: PALETTE };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }
  root.BioPeekScatter = api;

  // ── Drawing points ──────────────────────────────────────────────

  var VERTEX = "attribute vec2 p; attribute vec4 c; uniform vec4 v; uniform float s; varying vec4 col;" +
    "void main() { gl_Position = vec4((p - v.xy) * v.zw * 2.0 - 1.0, 0.0, 1.0); gl_PointSize = c.a > 0.0 ? s : 0.0; col = c; }";
  var FRAGMENT = "precision mediump float; varying vec4 col; uniform mediump float round;" +
    "void main() { if (col.a == 0.0) discard; if (round > 0.5) { vec2 d = gl_PointCoord - 0.5; if (dot(d, d) > 0.25) discard; } gl_FragColor = vec4(col.rgb * col.a, col.a); }";

  function webglPainter(canvas) {
    var gl = canvas.getContext("webgl", { antialias: false, premultipliedAlpha: true, alpha: true });
    if (!gl) return null;
    var shader = function(type, text) { var s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    var prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    var places = gl.createBuffer(), colours = gl.createBuffer(), n = 0;
    var attr = function(buffer, name, size, type, norm) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      var a = gl.getAttribLocation(prog, name);
      gl.enableVertexAttribArray(a);
      gl.vertexAttribPointer(a, size, type, norm, 0, 0);
    };
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return {
      kind: "WebGL",
      places: function(unit, count) { n = count; gl.bindBuffer(gl.ARRAY_BUFFER, places); gl.bufferData(gl.ARRAY_BUFFER, unit, gl.STATIC_DRAW); attr(places, "p", 2, gl.FLOAT, false); },
      colours: function(rgba) { gl.bindBuffer(gl.ARRAY_BUFFER, colours); gl.bufferData(gl.ARRAY_BUFFER, rgba, gl.DYNAMIC_DRAW); attr(colours, "c", 4, gl.UNSIGNED_BYTE, true); },
      draw: function(view, size) {
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform4f(gl.getUniformLocation(prog, "v"), view[0], view[2], 1 / (view[1] - view[0]), 1 / (view[3] - view[2]));
        gl.uniform1f(gl.getUniformLocation(prog, "s"), size);
        gl.uniform1f(gl.getUniformLocation(prog, "round"), size > 2.5 ? 1 : 0);
        gl.drawArrays(gl.POINTS, 0, n);
      },
      lost: function() { return gl.isContextLost(); },
      free: function() { var x = gl.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); }
    };
  }

  // Straight into the picture's pixels, which is quick enough without WebGL.
  function canvasPainter(canvas) {
    var g = canvas.getContext("2d"), unit = null, rgba = null, n = 0;
    return {
      kind: "canvas",
      places: function(u, count) { unit = u; n = count; },
      colours: function(c) { rgba = c; },
      draw: function(view, size) {
        var w = canvas.width, h = canvas.height, img = g.createImageData(w, h), px = new Uint32Array(img.data.buffer);
        var words = new Uint32Array(rgba.buffer, rgba.byteOffset, n), s = Math.max(1, Math.round(size)), off = Math.floor(s / 2);
        var kx = w / (view[1] - view[0]), ky = h / (view[3] - view[2]);
        for (var i = 0; i < n; i++) {
          if (!rgba[i * 4 + 3]) continue;
          var x = Math.floor((unit[i * 2] - view[0]) * kx) - off, y = Math.floor(h - (unit[i * 2 + 1] - view[2]) * ky) - off;
          if (x < -s || y < -s || x >= w || y >= h) continue;
          for (var b = Math.max(0, y); b < Math.min(h, y + s); b++) for (var a = Math.max(0, x); a < Math.min(w, x + s); a++) px[b * w + a] = words[i];
        }
        g.putImageData(img, 0, 0);
      },
      lost: function() { return false; },
      free: function() {}
    };
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function short(v) { return String(Number(Number(v).toPrecision(4))); }

  // ── The view ────────────────────────────────────────────────────

  // o: { columns, rows, indexes (rows to draw), state, name, note, picked (Uint8Array
  //      by row, or null), pick(mask or null, count), showRow(row), showTable(), save(blob, name) }
  api.mount = function(container, o) {
    var S = o.state, numbers = numberColumns(o.columns, o.rows), dead = false, raf = 0, P, G = null, unit, rgba, paint = null, legendItems = [], hidden = new Set(), lit = -1;
    var wrap = el("div", "vw-sc");
    container.appendChild(wrap);
    if (S.x === undefined) {
      var pair = choosePair(o.columns, o.rows, numbers) || { x: numbers[0], y: numbers[1], equal: false, down: false };
      S.x = pair.x; S.y = pair.y; S.equal = pair.equal; S.down = pair.down;
      S.colour = chooseColour(o.columns, o.rows, numbers);
      S.mode = "move";
    }

    // ── Controls ──
    var bar = el("div", "vw-tk-bar");
    function choice(label, list, value, run) {
      var l = el("label", "vw-3d-choice", label + " "), s = el("select", "vw-tk-seq");
      list.forEach(function(p) { var op = el("option", "", p[1]); op.value = String(p[0]); s.appendChild(op); });
      s.value = String(value);
      s.setAttribute("aria-label", label === "as" ? "Colour as" : label);
      s.addEventListener("change", function() { run(s.value); });
      l.appendChild(s);
      bar.appendChild(l);
      return s;
    }
    function title(c) { return String(o.columns[c] || "").trim() || "Column " + (c + 1); }
    var named = function(c) { return [c, title(c)]; };
    choice("X", numbers.map(named), S.x, function(v) { S.x = Number(v); S.view = null; load(); });
    choice("Y", numbers.map(named), S.y, function(v) { S.y = Number(v); S.view = null; load(); });
    choice("Colour by", [[-1, "Nothing"]].concat(o.columns.map(function(_, c) { return named(c); })), S.colour, function(v) { S.colour = Number(v); S.as = null; hidden.clear(); recolour(); });
    var asSelect = choice("as", [["category", "Categories"], ["number", "Numbers"]], "category", function(v) { S.as = v; hidden.clear(); recolour(); });
    var modes = {};
    [["move", "Move", "Drag to move, wheel to zoom"], ["box", "Box", "Drag a box around points to select them"], ["lasso", "Lasso", "Draw around points to select them"]].forEach(function(m) {
      var b = modes[m[0]] = el("button", "vw-tbtn", m[1]);
      b.type = "button";
      b.title = m[2];
      b.addEventListener("click", function() { S.mode = m[0]; syncModes(); });
      bar.appendChild(b);
    });
    function syncModes() {
      Object.keys(modes).forEach(function(k) { modes[k].classList.toggle("active", S.mode === k); modes[k].setAttribute("aria-pressed", S.mode === k ? "true" : "false"); });
      plot.style.cursor = S.mode === "move" ? "grab" : "crosshair";
    }
    function button(text, title, run) {
      var b = el("button", "vw-tbtn", text);
      b.type = "button";
      b.title = title;
      b.addEventListener("click", run);
      bar.appendChild(b);
      return b;
    }
    var sizeLabel = el("label", "vw-3d-choice", "Size "), size = el("input");
    size.type = "range"; size.min = "1"; size.max = "12"; size.step = "0.5";
    size.addEventListener("input", function() { S.size = Number(size.value); redraw(); });
    sizeLabel.appendChild(size);
    bar.appendChild(sizeLabel);
    var downLabel = el("label", "vw-3d-choice"), down = el("input");
    down.type = "checkbox";
    down.checked = !!S.down;
    down.addEventListener("change", function() { S.down = down.checked; S.view = null; load(); });
    downLabel.title = "As in a picture, whose rows are counted from the top";
    downLabel.appendChild(down);
    downLabel.appendChild(document.createTextNode(" Y downwards"));
    bar.appendChild(downLabel);
    button("Select what is in view", "Select the points shown now, without the mouse", function() { var v = dataView(); select(inBox(P, v[0], v[1], Math.min(v[2], v[3]), Math.max(v[2], v[3]))); });
    button("Reset view", "Show every point", function() { S.view = null; redraw(); });
    var saveBtn = button("Save \u25be", "Save the plot, with its axes and legend, as a picture", function() {});
    if (root.BioPeekCore) root.BioPeekCore.saveMenu(saveBtn, root.BioPeekCore.pngChoices(savePng));
    // On a phone everything after the columns waits behind Options
    Array.from(bar.children).slice(Array.from(bar.children).indexOf(modes.move)).forEach(function(c) { c.classList.add("vw-extra"); });
    var options = el("button", "vw-tbtn vw-phone-btn", "Options");
    options.type = "button";
    options.setAttribute("aria-expanded", "false");
    options.addEventListener("click", function() { options.setAttribute("aria-expanded", bar.classList.toggle("vw-bar-open") ? "true" : "false"); });
    bar.insertBefore(options, modes.move);
    bar.classList.add("vw-sc-bar");
    wrap.appendChild(bar);
    var status = el("div", "vw-tk-detail");
    status.setAttribute("aria-live", "polite");
    wrap.appendChild(status);

    var body = el("div", "vw-sc-body"), plot = el("div", "vw-sc-plot"), legend = el("div", "vw-sc-legend");
    plot.tabIndex = 0;
    plot.setAttribute("role", "group");
    plot.setAttribute("aria-label", "Scatter plot. Arrow keys move, plus and minus zoom, 0 shows everything, Escape clears the selection.");
    legend.setAttribute("role", "group");
    legend.setAttribute("aria-label", "Legend");
    var dots = el("canvas", "vw-sc-dots"), over = el("canvas", "vw-sc-over");
    dots.setAttribute("aria-hidden", "true");
    over.setAttribute("aria-hidden", "true");
    plot.appendChild(dots);
    plot.appendChild(over);
    body.appendChild(plot);
    body.appendChild(legend);
    wrap.appendChild(body);
    var tip = el("div", "vw-tk-tip");
    tip.hidden = true;
    plot.appendChild(tip);

    var PAD = { left: 56, right: 12, top: 10, bottom: 34 };
    try { paint = webglPainter(dots); } catch (e) { paint = null; }
    if (!paint) {
      // A canvas that was asked for WebGL cannot give a 2D context
      var fresh = dots.cloneNode();
      plot.replaceChild(fresh, dots);
      dots = fresh;
      paint = canvasPainter(dots);
    }
    plot.dataset.painter = paint.kind;
    dots.addEventListener("webglcontextlost", function(e) { e.preventDefault(); });
    dots.addEventListener("webglcontextrestored", function() { if (!dead) { paint = webglPainter(dots) || paint; paint.places(unit, P.n); recolour(); } });

    // ── Data ──
    function load() {
      P = points(o.rows, o.indexes, S.x, S.y);
      G = null;
      // Places as shares of the range: enough digits in 32 bits for any numbers
      unit = new Float32Array(P.n * 2);
      var r = P.range, w = r[1] - r[0] || 1, h = r[3] - r[2] || 1;
      for (var i = 0; i < P.n; i++) { unit[i * 2] = (P.xs[i] - r[0]) / w; unit[i * 2 + 1] = S.down ? (r[3] - P.ys[i]) / h : (P.ys[i] - r[2]) / h; }
      if (!S.size) S.size = P.n > 200000 ? 2 : P.n > 50000 ? 2.5 : P.n > 5000 ? 4 : 6;
      size.value = String(S.size);
      paint.places(unit, P.n);
      recolour();
    }

    var how = null; // { list, of } or { values, low, high }
    function recolour() {
      var c = S.colour;
      how = null;
      var numeric = c >= 0 && numbers.indexOf(c) !== -1;
      asSelect.parentNode.style.display = numeric ? "" : "none";
      if (c >= 0) {
        if (!S.as) S.as = isCategory(o.columns[c], o.rows, c, numeric) ? "category" : "number";
        if (!numeric) S.as = "category";
        asSelect.value = S.as;
        how = S.as === "category" ? categories(P, o.rows, c) : scale(P, o.rows, c);
      }
      buildLegend();
      fillColours();
    }
    function hex(h) { return [parseInt(h.substr(1, 2), 16), parseInt(h.substr(3, 2), 16), parseInt(h.substr(5, 2), 16)]; }
    function shown(i) { return !(how && how.list && hidden.has(how.of[i])); }
    function fillColours() {
      rgba = new Uint8Array(P.n * 4);
      var plain = hex(BASE[0]), grey = hex(GREY), table = how && how.list ? how.list.map(function(x) { return hex(x.colour); }) : null;
      var steps = [];
      for (var k = 0; k < 256; k++) steps.push(ramp(k / 255));
      var picked = o.picked, span = how && how.values ? how.high - how.low || 1 : 1;
      for (var i = 0; i < P.n; i++) {
        var c = plain, a = 255;
        if (table) { var id = how.of[i]; c = table[id]; if (hidden.has(id)) a = 0; else if (lit >= 0 && lit !== id) a = 30; }
        else if (how) { var v = how.values[i]; c = v === v ? steps[Math.max(0, Math.min(255, Math.round((v - how.low) / span * 255)))] : grey; }
        if (picked && a && !picked[P.at[i]]) a = Math.min(a, 36);
        rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2]; rgba[i * 4 + 3] = a;
      }
      paint.colours(rgba);
      tell();
      redraw();
    }

    function tell(extra) {
      var n = o.picked ? count(o.picked) : 0;
      status.textContent = "";
      var text = extra || (n ? n.toLocaleString() + (n === 1 ? " row" : " rows") + " selected. The table shows only " + (n === 1 ? "it." : "them.") :
        P.n.toLocaleString() + " points" + (P.without ? "; " + P.without.toLocaleString() + (P.without === 1 ? " row has" : " rows have") + " no number in " + title(S.x) + " or " + title(S.y) : "") + ". " + (o.note ? o.note + " " : "") + "Choose Box or Lasso to select points; the selection filters the table.");
      status.appendChild(el(n && !extra ? "span" : "div", "", text));
      if (n) {
        var t = el("button", "vw-tbtn", "Show in table"), c = el("button", "vw-tbtn", "Clear selection");
        t.type = c.type = "button";
        t.addEventListener("click", function() { o.showTable(); });
        c.addEventListener("click", function() { select(null); });
        status.appendChild(t);
        status.appendChild(c);
      }
    }
    function count(mask) { var n = 0; for (var i = 0; i < mask.length; i++) n += mask[i]; return n; }

    // `mask` is by point; the table is told by row.
    function select(mask) {
      var rows = null, n = 0;
      if (mask) {
        rows = new Uint8Array(o.rows.length);
        for (var i = 0; i < P.n; i++) if (mask[i] && shown(i)) { rows[P.at[i]] = 1; n++; }
        if (!n) { tell("No points there. The selection has not changed."); return; }
      }
      o.picked = rows;
      o.pick(rows, n);
      fillColours();
    }

    // ── Legend ──
    function buildLegend() {
      legend.textContent = "";
      legendItems = [];
      lit = -1;
      if (!how) { legend.hidden = true; return; }
      legend.hidden = false;
      legend.appendChild(el("div", "vw-sc-title", title(S.colour)));
      if (how.values) {
        var strip = el("div", "vw-sc-strip");
        strip.style.background = "linear-gradient(to right," + RAMP.map(function(c) { return "rgb(" + c.join(",") + ")"; }).join(",") + ")";
        legend.appendChild(strip);
        var ends = el("div", "vw-sc-ends");
        [short(how.low), short((how.low + how.high) / 2), short(how.high) + (how.max > how.high ? " or more" : "")].forEach(function(t) { ends.appendChild(el("span", "", t)); });
        legend.appendChild(ends);
        if (how.empty) legend.appendChild(el("div", "vw-sc-more", how.empty.toLocaleString() + " with no value, in grey"));
        return;
      }
      var LIST = 60;
      how.list.slice(0, LIST).forEach(function(x, i) {
        var b = el("button", "vw-sc-item");
        b.type = "button";
        b.setAttribute("aria-pressed", "true");
        b.title = "Click to hide or show " + x.name;
        var dot = el("i");
        dot.style.background = x.colour;
        b.appendChild(dot);
        b.appendChild(el("span", "", x.name));
        b.appendChild(el("small", "", x.count.toLocaleString()));
        b.addEventListener("click", function() {
          if (hidden.has(i)) hidden.delete(i); else hidden.add(i);
          b.setAttribute("aria-pressed", hidden.has(i) ? "false" : "true");
          fillColours();
        });
        // Pointing at a category fades the others, so that similar colours
        // can be told apart
        var light = function(on) { return function() { var want = on && !hidden.has(i) ? i : -1; if (want !== lit) { lit = want; fillColours(); } }; };
        b.addEventListener("mouseenter", light(true));
        b.addEventListener("mouseleave", light(false));
        b.addEventListener("focus", light(true));
        b.addEventListener("blur", light(false));
        legend.appendChild(b);
        legendItems.push(b);
      });
      if (how.list.length > PALETTE.length) legend.appendChild(el("div", "vw-sc-more", how.list.length.toLocaleString() + " categories: the " + PALETTE.length + " largest have a colour, the rest are grey" + (how.list.length > LIST ? " and " + (how.list.length - LIST) + " are not listed" : "")));
    }

    // ── View and axes ──
    // The view is in shares of the range: [x0, x1, y0, y1]
    function plotBox() { return { w: Math.max(20, plot.clientWidth - PAD.left - PAD.right), h: Math.max(20, plot.clientHeight - PAD.top - PAD.bottom) }; }
    function whole() {
      var v = [-0.03, 1.03, -0.03, 1.03], b = plotBox(), r = P.range;
      if (S.equal) {
        var perX = (v[1] - v[0]) * (r[1] - r[0] || 1) / b.w, perY = (v[3] - v[2]) * (r[3] - r[2] || 1) / b.h, g;
        if (perX < perY) { g = (v[1] - v[0]) * (perY / perX - 1) / 2; v[0] -= g; v[1] += g; } else { g = (v[3] - v[2]) * (perX / perY - 1) / 2; v[2] -= g; v[3] += g; }
      }
      return v;
    }
    function view() { return S.view || whole(); }
    function dataView() { var v = view(), r = P.range, w = r[1] - r[0] || 1, h = r[3] - r[2] || 1; return [r[0] + v[0] * w, r[0] + v[1] * w].concat(S.down ? [r[3] - v[2] * h, r[3] - v[3] * h] : [r[2] + v[2] * h, r[2] + v[3] * h]); } // left, right, bottom, top
    function move(dx, dy) { var v = view(), w = v[1] - v[0], h = v[3] - v[2]; S.view = [v[0] + dx * w, v[1] + dx * w, v[2] + dy * h, v[3] + dy * h]; redraw(); }
    function zoom(by, fx, fy) {
      var v = view(), w = v[1] - v[0], h = v[3] - v[2], nw = w * by, nh = h * by;
      if (nw > 20 || nw < 1e-5) return;
      var x = v[0] + w * fx, y = v[2] + h * fy;
      S.view = [x - nw * fx, x + nw * (1 - fx), y - nh * fy, y + nh * (1 - fy)];
      redraw();
    }
    function redraw() { if (!raf && !dead) raf = requestAnimationFrame(function() { raf = 0; draw(); }); }

    function ticks(lo, hi, most) {
      var raw = (hi - lo) / most, p = Math.pow(10, Math.floor(Math.log10(raw))), s = raw <= p ? p : raw <= 2 * p ? 2 * p : raw <= 5 * p ? 5 * p : 10 * p, out = [];
      // One range of no width (or of numbers past the float's steps) has
      // one tick; steps are counted, not added, so the loop always ends.
      if (!(s > 0) || !isFinite(s) || !isFinite(lo) || !isFinite(hi)) return isFinite(lo) ? [[lo, short(lo)]] : [];
      var first = Math.ceil(lo / s), last = Math.floor(hi / s);
      for (var k = first; k <= last && out.length < 1000; k++) { var t = k * s; out.push(Math.abs(t) < s / 1e6 ? 0 : t); }
      return out.map(function(t) {
        var a = Math.abs(t);
        // Positions: 50M, with as many digits as tell the steps apart
        if (a >= 1e6 && a < 1e12) return [t, (t / 1e6).toFixed(Math.max(0, Math.min(6, -Math.floor(Math.log10(s / 1e6) + 1e-9)))) + "M"];
        return [t, Math.abs(t) >= 1e5 || s < 1e-4 ? short(t) : t.toFixed(Math.max(0, Math.min(6, -Math.floor(Math.log10(s)))))];
      });
    }
    var drag = null;
    function fit(canvas, w, h, dpr) {
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
    }
    function draw() {
      if (dead || !P) return;
      var b = plotBox(), dpr = window.devicePixelRatio || 1;
      fit(dots, b.w, b.h, dpr);
      dots.style.left = PAD.left + "px";
      dots.style.top = PAD.top + "px";
      paint.draw(view(), S.size * dpr);
      fit(over, plot.clientWidth, plot.clientHeight, dpr);
      var g = over.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, plot.clientWidth, plot.clientHeight);
      axes(g, b);
      if (drag && drag.path) {
        var css = getComputedStyle(document.documentElement);
        g.strokeStyle = css.getPropertyValue("--vw-text").trim();
        g.lineWidth = 1.5;
        g.setLineDash([5, 4]);
        g.beginPath();
        if (S.mode === "box") g.rect(drag.x0, drag.y0, drag.x - drag.x0, drag.y - drag.y0);
        else drag.path.forEach(function(q, i) { if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
        if (S.mode === "lasso") g.closePath();
        g.stroke();
        g.setLineDash([]);
      }
    }
    function axes(g, b) {
      var css = getComputedStyle(document.documentElement), v = dataView(), dim = css.getPropertyValue("--vw-text-dim").trim();
      g.fillStyle = dim;
      g.font = "11px " + css.getPropertyValue("--vw-mono").trim();
      g.fillRect(PAD.left - 1, PAD.top, 1, b.h + 1);
      g.fillRect(PAD.left - 1, PAD.top + b.h, b.w + 1, 1);
      g.textAlign = "center";
      g.textBaseline = "top";
      ticks(v[0], v[1], b.w / 80).forEach(function(t) { var x = PAD.left + (t[0] - v[0]) / (v[1] - v[0]) * b.w; g.fillRect(Math.round(x), PAD.top + b.h, 1, 4); g.fillText(t[1], x, PAD.top + b.h + 6); });
      g.textAlign = "right";
      g.textBaseline = "middle";
      ticks(Math.min(v[2], v[3]), Math.max(v[2], v[3]), b.h / 50).forEach(function(t) { var y = PAD.top + b.h - (t[0] - v[2]) / (v[3] - v[2]) * b.h; g.fillRect(PAD.left - 5, Math.round(y), 4, 1); g.fillText(t[1], PAD.left - 8, y); });
      g.fillStyle = css.getPropertyValue("--vw-text").trim();
      g.font = "12px " + css.getPropertyValue("--vw-sans").trim();
      g.textAlign = "center";
      g.textBaseline = "bottom";
      g.fillText(title(S.x), PAD.left + b.w / 2, PAD.top + b.h + PAD.bottom);
      g.save();
      g.translate(12, PAD.top + b.h / 2);
      g.rotate(-Math.PI / 2);
      g.textBaseline = "middle";
      g.fillText(title(S.y), 0, 0);
      g.restore();
    }

    // ── Mouse and keys ──
    function at(e) { var b = plot.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
    function toData(q) { var b = plotBox(), v = dataView(); return [v[0] + (q[0] - PAD.left) / b.w * (v[1] - v[0]), v[2] + (PAD.top + b.h - q[1]) / b.h * (v[3] - v[2])]; }
    plot.addEventListener("pointerdown", function(e) {
      if (e.button !== 0) return;
      var q = at(e);
      drag = { x0: q[0], y0: q[1], x: q[0], y: q[1], view: view(), path: S.mode === "move" ? null : [q] };
      plot.setPointerCapture(e.pointerId);
      tip.hidden = true;
    });
    plot.addEventListener("pointermove", function(e) {
      var q = at(e), b = plotBox();
      if (drag) {
        drag.x = q[0]; drag.y = q[1];
        if (S.mode === "move") {
          var v = drag.view, dx = (drag.x0 - q[0]) / b.w * (v[1] - v[0]), dy = (q[1] - drag.y0) / b.h * (v[3] - v[2]);
          S.view = [v[0] + dx, v[1] + dx, v[2] + dy, v[3] + dy];
        } else { var l = drag.path[drag.path.length - 1]; if (Math.abs(l[0] - q[0]) + Math.abs(l[1] - q[1]) > 3) drag.path.push(q); }
        redraw();
        return;
      }
      G = G || grid(P);
      var d = toData(q), dv = dataView(), i = nearest(P, G, d[0], d[1], 8 / b.w * (dv[1] - dv[0]), 8 / b.h * Math.abs(dv[3] - dv[2]), shown);
      tip.hidden = i === -1;
      if (i === -1) return;
      tip.textContent = label(i);
      tip.style.left = Math.max(2, Math.min(q[0] + 12, plot.clientWidth - tip.offsetWidth - 4)) + "px";
      tip.style.top = Math.max(2, Math.min(q[1] + 14, plot.clientHeight - tip.offsetHeight - 4)) + "px";
    });
    function label(i) {
      var r = o.rows[P.at[i]], parts = [], words = o.columns.map(function(_, c) { return c; }).filter(function(c) { return numbers.indexOf(c) === -1; }).slice(0, 2);
      if (S.colour >= 0 && words.indexOf(S.colour) === -1) words.push(S.colour);
      words.forEach(function(c) { if (r[c] !== undefined && r[c] !== "") parts.push(title(c) + ": " + String(r[c]).slice(0, 60)); });
      return "Row " + (P.at[i] + 1) + (parts.length ? ", " + parts.join(", ") : "") + " (" + short(P.xs[i]) + ", " + short(P.ys[i]) + ")";
    }
    plot.addEventListener("pointerup", function(e) {
      var d = drag, q = at(e);
      drag = null;
      if (!d) return;
      var far = Math.abs(q[0] - d.x0) + Math.abs(q[1] - d.y0) > 4;
      if (S.mode === "box" && far) {
        var a = toData([d.x0, d.y0]), b = toData(q);
        select(inBox(P, Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])));
      } else if (S.mode === "lasso" && d.path.length > 2) select(inside(P, d.path.map(toData)));
      else if (!far) {
        G = G || grid(P);
        var c = toData(q), v = dataView(), box = plotBox(), i = nearest(P, G, c[0], c[1], 8 / box.w * (v[1] - v[0]), 8 / box.h * Math.abs(v[3] - v[2]), shown);
        if (i >= 0) {
          status.textContent = "";
          status.appendChild(el("span", "", label(i)));
          var t = el("button", "vw-tbtn", "Show in table");
          t.type = "button";
          t.addEventListener("click", function() { o.showRow(P.at[i]); });
          status.appendChild(t);
        } else tell();
      }
      redraw();
    });
    plot.addEventListener("pointercancel", function() { drag = null; redraw(); });
    plot.addEventListener("pointerleave", function() { tip.hidden = true; });
    plot.addEventListener("wheel", function(e) {
      e.preventDefault();
      var q = at(e), b = plotBox();
      tip.hidden = true;
      zoom(Math.exp(Math.max(-100, Math.min(100, e.deltaY)) * 0.003), Math.max(0, Math.min(1, (q[0] - PAD.left) / b.w)), Math.max(0, Math.min(1, (PAD.top + b.h - q[1]) / b.h)));
    }, { passive: false });
    plot.addEventListener("dblclick", function() { if (S.mode === "move") { S.view = null; redraw(); } });
    plot.addEventListener("keydown", function(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      var run = { ArrowLeft: function() { move(-0.1, 0); }, ArrowRight: function() { move(0.1, 0); }, ArrowUp: function() { move(0, 0.1); }, ArrowDown: function() { move(0, -0.1); },
        "+": function() { zoom(0.8, 0.5, 0.5); }, "=": function() { zoom(0.8, 0.5, 0.5); }, "-": function() { zoom(1.25, 0.5, 0.5); }, "0": function() { S.view = null; redraw(); },
        Escape: function() { if (o.picked) select(null); } }[e.key];
      if (!run) return;
      e.preventDefault();
      e.stopPropagation();
      run();
    });

    // ── Picture ──
    function savePng(scale) {
      var b = plotBox(), dpr = scale || Math.max(2, window.devicePixelRatio || 1), css = getComputedStyle(document.documentElement), color = function(n) { return css.getPropertyValue("--vw-" + n).trim(); };
      var list = how && how.list ? how.list.filter(function(x, i) { return !hidden.has(i); }).slice(0, 40) : [], lw = how ? 190 : 0;
      var w = plot.clientWidth + lw, h = Math.max(plot.clientHeight, 40 + list.length * 18), out = document.createElement("canvas");
      out.width = Math.round(w * dpr);
      out.height = Math.round(h * dpr);
      var g = out.getContext("2d");
      g.scale(dpr, dpr);
      g.fillStyle = color("bg");
      g.fillRect(0, 0, w, h);
      // The points again at the picture's size, copied before the page draws
      dots.width = Math.round(b.w * dpr);
      dots.height = Math.round(b.h * dpr);
      paint.draw(view(), S.size * dpr);
      g.drawImage(dots, PAD.left, PAD.top, b.w, b.h);
      axes(g, b);
      if (how) {
        var x = plot.clientWidth + 10, y = 18;
        g.textAlign = "left";
        g.textBaseline = "middle";
        g.fillStyle = color("text");
        g.font = "bold 12px " + color("sans");
        g.fillText(title(S.colour).slice(0, 26), x, y);
        g.font = "12px " + color("sans");
        if (how.values) {
          for (var i = 0; i < 160; i++) { g.fillStyle = "rgb(" + ramp(i / 159).join(",") + ")"; g.fillRect(x + i, y + 12, 1.5, 12); }
          g.fillStyle = color("text");
          g.fillText(short(how.low), x, y + 36);
          g.textAlign = "right";
          g.fillText(short(how.high) + (how.max > how.high ? " or more" : ""), x + 160, y + 36);
        } else list.forEach(function(c, i) {
          g.fillStyle = c.colour;
          g.fillRect(x, y + 14 + i * 18, 10, 10);
          g.fillStyle = color("text");
          g.fillText(c.name.slice(0, 24), x + 16, y + 20 + i * 18);
        });
      }
      redraw();
      out.toBlob(function(blob) { o.save(blob, o.name.replace(/\.[^.]+$/, "") + "_scatter" + (scale > 2 ? "_large" : "") + ".png"); });
    }

    var sizes = new ResizeObserver(redraw), theme = new MutationObserver(redraw);
    sizes.observe(plot);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    syncModes();
    load();
    return {
      painter: paint.kind,
      redraw: draw,
      destroy: function() { dead = true; cancelAnimationFrame(raf); sizes.disconnect(); theme.disconnect(); paint.free(); wrap.remove(); }
    };
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
