// Pre-paint: apply a saved Light or Peat choice before first render. With no choice the tokens
// follow prefers-color-scheme. "theme" is the key the previous site used. Loaded with a plain
// script src from app.html, never inlined, so the Content-Security-Policy needs no hash for it.
(() => {
	try {
		const saved = localStorage.getItem('mm-theme') ?? localStorage.getItem('theme');
		if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
	} catch {}
})();
