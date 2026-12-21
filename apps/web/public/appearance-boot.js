/*
 * Applies the stored appearance (colour, light/dark, text size) to <html> before the first
 * paint, so a dark or large-text choice never flashes the defaults. A plain external script
 * (the CSP allows no inline script). Same storage key and values as src/theme/appearance.ts.
 */
(function () {
  try {
    var a = JSON.parse(localStorage.getItem('ft.appearance') || '{}') || {};
    var d = document.documentElement;
    if (typeof a.seed === 'string' && /^[a-z]{1,20}$/.test(a.seed)) d.setAttribute('data-seed', a.seed);
    d.setAttribute('data-theme', a.theme === 'light' || a.theme === 'dark' ? a.theme : 'system');
    if (a.text === 'large') d.setAttribute('data-text', 'large');
  } catch (e) {
    /* Defaults. */
  }
})();
