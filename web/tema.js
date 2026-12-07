// Tema claro ("Marina") u oscuro ("Noche"): se aplica antes de pintar para que no parpadee.
(function () {
  var t = null;
  try { t = localStorage.getItem('nal-tema'); } catch (e) { /* sin almacenamiento */ }
  if (t !== 'claro' && t !== 'oscuro') {
    t = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro';
  }
  document.documentElement.dataset.tema = t;
})();
