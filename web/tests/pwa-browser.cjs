const assert = require('node:assert/strict');
const { join } = require('node:path');

async function qualifyPwa({ WEB, browser, account, webLogin }) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'allow', viewport: { width: 390, height: 844 } });
  try {
    const user = await account('PwaMember');
    const page = await context.newPage();
    await page.goto(WEB);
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
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
    await context.setOffline(true);
    const offline = await page.goto(WEB + '/app');
    assert.equal(offline.status(), 503);
    await page.getByRole('heading', { name: 'PubRush hors connexion' }).waitFor();
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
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
