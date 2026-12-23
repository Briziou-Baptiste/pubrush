// Cache ONLY immutable public brand assets (never API responses, sessions, credentials or private data).
const BRAND_CACHE = 'pubrush-brand-v2';
const PUBLIC_BRAND_ASSETS = [
  '/brand/rushy/rushy-offline.webp',
  '/brand/rushy/rushy-hero.webp',
  '/brand/logos/pubrush-wordmark-dark.svg',
  '/brand/logos/pubrush-monogram-gradient.svg',
];

self.addEventListener('install', event => {
  // An incomplete installation must leave the previous worker in control.
  const requests = PUBLIC_BRAND_ASSETS.map(path => new Request(path, {
    credentials: 'omit', redirect: 'error', cache: 'reload',
  }));
  event.waitUntil(caches.open(BRAND_CACHE).then(cache => cache.addAll(requests)));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k.startsWith('pubrush-brand-') && k !== BRAND_CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  // Serve strictly allow-listed public static brand assets from cache first.
  if (!url.search && PUBLIC_BRAND_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(request, { cacheName: BRAND_CACHE }).then(cached => cached || fetch(request))
    );
    return;
  }

  // Never cache API calls, sessions or private data. Navigations stay network-only.
  if (request.mode !== 'navigate' || url.pathname.startsWith('/api/')) return;

  event.respondWith(fetch(request, { cache: 'no-store' }).catch(() => new Response(
    `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PubRush hors connexion</title><body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#020617;color:#F8FAFC;font:16px system-ui,sans-serif;padding:24px;text-align:center"><main style="max-width:360px"><img src="/brand/rushy/rushy-offline.webp" alt="Rushy hors ligne" width="128" height="128" style="object-fit:contain;margin:0 auto 16px;display:block"><h1 style="font-size:24px;margin:0 0 8px">PubRush hors connexion</h1><p style="color:#94A3B8;font-size:14px;line-height:1.5;margin:0 0 20px">Connexion perdue. Rushy garde le cap dès qu’elle revient.</p><a href="/" style="display:inline-block;padding:12px 20px;border-radius:12px;background:linear-gradient(90deg,#EC4899,#7C3AED);color:#F8FAFC;font-weight:700;text-decoration:none">Réessayer depuis l’accueil</a></main></body></html>`,
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  )));
});
