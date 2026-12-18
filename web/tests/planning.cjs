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
    await page.getByRole('button', { name: /Choisir date et heure/i }).click();
    await page.getByRole('gridcell', { name: '15' }).first().getByRole('button').click();
    await page.getByLabel('Heure').selectOption('20');
    await page.getByLabel('Minutes').selectOption('0');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByLabel('Mode d’admission').selectOption('manual_approval');
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-configuration-1280.png'), fullPage: true});
    await page.getByRole('button', { name: 'Préparer le parcours' }).click();
    const venues = [
      { name: 'Le Premier', city: 'Tours', latitude: 47.39, longitude: 0.69, stop_type: 'bar' },
      { name: 'Le Second', city: 'Tours', latitude: 47.4, longitude: 0.7, stop_type: 'bar' },
    ];
    await page.route('**/api/bars/search?*', route => route.fulfill({ json: venues }));
    await page.getByLabel('Nom ou ville du bar').fill('Tours');
    await page.getByRole('button', { name: 'Rechercher' }).click();
    for (const venue of venues) await page.getByRole('button', { name: 'Ajouter ' + venue.name }).click();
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
    await page.getByRole('button', { name: /20:00/ }).click();
    await page.getByRole('gridcell', { name: '16' }).first().getByRole('button').click();
    await page.getByLabel('Heure').selectOption('21');
    await page.getByLabel('Minutes').selectOption('0');
    await page.getByRole('button', { name: 'OK', exact: true }).click();
    await page.getByRole('button', { name: 'Enregistrer la date' }).click();
    await page.getByText('Date modifiée.').waitFor();
    const updated = await (await request('/barathons/' + id, { token: organizer.token })).json();
    assert.equal(Date.parse(updated.start_datetime) - Date.parse(detail.start_datetime), 25 * 3600000);
    assert.equal(Date.parse(updated.end_datetime) - Date.parse(detail.end_datetime), 25 * 3600000);
    if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-planification-390.png'), fullPage: true});
    await page.getByRole('button', { name: 'Remplacer Le Second' }).click();
    await page.getByLabel('Nom ou ville du bar').fill('Tours');
    await page.getByRole('button', { name: 'Rechercher' }).click();
    await page.getByRole('button', { name: 'Choisir Le Premier' }).click();
    await page.getByText('Parcours modifié.').waitFor();
    await page.getByRole('button', { name: 'Ajouter une étape' }).click();
    await page.getByLabel('Nom ou ville du bar').fill('Tours');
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
    console.log('PASS planning desktop/mobile widths, creation/reorder, API rejection, mobile-compatible read, CSRF, reschedule and account isolation.');
  } finally { await browser.close(); await other.close(); }
}

module.exports = { planning };
