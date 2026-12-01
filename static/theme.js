// Applied before first paint so Day/Night doesn't flash. 'light' | 'dark' | unset (follow the phone).
(function () {
  var t = null;
  try { t = localStorage.getItem("theme"); } catch (e) { /* storage blocked */ }
  if (!t) t = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
  try { if (window.PuntualeApp) window.PuntualeApp.setTheme(t); } catch (e) { /* not in the Android app */ }
})();
