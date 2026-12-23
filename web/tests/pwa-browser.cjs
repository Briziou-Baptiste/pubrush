const assert = require('node:assert/strict');
const { join } = require('node:path');

async function assertPublicCache(page) {
  const snapshot = await page.evaluate(async () => {
    const names = await caches.keys();
    const cache = await caches.open('pubrush-brand-v2');
    const entries = [];
    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      entries.push([request.url, request.method, response.url, response.headers.get('content-type').split(';')[0]]);
    }
    return { names, entries: entries.sort() };
  });
  const expected = [
    '/brand/logos/pubrush-monogram-gradient.svg',
    '/brand/logos/pubrush-wordmark-dark.svg',
    '/brand/rushy/rushy-hero.webp',
    '/brand/rushy/rushy-offline.webp',
  ].map(path => {
    const url = new URL(path, page.url()).href;
    return [url, 'GET', url, path.endsWith('.svg') ? 'image/svg+xml' : 'image/webp'];
  });
  assert.deepEqual(snapshot, { names: ['pubrush-brand-v2'], entries: expected });
}

async function qualifyPwa({ WEB, browser, account, webLogin }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'allow', viewport: { width: 390, height: 844 } });
  try {
    const user = await account('PwaMember');
    const previous = await context.newPage();
    await previous.goto(WEB + '/manifest.webmanifest');
    await previous.evaluate(async () => {
      await navigator.serviceWorker.register('/previous-sw.js');
      await navigator.serviceWorker.ready;
    });
    const upgrade = context.waitForEvent('serviceworker', worker => worker.url() === WEB + '/sw.js');
    await previous.goto(WEB);
    const worker = await upgrade;
    await previous.waitForFunction(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration?.waiting?.state === 'installed';
    });
    assert.equal(await previous.evaluate(() => navigator.serviceWorker.controller.scriptURL), WEB + '/previous-sw.js');
    assert.ok((await previous.evaluate(() => caches.keys())).includes('pubrush-brand-v1'));

    // Observe activation from the worker. Opening a new client too soon can keep the old one active.
    await previous.close();
    await worker.evaluate(async () => {
      const deadline = Date.now() + 15000;
      while (self.registration.active?.scriptURL !== self.location.href ||
             self.registration.active.state !== 'activated') {
        if (Date.now() > deadline) throw new Error('Pending worker did not activate after the last client closed');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    });
    const page = await context.newPage();
    await page.goto(WEB);
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), WEB + '/sw.js');
    await assertPublicCache(page);
    const manifest = await (await context.request.get(WEB + '/manifest.webmanifest')).json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    for (const icon of manifest.icons) {
      const response = await context.request.get(WEB + icon.src);
      assert.equal(response.status(), 200);
      assert.match(response.headers()['content-type'], /image\/png/);
    }
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    await page.getByRole('button', { name: 'Installer PubRush' }).waitFor();
    if (process.env.PUBRUSH_SHOTS) {
      await page.getByRole('button', { name: 'Installer PubRush' }).scrollIntoViewIfNeeded();
      await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-pwa-install-390.png')});
    }
    await webLogin(context, user);
    await page.goto(WEB + '/app');
    await page.getByRole('heading', { name: 'Mes barathons' }).waitFor();
    await assertPublicCache(page);
    await page.evaluate(async () => {
      for (const path of ['/api/auth/session', '/api/barathons/my/balances', '/join/TEST-CODE', '/profile']) {
        await fetch(path, { cache: 'no-store' });
      }
    });
    await assertPublicCache(page);
    await context.setOffline(true);
    const banner = page.getByRole('status').filter({ hasText: 'Hors connexion' });
    await banner.waitFor();
    assert.equal(await banner.count(), 1);
    await banner.locator('img').evaluate(image => image.decode());
    await context.setOffline(false);
    await banner.waitFor({ state: 'hidden' });
    await context.setOffline(true);
    const offline = await page.goto(WEB + '/app');
    assert.equal(offline.status(), 503);
    await page.locator('img').evaluate(image => image.decode());
    await page.getByRole('heading', { name: 'PubRush hors connexion' }).waitFor();
    await assertPublicCache(page);
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-pwa-offline-390.png')});
    await context.setOffline(false);
    await page.goto(WEB + '/app');
    await page.getByRole('heading', { name: 'Mes barathons' }).waitFor();
    console.log('PASS PWA: manifest, installation, service worker, espace privé en ligne uniquement, reprise de connexion');
  } finally { await context.close(); }

  // Browser emulation covers the iOS instructions, without pretending to install a native shortcut.
  const ios = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block', viewport: { width: 390, height: 844 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' });
  try {
    const page = await ios.newPage();
    await page.goto(WEB);
    await page.getByRole('button', { name: 'Installer PubRush' }).click();
    await page.getByText('Dans Safari, touche Partager puis Sur l’écran d’accueil et Ajouter.').waitFor();
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-pwa-ios-390.png')});
    await ios.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.reload();
    await page.getByRole('button', { name: 'Installer PubRush' }).waitFor({ state: 'hidden' });
  } finally { await ios.close(); }
}

module.exports = { qualifyPwa };
