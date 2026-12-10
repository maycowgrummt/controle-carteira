// Aplica o tema salvo antes de desenhar a página (evita piscar claro/escuro).
(function () {
  try {
    var t = localStorage.getItem('carteira_tema');
    if (t === 'claro') document.documentElement.setAttribute('data-theme', 'light');
    if (t === 'escuro') document.documentElement.setAttribute('data-theme', 'dark');
  } catch (e) { /* sem localStorage: fica o tema do sistema */ }
})();
