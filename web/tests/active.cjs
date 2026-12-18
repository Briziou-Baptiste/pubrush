const assert = require('node:assert/strict');
const { join } = require('node:path');
const { mkdirSync } = require('node:fs');

// Cookie web and bearer mobile operate on the very same isolated API/DB.
async function active({ WEB, context, account, request, webLogin }) {
  const owner = await account('ActiveOwner');
  const delegate = await account('ActiveDelegate');
  const participant = await account('ActiveParticipant');
  const now = new Date();
  const created = await request('/barathons', { token: owner.token, data: {
    name: 'Barathon actif Test', invitation_mode: 'manual_approval',
    start_datetime: now.toISOString(), end_datetime: new Date(+now + 7200000).toISOString(),
    max_time_in_bar_minutes: 20, travel_time_between_bars_minutes: 5,
    participant_user_ids: [delegate.id, participant.id],
    stops: ['Premier bar', 'Deuxième bar'].map((name, i) => ({ name, stop_order: i + 1, latitude: 43.6 + i * .001, longitude: 1.44 })),
  }});
  assert.equal(created.status, 201);
  const item = await created.json();
  const path = `/barathons/${item.id}`;
  const first = item.stops.find(s => s.stop_order === 1).id;
  const second = item.stops.find(s => s.stop_order === 2).id;
  const role = path + `/participants/${delegate.id}/role`;
  assert.equal((await request(role, { token: owner.token, method: 'PATCH', data: { role: 'co_host' } })).status, 200);
  const organizer = await context();
  const cohost = await context();
  const ordinary = await context();
  try {
    const session = await webLogin(organizer, owner);
    await webLogin(cohost, delegate);
    await webLogin(ordinary, participant);
    const page = await organizer.newPage();
    const co = await cohost.newPage();
    const other = await ordinary.newPage();
    const ready = p => p.locator('header').getByText('En direct', { exact: true }).waitFor();
    const button = (p, name) => p.getByRole('button', { name, exact: true });
    const screenshot = async (p, name) => {
      if (!process.env.PUBRUSH_SHOTS) return;
      mkdirSync(process.env.PUBRUSH_SHOTS, { recursive: true });
      await p.screenshot({path: join(process.env.PUBRUSH_SHOTS, name), fullPage: true});
    };
    await page.setViewportSize({ width: 1280, height: 900 });
    page.on('dialog', dialog => dialog.accept());
    await page.goto(WEB + `/app/planned/${item.id}`);
    await button(page, 'Démarrer le barathon').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmer le départ', exact: true }).click();
    await page.waitForURL(WEB + `/app/active/${item.id}`);
    await ready(page);
    await page.getByRole('heading', { name: 'Premier bar' }).waitFor();
    const startedCard = await organizer.newPage();
    await startedCard.goto(WEB + `/app/planned/${item.id}`);
    await startedCard.getByRole('link', { name: 'Reprendre le barathon' }).waitFor();
    assert.equal(await startedCard.getByText('La planification est réservée au créateur d’un barathon planifié.').count(), 0);
    await startedCard.close();
    await co.setViewportSize({ width: 390, height: 844 });
    await co.goto(WEB + `/app/active/${item.id}`);
    await ready(co);
    await other.goto(WEB + `/app/active/${item.id}`);
    await ready(other);
    assert.equal(await button(other, 'Valider l’étape').count(), 0);
    assert.equal(await button(other, 'Arrêter le barathon').count(), 0);
    await button(page, 'Arrêter le barathon').waitFor();
    assert.equal(await button(co, 'Clôturer le barathon').count(), 0);
    assert.equal(await button(co, 'Arrêter le barathon').count(), 0);
    assert.equal(await other.getByRole('link', { name: 'Participants et admissions' }).count(), 1);
    const read = async () => (await (await request(path, { token: owner.token })).json());
    await button(page, 'Lancer le chrono').click();
    await button(co, 'Pause').waitFor();
    await button(co, 'Pause').click();
    await button(page, 'Reprendre').waitFor();
    assert.notEqual((await read()).stop_timer.paused_at_ms, null);
    await screenshot(page, 'pubrush-actif-organisateur-1280.png');
    await screenshot(co, 'pubrush-actif-cohote-390.png');
    assert.equal(await co.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // Browser GPS is opt-in. Coordinates are synthetic and never request an external tile.
    await organizer.grantPermissions(['geolocation'], { origin: WEB });
    await organizer.setGeolocation({ latitude: 43.6002, longitude: 1.4402, accuracy: 10 });
    await button(page, 'Activer GPS').click();
    await page.getByText(/Position partagée en direct/).waitFor();
    await co.getByText(/Amis localisés \(1\)/).waitFor();
    await co.getByRole('tab', { name: /Carte/ }).click();
    await co.locator('#panel-map').waitFor();
    await co.getByRole('tab', { name: /Parcours/ }).click();
    await button(page, 'Désactiver').click();
    await page.getByText('Partage GPS désactivé (facultatif)').waitFor();
    await button(page, 'Reprendre').click();
    await button(co, 'Pause').waitFor();
    const timerVersion = (await read()).stop_timer.version;
    const headers = { Origin: WEB, 'X-CSRF-Token': session.csrf_token };
    const change = { action: 'set_duration', version: timerVersion, duration_seconds: 900 };
    const timerResults = await Promise.all([
      organizer.request.post(WEB + '/api' + path + `/stops/${first}/timer`, { headers, data: change }),
      request(path + `/stops/${first}/timer`, { token: delegate.token, data: change }),
    ]);
    assert.deepEqual(timerResults.map(r => typeof r.status === 'function' ? r.status() : r.status).sort(), [204, 409]);
    const step = path + `/next-step?expected_stop_id=${first}`;
    const results = await Promise.all([
      organizer.request.post(WEB + '/api' + step, { headers }),
      request(step, { token: delegate.token, method: 'POST' }),
    ]);
    assert.deepEqual(results.map(r => typeof r.status === 'function' ? r.status() : r.status).sort(), [200, 409]);
    await page.getByRole('heading', { name: 'Deuxième bar' }).waitFor();
    // Existing venue search and active route mutation, without hitting an external service.
    const venue = { name: 'Bar remplacé', latitude: 43.601, longitude: 1.441, stop_type: 'bar' };
    await page.route('**/api/bars/search?*', route => route.fulfill({ json: [venue] }));
    await button(page, 'Remplacer l’étape').click();
    await page.getByLabel('Nom ou ville du bar').fill('Toulouse');
    await button(page, 'Rechercher').click();
    await button(page, 'Choisir Bar remplacé').click();
    await page.getByRole('heading', { name: 'Bar remplacé' }).waitFor();
    await button(page, 'Ajouter une étape').click();
    await page.getByLabel('Nom ou ville du bar').fill('Toulouse');
    await button(page, 'Rechercher').click();
    await button(page, 'Ajouter Bar remplacé').click();
    await page.getByRole('heading', { name: 'Rechercher un bar' }).waitFor({ state: 'hidden' });
    assert.equal((await read()).stops.length, 3);
    await co.reload();
    await ready(co);
    await co.getByRole('heading', { name: 'Bar remplacé' }).waitFor();
    assert.equal((await read()).stops.find(s => s.id === second).is_completed, false);
    assert.equal((await request(role, { token: owner.token, method: 'PATCH', data: { role: 'participant' } })).status, 200);
    await button(co, 'Valider l’étape').waitFor({ state: 'hidden' });
    assert.equal(await button(co, 'Arrêter le barathon').count(), 0);
    assert.equal((await request(path + `/next-step?expected_stop_id=${second}`, { token: delegate.token, method: 'POST' })).status, 403);
    await button(page, 'Valider l’étape').click();
    await page.getByText('Étape 3 sur 3', { exact: true }).waitFor();
    await button(page, 'Valider l’étape').click();
    await button(page, 'Clôturer le barathon').waitFor();
    await page.waitForFunction(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Arrêter le barathon');
      return Boolean(btn && !btn.disabled);
    });
    await button(page, 'Arrêter le barathon').focus();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Arrêter le barathon');
    await button(page, 'Clôturer le barathon').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmer', exact: true }).click();
    await page.getByText('Terminé', { exact: true }).waitFor();
    assert.equal((await read()).status, 'completed');
    assert.equal(await button(page, 'Activer GPS').count(), 0);
    assert.equal(await button(page, 'Valider l’étape').count(), 0);
    // A terminal state is also recovered explicitly on reload.
    await page.reload();
    await page.getByRole('heading', { name: 'Barathon terminé !' }).waitFor();
    console.log('PASS active member desktop/mobile, cookie + bearer concurrency, timer, delegation revocation, reload and terminal state');
  } finally { await Promise.all([organizer.close(), cohost.close(), ordinary.close()]); }
}
module.exports = { active };
