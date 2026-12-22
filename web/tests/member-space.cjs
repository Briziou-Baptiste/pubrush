// Called only by the isolated HTTPS + FastAPI admission suite, with disposable accounts.
const assert = require('node:assert/strict');
const { join } = require('node:path');

// scrollWidth alone misses content clipped by the landing page's overflow-x-hidden.
async function assertHeroNotClipped(page, width) {
  assert.equal(await page.locator('#hero h1').count(), 1);
  assert.equal(await page.locator('#hero a').count(), 3);
  const clipped = await page.evaluate(() => {
    const hero = document.querySelector('#hero');
    const copy = hero.firstElementChild;
    const problems = [];
    function check(rect, owner, label, text = false) {
      let left = 0, right = innerWidth;
      for (let ancestor = text ? owner : owner.parentElement; ancestor; ancestor = ancestor.parentElement) {
        if (['hidden', 'clip', 'auto', 'scroll'].includes(getComputedStyle(ancestor).overflowX)) {
          const box = ancestor.getBoundingClientRect();
          left = Math.max(left, box.left + ancestor.clientLeft);
          right = Math.min(right, box.left + ancestor.clientLeft + ancestor.clientWidth);
        }
      }
      if (rect.left < left - 1 || rect.right > right + 1 || rect.width <= 0) problems.push(label);
    }
    for (const element of [...hero.children, ...copy.querySelectorAll('h1, p, a')]) {
      check(element.getBoundingClientRect(), element, element.tagName + ': ' + element.textContent.trim().slice(0, 60));
    }
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        check(rect, node.parentElement, 'Texte: ' + node.textContent.trim().slice(0, 60), true);
      }
    }
    return problems;
  });
  assert.deepEqual(clipped, [], 'Éléments hero rognés à ' + width + ' px');
}

async function responsive(page, name, widths = [320, 390, 768, 1024, 1280]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    if (name === 'accueil') await page.waitForFunction(() => document.fonts.status === 'loaded', null, {timeout: 5000});
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false, name + ' déborde à ' + width + ' px');
    if (name === 'accueil') await assertHeroNotClipped(page, width);
    if (process.env.PUBRUSH_SHOTS && ([320, 390, 1280].includes(width) || (name === 'accueil' && width === 375))) {
      await page.evaluate(() => {
        // The admin sidebar and mobile header contain separate lazy-loaded logos.
        // A display:none image never loads; wait only for rendered images in this capture.
        const renderedImages = Array.from(document.images).filter(image =>
          image.getClientRects().length > 0 && getComputedStyle(image).visibility === 'visible');
        for (const image of renderedImages) image.loading = 'eager';
        return Promise.race([
          Promise.all(renderedImages.map(image => image.decode().catch(() => {}))),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Délai de décodage des images visibles dépassé')), 5000)),
        ]);
      });
      await page.screenshot({
        path: join(process.env.PUBRUSH_SHOTS, `pubrush-${name}-${width}.png`),
        fullPage: name !== 'accueil', animations: 'disabled',
      });
    }
  }
  console.log('PASS responsive ' + name + ': ' + widths.join(', ') + ' px');
}

async function memberSpace({ WEB, context, account, barathon, request, staff }) {
  const member = await account('Camille');
  const past = await barathon(member.token, 'open_code', 'Les quais de Bordeaux', -7);
  const upcoming = await barathon(member.token, 'manual_approval', 'Samedi aux Carmes', 1);
  const active = await barathon(member.token, 'open_code', 'Les terrasses de Toulouse');
  for (const [item, action] of [[past, 'start'], [past, 'stop'], [active, 'start']]) {
    const result = await request(`/barathons/${item.id}/${action}`, { token: member.token, method: 'POST' });
    assert.equal(result.status, 200);
  }
  const isolated = await context();
  const page = await isolated.newPage();
  page.setDefaultTimeout(8000);
  const heading = name => page.getByRole('heading', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  async function menuLink(name) {
    await page.getByRole('button', { name: 'Menu utilisateur' }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  }
  async function login(identity) {
    await page.locator('#email').fill(identity.email);
    await page.locator('#password').fill(identity.password);
    await page.locator('button[type=submit]').click();
    await page.waitForURL(WEB + '/app');
    await heading('Mes barathons').waitFor();
  }
  try {
    await page.goto(WEB);
    await responsive(page, 'accueil', [320, 375, 390, 768, 1024, 1280]);
    console.log('PASS hero: contenu et texte non rognés à 320, 375, 390, 768, 1024 et 1280 px.');
    for (const width of [320, 375, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const toggle = page.getByRole('button', { name: 'Menu', exact: true });
      await toggle.click();
      const nav = page.locator('#mobile-navigation');
      assert.deepEqual(await nav.getByRole('link').allTextContents(), ['Connexion', 'Rejoindre un barathon', 'Fonctionnalités', 'Événements', 'Contact', 'Télécharger l’app']);
      assert(await nav.evaluate(element => element.scrollWidth <= element.clientWidth));
      if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, `pubrush-menu-after-${width}.png`)});
      await nav.getByRole('link').first().focus();
      await page.keyboard.press('Escape');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert(await toggle.evaluate(element => document.activeElement === element));
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-menu-after-1280.png')});

    await link('Connexion').click();
    await heading('Connexion').waitFor();
    await responsive(page, 'connexion');
    await login(member);
    for (const item of [past, upcoming, active]) await heading(item.name).waitFor();
    assert.equal(await link('Administration').count(), 0);
    await responsive(page, 'tableau');
    const brand = page.locator('header').getByRole('link', {name: 'PubRush', exact: true});
    assert.equal(await brand.getAttribute('href'), '/');
    await brand.click();
    await page.waitForURL(WEB + '/');
    await link('Mon espace').click();
    await heading('Mes barathons').waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await link('Rejoindre un barathon').click();
    await page.locator('#join-code').waitFor();
    await responsive(page, 'invitation');
    await page.locator('#join-code').fill(upcoming.join_code);
    await page.getByRole('button', { name: 'Continuer', exact: true }).click();
    await link('Retour à mon espace').click();
    await heading(upcoming.name).waitFor();
    await page.locator('section').filter({ hasText: upcoming.name }).getByRole('link', { name: 'Voir les participants' }).first().click();
    await page.getByRole('button', { name: 'Régénérer le code' }).waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Barathon' }).inputValue(), String(upcoming.id));
    await responsive(page, 'participants');
    await link('Retour à l’accueil').click();
    await heading('Mes barathons').waitFor();
    await page.goto(WEB + '/participants?barathon=999999&from=https%3A%2F%2Fexample.invalid');
    assert.equal(await link('Retour à l’accueil').getAttribute('href'), '/app');
    await page.locator('option:checked').waitFor({ state: 'attached' });
    assert.equal(await page.getByRole('combobox', { name: 'Barathon' }).inputValue(), '');
    assert.equal(await page.getByRole('button', { name: 'Régénérer le code' }).count(), 0);
    await menuLink('Profil');
    await page.getByText('Bars visités').waitFor();
    await responsive(page, 'profil');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole('button', { name: 'Supprimer mon compte' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert(await dialog.getByRole('button', { name: 'Supprimer définitivement' }).isDisabled());
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.route('**/api/barathons/my/past', route => route.fulfill({ status: 403 }), { times: 1 });
    await menuLink('Accueil');
    await page.getByText('Historique indisponible.').waitFor();
    await heading(active.name).waitFor();
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await heading(past.name).waitFor();
    await menuLink('Profil');
    await page.getByRole('button', { name: 'Déconnexion' }).click();
    await page.waitForURL(WEB + '/login');
    await page.goto(WEB + '/app');
    await page.waitForURL(WEB + '/login');
    const invitation = await request(`/barathons/${upcoming.id}/participants`, {
      token: member.token, data: { participant_user_ids: [staff.id] },
    });
    assert(invitation.ok);
    await login(staff);
    await page.getByText('Aucun barathon en cours.').waitFor();
    await page.goto(WEB + '/login');
    await page.waitForURL(WEB + '/app');
    await heading(upcoming.name).waitFor();
    await link('Voir les participants').click();
    await page.getByRole('button', { name: 'Actualiser' }).waitFor();
    await page.getByText('Camille', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: /Régénérer|Nommer|Retirer/ }).count(), 0);
    assert.equal(await page.getByText(/Demandes en attente/).count(), 0);
    await menuLink('Administration');
    await page.waitForURL(WEB + '/admin');
    await heading('Tableau de Bord').waitFor();
    await page.getByText('Utilisateurs Inscrits', {exact: true}).waitFor();
    await responsive(page, 'admin', [320, 768, 1280]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await link('Mon espace').click();
    await heading('Mes barathons').waitFor();

    // Cross-tab conflict: member login in tab B while tab A already opened /join/<code> signed out.
    const conflictContext = await context();
    try {
      const tabA = await conflictContext.newPage();
      const tabB = await conflictContext.newPage();
      tabA.setDefaultTimeout(8000);
      tabB.setDefaultTimeout(8000);
      await tabA.goto(WEB + '/join/' + upcoming.join_code);
      await tabA.locator('#username').waitFor();
      await tabB.goto(WEB + '/login');
      await tabB.locator('#email').fill(member.email);
      await tabB.locator('#password').fill(member.password);
      await tabB.locator('button[type=submit]').click();
      await tabB.waitForURL(WEB + '/app');
      await tabA.locator('#username').fill('ConflitOnglet');
      await tabA.getByRole('button', { name: 'Demander à rejoindre' }).click();
      await tabA.getByRole('heading', { name: 'Rejoindre un barathon' }).waitFor();
      const stillMember = await (await conflictContext.request.get(WEB + '/api/auth/session')).json();
      assert.equal(stillMember.user.id, member.id);
      assert.equal(stillMember.user.is_guest, false);
      await tabA.getByRole('link', { name: 'Retour à mon espace' }).click();
      await tabA.waitForURL(WEB + '/app');
    } finally {
      await conflictContext.close();
    }

    console.log('PASS member dashboard, responsive navigation, partial failure, logout and explicit administration.');
  } finally {
    await isolated.close();
  }
}

module.exports = { memberSpace };
