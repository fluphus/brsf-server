const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { JSDOM } = require('jsdom');

const read = file => fs.readFileSync(path.resolve(__dirname, '../../webui', file), 'utf8');
const page = read('index.html');
// Keep the actual session boot, renderers, forms and event delegation. Only the
// transport, modal primitives, media queries and clock are supplied by the test.
const code = new vm.Script(['i18n.js', 'catalog-locales.js', 'api.js', 'app.js']
  .map(file => read(file).replace(/^import .*\r?\n/gm, '').replace(/^export /gm, ''))
  .join('\n'));
const uid = '9007199254740993';
const equipmentId = '9007199254740995';
const frame = () => new Promise(setImmediate);

async function open(ctx, { signedIn = true, empty = false, maxEquipment = 100, accountCount = 2, maxItemsPerCommand = 200 } = {}) {
  const dom = new JSDOM(page, { url: 'http://127.0.0.1:18180/', runScripts: 'outside-only' });
  const w = dom.window;
  ctx.after(() => w.close());
  Object.defineProperty(w, 'crypto', { value: webcrypto });
  w.localStorage.setItem('brsf.language', 'en');
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    queueMicrotask(() => this.dispatchEvent(new w.Event('close')));
  };
  const queries = [];
  w.matchMedia = media => {
    if (media === '(pointer: fine)') return { matches: true };
    const query = new w.EventTarget();
    query.width = Number(media.match(/(\d+)px/)[1]);
    query.matches = false;
    queries.push(query);
    return query;
  };
  function resize(width) {
    for (const query of queries) {
      if (query.matches === (width <= query.width)) continue;
      query.matches = !query.matches;
      query.dispatchEvent(new w.Event('change'));
    }
  }
  let now = Date.now(), tick;
  w.Date.now = () => now;
  w.setInterval = callback => { tick = callback; };
  const advance = seconds => { now += seconds * 1000; tick(); };
  w.confirm = () => true;

  const account = { uid, name: 'User <test>', rank: 20, createdAt: 1700000000 };
  const accounts = [
    { ...account, profileCardId: 50010001 },
    { ...account, name: 'Second', uid: '9007199254740994', profileCardId: null }
  ].slice(0, accountCount);
  const growth = [0, 1].map(n => ({
    awakening: n, breakthrough: n, maxLevel: 50 + n * 10,
    maxMainSkillLevel: 4 + n, maxKillAbilityLevel: 4 + n * 2, maxKillZoneSkillLevel: 4 + n * 3
  }));
  const cards = Array.from({ length: 17 }, (_, idx) => ({
    id: 50010001 + idx, name: idx ? 'Unit ' + idx : 'テスト', rarity: 5,
    maxAwakening: 1, maxMasteryLevel: 10, growth
  }));
  const catalog = {
    cards, equipment: [{ id: 110100103, name: 'Helmet', maxBreakthrough: 1, growth }],
    items: [{ type: 6, id: 10001, name: 'Ticket', maxQty: 999 }],
    backgrounds: [{ id: 100101, name: 'Lobby', isDefault: true }, { id: 100501, name: 'Home' }],
    titles: Array.from({ length: 19 }, (_, n) => ({ id: 101 + n, name: 'Title ' + n })),
    skins: [
      { id: 500100011, cardId: 50010001, name: 'テスト / [Default]', isDefault: true },
      { id: 500100013, cardId: 50010001, name: 'テスト / Summer' },
      { id: 500100991, cardId: 50010099, name: 'Other', isDefault: true }
    ],
    limits: { maxFreeGems: 999, maxGf: 999, maxEquipment, maxStamina: 999, maxItemsPerCommand }
  };
  const data = {
    account, revision: 'a'.repeat(64),
    resources: { freeGems: 5, paidGems: 0, gf: 50, friendPoints: 6, stamina: 40, staminaMax: 90 },
    cards: cards.map(row => ({ cardId: row.id, level: 1, awakening: 0, mainSkillLevel: 1,
      killAbilityLevel: 1, killZoneSkillLevel: 1, masteryLevel: 1 })),
    equipment: [{ id: equipmentId, equipId: 110100103, level: 1, breakthrough: 0, locked: false }],
    items: [], collections: { skins: [], backgroundIds: [], titleIds: [102, 113] }, busy: {}
  };
  if (empty) {
    data.cards = [];
    data.equipment = [];
  }
  const requests = [];
  const reply = (value, status = 200) => ({ ok: status < 400, status, json: async () => value });
  w.fetch = async (url, init) => {
    const route = url.slice('/management/v1'.length);
    const body = init.body && JSON.parse(init.body);
    requests.push({ route, method: init.method, body });
    if (route === '/session') {
      if (init.method === 'POST' && body.key !== 'fixture') return reply({ error: { code: 'invalid_key' } }, 401);
      if (init.method !== 'GET') signedIn = init.method === 'POST';
      return reply({ authenticated: signedIn, csrfToken: signedIn ? 'fixture-csrf' : '' });
    }
    if (route === '/catalog') return reply(catalog);
    if (route === '/status') return reply({ schemaVersion: 24 });
    if (route === '/accounts') return reply({ items: accounts });
    if (route.endsWith('/maintenance')) return reply({ leaseId: 'fixture-lease', expiresAt: now + 120000 });
    if (route.endsWith('/preview')) {
      const { payload } = body;
      if (body.kind === 'cards.ensure') {
        const grants = payload.cardIds.map(cardId => ({ cardId, level: 1, awakening: 0 }));
        return reply({ changes: [{ label: '兵装', before: data.cards, after: [...data.cards, ...grants] }] });
      }
      if (body.kind === 'collection.grant') {
        const after = Object.fromEntries(Object.entries(payload).map(([key, ids]) => [key, [...data.collections[key], ...ids]]));
        return reply({ changes: [{ label: '收藏', before: data.collections, after }] });
      }
      if (payload.cards) return reply({ changes: [{ label: '兵装', before: data.cards, after: [...payload.cards, ...data.cards.slice(1)] }] });
      return reply({ changes: [{ label: '资源', before: data.resources, after: { ...data.resources, gf: 70 } }] });
    }
    const row = accounts.find(row => route === '/accounts/' + row.uid);
    if (row) return reply({ ...data, account: { uid: row.uid, name: row.name } });
    throw Error('Unexpected route ' + route);
  };
  code.runInContext(dom.getInternalVMContext());
  await frame();
  const $ = selector => w.document.querySelector(selector);
  const click = async selector => {
    assert.ok($(selector), 'Missing ' + selector);
    assert.equal($(selector).disabled, false, 'Disabled ' + selector);
    $(selector).click();
    await frame();
  };
  const fill = (selector, value, composing = false) => {
    const el = $(selector);
    el.value = value;
    el.dispatchEvent(new w.InputEvent('input', { bubbles: true, isComposing: composing }));
  };
  async function edit(view) {
    await click('.account-identity-button');
    await click('[data-action=begin]');
    await click('[data-page=' + view + ']');
  }
  async function enter(selector, options = {}) {
    const event = new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options });
    $(selector).dispatchEvent(event);
    await frame();
    return event.defaultPrevented;
  }
  return { w, $, fill, click, enter, edit, advance, resize, requests };
}

test('sign-in conceals the owner key on failure and moves one set of preferences with the viewport', async ctx => {
  const { $, w, fill, click, resize } = await open(ctx, { signedIn: false });
  assert.equal(w.document.activeElement, $('#owner-key'));
  const preferences = $('.preferences');
  fill('#owner-key', 'wrong');
  await click('[data-reveal]');
  assert.equal($('#owner-key').type, 'text');
  await click('#login-form .primary');
  assert.equal($('#owner-key').value, '');
  assert.equal($('#owner-key').type, 'password');
  assert.equal(w.document.activeElement, $('#owner-key'));
  assert.match($('#login-form #notice').textContent, /Incorrect owner key/);
  await click('#theme-toggle');
  assert.equal(w.localStorage.getItem('brsf.theme'), 'light');
  fill('#owner-key', '  fixture  ');
  await click('#login-form .primary');
  assert.equal($('#work-tools .preferences'), preferences);
  resize(421);
  assert.equal($('#mobile-tools .preferences'), preferences);
  assert.equal($('#notice').hidden, true);
  resize(1000);
  assert.equal($('#work-tools .preferences'), preferences);
  await click('#logout');
  assert.equal($('#login-tools .preferences'), preferences);
  assert.equal($('#page-content').childElementCount, 0);
});

test('profile artwork uses the game thumbnail route and falls back to initials when unavailable', async ctx => {
  const { $, w, click } = await open(ctx);
  const portrait = $('.account-identity img');
  assert.equal(portrait.getAttribute('src'), '/management/images/cards/50010001.png');
  assert.equal($('.account-identity test'), null);
  portrait.dispatchEvent(new w.Event('error'));
  assert.equal(portrait.hidden, true);
  assert.equal(portrait.nextElementSibling.textContent, 'U');
  await click('.account-identity-button');
  assert.equal($('#selected-account img').getAttribute('src'), portrait.getAttribute('src'));
  await click('#selected-account');
  assert.equal($('.switch-account:last-child img'), null);
  assert.equal($('.switch-account:last-child .avatar').textContent, 'S');
});

test('IME search keeps the composing input mounted and filters only after composition', async ctx => {
  const { $, w, fill, edit } = await open(ctx);
  await edit('cards');
  const input = $('#search-cards');
  const first = $('.cards-table tbody');
  input.focus();
  fill('#search-cards', 'テスト', true);
  assert.equal($('.cards-table tbody'), first);
  input.dispatchEvent(new w.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal($('#search-cards'), input);
  assert.equal(w.document.activeElement, input);
  assert.equal($('.cards-table tbody').rows.length, 1);
  assert.equal($('[data-selection]').value, '50010001');
});

test('batch selection spans result pages, excludes ineligible items and stays local to the active mode', async ctx => {
  const { $, click, edit } = await open(ctx);
  await edit('cards');
  assert.equal($('.batch').hidden, true);
  await click('[data-select-visible]');
  await click('[data-offset="1"]');
  await click('[data-selection]');
  assert.equal($('[data-select-visible]').indeterminate, true);
  assert.equal($('[data-count]').textContent, '16 selected');
  await click('[data-mode=catalog]');
  assert.equal($('.batch').hidden, true);
  assert.equal($('[data-select-visible]').disabled, true);
  await click('[data-mode=owned]');
  assert.equal($('[data-select-visible]').checked, true);
  await click('[data-clear-selection]');
  assert.equal($('.batch').hidden, true);
  assert.equal($('[data-selection]:checked'), null);
});

test('reset only touches its section, preserves the other draft and updates the natural stamina cap', async ctx => {
  const { $, fill, click, edit } = await open(ctx);
  await edit('resources');
  fill('#wallet-gf', '70');
  fill('.item-target input', '99');
  await click('[data-action=stamina-full]');
  assert.equal($('#wallet-stamina').value, '90');
  assert.match($('#draft-count').textContent, /^3 /);
  await click('[data-reset-drafts="wallet:"]');
  assert.equal($('#wallet-stamina').value, '40');
  assert.equal($('#wallet-gf').value, '50');
  assert.equal($('.item-target input').value, '99');
  assert.equal($('[data-reset-drafts="wallet:"]').hidden, true);
  await click('[data-reset-drafts="item:"]');
  assert.equal($('#draft-count').hidden, true);
});

test('maintenance ticks keep the controls mounted and expiry closes preview without losing drafts', async ctx => {
  const { $, advance, edit, click, fill } = await open(ctx);
  await edit('resources');
  const renew = $('[data-action=renew]');
  advance(5);
  assert.equal($('[data-action=renew]'), renew);
  assert.match($('#lease-countdown').textContent, /01:55/);
  fill('#wallet-gf', '70');
  await click('[data-action=wallet-preview]');
  assert.equal($('.preview-table.simple table').rows.length, 2);
  assert.equal($('.preview-after').textContent, '70');
  advance(116);
  assert.equal($('#review-dialog').open, false);
  assert.ok($('[data-action=begin]'));
  assert.equal($('[data-action=wallet-preview]').disabled, true);
  assert.equal($('#wallet-gf').value, '70');
});

test('growth preview returns to the edited values with recalculated caps and never commits on back', async ctx => {
  const { $, click, edit, fill, requests } = await open(ctx);
  await edit('cards');
  await click('[data-card-edit]');
  assert.equal($('#growth-level').max, '50');
  fill('#growth-awakening', '1');
  assert.equal($('#growth-level').max, '60');
  fill('#growth-level', '59');
  await click('#review-commit');
  assert.match($('.preview-section').textContent, /Awakening/);
  await click('#review-back');
  assert.equal($('#growth-level').max, '60');
  assert.equal($('#growth-level').value, '59');
  assert.equal($('#growth-awakening').value, '1');
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});

test('empty inventories hide max-all and leave the catalog available', async ctx => {
  const { $, click, edit } = await open(ctx, { empty: true });
  await edit('cards');
  assert.equal($('[data-action=cards-max-all]'), null);
  assert.match($('.empty').textContent, /No units owned/);
  await click('[data-mode=catalog]');
  assert.ok($('[data-selection]:enabled'));
  await click('[data-page=equipment]');
  assert.equal($('[data-action=equipment-max-all]'), null);
  assert.match($('.empty').textContent, /No equipment owned/);
  await click('[data-mode=catalog]');
  assert.ok($('[data-equipment-grant]:enabled'));
});

test('a full inventory allows editing but keeps grants disabled after a search and lease renewal', async ctx => {
  const { $, fill, click, edit } = await open(ctx, { maxEquipment: 1 });
  await edit('equipment');
  assert.ok($('[data-equipment-edit]:enabled'));
  await click('[data-mode=catalog]');
  assert.ok($('[data-equipment-grant]:disabled'));
  fill('#search-equipment', '110100103');
  await click('[data-action=renew]');
  assert.ok($('[data-equipment-grant]:disabled'));
  assert.equal($('[data-equipment-grant]').title, 'Equipment inventory full');
  assert.equal($('#review-dialog').open, false);
});

test('returning to equipment grant preserves the quantity and requested lock state', async ctx => {
  const { $, click, edit, fill, requests } = await open(ctx);
  await edit('equipment');
  await click('[data-mode=catalog]');
  await click('[data-equipment-grant]');
  fill('#grant-quantity', '3');
  await click('#grant-form [name=locked]');
  await click('#review-commit');
  assert.deepEqual(requests.at(-1).body.payload, { equipId: 110100103, quantity: 3, locked: true });
  await click('#review-back');
  assert.equal($('#grant-quantity').value, '3');
  assert.equal($('#grant-form [name=locked]').checked, true);
});

test('account switch only releases maintenance and clears drafts after confirmation', async ctx => {
  const { $, w, click, edit, fill, requests } = await open(ctx);
  await edit('resources');
  fill('#wallet-gf', '70');
  await click('#selected-account');
  fill('#switch-search', 'Second');
  w.confirm = () => false;
  await click('.switch-account');
  assert.equal($('#switch-dialog').open, true);
  assert.equal($('#wallet-gf').value, '70');
  assert.equal(requests.at(-1).method, 'GET');
  w.confirm = () => true;
  await click('.switch-account');
  assert.equal(requests.at(-2).method, 'DELETE');
  assert.equal(requests.at(-1).route, '/accounts/9007199254740994');
  assert.equal($('#switch-dialog').open, false);
  assert.equal($('#draft-count').hidden, true);
  assert.equal($('#wallet-gf').value, '50');
  assert.equal($('[data-action=wallet-preview]').disabled, true);
});

test('built-in backgrounds, default skins and skins without a parent do not enter batch grants', async ctx => {
  const { $, click, edit, fill } = await open(ctx);
  await edit('collection');
  await click('[data-select-visible]');
  assert.equal($('[value="100101"]').disabled, true);
  assert.equal($('[data-selection]:checked').value, '100501');
  await click('[data-mode=skins]');
  assert.equal($('[value="500100011"]').disabled, true);
  assert.equal($('[value="500100991"]').disabled, true);
  await click('[data-select-visible]');
  assert.equal($('[data-selection]:checked').value, '500100013');
  fill('#search-collection', 'テスト / Summer');
  assert.equal($('.skin-name').textContent, 'Summer');
  assert.equal($('.collection-table .name').textContent, 'テスト');
});

test('the only local account is selected read-only, while a fresh install stays ready to create one', async ctx => {
  const { $, click, requests } = await open(ctx, { accountCount: 1 });
  assert.equal($('.account-identity-button').getAttribute('aria-pressed'), 'true');
  assert.equal(requests.filter(r => r.route === '/accounts/' + uid).length, 1);
  await click('[data-page=resources]');
  assert.equal($('#wallet-gf').value, '50');
  assert.equal($('[data-action=wallet-preview]').disabled, true);
  assert.ok(requests.every(r => r.method === 'GET'));
  const fresh = await open(ctx, { accountCount: 0 });
  await fresh.click('[data-page=cards]');
  assert.ok(fresh.$('[data-account-form=create]'));
  assert.ok(!fresh.$('[data-action=begin]'));
});

test('account totals and resources open the correct save directly, including when switching is canceled', async ctx => {
  const { $, w, click, fill, requests } = await open(ctx);
  await click('[data-destination=cards]');
  assert.ok($('.cards-table'));
  assert.equal(requests.at(-1).route, '/accounts/' + uid);
  assert.ok(requests.every(r => r.method === 'GET'));
  await click('[data-mode=catalog]');
  fill('#search-cards', 'nothing');
  await click('[data-page=accounts]');
  await click('[data-destination=cards]');
  assert.equal($('#search-cards').value, '');
  assert.equal($('[data-mode=owned]').getAttribute('aria-pressed'), 'true');
  await click('[data-page=accounts]');
  await click('[data-destination=resources]');
  fill('#wallet-gf', '555');
  await click('[data-page=accounts]');
  const before = requests.length;
  w.confirm = () => false;
  await click('tr:last-child [data-destination=equipment]');
  assert.equal(requests.length, before);
  assert.ok($('.accounts-table'));
  assert.equal($('#draft-count').hidden, false);
  w.confirm = () => true;
  await click('tr:last-child [data-destination=equipment]');
  assert.equal(requests.at(-1).route, '/accounts/9007199254740994');
  assert.ok($('.equipment-table'));
  assert.equal($('#draft-count').hidden, true);
  assert.ok(requests.every(r => r.method === 'GET'));
});

test('a page opened without an account offers inline choices and Enter selects only a unique result', async ctx => {
  const { $, click, fill, enter, requests } = await open(ctx);
  await click('[data-page=cards]');
  assert.ok($('#results-accounts .switch-account'));
  assert.equal(await enter('#search-accounts'), false);
  fill('#search-accounts', 'Second');
  assert.equal(await enter('#search-accounts', { isComposing: true }), false);
  assert.equal(await enter('#search-accounts'), true);
  assert.equal(requests.at(-1).route, '/accounts/9007199254740994');
  assert.ok($('.cards-table'));
  await click('#selected-account');
  fill('#switch-search', uid);
  assert.equal(await enter('#switch-search'), true);
  assert.equal($('#switch-dialog').open, false);
  assert.equal(requests.at(-1).route, '/accounts/' + uid);
  assert.ok(requests.every(r => r.method === 'GET'));
});

test('one preview fills unowned units across pages, follows IME searches and preserves manual selections on back', async ctx => {
  const { $, w, fill, click, edit, requests } = await open(ctx, { empty: true });
  await edit('cards');
  await click('[data-mode=catalog]');
  const button = '[data-action=fill-missing]';
  assert.equal($(button).textContent, 'Add 17 missing');
  $('.identity-cell .name').click();
  assert.equal($('[data-selection]').checked, true);
  await click(button);
  assert.equal(requests.at(-1).body.kind, 'cards.ensure');
  assert.equal(requests.at(-1).body.payload.cardIds.length, 17);
  assert.ok(requests.at(-1).body.payload.cardIds.includes(50010017));
  assert.equal($('.preview-batch').open, true);
  assert.equal($('.preview-table tbody').rows.length, 17);
  assert.match($('.preview-initial').textContent, /Level 1/);
  assert.match($('.preview-initial').textContent, /Awakening 0/);
  await click('#review-back');
  assert.equal($('[data-selection]').checked, true);
  const input = $('#search-cards');
  fill('#search-cards', '50010017', true);
  assert.equal($(button).textContent, 'Add 17 missing');
  input.dispatchEvent(new w.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal($('#search-cards'), input);
  assert.equal($(button).textContent, 'Add 1 missing');
  await click(button);
  assert.deepEqual(requests.at(-1).body.payload, { cardIds: [50010017] });
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});

test('collection shortcut filters owned, default and unavailable entries and respects the command limit', async ctx => {
  const { $, edit, click, fill, requests } = await open(ctx, { maxItemsPerCommand: 16 });
  const button = '[data-action=fill-missing]';
  await edit('collection');
  await click(button);
  assert.deepEqual(requests.at(-1).body.payload, { backgroundIds: [100501], skins: [], titleIds: [] });
  await click('#review-back');
  await click('[data-mode=skins]');
  await click(button);
  assert.deepEqual(requests.at(-1).body.payload.skins, [{ cardId: 50010001, skinId: 500100013 }]);
  await click('#review-back');
  fill('#search-collection', '500100991');
  assert.equal($(button).hidden, true);
  fill('#search-collection', '');
  await click('[data-mode=titles]');
  assert.equal($(button).textContent, 'Add first 16 missing');
  await click(button);
  assert.deepEqual(requests.at(-1).body.payload.titleIds, [101, 103, 104, 105, 106, 107, 108, 109,
    110, 111, 112, 114, 115, 116, 117, 118]);
  await click('#review-back');
  fill('#search-collection', '119');
  await click(button);
  assert.deepEqual(requests.at(-1).body.payload.titleIds, [119]);
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});

test('Enter previews just the edited resource section and cannot commit, compose or bypass maintenance', async ctx => {
  const { $, click, edit, fill, enter, requests, advance } = await open(ctx);
  await edit('resources');
  fill('#wallet-gf', '71');
  fill('.item-target input', '92');
  assert.equal(await enter('#wallet-gf', { isComposing: true }), false);
  assert.equal(await enter('#wallet-gf', { repeat: true }), false);
  assert.equal($('#review-dialog').open, false);
  assert.equal(await enter('#wallet-gf'), true);
  assert.equal(requests.at(-1).body.kind, 'wallet.set');
  assert.deepEqual(requests.at(-1).body.payload, { gf: 71 });
  await click('#review-back');
  assert.equal(await enter('.item-target input'), true);
  assert.equal(requests.at(-1).body.kind, 'items.set');
  assert.equal(requests.at(-1).body.payload.items[0].qty, 92);
  const before = requests.length;
  advance(121);
  assert.equal(await enter('.item-target input'), false);
  assert.equal(requests.length, before);
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});

test('growth fill uses final stage caps, retains locks and only previews on Enter', async ctx => {
  const { $, click, edit, enter, requests } = await open(ctx);
  await edit('cards');
  await click('[data-card-edit]');
  assert.equal($('#growth-max').hidden, false);
  await click('#growth-max');
  assert.equal($('#growth-level').max, '60');
  assert.equal($('#growth-killZoneSkillLevel').max, '7');
  assert.equal(await enter('#growth-level'), true);
  assert.equal($('#growth-max').hidden, true);
  assert.deepEqual(requests.at(-1).body.payload.cards, [{ cardId: 50010001, level: 60, awakening: 1,
    mainSkillLevel: 5, killAbilityLevel: 6, killZoneSkillLevel: 7, masteryLevel: 10 }]);
  await click('[data-close-dialog]');
  await click('[data-page=equipment]');
  await click('[data-equipment-edit]');
  await click('#growth-form [name=locked]');
  await click('#growth-max');
  assert.equal(await enter('#growth-level'), true);
  assert.deepEqual(requests.at(-1).body.payload.equipment, [{ id: equipmentId, level: 60, breakthrough: 1, locked: true }]);
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});

test('the row lock previews just one exact equipment ID without selecting or modifying any other row', async ctx => {
  const { $, click, edit, requests } = await open(ctx);
  await edit('equipment');
  await click('[data-action=toggle-lock]');
  assert.equal(requests.at(-1).body.kind, 'equipment.lock');
  assert.deepEqual(requests.at(-1).body.payload, { equipmentIds: [equipmentId], locked: true });
  assert.equal($('[data-selection]').checked, false);
  assert.equal($('.batch').hidden, true);
  await click('#review-back');
  await click('[data-action=release]');
  assert.equal($('[data-action=toggle-lock]').disabled, true);
  assert.ok(!requests.some(r => r.route.endsWith('/commands')));
});
