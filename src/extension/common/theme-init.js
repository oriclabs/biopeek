// Theme initializer — must run before page renders to prevent flash.
// Light unless dark was chosen.
if (localStorage.getItem("theme") === "dark") {
  document.documentElement.classList.add("dark");
}
