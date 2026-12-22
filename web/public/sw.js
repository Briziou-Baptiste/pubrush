// Network only. Never persist responses, credentials or application state.
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.mode !== 'navigate' ||
      url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PubRush hors connexion</title><body style="background:#020617;color:#f1f5f9;font:16px system-ui;padding:24px"><main><h1>PubRush hors connexion</h1><p>Reconnecte-toi pour retrouver ton espace et tes barathons.</p><a href="/" style="color:#fda4af">Réessayer depuis l’accueil</a></main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});
