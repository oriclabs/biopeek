// The help page's theme: the one chosen in BioPeek (dark until another is
// chosen), with pictures to match. A file of its own because an extension page
// may not hold scripts. It runs in <head>, so the page never flashes.
(function () {
  var root = document.documentElement;
  function saved() {
    try { return localStorage.getItem("theme"); } catch { return null; }
  }
  function show(theme) {
    root.classList.toggle("dark", theme !== "light");
    var light = theme === "light";
    document.querySelectorAll("img[src^='screenshots/'], a[href^='screenshots/']").forEach(function (el) {
      if (el.hasAttribute("data-fixed")) return; // a picture of one theme
      var name = el.tagName === "A" ? "href" : "src";
      var file = el.getAttribute(name).replace("-light.webp", ".webp");
      var want = light ? file.replace(".webp", "-light.webp") : file;
      if (el.getAttribute(name) !== want) el.setAttribute(name, want);
    });
    var button = document.querySelector(".theme");
    if (button) {
      button.hidden = false;
      button.textContent = light ? "Dark theme" : "Light theme";
    }
  }
  show(saved());
  document.addEventListener("DOMContentLoaded", function () {
    show(saved());
    document.querySelector(".theme").addEventListener("click", function () {
      var theme = root.classList.contains("dark") ? "light" : "dark";
      try {
        localStorage.setItem("theme", theme);
        localStorage.setItem("vw-theme", theme);
      } catch { /* no storage: the choice lasts for this visit */ }
      show(theme);
    });
  });
  // Changed in BioPeek, in another tab.
  window.addEventListener("storage", function (e) {
    if (e.key === "theme") show(e.newValue);
  });
})();
