// Applied before first paint to avoid a flash of the wrong theme. "system" follows the OS.
(function () { try { var t = localStorage.getItem('theme'); if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t; } catch { /* storage blocked */ } })();
