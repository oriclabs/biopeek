// Phylogenetic trees: Newick (.nwk, .newick, .tree) and the TREES block of
// a Nexus file, with its TRANSLATE table. A label in quotes may hold any
// character, ";" too (GTDB writes "100.0:c__X; o__Y"); [comments] are
// left out. An inner node's label that is a number is its support value,
// as Biopython's Bio.Phylo reads it. scripts/check-tree.mjs compares the
// figures with Bio.Phylo.
(function(root) {
  "use strict";

  // ── Reading ─────────────────────────────────────────────────────

  function kindOf(text) {
    var t = text.replace(/^\uFEFF/, "").replace(/^\s+/, "");
    if (/^#NEXUS/i.test(t)) return /begin\s+trees\s*;/i.test(text) ? "nexus" : null;
    if (t.charAt(0) === "(" && /\)[^()]*;\s*$/.test(t.slice(-2000))) return "newick";
    return null;
  }

  // Every tree in a Newick text: [{ name, root }]
  function parseNewick(text, translate) {
    // Line breaks are not part of the tree: PHYLIP wraps long lines, even
    // inside a name ("Gink" and "go" on the next line are Ginkgo), and
    // Bio.Phylo joins the lines too
    var trees = [], s = text.replace(/\r?\n/g, ""), i = 0, n = s.length, cut = false;
    function skip() {
      for (;;) {
        while (i < n && /\s/.test(s.charAt(i))) i++;
        if (s.charAt(i) === "[") { var e = s.indexOf("]", i); i = e === -1 ? n : e + 1; continue; }
        return;
      }
    }
    function label() {
      skip();
      if (s.charAt(i) === "'" || s.charAt(i) === '"') {
        var q = s.charAt(i), out = "";
        i++;
        while (i < n) {
          var c = s.charAt(i);
          if (c === q) { if (s.charAt(i + 1) === q) { out += q; i += 2; continue; } i++; break; }
          out += c; i++;
        }
        return out;
      }
      var start = i;
      while (i < n && "(),:;[".indexOf(s.charAt(i)) === -1 && !/\s/.test(s.charAt(i))) i++;
      return s.slice(start, i);
    }
    function node() {
      var nd = { children: [], name: "", length: null };
      skip();
      if (s.charAt(i) === "(") {
        i++;
        for (;;) {
          nd.children.push(node());
          skip();
          var c = s.charAt(i);
          if (c === ",") { i++; continue; }
          if (c === ")") { i++; break; }
          // The text ends with brackets still open: the tree is cut short
          if (i >= n) { cut = true; break; }
          throw new Error("Expected , or ) at character " + (i + 1) + " of the tree");
        }
      }
      nd.name = label();
      skip();
      if (s.charAt(i) === ":") {
        i++; skip();
        var m = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(s.slice(i, i + 40));
        if (m) { nd.length = Number(m[0]); i += m[0].length; }
      }
      if (nd.children.length) {
        if (nd.name !== "" && isFinite(Number(nd.name))) { nd.support = Number(nd.name); nd.name = ""; }
      } else if (translate && Object.prototype.hasOwnProperty.call(translate, nd.name)) nd.name = translate[nd.name];
      return nd;
    }
    for (;;) {
      skip();
      if (i >= n) break;
      if (s.charAt(i) === ";") { i++; continue; }
      var r = node();
      skip();
      if (s.charAt(i) === ";") i++;
      else if (i < n) throw new Error("Expected ; at character " + (i + 1) + " of the tree");
      trees.push({ name: "", root: r, cut: cut });
      cut = false;
    }
    return trees;
  }

  // Nexus: the statements of BEGIN TREES; ... END; split at ";" outside
  // quotes and comments
  function parseNexus(text) {
    var m = /begin\s+trees\s*;/i.exec(text);
    if (!m) throw new Error("No TREES block");
    var s = text.slice(m.index + m[0].length), statements = [], cur = "", q = "", depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (q) { cur += c; if (c === q) { if (s.charAt(i + 1) === q) { cur += q; i++; } else q = ""; } continue; }
      if (c === "[") depth++;
      if (depth) { if (c === "]") depth--; cur += c; continue; }
      if (c === "'" || c === '"') { q = c; cur += c; continue; }
      if (c === ";") { statements.push(cur.trim()); cur = ""; if (/^end$|^endblock$/i.test(statements[statements.length - 1])) break; continue; }
      cur += c;
    }
    var translate = null, trees = [];
    statements.forEach(function(st) {
      var plain = noComments(st).trim(), t;
      if (/^translate\s/i.test(plain)) {
        translate = {};
        splitTopLevel(plain.replace(/^translate\s+/i, ""), ",").forEach(function(pair) {
          var p = /^\s*(\S+)\s+(.+?)\s*$/.exec(pair);
          if (p) translate[p[1]] = unquote(p[2]);
        });
      } else if ((t = /^u?tree\s+(\*\s*)?([^=]+?)\s*=\s*/i.exec(plain))) {
        var body = st.replace(/^(\s*\[[^\]]*\])*\s*/, "").replace(/^u?tree\s+(\*\s*)?/i, "");
        body = body.slice(body.indexOf("=") + 1);
        parseNewick(body + ";", translate).forEach(function(tr) { tr.name = unquote(t[2]); trees.push(tr); });
      }
    });
    return trees;
  }
  // [comments] out, except inside quotes
  function noComments(s) {
    var out = "", q = "", depth = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (q) { out += c; if (c === q) q = ""; continue; }
      if (depth) { if (c === "]") depth--; else if (c === "[") depth++; continue; }
      if (c === "[") { depth++; out += " "; continue; }
      if (c === "'" || c === '"') q = c;
      out += c;
    }
    return out;
  }
  function splitTopLevel(s, sep) {
    var out = [], cur = "", q = "";
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i);
      if (q) { cur += c; if (c === q) q = ""; continue; }
      if (c === "'" || c === '"') { q = c; cur += c; continue; }
      if (c === sep) { out.push(cur); cur = ""; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur);
    return out;
  }
  function unquote(s) {
    s = String(s).trim();
    if (s.length >= 2 && (s.charAt(0) === "'" || s.charAt(0) === '"') && s.charAt(s.length - 1) === s.charAt(0)) return s.slice(1, -1).split(s.charAt(0) + s.charAt(0)).join(s.charAt(0));
    return s;
  }

  function parse(text) {
    text = text.replace(/^\uFEFF/, "");
    var k = kindOf(text);
    var trees = k === "nexus" ? parseNexus(text) : parseNewick(text);
    if (!trees.length) throw new Error("No tree in the file");
    trees.forEach(function(t, i) { if (!t.name) t.name = "Tree " + (i + 1); index(t); });
    return { kind: k || "newick", trees: trees };
  }

  // Numbers, parents and distances, in preorder (left to right)
  function index(t) {
    var all = [], stack = [[t.root, null, 0, 0]];
    while (stack.length) {
      var e = stack.pop(), nd = e[0];
      nd.parent = e[1]; nd.depth = e[2]; nd.level = e[3]; nd.id = all.length;
      all.push(nd);
      for (var k = nd.children.length - 1; k >= 0; k--) {
        var ch = nd.children[k];
        stack.push([ch, nd, nd.depth + (ch.length || 0), nd.level + 1]);
      }
    }
    // Tips below each node, and its height in branches
    for (var j = all.length - 1; j >= 0; j--) {
      var x = all[j];
      if (!x.children.length) { x.tips = 1; x.height = 0; continue; }
      x.tips = 0; x.height = 0;
      x.children.forEach(function(c) { x.tips += c.tips; if (c.height + 1 > x.height) x.height = c.height + 1; });
    }
    t.nodes = all;
    t.tips = all.filter(function(nd) { return !nd.children.length; });
    return t;
  }

  // ── Figures ─────────────────────────────────────────────────────

  function summary(t) {
    var inner = t.nodes.filter(function(nd) { return nd.children.length; });
    var lengths = t.nodes.filter(function(nd) { return nd !== t.root && nd.length !== null; }).length;
    var total = 0;
    t.nodes.forEach(function(nd) { if (nd.length !== null) total += nd.length; });
    var d = t.tips.map(function(nd) { return nd.depth; });
    var support = inner.map(function(nd) { return nd.support; }).filter(function(v) { return v !== undefined; }).sort(function(a, b) { return a - b; });
    var two = inner.filter(function(nd) { return nd.children.length === 2; }).length;
    return {
      tips: t.tips.length, inner: inner.length, branches: t.nodes.length - 1, withLength: lengths,
      total: total, rootChildren: t.root.children.length,
      bifurcating: inner.every(function(nd) { return nd.children.length <= 2; }), twoChildren: two,
      minDepth: d.length ? least(d) : 0, maxDepth: d.length ? most(d) : 0,
      meanDepth: d.length ? d.reduce(function(a, b) { return a + b; }, 0) / d.length : 0,
      support: support, height: t.root.height
    };
  }
  // Smallest and largest by a loop: Math.min.apply runs out of stack past
  // about 100,000 values (GTDB's trees have more tips)
  function least(v) { var m = Infinity; for (var i = 0; i < v.length; i++) if (v[i] < m) m = v[i]; return m; }
  function most(v) { var m = -Infinity; for (var i = 0; i < v.length; i++) if (v[i] > m) m = v[i]; return m; }
  function median(v) { if (!v.length) return null; var m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; }
  function num(v) { return Number(v.toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 6 }); }

  function table(file) {
    var t = file.trees[0], sm = summary(t);
    var rows = t.nodes.map(function(nd) {
      return [nd.id + 1, nd.children.length ? "inner" : "tip", nd.name, nd.length === null ? "" : nd.length, Number(nd.depth.toPrecision(12)),
        nd.support === undefined ? "" : nd.support, nd.tips, nd.parent ? nd.parent.id + 1 : ""];
    });
    var stats = {
      "Trees in the file": file.trees.length.toLocaleString("en-US") + (file.trees.length > 1 ? " (the table and figures are of the first, " + t.name + ")" : ""),
      "Tips": sm.tips.toLocaleString("en-US"),
      "Inner nodes": sm.inner.toLocaleString("en-US"),
      "Root's children": String(sm.rootChildren) + (sm.rootChildren === 2 ? " (rooted)" : sm.rootChildren === 3 ? " (drawn as unrooted)" : ""),
      "Inner nodes with two children": sm.twoChildren.toLocaleString("en-US") + " of " + sm.inner.toLocaleString("en-US") + (sm.bifurcating ? " (bifurcating)" : ""),
      "Branches with a length": sm.withLength.toLocaleString("en-US") + " of " + sm.branches.toLocaleString("en-US")
    };
    if (sm.withLength) {
      stats["Total branch length"] = num(sm.total);
      stats["Root to tip, shortest"] = num(sm.minDepth);
      stats["Root to tip, mean"] = num(sm.meanDepth);
      stats["Root to tip, longest"] = num(sm.maxDepth);
    }
    stats["Most branches from the root to a tip"] = sm.height.toLocaleString("en-US");
    if (sm.support.length) stats["Support values"] = sm.support.length.toLocaleString("en-US") + " (lowest " + num(sm.support[0]) + ", median " + num(median(sm.support)) + ", highest " + num(sm.support[sm.support.length - 1]) + ")";
    return {
      columns: ["node", "kind", "name", "branch_length", "root_distance", "support", "tips_below", "parent"],
      colTypes: ["num", "str", "str", "num", "num", "num", "num", "num"],
      rows: rows, stats: stats, tree: file,
      warnings: file.trees.some(function(x) { return x.cut; }) ? ["The file ends before every bracket of its tree is closed: it may be cut short. What was there is shown."] : []
    };
  }

  // Newick of a tree, for Export (names quoted when they need it)
  function newick(t) {
    var q = function(s) { return /^[^\s(),:;'\[\]]*$/.test(s) ? s : "'" + s.replace(/'/g, "''") + "'"; };
    var out = function(nd) {
      var s = nd.children.length ? "(" + nd.children.map(out).join(",") + ")" : "";
      s += nd.children.length && nd.support !== undefined && !nd.name ? String(nd.support) : q(nd.name);
      if (nd.length !== null) s += ":" + nd.length;
      return s;
    };
    return out(t.root) + ";";
  }

  // ── The view ────────────────────────────────────────────────────

  var NS = "http://www.w3.org/2000/svg";
  var MOST_LABELS = 20000;

  function mount(container, o) {
    var file = o.tree, S = o.state || {}, doc = container.ownerDocument;
    S.tree = Math.min(S.tree || 0, file.trees.length - 1);
    S.layout = S.layout || (file.trees[S.tree].nodes.some(function(nd) { return nd.length !== null; }) ? "phylogram" : "cladogram");
    S.gap = S.gap || 16;
    if (S.support === undefined) S.support = true;
    var wrap = el("div", "vw-tree"), bar = el("div", "vw-tree-bar");
    wrap.appendChild(bar);
    var btn = function(text, title, fn) { var b = el("button", "vw-tbtn", text); b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.addEventListener("click", fn); bar.appendChild(b); return b; };
    if (file.trees.length > 1) {
      var pick = el("select", "vw-tree-select");
      pick.setAttribute("aria-label", "Tree");
      file.trees.forEach(function(t, k) { var op = el("option", "", t.name + " (" + t.tips.length + " tips)"); op.value = k; pick.appendChild(op); });
      pick.value = S.tree;
      pick.addEventListener("change", function() { S.tree = Number(pick.value); S.found = ""; box.value = ""; draw(); });
      bar.appendChild(pick);
    }
    var lay = el("select", "vw-tree-select");
    lay.setAttribute("aria-label", "Layout");
    [["phylogram", "Phylogram (branch lengths)"], ["cladogram", "Cladogram (tips aligned)"]].forEach(function(p) { var op = el("option", "", p[1]); op.value = p[0]; lay.appendChild(op); });
    lay.value = S.layout;
    lay.addEventListener("change", function() { S.layout = lay.value; draw(); });
    bar.appendChild(lay);
    var sup = btn("Support", "Show support values at inner nodes", function() { S.support = !S.support; sup.setAttribute("aria-pressed", String(S.support)); draw(); });
    sup.setAttribute("aria-pressed", String(S.support));
    sup.classList.add("vw-tree-toggle");
    var lad = btn("Ladderize", "Order each node's children by their size, smaller first", function() { S.ladder = !S.ladder; lad.setAttribute("aria-pressed", String(!!S.ladder)); draw(); });
    lad.setAttribute("aria-pressed", String(!!S.ladder));
    lad.classList.add("vw-tree-toggle");
    btn("Closer", "Less room between tips", function() { S.gap = Math.max(3, S.gap / 1.4); draw(); });
    btn("Wider", "More room between tips", function() { S.gap = Math.min(40, S.gap * 1.4); draw(); });
    var box = el("input", "vw-tree-find");
    box.type = "text"; box.placeholder = "Find names"; box.setAttribute("aria-label", "Find tips and inner nodes by name");
    box.value = S.found || "";
    box.addEventListener("input", function() { S.found = box.value; draw(); });
    bar.appendChild(box);
    // The tree on white, in print colours, as SVG or as a PNG
    var treeCopy = function() {
      var svg = area.querySelector("svg");
      if (!svg) return null;
      var copy = svg.cloneNode(true);
      copy.setAttribute("xmlns", NS);
      var st = doc.createElementNS(NS, "style");
      st.textContent = "text{font-family:Helvetica,Arial,sans-serif;font-size:11px;fill:#222}.vw-tree-branches{stroke:#444;fill:none}.vw-tree-hit{stroke:#c2410c;fill:none;stroke-width:2.5}.vw-tree-support{fill:#666;font-size:9px}.vw-tree-found{fill:#c2410c;font-weight:bold}";
      copy.insertBefore(st, copy.firstChild);
      return { text: new XMLSerializer().serializeToString(copy), w: Number(svg.getAttribute("width")) || svg.getBoundingClientRect().width, h: Number(svg.getAttribute("height")) || svg.getBoundingClientRect().height };
    };
    var base = function() { return (o.name || "tree").replace(/\.[^.]+$/, ""); };
    var saveBtn = btn("Save \u25be", "Save the tree as SVG or as a PNG picture", function() {});
    var Core = root.BioPeekCore;
    if (Core) Core.saveMenu(saveBtn, [{ label: "SVG (to edit)", run: function() { var c = treeCopy(); if (c) o.save(new Blob([c.text], { type: "image/svg+xml" }), base() + ".svg"); } }].concat(Core.pngChoices(function(scale) {
      var c = treeCopy();
      if (c) Core.svgToPng(c.text, c.w, c.h, scale, "#ffffff", function(b) { if (b) o.save(b, base() + (scale > 2 ? "_large" : "") + ".png"); });
    })));
    var status = el("div", "vw-tree-status");
    status.setAttribute("aria-live", "polite");
    wrap.appendChild(status);
    var area = el("div", "vw-tree-area");
    area.tabIndex = 0;
    wrap.appendChild(area);
    container.appendChild(wrap);

    function say(t) { status.textContent = t; }
    function kids(nd) {
      if (!S.ladder) return nd.children;
      return nd.children.slice().sort(function(a, b) { return a.tips - b.tips; });
    }

    function draw() {
      var t = file.trees[S.tree];
      area.innerHTML = "";
      var tips = [], gap = S.gap, phylo = S.layout === "phylogram";
      // Tips in drawing order
      (function walk(nd) { if (!nd.children.length) { tips.push(nd); return; } kids(nd).forEach(walk); })(t.root);
      var labels = tips.length <= MOST_LABELS && gap >= 6;
      var labelW = 0;
      if (labels) { var longest = 0; tips.forEach(function(nd) { if (nd.name.length > longest) longest = nd.name.length; }); labelW = Math.min(360, longest * 6.6 + 12); }
      var W = Math.max(320, area.clientWidth - 30), plotW = Math.max(120, W - labelW - 30);
      var maxX = phylo ? Math.max(1e-12, most(tips.map(function(nd) { return nd.depth; }))) : t.root.height;
      var X = function(nd) { return 14 + (phylo ? nd.depth / maxX : (t.root.height - nd.height) / (t.root.height || 1)) * plotW; };
      var ys = new Map();
      tips.forEach(function(nd, k) { ys.set(nd, 16 + k * gap); });
      (function place(nd) {
        if (!nd.children.length) return ys.get(nd);
        var c = kids(nd).map(place);
        var y = (c[0] + c[c.length - 1]) / 2;
        ys.set(nd, y);
        return y;
      })(t.root);
      var H = 16 + tips.length * gap + (phylo ? 34 : 10);
      // Found: matching tips, and inner nodes whose name matches with their
      // whole clade (GTDB names its taxa on inner nodes); each with its path
      // to the root
      var q = (S.found || "").trim().toLowerCase(), hits = new Set(), named = new Set(), found = 0, groups = 0;
      var up = function(nd) { for (var p = nd.parent; p && !hits.has(p); p = p.parent) hits.add(p); };
      if (q) t.nodes.forEach(function(nd) {
        if (nd.name.toLowerCase().indexOf(q) === -1) return;
        named.add(nd);
        if (!nd.children.length) { found++; hits.add(nd); up(nd); return; }
        groups++;
        (function all(x) { hits.add(x); x.children.forEach(all); })(nd);
        up(nd);
      });
      var d = [], dh = [];
      t.nodes.forEach(function(nd) {
        var x = X(nd), y = ys.get(nd);
        if (nd.parent) { var px = X(nd.parent); (hits.has(nd) ? dh : d).push("M" + px.toFixed(1) + " " + y.toFixed(1) + "H" + x.toFixed(1)); }
        if (nd.children.length) {
          var ks = kids(nd), y0 = ys.get(ks[0]), y1 = ys.get(ks[ks.length - 1]);
          d.push("M" + x.toFixed(1) + " " + y0.toFixed(1) + "V" + y1.toFixed(1));
          ks.forEach(function(c) { if (hits.has(c)) dh.push("M" + x.toFixed(1) + " " + y.toFixed(1) + "V" + ys.get(c).toFixed(1)); });
        }
      });
      var svg = doc.createElementNS(NS, "svg");
      svg.setAttribute("width", W); svg.setAttribute("height", H);
      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", t.name + ": " + tips.length + " tips, as a " + S.layout);
      var path = function(dd, cls) { var p = doc.createElementNS(NS, "path"); p.setAttribute("d", dd.join("")); p.setAttribute("class", cls); svg.appendChild(p); };
      path(d, "vw-tree-branches");
      if (dh.length) path(dh, "vw-tree-hit");
      var text = function(x, y, s, cls, anchor) { var e = doc.createElementNS(NS, "text"); e.setAttribute("x", x.toFixed(1)); e.setAttribute("y", y.toFixed(1)); if (cls) e.setAttribute("class", cls); if (anchor) e.setAttribute("text-anchor", anchor); e.textContent = s; svg.appendChild(e); return e; };
      if (labels) tips.forEach(function(nd) {
        var e = text(X(nd) + 4, ys.get(nd) + 4, nd.name, named.has(nd) ? "vw-tree-label vw-tree-found" : "vw-tree-label");
        e.setAttribute("data-node", nd.id);
        if (!phylo) {} // tips are aligned already
      });
      // Support values, and the names of inner nodes
      if (S.support && gap >= 8) t.nodes.forEach(function(nd) {
        if (!nd.children.length || !nd.parent) return;
        var s = (nd.support !== undefined ? String(Number(nd.support.toPrecision(4))) : "") + (nd.name ? (nd.support !== undefined ? " " : "") + nd.name : "");
        if (s) text(X(nd) - 3, ys.get(nd) - 3, s, named.has(nd) ? "vw-tree-support vw-tree-found" : "vw-tree-support", "end");
      });
      // Scale bar: a round length
      if (phylo) {
        var raw = maxX / 5, p10 = Math.pow(10, Math.floor(Math.log10(raw))), step = raw >= 5 * p10 ? 5 * p10 : raw >= 2 * p10 ? 2 * p10 : p10;
        var sw = step / maxX * plotW, sy = H - 18;
        path(["M14 " + sy + "H" + (14 + sw).toFixed(1) + "M14 " + (sy - 4) + "V" + (sy + 4) + "M" + (14 + sw).toFixed(1) + " " + (sy - 4) + "V" + (sy + 4)], "vw-tree-branches");
        text(14 + sw / 2, sy + 14, String(Number(step.toPrecision(3))), "vw-tree-scale", "middle");
      }
      // Clicks: the nearest node
      svg.addEventListener("click", function(e) {
        var b = svg.getBoundingClientRect(), mx = e.clientX - b.left, my = e.clientY - b.top, best = null, bd = 1e9;
        var lab = e.target.getAttribute && e.target.getAttribute("data-node");
        if (lab != null) best = t.nodes[Number(lab)];
        else t.nodes.forEach(function(nd) { var dd = Math.abs(X(nd) - mx) + Math.abs(ys.get(nd) - my) * 2; if (dd < bd) { bd = dd; best = nd; } });
        if (!best || (lab == null && bd > 30)) return;
        say(describe(best));
        if (o.showRow && e.detail === 2) o.showRow(best.id);
      });
      area.appendChild(svg);
      if (!labels && tips.length > MOST_LABELS) say(tips.length.toLocaleString("en-US") + " tips: too many to name them all; Find tips still marks them.");
      else if (q) say(found || groups ? [found ? found.toLocaleString("en-US") + (found === 1 ? " tip" : " tips") : "", groups ? groups.toLocaleString("en-US") + (groups === 1 ? " inner node (with its clade)" : " inner nodes (with their clades)") : ""].filter(Boolean).join(" and ") + (found + groups === 1 ? " matches" : " match") + " \u201c" + S.found.trim() + "\u201d" : "Nothing matches \u201c" + S.found.trim() + "\u201d");
      else say(t.name + ": " + tips.length.toLocaleString("en-US") + " tips. Click a node for its details; double-click to see its row.");
      if (q && (found || groups)) { var first = tips.find(function(nd) { return hits.has(nd); }); if (first) area.scrollTop = Math.max(0, ys.get(first) - area.clientHeight / 2); }
    }
    function describe(nd) {
      var bits = [nd.children.length ? (nd.name ? nd.name + ": " : "") + "inner node, " + nd.tips.toLocaleString("en-US") + " tips below" : nd.name];
      if (nd.length !== null) bits.push("branch " + num(nd.length));
      bits.push("from the root " + num(nd.depth));
      if (nd.support !== undefined) bits.push("support " + num(nd.support));
      return bits.join(", ");
    }
    var sizes = new ResizeObserver(function() { if (Math.abs(area.clientWidth - lastW) > 20) { lastW = area.clientWidth; draw(); } }), lastW = 0;
    sizes.observe(area);
    lastW = area.clientWidth;
    draw();
    return { destroy: function() { sizes.disconnect(); wrap.remove(); }, redraw: draw };

    function el(tag, cls, t) { var e = doc.createElement(tag); if (cls) e.className = cls; if (t != null) e.textContent = t; return e; }
  }

  var api = { kindOf: kindOf, parse: parse, parseNewick: parseNewick, parseNexus: parseNexus, summary: summary, table: table, newick: newick, mount: mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BioPeekTree = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
