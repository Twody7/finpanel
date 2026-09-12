// Applies the stored theme before the first paint, so a user who chose light does not see
// a dark flash while the bundle loads. A separate file rather than an inline <script>
// because the deployed CSP is script-src 'self' with no 'unsafe-inline'.
// ThemeProvider (src/app/theme.tsx) owns the same attribute once React is running.
(function () {
  try {
    var stored = localStorage.getItem("theme");
    if (stored === "light" || stored === "dark") {
      document.documentElement.setAttribute("data-theme", stored);
    }
  } catch (e) {
    /* storage unavailable: fall back to the OS preference */
  }
})();
