// Real isolated API, web cookie session and browser; no intercepted financial responses.
const assert = require('node:assert/strict');
const { join } = require('node:path');

async function expensesHistory({ WEB, context, account, request, webLogin }) {
  const host = await account('ExpensesHost');
  const guest = await account('ExpensesMember');
  const outsider = await account('ExpensesOutsider');
  const start = Date.now() - 86400000;
  const created = await request('/barathons', { token: host.token, data: {
    name: 'Soirée des quais', start_datetime: new Date(start).toISOString(),
    end_datetime: new Date(start + 7200000).toISOString(), travel_time_between_bars_minutes: 10,
    max_time_in_bar_minutes: 30, participant_user_ids: [guest.id],
    stops: [{ name: 'Le Comptoir', latitude: 43.6, longitude: 1.44, stop_order: 1, stop_type: 'bar' }],
  }});
  assert.equal(created.status, 201);
  const event = await created.json();
  const route = `/barathons/${event.id}`;
  assert.equal((await request(route + '/start', { token: host.token, method: 'POST' })).status, 200);
  assert.equal((await request(route + '/stop', { token: host.token, method: 'POST' })).status, 200);
  const hostContext = await context();
  const guestContext = await context();
  const outsiderContext = await context();
  try {
    await webLogin(hostContext, host);
    await webLogin(guestContext, guest);
    await webLogin(outsiderContext, outsider);
    const page = await hostContext.newPage();
    await page.goto(WEB + '/app');
    await page.getByRole('link', { name: event.name, exact: true }).click();
    await page.getByRole('heading', { name: event.name }).waitFor();
    await page.getByText('Le Comptoir', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Ajouter une dépense' }).click();
    await page.getByLabel('Montant (€)').fill('40,02');
    await page.getByLabel('Description').fill('Tournée partagée');
    let unblock;
    const pending = new Promise(resolve => { unblock = resolve; });
    await page.route('**/api/barathons/*/expenses', async route => {
      if (route.request().method() === 'POST') await pending;
      await route.continue();
    });
    try {
      await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
      assert(await page.getByRole('button', { name: 'Tout décocher' }).isDisabled());
      for (const checkbox of await page.getByRole('checkbox').all()) assert(await checkbox.isDisabled());
    } finally { unblock(); }

    await page.getByText('Tournée partagée', { exact: true }).waitFor();
    const report = await (await request(route + '/expenses', { token: guest.token })).json();
    assert.equal(report.expenses.length, 1);
    assert.equal(report.expenses[0].amount, 40.02);
    assert.equal(report.balances.find(b => b.user_id === guest.id).balance, -20.01);
    assert.equal(report.balances.find(b => b.user_id === host.id).balance, 20.01);
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.evaluate(() => window.scrollTo(0, 0));
      if (process.env.PUBRUSH_SHOTS) await page.screenshot({path: join(process.env.PUBRUSH_SHOTS, `pubrush-lot4-recap-${width}.png`), fullPage: true});
    }
    const guestPage = await guestContext.newPage();
    await guestPage.setViewportSize({ width: 390, height: 844 });
    await guestPage.goto(WEB + '/app/expenses');
    await guestPage.getByText('Tu dois 20,01', { exact: false }).waitFor();
    if (process.env.PUBRUSH_SHOTS) await guestPage.screenshot({path: join(process.env.PUBRUSH_SHOTS, 'pubrush-lot4-personal-expenses-390.png'), fullPage: true});
    await guestPage.getByRole('link', { name: /Soirée des quais/ }).click();
    guestPage.once('dialog', dialog => dialog.accept());
    await guestPage.getByRole('button', { name: 'Enregistrer le remboursement' }).click();
    await guestPage.getByText('Aucun remboursement proposé.').waitFor();
    const settled = await (await request(route + '/expenses', { token: host.token })).json();
    assert.equal(settled.expenses.length, 2);
    assert.equal(settled.expenses[1].is_refund, true);
    assert(settled.balances.every(b => b.balance === 0));
    for (const method of ['PATCH', 'DELETE']) {
      const response = await request(`${route}/expenses/${report.expenses[0].id}`, { token: host.token, method });
      assert([404, 405].includes(response.status));
    }
    assert.equal((await request(route + '/expenses', { token: outsider.token })).status, 403);
    assert.equal((await request(route + '/expenses', { token: outsider.token, data: { payer_user_id: host.id, amount: 1, beneficiary_user_ids: [guest.id] } })).status, 403);
    const other = await outsiderContext.newPage();
    await other.goto(WEB + `/app/history/${event.id}`);
    await other.getByRole('alert').getByText('Barathon inaccessible.').waitFor();
    assert.equal(await other.getByText('Tournée partagée').count(), 0);
    const fractional = await request(route + '/expenses', { token: host.token, data: {
      payer_user_id: host.id, amount: 10.01, beneficiary_user_ids: [host.id, guest.id],
    }});
    assert.equal(fractional.status, 201);
    const rounded = await (await request(route + '/expenses', { token: guest.token })).json();
    const personal = await (await request('/barathons/my/balances', { token: guest.token })).json();
    assert.equal(rounded.balances.find(b => b.user_id === guest.id).balance, personal.find(b => b.barathon_id === event.id).balance);
    assert.equal(rounded.expenses[2].amount, 10.01);
    console.log('PASS lot 4: historique personnel, récapitulatif responsive, écritures web/API, remboursement, permissions, opérations non prises en charge');
  } finally { await Promise.all([hostContext.close(), guestContext.close(), outsiderContext.close()]); }
}
module.exports = { expensesHistory };
