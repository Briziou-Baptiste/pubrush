const assert = require('node:assert/strict');
const { join } = require('node:path');

async function planning({ WEB, context, account, request, webLogin }) {
  const organizer = await account('PlanningOrganizer');
  const outsider = await account('PlanningOutsider');
  const browser = await context();
  const other = await context();
  try {
    const session = await webLogin(browser, organizer);
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(WEB + '/app');
    await page.getByRole('link', { name: 'Créer un barathon' }).click();
    await page.getByLabel('Nom du barathon').fill('Circuit des amis');
    const picker = page.getByRole('button', { name: 'Date et heure de début', exact: true });
    await picker.click();
    await page.getByRole('button', { name: 'Mois suivant', exact: true }).click();
    await page.locator('td:not([data-outside]) button', { hasText: /^15$/ }).click();
    await page.getByLabel('Heure', { exact: true }).selectOption('20');
    // Verify arbitrary minute selection (00-59) before setting exact 20:00 for the +25h delta assertion
    await page.getByLabel('Minutes', { exact: true }).selectOption('17');
    assert.equal(await page.getByLabel('Minutes', { exact: true }).inputValue(), '17');
    await page.getByLabel('Minutes', { exact: true }).selectOption('0');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByLabel('Mode d’admission').selectOption('manual_approval');
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-configuration-1280.png'), fullPage: true});
    await page.getByRole('button', { name: 'Préparer le parcours' }).click();
    const venues = [
      { name: 'Le Premier', city: 'Tours', latitude: 47.39, longitude: 0.69, stop_type: 'bar' },
      { name: 'Le Second', city: 'Tours', latitude: 47.4, longitude: 0.7, stop_type: 'bar' },
    ];
    // C3: cancel an in-flight search by changing its effective query, then return to it.
    let releaseSlow;
    let receivedSlow;
    const slowReceived = new Promise(resolve => { receivedSlow = resolve; });
    const slowSearch = async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== 'Retard C3') return route.fallback();
      await new Promise(resolve => { releaseSlow = resolve; receivedSlow(); });
      await route.fulfill({ json: [{ ...venues[0], name: 'Résultat obsolète C3' }] }).catch(() => {});
    };
    await page.route('**/api/bars/search?*', route => route.fulfill({ json: venues }));
    await page.route('**/api/bars/search?*', slowSearch);
    const barQuery = page.getByLabel('Nom du bar');
    await barQuery.fill('Retard C3');
    await page.getByRole('button', { name: 'Rechercher', exact: true }).click();
    await slowReceived;
    await barQuery.fill('Autre C3');
    await page.getByRole('button', { name: 'Rechercher', exact: true }).waitFor();
    await barQuery.fill('Retard C3');
    releaseSlow();
    try {
      await page.getByRole('button', { name: 'Rechercher', exact: true }).waitFor({ timeout: 2000 });
      assert.equal(await page.getByRole('button', { name: 'Rechercher', exact: true }).isEnabled(), true);
      assert.equal(await page.getByText('Résultat obsolète C3', { exact: true }).count(), 0);
    } finally { await page.unroute('**/api/bars/search?*', slowSearch); }

    // A GPS authorization must invalidate a delayed search even if the keyword is unchanged.
    let releaseAnchor;
    let receivedAnchor;
    const anchorReceived = new Promise(resolve => { receivedAnchor = resolve; });
    const anchorSearch = async route => {
      if (new URL(route.request().url()).searchParams.get('q') !== 'Ancrage C3') return route.fallback();
      await new Promise(resolve => { releaseAnchor = resolve; receivedAnchor(); });
      await route.fulfill({ json: [{ ...venues[0], name: 'Ancien ancrage C3' }] }).catch(() => {});
    };
    await page.route('**/api/bars/search?*', anchorSearch);
    await browser.setGeolocation({ latitude: 47.394123, longitude: 0.684891 });
    await browser.grantPermissions(['geolocation'], { origin: WEB });
    await barQuery.fill('Ancrage C3');
    await page.getByRole('button', { name: 'Rechercher', exact: true }).click();
    await anchorReceived;
    await page.getByRole('button', { name: 'Ma position' }).click();
    await page.getByRole('button', { name: 'Autoriser pour cette session' }).click();
    await page.locator('button[aria-pressed="true"]').filter({ hasText: 'Ma position' }).waitFor();
    releaseAnchor();
    await page.unroute('**/api/bars/search?*', anchorSearch);
    assert.equal(await page.getByText('Ancien ancrage C3', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Rechercher', exact: true }).isEnabled(), true);

    let autocompleteCalls = 0;
    const autoHandler = async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('autocomplete') !== 'true') return route.fallback();
      autocompleteCalls++;
      assert.equal(params.get('coord_source'), 'gps');
      assert.equal(params.get('lat'), '47.394');
      await route.fulfill({ json: [...venues, { ...venues[0], name: 'Troisième', latitude: 47.42 }, { ...venues[1], name: 'Quatrième', latitude: 47.43 }] });
    };
    await page.route('**/api/bars/search?*', autoHandler);
    await barQuery.fill('To');
    await page.waitForTimeout(500);
    assert.equal(autocompleteCalls, 0);
    await barQuery.fill('Tour');
    await page.getByRole('listbox', { name: 'Suggestions d’établissements' }).waitFor();
    assert.equal(await page.getByRole('option').filter({ hasText: /Le Premier|Le Second|Troisième|Quatrième/ }).count(), 3);
    assert.equal(autocompleteCalls, 1);
    await barQuery.press('ArrowDown');
    await barQuery.press('Enter');
    await page.getByRole('button', { name: 'Retirer Le Premier' }).waitFor();
    await page.unroute('**/api/bars/search?*', autoHandler);
    await page.getByLabel('Nom du bar').fill('Tours');
    await page.getByRole('button', { name: 'Rechercher' }).click();
    await page.getByRole('button', { name: 'Ajouter Le Second' }).click();
    await page.getByRole('button', { name: 'Monter Le Second' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-parcours-390.png'), fullPage: true});
    await page.getByRole('button', { name: 'Voir le récapitulatif' }).click();
    await page.route('**/api/barathons', route => route.fulfill({ status: 422 }), { times: 1 });
    await page.getByRole('button', { name: 'Confirmer la création' }).click();
    await page.getByRole('alert').waitFor();
    await page.getByRole('button', { name: 'Confirmer la création' }).click();
    await page.waitForURL(/\/app\/planned\/\d+$/);
    await page.getByRole('heading', { name: 'Circuit des amis' }).waitFor();
    const id = Number(page.url().split('/').pop());
    const detail = await (await request('/barathons/' + id, { token: organizer.token })).json();
    assert.equal(detail.invitation_mode, 'manual_approval');
    assert.deepEqual(detail.stops.sort((a,b) => a.stop_order-b.stop_order).map(stop => stop.name), ['Le Second', 'Le Premier']);
    assert.equal(detail.created_by_user_id, organizer.id);
    assert.equal((await browser.request.post(WEB + '/api/barathons', { data: {} })).status(), 403);
    // Verify Dialog Escape restores focus to the trigger button
    const startBtn = page.getByRole('button', { name: 'Démarrer le barathon', exact: true });
    await startBtn.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Démarrer le barathon');
    // Reschedule via DateTimePicker (+1 day +1 hour = +25h exact)
    await page.getByRole('button', { name: /^Date et heure de début/ }).click();
    await page.locator('td:not([data-outside]) button', { hasText: /^16$/ }).click();
    await page.getByLabel('Heure', { exact: true }).selectOption('21');
    await page.getByLabel('Minutes', { exact: true }).selectOption('0');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('button', { name: 'Enregistrer la date' }).click();
    await page.getByText('Date modifiée.').waitFor();
    const updated = await (await request('/barathons/' + id, { token: organizer.token })).json();
    assert.equal(Date.parse(updated.start_datetime) - Date.parse(detail.start_datetime), 25 * 3600000);
    assert.equal(Date.parse(updated.end_datetime) - Date.parse(detail.end_datetime), 25 * 3600000);
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-planification-390.png'), fullPage: true});
    await page.getByRole('button', { name: 'Remplacer Le Second' }).click();
    await page.getByLabel('Nom du bar').fill('Tours');
    await page.getByRole('button', { name: 'Rechercher' }).click();
    await page.getByRole('button', { name: 'Choisir Le Premier' }).click();
    await page.getByText('Parcours modifié.').waitFor();
    await page.getByRole('button', { name: 'Ajouter une étape' }).click();
    await page.getByLabel('Nom du bar').fill('Tours');
    await page.getByRole('button', { name: 'Rechercher' }).click();
    await page.getByRole('button', { name: 'Ajouter Le Second' }).click();
    await page.getByText('Parcours modifié.').waitFor();
    const edited = await (await request('/barathons/' + id, { token: organizer.token })).json();
    assert.deepEqual(edited.stops.sort((a,b) => a.stop_order-b.stop_order).map(stop => stop.name), ['Le Premier', 'Le Premier', 'Le Second']);

    const outsiderSession = await webLogin(other, outsider);
    assert.equal((await other.request.get(WEB + '/api/barathons/' + id)).status(), 403);
    assert.equal((await other.request.patch(WEB + '/api/barathons/' + id + '/start-datetime', {
      headers: { Origin: WEB, 'X-CSRF-Token': outsiderSession.csrf_token },
      data: { start_datetime: '2030-07-01T20:00:00Z' },
    })).status(), 403);
    assert.equal((await browser.request.get(WEB + '/api/auth/session')).status(), 200);
    assert(session.csrf_token);
    console.log('PASS planning desktop/mobile widths, creation/reorder, 00-59 minutes, dialog focus restore, API rejection, mobile-compatible read, CSRF, reschedule and account isolation.');
  } finally { await browser.close(); await other.close(); }
}

module.exports = { planning };
