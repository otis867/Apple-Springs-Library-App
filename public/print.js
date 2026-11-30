// "Print" buttons on server-made pages (no inline scripts allowed).
document.querySelectorAll('[data-print]').forEach(b => b.addEventListener('click', () => window.print()));
