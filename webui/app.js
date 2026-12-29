import { t, labels, getLanguage, getLocale, getPreference, setLanguagePreference, onLanguageChange, retranslate, apiErrorMessage } from './i18n.js';
import { catalogLocales, localDisplayNames, materialDisplay } from './catalog-locales.js';
import { ManagementApi, ApiError, operationId, randomPassword, expiryMillis, definitionId, definitionName, growthLimits } from './api.js';

const api = new ManagementApi();
const $ = (selector, base = document) => base.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const fmt = value => typeof value === 'number' ? value.toLocaleString(getLocale()) : String(value ?? '—');
let textSequence = 0;
const textValues = new Map();
function textNode(value) { const key = String(++textSequence); textValues.set(key, String(value ?? '')); return `<span data-text-node="${key}"></span>`; }
function hydrateText(root) { root.querySelectorAll('[data-text-node]').forEach(node => { node.textContent = textValues.get(node.dataset.textNode) ?? ''; textValues.delete(node.dataset.textNode); node.removeAttribute('data-text-node'); }); }
const date = value => value ? new Date(expiryMillis(value)).toLocaleString(getLocale(), { hour12: false }) : '—';
const PAGE_SIZE = 15;
const titles = labels({ accounts: "账号", resources: "资源", cards: "兵装", equipment: "装备", collection: "收藏", settings: "服务设置" });
const currencyNames = labels({ freeGems: "免费石", paidGems: "付费石", gf: 'GF', friendPoints: "友情点", stamina: "当前体力" });
const growthNames = labels({ level: "等级", awakening: "觉醒", mainSkillLevel: "主技能", killAbilityLevel: "击杀能力", killZoneSkillLevel: "击杀领域技能", masteryLevel: "熟练度", breakthrough: "突破" });
const itemTypes = labels({ 6: "道具", 7: "装备材料", 11: "觉醒素材", 12: "强化素材", 14: "活动物品" });
const state = {
  page: 'accounts', catalog: null, rawCatalog: null, accounts: [], data: null, uid: '',
  lease: null, leaseWasExpired: false, drafts: new Map(), selections: new Map(),
  search: {}, pages: {}, modes: { cards: 'owned', equipment: 'owned', collection: 'backgrounds' },
  loading: false, pending: null, noticeTimer: null, responseGeneration: 0, authenticated: false,
  unreadCredentials: null, resumeRequested: false, expertPeriod: null, expertSelection: null,
  materialCategory: 'all'
};

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${esc(name)}"/></svg>`;
}

function avatar(account) {
  if (!account) return icon('user');
  const cardId = account.profileCardId ?? state.accounts.find(row => row.uid === account.uid)?.profileCardId;
  const initial = Array.from(account.name?.trim() || '?')[0].toLocaleUpperCase();
  const portrait = Number.isSafeInteger(cardId) && cardId > 0
    ? `<img data-portrait src="/management/images/cards/${cardId}.png" alt="">` : '';
  return `<span class="avatar" aria-hidden="true">${portrait}<span>${esc(initial)}</span></span>`;
}

function setTheme(theme) {
  const light = theme === 'light';
  document.documentElement.setAttribute?.('data-theme', light ? 'light' : 'dark');
  $('#theme-toggle').setAttribute('aria-pressed', String(light));
  $('#theme-toggle').title = light ? t('深色主题') : t('浅色主题');
}

function positionPreferences() {
  const target = !$('#login').hidden ? $('#login-tools') : mobileLayout?.matches ? $('#mobile-tools') : $('#work-tools');
  const controls = $('.preferences');
  if (controls.parentElement === target) return;
  const focused = document.activeElement;
  target.append(controls);
  if (controls.contains?.(focused)) focused.focus({ preventScroll: true });
}

function showWorkspace(visible) {
  const changed = visible ? $('#workspace').hidden : $('#login').hidden;
  $('#login').hidden = visible;
  $('#workspace').hidden = !visible;
  positionPreferences();
  if (visible && changed) clearNotice();
  concealOwnerKey();
  if (!visible && changed && window.matchMedia?.('(pointer: fine)').matches) {
    $('#owner-key').focus({ preventScroll: true });
  }
}

function concealOwnerKey() {
  const field = $('#owner-key');
  field.value = '';
  field.type = 'password';
  const toggle = $('[data-reveal="owner-key"]');
  toggle.setAttribute('aria-pressed', 'false');
  toggle.innerHTML = icon('view');
}

function closeAccountDialogs() {
  for (const id of ['account-dialog', 'switch-dialog']) {
    const dialog = document.getElementById(id);
    if (dialog.open) dialog.close();
  }
  $('#create-form').reset();
  $('#credentials-form').reset();
  $('#switch-search').value = '';
  $('#switch-list').replaceChildren();
}

function clearNotice() {
  clearTimeout(state.noticeTimer);
  $('#notice').hidden = true;
}

function presentNotice() {
  // A modal lives in the top layer. Keep its feedback visible and announced there.
  const target = [...document.querySelectorAll('dialog[open]')].at(-1) ||
    ($('#login').hidden ? document.body : $('#login-form'));
  const notice = $('#notice');
  if (notice.parentElement !== target) target.append(notice);
}

function notify(message, error = false) {
  const node = $('#notice');
  presentNotice();
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = false;
  clearTimeout(state.noticeTimer);
  state.noticeTimer = setTimeout(clearNotice, error ? 9000 : 3400);
}

function hideCredentials() {
  $('#credentials-result').replaceChildren();
  if ($('#credentials-dialog').open) $('#credentials-dialog').close();
}

function nativeCredentials(action, payload = {}) {
  if (window.__BRSF_NATIVE_CREDENTIALS__ !== true) return null;
  try { return JSON.parse(window.prompt('BRSF_CREDENTIALS_V1', JSON.stringify({ action, ...payload })) || 'null'); }
  catch { return null; }
}

function dismissCredentials() {
  if (state.unreadCredentials) { state.unreadCredentials.password = ''; state.unreadCredentials.takeoverId = ''; }
  state.unreadCredentials = null;
  nativeCredentials('clear');
  hideCredentials();
}

function credentialRecord(value) {
  return value && typeof value.takeoverId === 'string' && typeof value.password === 'string' && /^[1-9][0-9]{0,19}$/.test(String(value.uid)) && /^[A-Za-z0-9]{16}$/.test(value.takeoverId) && /^[A-Za-z0-9]{8,12}$/.test(value.password)
    ? { uid: String(value.uid), takeoverId: value.takeoverId, password: value.password } : null;
}

function restoreCredentials() {
  if (!state.authenticated || !state.catalog) return;
  const restored = nativeCredentials('restore');
  const record = credentialRecord(restored?.ok ? restored.record : null) || state.unreadCredentials;
  if (record) showCredentials(record, record.uid);
}

function fallbackCopy(text) {
  const previous = document.activeElement;
  const buffer = document.createElement('textarea');
  buffer.className = 'clipboard-buffer'; buffer.value = text; buffer.readOnly = true;
  ($('#credentials-dialog').open ? $('#credentials-dialog') : document.body).append(buffer);
  try { buffer.focus(); buffer.select(); buffer.setSelectionRange(0, text.length); return document.execCommand?.('copy') === true; }
  catch { return false; }
  finally { buffer.value = ''; buffer.remove(); previous?.focus?.(); }
}

async function copyCredentials(field) {
  const record = state.unreadCredentials;
  if (!state.authenticated || !record || !['id', 'password', 'all'].includes(field)) return;
  const text = field === 'id' ? record.takeoverId : field === 'password' ? record.password : `ID: ${record.takeoverId}\nPASS: ${record.password}`;
  let copied = false;
  if (window.__BRSF_NATIVE_CREDENTIALS__ === true) {
    if (nativeCredentials('retain', record)?.ok) copied = nativeCredentials('copy', { field })?.ok === true;
  } else {
    try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); copied = true; } }
    catch { /* The selectable-field fallback remains available. */ }
    if (!copied) copied = fallbackCopy(text);
  }
  if (copied) notify(field === 'id' ? t("ID 已复制。") : field === 'password' ? t("密码已复制。") : t("引继资料已复制。"));
  else {
    const input = $(field === 'password' ? '#credential-value-password' : '#credential-value-id');
    input?.focus(); input?.select();
    notify(t("复制失败，请长按字段复制。"), true);
  }
}

function abandonReview() {
  if (state.pending) { state.pending.password = ''; state.pending = null; }
  $('#review-body').replaceChildren();
  if ($('#review-dialog').open) $('#review-dialog').close();
}

function showLogin() {
  abandonReview(); hideCredentials();
  api.csrfToken = '';
  state.authenticated = false;
  state.responseGeneration++;
  state.lease = null; state.data = null; state.uid = ''; state.catalog = null; state.rawCatalog = null; state.accounts = [];
  state.expertPeriod = null; state.expertSelection = null;
  state.drafts.clear(); state.selections.clear();
  state.page = 'accounts'; state.search = {}; state.pages = {}; state.leaseWasExpired = false;
  closeAccountDialogs();
  showWorkspace(false);
  $('#page-content').replaceChildren();
  $('#selected-account').replaceChildren();
  $('#maintenance-banner').replaceChildren();
  $('#maintenance-banner').hidden = true;
}

function handleError(error) {
  if (!state.authenticated) showWorkspace(false);
  if (error.code === 'invalid_key') {
    notify(t('服主密钥不正确。'), true);
    $('#owner-key').focus();
    return;
  }
  if (error.status === 401 || error.code === 'auth_required') {
    showLogin(); notify(t("登录已过期，请重新登录。"), true); return;
  }
  if (error.code === 'csrf_invalid') { state.resumeRequested = true; notify(t("登录状态已变化，请重试。"), true); return; }
  if (['maintenance_required', 'maintenance_owned'].includes(error.code)) { state.lease = null; state.leaseWasExpired = true; abandonReview(); renderAccountStrip(); }
  if (error.code === 'stale_revision') { abandonReview(); notify(t("存档已更新，请刷新后重新预览。"), true); return; }
  const explanations = {
    maintenance_busy: t("请先结束战斗、周回或远征。"),
    maintenance_owned: t("账号正在维护，请稍后重试。"),
    maintenance_required: t("请重新进入维护后预览。"),
    operation_conflict: t("请关闭预览后重新操作。"),
    operation_gone: t("账号已删除，请刷新列表。"),
    csrf_invalid: t("请重新登录后重试。"),
    capacity_exceeded: t("数量超出上限，请减少后重试。")
  };
  notify(explanations[error.code] || (error instanceof ApiError ? error.message : apiErrorMessage(error.code, error.status)), true);
}

function restoreActionFocus(button) {
  if (!button || button.isConnected || document.activeElement !== document.body) return;
  const { selectAccount, accountIdentity, action, destination } = button.dataset;
  let target;
  if (selectAccount) {
    if (destination || (!accountIdentity && state.page !== 'accounts')) target = $('#page-title');
    else target = $('.account-row.selected .account-identity-button') || $('#selected-account');
  } else if (action) {
    const next = action === 'begin' ? 'renew' : action === 'release' ? 'begin' : action;
    target = $(`[data-action="${next}"]`);
  }
  target?.focus({ preventScroll: true });
}

async function run(task) {
  if (state.loading) return;
  state.loading = true;
  document.body.setAttribute('aria-busy', 'true');
  const buttons = [...document.querySelectorAll('button')].filter(button =>
    !button.disabled && !button.dataset?.copyCredentials && button.id !== 'credentials-dismiss');
  // Keep the initiating button focusable so native dialogs can return focus.
  const trigger = buttons.find(button => button === document.activeElement);
  if (trigger) trigger.setAttribute('aria-disabled', 'true');
  for (const button of buttons) if (button !== trigger) button.disabled = true;
  try {
    await task();
  } catch (error) {
    handleError(error);
  } finally {
    state.loading = false;
    document.body.removeAttribute('aria-busy');
    trigger?.removeAttribute('aria-disabled');
    for (const button of buttons) if (button.isConnected && button !== trigger) button.disabled = false;
    renderAccountStrip();
    updateDraftCount();
    syncSettingsControls();
    restoreActionFocus(trigger);
    if (state.resumeRequested) {
      state.resumeRequested = false;
      void resumeManagement();
    }
  }
}

function liveLease() {
  return !!state.lease && expiryMillis(state.lease.expiresAt) > Date.now();
}
function writeDisabled() { return !state.data || !liveLease() ? 'disabled' : ''; }
function busyText(busy = {}) { return [busy.quest && t("战斗中"), busy.loop && t("周回中"), busy.expedition && t("远征中")].filter(Boolean).join(' / ') || t("空闲"); }
function selectedSet(key) {
  if (!state.selections.has(key)) state.selections.set(key, new Set());
  return state.selections.get(key);
}

function clearSubmittedSelections(key, submitted) {
  const current = selectedSet(key);
  for (const id of submitted) current.delete(String(id));
}

function draft(key, fallback) {
  return state.drafts.has(key) ? state.drafts.get(key) : fallback;
}

function putDraft(key, value, original) {
  if (String(value) === String(original)) state.drafts.delete(key);
  else state.drafts.set(key, value);
  updateDraftCount();
}

function clearSubmittedDrafts(submitted, originals) {
  for (const [key, value] of submitted) {
    // A missing key means the user returned to the old stored value while preview was in flight.
    if (!state.drafts.has(key)) state.drafts.set(key, originals.get(key));
    else if (state.drafts.get(key) === value) state.drafts.delete(key);
  }
}
function updateDraftCount() {
  const count = state.drafts.size;
  const indicator = $('#draft-count');
  indicator.hidden = !count;
  indicator.textContent = count ? t('{p0} 项未保存修改', {p0: count}) : '';
  indicator.classList.toggle('dirty', count > 0);
  document.querySelectorAll('[data-reset-drafts]').forEach(button => {
    const prefix = button.dataset.resetDrafts;
    button.hidden = ![...state.drafts.keys()].some(key => key.startsWith(prefix));
  });
}
function names(category, id) { const row = (state.catalog?.[category] || []).find(item => String(definitionId(item, category)) === String(id)); return definitionName(row) || t("目录编号 {p0}", {p0: id}); }
function nameCell(name, meta, badge) {
  return `<div class="name-cell">
    ${badge}
    <div><div class="name">${textNode(name)}</div><div class="meta">${esc(meta)}</div></div>
  </div>`;
}

function localizeCatalog(catalog) {
  const localized = { ...catalog };
  const language = getLanguage();
  for (const category of ['cards', 'equipment']) localized[category] = (catalog[category] || []).map(row => {
    const id = String(definitionId(row, category));
    const entry = localDisplayNames[category][id];
    const originalName = row.originalName || definitionName(row);
    const mapped = entry?.nameJa === originalName && entry?.source === 'local-translation';
    const english = catalogLocales[category][id] || entry?.nameEn || originalName;
    return { ...row, originalName, name: mapped ? (language === 'zh' ? entry.nameZh : language === 'ja' ? entry.nameJa : english) : originalName,
      latinName: mapped ? english : '', aliases: mapped ? `${entry.nameZh} ${entry.nameJa} ${english}` : '', translationSource: mapped ? 'local-translation' : 'unmapped' };
  });
  localized.items = (catalog.items || []).map(row => {
    const key = materialKey(row), entry = materialDisplay.items[key], extra = catalogLocales.items[key];
    const originalName = row.originalName || definitionName(row);
    const mapped = entry && entry.type === row.type && entry.id === row.id && entry.nameJa === originalName && (entry.eventId ?? null) === (row.eventId ?? null);
    return { ...row, originalName, name: mapped ? (language === 'zh' ? entry.nameZh : language === 'ja' ? entry.nameJa : extra?.nameEn || originalName) : originalName,
      latinName: mapped ? extra?.nameEn || '' : '', aliases: mapped ? `${entry.nameZh} ${entry.nameJa} ${extra?.nameEn || ''}` : '', materialCategory: mapped ? entry.category : null,
      usage: mapped ? (language === 'zh' ? entry.usage : language === 'ja' ? extra?.usageJa : extra?.usageEn) || '' : '',
      eventNameZh: mapped ? entry.eventNameZh || '' : '', eventNameJa: mapped ? entry.eventNameJa || '' : '' };
  });
  const units = new Map(localized.cards.map(row => [row.id, row]));
  localized.skins = (catalog.skins || []).map(row => {
    const unit = units.get(row.cardId);
    const originalName = row.originalName || definitionName(row);
    if (!unit || !originalName.startsWith(`${unit.originalName} / `)) return row;
    const variant = originalName.slice(unit.originalName.length + 3);
    const base = unit.originalName.match(/\[[^\]]+\]$/)?.[0];
    const name = row.isDefault ? t('默认外观')
      : base && variant === `${base}：覚醒ビジュアル` ? t('觉醒外观') : variant;
    return { ...row, name, originalName, aliases: unit.aliases };
  });
  return localized;
}

function materialKey(row) { return `${row.type}:${row.id}:${row.eventId ?? ''}`; }
function materialImageRoute(row) {
  if (!Number.isSafeInteger(row.id) || row.id <= 0) return null;
  if (row.type === 14) return Number.isSafeInteger(row.eventId) && row.eventId > 0 ? `/management/images/items/14/${row.id}/${row.eventId}.png` : null;
  return [6, 7, 11, 12].includes(row.type) && row.eventId == null ? `/management/images/items/${row.type}/${row.id}.png` : null;
}
function thumbnail(route, fallback) {
  const image = route
    ? `<img data-catalog-thumb src="${route}" width="64" height="64" loading="lazy" decoding="async" alt="">`
    : '';
  return `<span class="catalog-art">${image}<span class="catalog-art-fallback" ${route ? 'hidden' : ''}>${fallback}</span></span>`;
}

function materialNameCell(row) {
  const badge = thumbnail(materialImageRoute(row), t('暂无图标'));
  const meta = `#${row.id}${row.eventId ? t(' · 活动 {p0}', {p0: row.eventId}) : ''}`;
  const note = [row.originalName !== row.name && row.originalName, row.usage].filter(Boolean).join(' · ');
  return `<div class="name-cell material-name-cell" title="${esc(note)}">
    ${badge}
    <div><div class="name">${textNode(definitionName(row))}</div>
      <div class="meta">${esc(meta)}</div>
    </div>
  </div>`;
}

function materialCategoryFilter() {
  const rows = state.catalog.items;
  const choices = Object.entries(materialDisplay.categories).map(([key, label]) => ({
    key, label: t(label), count: rows.filter(row => row.materialCategory === key).length
  })).filter(row => row.count);
  return `<select id="material-category" aria-label="${t('分类')}">
    <option value="all" ${state.materialCategory === 'all' ? 'selected' : ''}>${t('全部（{p1}）', {p1: rows.length})}</option>
    ${choices.map(row => `<option value="${row.key}" ${state.materialCategory === row.key ? 'selected' : ''}>${row.label} (${row.count})</option>`).join('')}
  </select>`;
}

function catalogNameCell(row, category, meta) {
  const id = Number(definitionId(row, category));
  const route = ['cards', 'equipment'].includes(category) && Number.isSafeInteger(id) && id > 0
    ? `/management/images/${category}/${id}.png` : null;
  const name = definitionName(row) || t('装备定义不可用');
  const aliases = [row?.originalName, row?.latinName].filter(alias => alias && alias !== name);
  return `<div class="name-cell catalog-name-cell" title="${esc(aliases.join(' · '))}">
    ${thumbnail(route, t('暂无缩略图'))}
    <div><div class="name">${textNode(name)}</div><div class="meta">${textNode(meta)}</div></div>
  </div>`;
}

function empty(message, symbol = 'search', action = '') {
  return `<div class="empty">
    ${icon(symbol)}<p>${esc(message)}</p>${action}
  </div>`;
}

function needAccount() {
  if (!state.accounts.length) return empty(t('还没有本地账号'), 'user', newAccountButton());
  return `<div class="toolbar">
    <h2>${t('选择账号')}</h2><span class="spacer"></span>
    ${searchInput('accounts', t('搜索昵称或 UID'))}
  </div>${results('accounts', accountResults())}`;
}

function numberInput(key, value, min, max, options = '') {
  return `<input type="number" inputmode="numeric" enterkeyhint="go" step="1" class="${state.drafts.has(key) ? 'dirty' : ''}"
    data-draft="${esc(key)}" data-original="${esc(value)}" value="${esc(draft(key, value))}"
    min="${esc(min)}" ${Number.isFinite(max) ? `max="${max}"` : ''} ${options}>`;
}

function paginate(rows, key) {
  const total = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = Math.max(1, Math.min(state.pages[key] || 1, total));
  state.pages[key] = page;
  const footer = total <= 1 ? '' : `<div class="pagination">
    <span>${t('共 {p0} 项 · 第 {p1} / {p2} 页', {p0: rows.length, p1: page, p2: total})}</span>
    <div class="actions">
      <button data-pagination="${key}" data-offset="-1" ${page <= 1 ? 'disabled' : ''}>${icon('back')}${t('上一页')}</button>
      <button data-pagination="${key}" data-offset="1" ${page >= total ? 'disabled' : ''}>${t('下一页')}${icon('next')}</button>
    </div>
  </div>`;
  return { rows: rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), footer };
}

function matches(row, key, extras = '') { return `${definitionName(row)} ${row?.originalName || ''} ${row?.latinName || ''} ${row?.aliases || ''} ${row?.id ?? row?.cardId ?? row?.equipId ?? ''} ${extras}`.toLocaleLowerCase().includes((state.search[key] || '').toLocaleLowerCase()); }
function searchInput(key, placeholder) {
  const compact = { items: t('查找道具'), collection: t('搜索收藏'), accounts: placeholder };
  const hint = compact[key] || t('搜索名称或编号');
  return `<div class="search-field">
    ${icon('search')}
    <input id="search-${key}" type="search" data-search="${key}" autocomplete="off"
      value="${esc(state.search[key])}" placeholder="${esc(hint)}" title="${esc(placeholder)}" aria-label="${esc(placeholder)}">
  </div>`;
}

function modeTabs(page, modes) {
  return `<div class="tabs" role="group" aria-label="${esc(titles[page])}">
    ${Object.entries(modes).map(([key, label]) => `<button data-mode-page="${page}" data-mode="${key}"
      aria-pressed="${state.modes[page] === key}">${esc(label)}</button>`).join('')}
  </div>`;
}

function results(key, content) {
  return `<div id="results-${key}" class="results">${content}</div>`;
}

function leaseCountdown() {
  const seconds = Math.max(0, Math.ceil((expiryMillis(state.lease.expiresAt) - Date.now()) / 1000));
  const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
  return t('维护中 {p0}', {p0: time});
}

function renderAccountStrip() {
  const { data, uid, leaseWasExpired, loading } = state;
  const held = liveLease();
  const selected = $('#selected-account');
  selected.innerHTML = `${avatar(data?.account)}
    <span class="account-label">
      <strong>${data ? textNode(data.account.name) : t('选择账号')}</strong>
      ${data ? `<small>UID ${esc(uid)}</small>` : ''}
    </span>${icon('switch')}`;
  selected.setAttribute('aria-label', data ? `${t('切换账号')} · ${data.account.name} · UID ${uid}` : t('选择账号'));
  selected.title = data ? `${data.account.name} · UID ${uid}` : t('选择账号');
  hydrateText(selected);
  const banner = $('#maintenance-banner');
  banner.hidden = !data || state.page === 'settings';
  banner.className = `maintenance-banner${held ? ' held' : leaseWasExpired ? ' expired' : ''}`;
  document.querySelectorAll('[data-requires-lease]').forEach(button => {
    button.disabled = loading || !held || !data;
    button.title = held ? button.getAttribute?.('aria-label') || '' : t('请先进入账号维护。');
  });
  if (banner.hidden) {
    banner.replaceChildren();
    return;
  }
  const hint = leaseWasExpired ? t('维护已到期，请重新进入。') : t('进入维护会退出游戏登录。');
  banner.innerHTML = held
    ? `<div class="lease-label">${icon('clock')}<span id="lease-countdown">${leaseCountdown()}</span></div>
       <div class="actions">
         <button data-action="renew">${t('续期')}</button>
         <button data-action="release">${t('结束维护')}</button>
       </div>`
    : `<span class="lease-label" ${leaseWasExpired ? 'role="status"' : ''}>${hint}</span>
       <button data-action="begin" class="primary">${icon('unlock')}${t('进入维护')}</button>`;
  if (loading) banner.querySelectorAll('button').forEach(button => { button.disabled = true; });
}

function render() {
  $('#page-title').textContent = titles[state.page];
  const count = $('#page-count');
  const totals = {
    accounts: state.accounts.length, cards: state.data?.cards.length,
    equipment: state.data && `${state.data.equipment.length} / ${state.catalog.limits.maxEquipment}`
  };
  count.textContent = totals[state.page] ?? '';
  count.hidden = !count.textContent;
  document.querySelectorAll('[data-page]').forEach(button => {
    const current = button.dataset.page === state.page;
    button.classList.toggle('active', current);
    button.setAttribute('aria-current', current ? 'page' : 'false');
  });
  const content = $('#page-content');
  const views = {
    accounts: renderAccounts, resources: renderResources, cards: renderCards,
    equipment: renderEquipment, collection: renderCollection, settings: renderSettings
  };
  content.innerHTML = views[state.page]();
  hydrateText(content);
  syncSelectHeaders();
  syncMissingAction();
  renderAccountStrip();
  updateDraftCount();
}

// Search, filters and pagination only replace the result set. In particular,
// the IME's composing element and any other inputs stay attached to the page.
function refreshResults(key) {
  const views = {
    accounts: accountResults, items: itemResults, cards: cardResults,
    equipment: equipmentResults, collection: collectionResults
  };
  const target = document.getElementById(`results-${key}`);
  if (!target) return;
  target.innerHTML = views[key]();
  hydrateText(target);
  syncSelectHeaders();
  syncMissingAction();
}

function syncSelectHeaders() {
  document.querySelectorAll('[data-select-visible]').forEach(header => {
    const key = header.dataset.selectVisible;
    const choices = [...document.querySelectorAll(`[data-selection="${key}"]:not(:disabled)`)];
    const checked = choices.filter(choice => choice.checked).length;
    header.checked = choices.length > 0 && checked === choices.length;
    header.indeterminate = checked > 0 && checked < choices.length;
    header.disabled = !choices.length;
  });
  document.querySelectorAll('[data-batch]').forEach(bar => {
    const count = selectedSet(bar.dataset.batch).size;
    bar.hidden = !count;
    $('[data-count]', bar).textContent = t('已选择 {p0} 项', {p0: count});
  });
}

function newAccountButton() {
  return `<button class="primary" data-account-form="create">${icon('plus')}${t('新建账号')}</button>`;
}

function filteredAccounts(term) {
  const query = (term || '').trim().toLocaleLowerCase();
  return state.accounts.filter(row => `${row.name} ${row.uid}`.toLocaleLowerCase().includes(query));
}

function accountChoices(rows) {
  return rows.length ? rows.map(row => {
    const active = String(row.uid) === state.uid;
    return `<button type="button" class="switch-account" data-select-account="${esc(row.uid)}" aria-pressed="${active}">
        ${nameCell(row.name, `UID ${row.uid}`, avatar(row))}
        ${active ? icon('check') : `<span class="muted">Rank ${esc(row.rank)}</span>`}
      </button>`;
  }).join('') : empty(t('没有匹配的账号。'));
}

function renderSwitchList() {
  const target = $('#switch-list');
  target.innerHTML = accountChoices(filteredAccounts($('#switch-search').value));
  hydrateText(target);
}

function openSwitcher() {
  if (!state.accounts.length) return openAccountForm('create');
  clearNotice();
  $('#switch-search').value = '';
  renderSwitchList();
  $('#switch-dialog').showModal();
}

function labelAccountForm() {
  const create = !$('#create-form').hidden;
  $('#account-dialog-title').textContent = create ? t('新建账号') : t('重新发行引继资料');
  $('#reissue-account').textContent = !create && state.data
    ? `${state.data.account.name} · UID ${state.uid}` : '';
}

function openAccountForm(type) {
  const create = type === 'create';
  if (!create && (!state.data || !liveLease())) return;
  clearNotice();
  $('#create-form').hidden = !create;
  $('#credentials-form').hidden = create;
  labelAccountForm();
  $('#account-dialog').showModal();
  $(create ? '#create-name' : '#reset-password').focus();
}

function accountRow(row) {
  const active = String(row.uid) === state.uid;
  const busy = row.busy || {};
  const inUse = busy.quest || busy.loop || busy.expedition;
  const select = `data-select-account="${esc(row.uid)}"`;
  const label = page => esc(`${titles[page]} · ${row.name} · UID ${row.uid}`);
  const count = (page, value, shortName) => `<td class="account-count">
    <button type="button" class="link" ${select} data-destination="${page}"
      aria-label="${label(page)} · ${fmt(value)}" title="${label(page)}">
      <span>${shortName}</span>${fmt(value)}
    </button>
  </td>`;
  return `<tr class="account-row${active ? ' selected' : ''}">
    <td class="account-identity">
      <button type="button" class="account-identity-button" data-account-identity="true" ${select}
        aria-pressed="${active}" title="${active ? t('已选择') : t('选择账号')}">
        ${nameCell(row.name, `UID ${row.uid}`, avatar(row))}
        ${active ? icon('check') : ''}
      </button>
    </td>
    <td class="account-meta">Rank ${esc(row.rank)}</td>
    ${count('cards', row.cardCount, t('兵装'))}
    ${count('equipment', row.equipmentCount, t('装备（导航）'))}
    <td class="account-activity">
      <span class="activity${inUse ? ' busy' : ''}">${esc(busyText(busy))}</span>
    </td>
    <td class="account-choose">
      <button type="button" class="account-select-button" ${select} data-destination="resources"
        aria-label="${label('resources')}">${t('资源')}${icon('arrow')}</button>
    </td>
  </tr>`;
}

function accountResults() {
  const { rows, footer } = paginate(filteredAccounts(state.search.accounts), 'accounts');
  if (state.page !== 'accounts') return accountChoices(rows) + footer;
  if (!rows.length) return state.accounts.length
    ? empty(t('没有匹配的账号。'))
    : empty(t('还没有本地账号'), 'accounts');
  return `<div class="table-wrap">
    <table class="accounts-table" aria-label="${t('本地账号')}">
      <thead><tr><th>${t('账号')}</th><th>${t('等级')}</th><th>${t('兵装')}</th><th>${t('装备')}</th>
        <th>${t('运行状态')}</th><th><span class="sr-only">${t('资源')}</span></th></tr></thead>
      <tbody>${rows.map(accountRow).join('')}</tbody>
    </table>
  </div>${footer}`;
}

function renderAccounts() {
  const { data, accounts } = state;
  const accountActions = data ? `<div class="account-actions">
    <div class="save-meta">
      <span>${t('创建时间')} <strong>${date(data.account.createdAt)}</strong></span>
      <span>${t('当前体力')} <strong>${fmt(data.resources.stamina)} / ${fmt(data.resources.staminaMax)}</strong></span>
    </div>
    <div class="actions">
      <button data-action="export" title="${t('导出的 JSON 仅供查看，不能用于恢复存档。')}">${icon('download')}${t('导出此账号')}</button>
      <button data-account-form="credentials" data-requires-lease ${writeDisabled()}>${icon('key')}${t('重新发行引继资料')}</button>
    </div>
  </div>` : '';
  return `<div class="toolbar accounts-toolbar">
      ${accounts.length ? searchInput('accounts', t('搜索昵称或 UID')) : ''}
      <span class="spacer"></span>
      <button data-action="backup">${icon('database')}${t('下载整服备份')}</button>
      ${newAccountButton()}
    </div>
    ${results('accounts', accountResults())}
    ${accountActions}`;
}

function resetButton(prefix) {
  return `<button class="icon-button" data-reset-drafts="${prefix}" hidden
    aria-label="${t('恢复原值')}" title="${t('恢复原值')}">${icon('undo')}</button>`;
}

function renderResources() {
  if (!state.data) return needAccount();
  const { resources } = state.data;
  const { limits } = state.catalog;
  const caps = {
    freeGems: limits.maxFreeGems, paidGems: limits.maxPaidGems, gf: limits.maxGf,
    friendPoints: limits.maxFriendPoints, stamina: limits.maxStamina
  };
  const fields = Object.keys(currencyNames).map(key => {
    const options = `id="wallet-${key}" aria-label="${currencyNames[key]}" title="${t('允许 0–{p2}', {p2: fmt(caps[key])})}"`;
    const fill = key === 'stamina' ? `<button class="link" data-action="stamina-full"
      title="${t('填入自然上限')}" aria-label="${t('填入自然上限')}">${icon('zap')}${fmt(resources.staminaMax)}</button>` : '';
    return `<div class="field">
      <div class="field-label"><label for="wallet-${key}">${currencyNames[key]}</label>${fill}</div>
      ${numberInput(`wallet:${key}`, resources[key], 0, caps[key], options)}
    </div>`;
  }).join('');
  return `<section class="wallet">
    <div class="section-heading">
      <h2>${t('钱包与体力')}</h2>
      <div class="actions">
        ${resetButton('wallet:')}
        <button data-action="wallet-preview" class="primary" data-requires-lease ${writeDisabled()}
          aria-label="${t('预览余额调整')}" title="${t('预览余额调整')}">${t('预览')}</button>
      </div>
    </div>
    <div class="wallet-fields">${fields}</div>
  </section>
  <section class="materials">
    <div class="section-heading">
      <h2>${t('道具与材料')}</h2>
      <div class="actions">
        ${resetButton('item:')}
        <button data-action="items-preview" class="primary" data-requires-lease ${writeDisabled()}
          aria-label="${t('预览材料调整')}" title="${t('预览材料调整')}">${t('预览')}</button>
      </div>
    </div>
    <div class="toolbar">
      ${searchInput('items', t('搜索中文、日文、用途或编号'))}
      ${materialCategoryFilter()}
    </div>
    ${results('items', itemResults())}
  </section>`;
}

function itemResults() {
  const all = state.catalog.items.filter(row => {
    if (state.materialCategory !== 'all' && row.materialCategory !== state.materialCategory) return false;
    const hints = [t(materialDisplay.categories[row.materialCategory]), row.usage, row.eventNameZh,
      row.eventNameJa, itemTypes[row.type]].filter(Boolean).join(' ');
    return matches(row, 'items', hints);
  });
  const { rows, footer } = paginate(all, 'items');
  if (!rows.length) return empty(t('没有匹配的道具。'));
  const owned = new Map(state.data.items.map(item => [materialKey(item), item.qty]));
  return `<div class="table-wrap"><table class="items-table" aria-label="${t('道具与材料')}">
    <thead><tr>
      <th>${t('道具 / 材料')}</th><th>${t('类别')}</th>
      <th class="quantity">${t('当前数量')}</th><th class="target">${t('目标数量')}</th>
    </tr></thead>
    <tbody>${rows.map(row => {
      const key = materialKey(row);
      const qty = owned.get(key) ?? 0;
      const options = t('aria-label="道具 {p0} 目标数量"', {p0: esc(row.id)});
      return `<tr class="item-row">
        <td class="item-identity">${materialNameCell(row)}</td>
        <td class="item-category">${esc(t(materialDisplay.categories[row.materialCategory]) || itemTypes[row.type])}</td>
        <td class="item-current quantity" data-label="${t('当前数量')}">${fmt(qty)}</td>
        <td class="item-target target" data-label="${t('目标数量')}">${numberInput(`item:${key}`, qty, 0, row.maxQty, options)}</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>${footer}`;
}

// All three catalogs share selection controls. Selection keys include the
// current mode, so a search or a page change never changes the batch target.
function selectHeading(key, label) {
  return `<th class="selection-heading">
    <label class="select-page" title="${label}">
      <input type="checkbox" data-select-visible="${key}" aria-label="${label}">
      <span>${t('选择本页')}</span>
    </label>
  </th>`;
}

function selectCell(key, value, label, disabled = false) {
  const selection = selectedSet(key);
  if (disabled) selection.delete(String(value));
  const selected = selection.has(String(value));
  return `<td class="selection-cell"><label class="row-select">
    <input type="checkbox" data-selection="${key}" value="${esc(value)}" ${selected ? 'checked' : ''}
      ${disabled ? 'disabled' : ''} aria-label="${esc(label)}">
  </label></td>`;
}

function batchBar(key, action, label, extra = '') {
  return `<div class="batch" data-batch="${key}" hidden>
    <span data-count role="status"></span>
    <button class="quiet" data-clear-selection="${key}">${t('清空选择')}</button>
    <span class="spacer"></span>
    <div class="actions">${extra}
      <button class="primary" data-action="${action}" data-requires-lease ${writeDisabled()}>${label}</button>
    </div>
  </div>`;
}

function maxAll(category) {
  if (!state.data[category].length) return '';
  return `<button data-action="${category}-max-all" data-requires-lease ${writeDisabled()}>${icon('zap')}${t('拉满全部已有')}</button>`;
}

function rarity(value) {
  return `<td class="rarity" data-label="${t('稀有度')}"><span>${icon('star')}${esc(value ?? '—')}</span></td>`;
}

function missingAction() {
  return `<button data-action="fill-missing" data-requires-lease ${writeDisabled()} hidden></button>`;
}

function matchingCards() {
  const owned = new Map(state.data.cards.map(card => [card.cardId, card]));
  const catalog = state.modes.cards === 'catalog';
  return state.catalog.cards
    .filter(row => (catalog || owned.has(row.id)) && matches(row, 'cards', t('稀有度{p0}', {p0: row.rarity})))
    .map(row => ({ row, card: owned.get(row.id), eligible: !owned.has(row.id) }));
}

function matchingCollection() {
  const category = state.modes.collection;
  const skins = category === 'skins';
  const { collections, cards } = state.data;
  const owned = new Set(skins ? collections.skins.map(row => `${row.cardId}:${row.skinId}`) :
    category === 'backgrounds' ? collections.backgroundIds : collections.titleIds);
  const units = new Set(cards.map(row => row.cardId));
  return state.catalog[category]
    .filter(row => matches(row, 'collection', skins ? names('cards', row.cardId) : ''))
    .map(row => {
      const has = owned.has(skins ? `${row.cardId}:${row.id}` : row.id);
      const missing = skins && !units.has(row.cardId);
      // Defaults are already usable without an explicit grant in the save.
      const implicit = row.isDefault && !missing;
      return { row, has, missing, implicit, eligible: !has && !missing && !implicit };
    });
}

// Derive the shortcut and manual checkboxes from the same filtered catalog,
// before pagination. A preview never has to mutate the user's selection.
function missingIds() {
  const rows = state.page === 'cards' ? matchingCards() : matchingCollection();
  return rows.filter(entry => entry.eligible).map(entry => entry.row.id);
}

function syncMissingAction() {
  document.querySelectorAll('[data-action="fill-missing"]').forEach(button => {
    const count = missingIds().length;
    const max = state.catalog.limits.maxItemsPerCommand;
    button.hidden = !count;
    button.textContent = count > max ? t('补齐前 {p0} 项', {p0: max}) : t('补齐 {p0} 项', {p0: count});
  });
}

function renderCards() {
  if (!state.data) return needAccount();
  const owned = state.modes.cards === 'owned';
  return `<div class="toolbar">
      ${modeTabs('cards', { owned: t('已拥有'), catalog: t('添加兵装') })}
      <span class="spacer"></span>
      ${searchInput('cards', t('搜索中文、日文、英文或编号'))}
      ${owned ? maxAll('cards') : missingAction()}
    </div>
    ${owned
      ? batchBar('cards:owned', 'cards-max', t('拉满'))
      : batchBar('cards:catalog', 'cards-ensure', t('添加'))}
    ${results('cards', cardResults())}`;
}

function cardResults() {
  const catalog = state.modes.cards === 'catalog';
  const key = `cards:${state.modes.cards}`;
  const { rows, footer } = paginate(matchingCards(), 'cards');
  if (!catalog && !state.data.cards.length) return empty(t('暂无兵装'), 'cards');
  if (!rows.length) return empty(t('没有匹配的兵装。'));
  return `<div class="table-wrap"><table class="catalog-table cards-table" aria-label="${t('兵装')}">
    <thead><tr>${selectHeading(key, t('选择本页兵装'))}
      <th>${t('兵装')}</th><th>${t('稀有度')}</th><th>${catalog ? t('状态') : t('成长')}</th>
      ${catalog ? '' : `<th><span class="sr-only">${t('成长目标')}</span></th>`}
    </tr></thead>
    <tbody>${rows.map(({ row, card, eligible }) => {
      const growth = catalog
        ? `<span class="${card ? 'positive' : 'muted'}">${card ? t('已拥有') : t('未拥有')}</span>`
        : t('Lv.{p0} · 觉醒 {p1}', {p0: card.level, p1: card.awakening});
      return `<tr class="has-selection">
        ${selectCell(key, row.id, t('选择目录编号 {p3}', {p3: row.id}), catalog && !eligible)}
        <td class="identity-cell">${catalogNameCell(row, 'cards', `#${row.id}`)}</td>
        ${rarity(row.rarity)}
        <td class="growth">${growth}</td>
        ${catalog ? '' : `<td class="row-actions"><button data-card-edit="${row.id}" data-requires-lease ${writeDisabled()}>
          ${icon('edit')}${t('成长目标')}</button></td>`}
      </tr>`;
    }).join('')}</tbody>
  </table></div>${footer}`;
}

function renderEquipment() {
  if (!state.data) return needAccount();
  const owned = state.modes.equipment === 'owned';
  const lockActions = [true, false].map(locked => `<button data-action="equipment-lock" data-locked="${locked}"
    data-requires-lease ${writeDisabled()}>${icon(locked ? 'lock' : 'unlock')}${locked ? t('锁定') : t('解锁')}</button>`).join('');
  return `<div class="toolbar">
      ${modeTabs('equipment', { owned: t('已拥有'), catalog: t('添加装备') })}
      <span class="spacer"></span>
      ${searchInput('equipment', t('搜索中文、日文、编号或实例'))}
      ${owned ? maxAll('equipment') : ''}
    </div>
    ${owned ? batchBar('equipment:owned', 'equipment-max', t('拉满'), lockActions) : ''}
    ${results('equipment', equipmentResults())}`;
}

function equipmentResults() {
  const owned = state.modes.equipment === 'owned';
  const definitions = new Map(state.catalog.equipment.map(row => [row.id, row]));
  const definition = row => owned ? definitions.get(row.equipId) : row;
  const all = (owned ? state.data.equipment : state.catalog.equipment)
    .filter(row => matches(definition(row), 'equipment', owned ? row.id : ''));
  const { rows, footer } = paginate(all, 'equipment');
  if (owned && !state.data.equipment.length) return empty(t('暂无装备'), 'equipment');
  if (!rows.length) return empty(t('没有匹配的装备。'));
  const access = !owned && state.data.equipment.length >= state.catalog.limits.maxEquipment
    ? `disabled title="${t('装备库存已满')}"` : `data-requires-lease ${writeDisabled()}`;
  return `<div class="table-wrap"><table class="catalog-table equipment-table" aria-label="${t('装备')}">
    <thead><tr>${owned ? selectHeading('equipment:owned', t('选择本页装备')) : ''}
      <th>${t('装备')}</th><th>${t('稀有度')}</th>
      ${owned ? `<th>${t('成长')}</th><th>${t('锁定')}</th>` : `<th>${t('类别')}</th>`}
      <th><span class="sr-only">${owned ? t('成长目标') : t('添加装备')}</span></th>
    </tr></thead>
    <tbody>${rows.map(row => {
      const def = definition(row);
      const meta = owned ? t('实例 {p0} · 定义 #{p1}', {p0: row.id, p1: row.equipId}) : `#${row.id}`;
      const toggle = row.locked ? t('解锁') : t('锁定');
      return `<tr class="${owned ? 'has-selection' : ''}">
        ${owned ? selectCell('equipment:owned', row.id, t('选择装备实例{p2}', {p2: row.id})) : ''}
        <td class="identity-cell">${catalogNameCell(def, 'equipment', meta)}</td>
        ${rarity(def?.rarity)}
        ${owned ? `<td class="growth">${t('Lv.{p0} · 突破 {p1}', {p0: row.level, p1: row.breakthrough})}</td>
          <td class="lock-state">
            <button type="button" class="icon-button" data-action="toggle-lock" data-locked="${!!row.locked}" data-equipment-id="${esc(row.id)}"
              data-requires-lease ${writeDisabled()} aria-label="${toggle} · ${esc(meta)}" title="${toggle}">
              ${icon(row.locked ? 'lock' : 'unlock')}
            </button>
          </td>`
          : `<td class="growth">${t('装备类别 {p0}', {p0: esc(row.type)})}</td>`}
        <td class="row-actions">
          <button ${owned ? 'data-equipment-edit' : 'data-equipment-grant'}="${esc(row.id)}" ${access}>
            ${icon(owned ? 'edit' : 'plus')}${owned ? t('成长目标') : t('添加装备')}</button>
        </td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>${footer}`;
}

function renderCollection() {
  if (!state.data) return needAccount();
  return `<div class="toolbar">
      ${modeTabs('collection', { backgrounds: t('背景'), titles: t('称号'), skins: t('皮肤') })}
      <span class="spacer"></span>
      ${searchInput('collection', t('搜索原名、兵装名或编号'))}
      ${missingAction()}
    </div>
    ${batchBar(`collection:${state.modes.collection}`, 'collection-grant', t('授予'))}
    ${results('collection', collectionResults())}`;
}

function collectionResults() {
  const category = state.modes.collection;
  const skins = category === 'skins';
  const key = `collection:${category}`;
  const { rows, footer } = paginate(matchingCollection(), 'collection');
  if (!rows.length) return empty(t('没有匹配的收藏。'));
  const heading = skins ? t('对应兵装') : category === 'backgrounds' ? t('背景') : t('称号');
  return `<div class="table-wrap"><table class="catalog-table collection-table" aria-label="${t('收藏')}">
    <thead><tr>${selectHeading(key, t('选择本页可授予收藏'))}
      <th>${heading}</th>${skins ? `<th>${t('皮肤')}</th>` : ''}<th>${t('状态')}</th>
    </tr></thead>
    <tbody>${rows.map(({ row, has, missing, implicit, eligible }) => {
      const status = has ? t('已拥有') : missing ? t('需先拥有母卡') : implicit ? t('默认可用') : t('可授予');
      const badge = skins && Number.isSafeInteger(row.cardId)
        ? thumbnail(`/management/images/cards/${row.cardId}.png`, t('暂无缩略图')) : '';
      const name = skins ? names('cards', row.cardId) : row.name;
      return `<tr class="has-selection">
        ${selectCell(key, row.id, t('选择目录编号 {p4}', {p4: row.id}), !eligible)}
        <td class="identity-cell">${nameCell(name, `#${row.id}`, badge)}</td>
        ${skins ? `<td class="skin-name" title="${esc(row.originalName || '')}">${textNode(row.name)}</td>` : ''}
        <td class="collection-status"><span class="${has || implicit ? 'positive' : missing ? 'muted' : ''}">${status}</span></td>
      </tr>`;
    }).join('')}</tbody>
  </table></div>${footer}`;
}

function periodDisplayName(period) {
  if (getLanguage() === 'zh' || getLanguage() === 'ja') return period.name;
  return period.name.replace(/^高度精鋭戦/, t('高度精鋭戦')).replace(/第([0-9０-９]+)期/g, (_, number) => t('开放期 {p0}', {p0:number}));
}

function renderSettings() {
  const data = state.expertPeriod;
  if (!data) return empty(t('尚未读取服务设置。'), 'settings',
    `<button data-action="expert-period-refresh">${t('读取设置')}</button>`);
  const current = data.periods.find(period => period.questTypeId === data.activeQuestTypeId);
  const options = data.periods.map(period => `<option value="${period.questTypeId}"
    ${String(period.questTypeId) === state.expertSelection ? 'selected' : ''}>
    ${esc(periodDisplayName(period))} · #${period.questTypeId}</option>`).join('');
  return `<section class="period-settings" data-global-settings>
    <h2>${t('高度精鋭戦')}</h2>
    <div class="settings-row">
      <span>${t('当前开放期')}</span>
      <strong>${textNode(periodDisplayName(current))} · #${data.activeQuestTypeId}</strong>
    </div>
    <div class="settings-row">
      <label for="expert-period-select">${t('切换开放期')}</label>
      <div class="form-line">
        <select id="expert-period-select">${options}</select>
        <button id="expert-period-apply" data-action="expert-period-apply" class="primary"
          ${state.loading || data.hasActiveBattle || state.expertSelection === String(data.activeQuestTypeId) ? 'disabled' : ''}>${t('应用')}</button>
      </div>
    </div>
    <p class="hint">${t('所有账号共用，切换后保留各期进度。')}</p>
    ${data.hasActiveBattle ? `<p class="warning">${t('请先结束战斗或循环。')}</p>` : ''}
  </section>`;
}

function syncSettingsControls() {
  const button = $('#expert-period-apply');
  if (button) button.disabled = state.loading || !state.expertPeriod || state.expertPeriod.hasActiveBattle || state.expertSelection === String(state.expertPeriod.activeQuestTypeId);
}

function expertPeriodData(data) {
  if (!data || !Number.isInteger(data.revision) || data.revision < 0 || !Number.isInteger(data.activeQuestTypeId) || !Number.isInteger(data.defaultQuestTypeId) || typeof data.hasActiveBattle !== 'boolean' || !Array.isArray(data.periods) || !data.periods.length || data.periods.some(period => !Number.isInteger(period.questTypeId) || period.questTypeId <= 0 || typeof period.name !== 'string') || !data.periods.some(period => period.questTypeId === data.activeQuestTypeId)) throw new ApiError('invalid_response', t("无法读取服务设置，请重试。"));
  return data;
}

async function refreshExpertPeriod() {
  const data = expertPeriodData(await api.expertPeriod());
  state.expertPeriod = data;
  if (!data.periods.some(period => String(period.questTypeId) === state.expertSelection)) state.expertSelection = String(data.activeQuestTypeId);
  if (state.page === 'settings') render();
}

async function applyExpertPeriod() {
  const current = state.expertPeriod;
  const questTypeId = Number(state.expertSelection);
  if (!current || !current.periods.some(period => period.questTypeId === questTypeId)) throw new ApiError('invalid_request', t("请选择开放期。"));
  if (current.hasActiveBattle) { notify(t("请先结束战斗或循环。"), true); return; }
  if (questTypeId === current.activeQuestTypeId) return;
  let result;
  try { result = expertPeriodData(await api.setExpertPeriod({ expectedRevision: current.revision, questTypeId })); }
  catch (error) {
    if (error.code === 'stale_revision') { notify(t("设置已变化，请刷新后重试。"), true); return; }
    if (error.code === 'battle_active') { notify(t("请先结束战斗或循环。"), true); return; }
    throw error;
  }
  state.expertPeriod = result;
  if (state.expertSelection === String(questTypeId)) state.expertSelection = String(result.activeQuestTypeId);
  if (state.page === 'settings') render();
  notify(t("开放期已切换，请完全退出并重新启动游戏。"));
}

function renderServerStatus() {
  const label = $('#server-status');
  label.textContent = t('本机服务');
  label.title = t('本机服主 · schema {p0}', {p0: state.serverSchema});
}

async function loadWorkbench() {
  const generation = state.responseGeneration;
  const [catalog, accounts, status] = await Promise.all([api.catalog(), api.accounts(), api.status()]);
  if (generation !== state.responseGeneration) return;
  state.rawCatalog = catalog; state.catalog = localizeCatalog(catalog); state.accounts = accounts.items;
  state.authenticated = true;
  state.serverSchema = status.schemaVersion ?? '—';
  renderServerStatus();
  showWorkspace(true);
  try { await renderWithAccount(); }
  finally { restoreCredentials(); }
}

async function resumeManagement() {
  if (state.loading) { state.resumeRequested = true; return; }
  await run(async () => {
    const previousToken = api.csrfToken;
    const session = await api.session();
    if (!session.authenticated) {
      state.authenticated = false; hideCredentials(); abandonReview(); state.leaseWasExpired = !!state.lease; state.lease = null;
      closeAccountDialogs(); showWorkspace(false);
      return;
    }
    state.authenticated = true;
    if (!state.catalog) { await loadWorkbench(); return; }
    if (previousToken && previousToken !== api.csrfToken) {
      state.leaseWasExpired = !!state.lease; state.lease = null; abandonReview();
    }
    showWorkspace(true);
    renderAccountStrip(); restoreCredentials();
  });
}

async function refreshData({ preserveDrafts = true } = {}) {
  const uid = state.uid; const generation = state.responseGeneration;
  const [data, accounts] = await Promise.all([uid ? api.account(uid) : Promise.resolve(null), api.accounts()]);
  if (uid !== state.uid || generation !== state.responseGeneration) return;
  if (data) state.data = data;
  state.accounts = accounts.items;
  if (!preserveDrafts) { state.drafts.clear(); state.selections.clear(); }
  await renderWithAccount();
}

// A single save has no selection ambiguity. Reading it never starts maintenance.
async function renderWithAccount() {
  if (state.uid || state.accounts.length !== 1) return render();
  const uid = String(state.accounts[0].uid);
  const generation = state.responseGeneration;
  try {
    const data = await api.account(uid);
    if (generation !== state.responseGeneration) return;
    state.data = data;
    state.uid = uid;
  } finally {
    if (generation === state.responseGeneration) render();
  }
}

async function selectAccount(uid) {
  if (uid === state.uid) return true;
  if ((state.drafts.size || liveLease()) && !confirm(t("切换账号会丢弃当前草稿，并释放当前维护。继续切换？"))) return false;
  const generation = ++state.responseGeneration;
  hideCredentials(); abandonReview();
  if (liveLease()) { try { await api.release(state.uid, state.lease.leaseId); } finally { state.lease = null; state.leaseWasExpired = false; renderAccountStrip(); } }
  const data = await api.account(uid);
  if (generation !== state.responseGeneration) return;
  clearNotice();
  state.uid = String(uid); state.data = data; state.lease = null; state.leaseWasExpired = false;
  state.drafts.clear();
  state.selections.clear();
  state.pages = { accounts: state.pages.accounts };
  return true;
}

function requireLease() { if (!liveLease()) throw new ApiError('maintenance_required', t("请先进入账号维护。")); }
function numeric(value, min, max, label) { const number = Number(value); if (!String(value).trim() || !Number.isSafeInteger(number) || number < min || (Number.isFinite(max) && number > max)) throw new ApiError('invalid_request', t("{p0}必须是 {p1}–{p2} 范围内的整数。", {p0: label, p1: min, p2: fmt(max)})); return number; }
function selectedIds(key, numericIds = true) { const ids = [...selectedSet(key)]; if (!ids.length) throw new ApiError('invalid_request', t("请至少选择一项。")); if (ids.length > state.catalog.limits.maxItemsPerCommand) throw new ApiError('invalid_request', t("每次最多选择 {p0} 项。", {p0: state.catalog.limits.maxItemsPerCommand})); return numericIds ? ids.map(Number) : ids; }
// PREVIEW_DIFF_START — pure DTO presentation, also exercised by the focused unit check.
export function buildPreviewSections(changes, catalog) {
  const sectionNames = { 资源: 'resources', 物品: 'items', 兵装: 'cards', 装备: 'equipment', 收藏: 'collections' };
  const resourceLabels = { freeGems: t("免费石"), paidGems: t("付费石"), gf: 'GF', friendPoints: t("友情点"), stamina: t("当前体力"), staminaMax: t("自然体力上限") };
  const cardLabels = { level: t("等级"), exp: t("累计经验"), awakening: t("觉醒"), mainSkillLevel: t("主技能等级"), killAbilityLevel: t("击杀能力等级"), killZoneSkillLevel: t("击杀领域技能等级"), masteryLevel: t("熟练度"), masteryExp: t("熟练度累计经验"), skinId: t("使用皮肤"), homeSkinId: t("主页皮肤"), profileSkinId: t("资料皮肤") };
  const equipLabels = { level: t("等级"), exp: t("累计经验"), breakthrough: t("突破"), locked: t("锁定"), properties: t("词条编号") };
  const typeLabels = { 6: t("道具 / 召唤券"), 7: t("装备材料"), 11: t("觉醒素材"), 12: t("强化素材"), 14: t("活动物品") };
  const name = (category, id, predicate = row => String(row.id) === String(id)) => (catalog[category] || []).find(predicate)?.name || t("目录编号 {p0}", {p0: id});
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const scalar = value => value === undefined || value === null ? '—' : typeof value === 'boolean' ? (value ? t("已锁定") : t("未锁定")) : value;
  const sections = [];
  function addEntry(section, entry) { if (entry.fields.length) section.entries.push(entry); }
  function diffRows(before, after, key, makeEntry) {
    const oldRows = new Map(before.map(row => [key(row), row]));
    const newRows = new Map(after.map(row => [key(row), row]));
    return [...new Set([...oldRows.keys(), ...newRows.keys()])].map(id => ({ before: oldRows.get(id), after: newRows.get(id) })).filter(row => !equal(row.before, row.after)).map(({ before: oldRow, after: newRow }) => makeEntry(oldRow, newRow));
  }
  for (const change of changes || []) {
    const category = sectionNames[change.label];
    if (!category) throw new Error(t("预览数据类别无法识别，请刷新后重试。"));
    const section = { label: t(change.label), entries: [] };
    if (category === 'resources') {
      for (const [key, label] of Object.entries(resourceLabels)) if (!equal(change.before?.[key], change.after?.[key])) addEntry(section, { name: label, detail: '', fields: [{ label: t("数量"), before: scalar(change.before?.[key]), after: scalar(change.after?.[key]) }] });
    } else if (category === 'items') {
      for (const entry of diffRows(change.before, change.after, row => `${row.type}:${row.id}:${row.eventId ?? ''}`, (before, after) => {
        const row = after || before;
        return { name: name('items', row.id, item => item.type === row.type && item.id === row.id && (item.eventId ?? null) === (row.eventId ?? null)), detail: `${typeLabels[row.type] || t("物品")} · #${row.id}${row.eventId ? t(" · 活动 {p0}", {p0: row.eventId}) : ''}`, fields: [{ label: t("数量"), before: before ? before.qty : t("未持有"), after: after ? after.qty : t("不再持有") }] };
      })) addEntry(section, entry);
    } else if (category === 'cards' || category === 'equipment') {
      for (const entry of diffRows(change.before, change.after, row => String(category === 'cards' ? row.cardId : row.id), (before, after) => {
        const row = after || before; const id = category === 'cards' ? row.cardId : row.equipId;
        const entry = { name: name(category, id), detail: category === 'cards' ? t("兵装 #{p0}", {p0: id}) : t("实例 {p0} · 装备 #{p1}", {p0: row.id, p1: id}), fields: [] };
        if (!before || !after) entry.fields.push({ label: t("持有状态"), before: before ? t("已拥有") : t("未拥有"), after: after ? t("已拥有") : t("未拥有") });
        for (const [key, label] of Object.entries(category === 'cards' ? cardLabels : equipLabels)) {
          if (equal(before?.[key], after?.[key])) continue;
          const display = value => key.endsWith('SkinId') || key === 'skinId' ? (value == null ? '—' : name('skins', value)) : scalar(value);
          entry.fields.push({ label, before: display(before?.[key]), after: display(after?.[key]) });
        }
        return entry;
      })) addEntry(section, entry);
    } else if (category === 'collections') {
      for (const [field, collectionCategory, label] of [['backgroundIds', 'backgrounds', t("背景")], ['titleIds', 'titles', t("称号")], ['skins', 'skins', t("皮肤")]]) {
        const key = row => field === 'skins' ? `${row.cardId}:${row.skinId}` : String(row);
        const oldRows = new Map((change.before[field] || []).map(row => [key(row), row]));
        const newRows = new Map((change.after[field] || []).map(row => [key(row), row]));
        for (const id of new Set([...oldRows.keys(), ...newRows.keys()])) {
          if (oldRows.has(id) === newRows.has(id)) continue;
          const row = newRows.get(id) ?? oldRows.get(id); const definitionId = field === 'skins' ? row.skinId : row;
          addEntry(section, { name: name(collectionCategory, definitionId), detail: `${label} #${definitionId}${field === 'skins' ? ` · ${name('cards', row.cardId)}` : ''}`, fields: [{ label: t("持有状态"), before: oldRows.has(id) ? t("已拥有") : t("未拥有"), after: newRows.has(id) ? t("已拥有") : t("未拥有") }] });
        }
      }
    }
    // Do not imply a readable confirmation if a future response changes an unknown field only.
    if (!section.entries.length && !equal(change.before, change.after)) throw new Error(t("预览包含无法识别的变更，请刷新后重试。"));
    if (section.entries.length) sections.push(section);
  }
  return sections;
}
// PREVIEW_DIFF_END

function previewRows(entry, simple) {
  const item = `<strong>${textNode(entry.name)}</strong>${entry.detail
    ? `<small class="preview-entry-detail">${textNode(entry.detail)}</small>` : ''}`;
  return entry.fields.map((field, index) => `<tr>
    ${index ? '' : `<td rowspan="${entry.fields.length}">${item}</td>`}
    ${simple ? '' : `<td>${textNode(field.label)}</td>`}
    <td>${textNode(fmt(field.before))}</td>
    <td class="preview-after">${textNode(fmt(field.after))}</td>
  </tr>`).join('');
}

// A multi-grant can repeat the same starting stats for every new entry.
// Keep the ownership row for each ID and only share identical initial fields.
function sharedInitialFields(entries) {
  const fields = entries[0].fields;
  if (entries.length < 2 || fields.length < 2 || fields[0].label !== t('持有状态') ||
      fields[0].before !== t('未拥有') || fields[0].after !== t('已拥有') ||
      fields.slice(1).some(field => field.before !== '—')) return [];
  const first = JSON.stringify(fields);
  return entries.every(entry => JSON.stringify(entry.fields) === first) ? fields.slice(1) : [];
}

function readablePreview(changes) {
  const sections = buildPreviewSections(changes, state.catalog);
  if (!sections.length) return `<p class="hint">${t('没有变更。')}</p>`;
  return sections.map(({ label, entries }) => {
    const initial = sharedInitialFields(entries);
    const common = initial.length ? `<div class="preview-initial">${initial.map(field =>
      `<span>${textNode(field.label)} <strong>${textNode(fmt(field.after))}</strong></span>`).join('')}</div>` : '';
    const rows = initial.length ? entries.map(entry => ({ ...entry, fields: [entry.fields[0]] })) : entries;
    // Inventory, balances and ownership have just one comparable value.
    const simple = rows.every(entry => entry.fields.length === 1 &&
      [t('数量'), t('持有状态')].includes(entry.fields[0].label));
    const table = `${common}<div class="table-wrap preview-table${simple ? ' simple' : ''}">
      <table>
        <thead><tr>
          <th scope="col">${textNode(label)}</th>
          ${simple ? '' : `<th scope="col">${t('修改项')}</th>`}
          <th scope="col">${t('修改前')}</th>
          <th scope="col">${t('修改后')}</th>
        </tr></thead>
        <tbody>${rows.map(entry => previewRows(entry, simple)).join('')}</tbody>
      </table>
    </div>`;
    return `<section class="preview-section" aria-label="${esc(label)}">
      ${entries.length <= 8 ? table : `<details class="preview-batch" open>
        <summary>${textNode(label)} · ${t('{p0} 项变更', {p0: entries.length})}</summary>
        ${table}
      </details>`}
    </section>`;
  }).join('');
}

function presentReview(title, html, submit, { editor = false, image = '' } = {}) {
  const dialog = $('#review-dialog');
  const art = $('#review-art');
  clearNotice();
  art.hidden = !image;
  if (image) art.src = image;
  else art.removeAttribute('src');
  $('#review-title').textContent = title;
  $('#review-body').innerHTML = html;
  hydrateText($('#review-body'));
  $('#growth-max').hidden = !editor || !$('#growth-form');
  $('#review-back').textContent = editor ? t('取消') : t('返回编辑');
  $('#review-commit').textContent = submit;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  const initial = editor ? $('#review-body input') : $('#review-title');
  initial?.focus({ preventScroll: true });
}

function renderCommandReview(presentation) {
  const account = state.data.account;
  const target = nameCell(account.name, `UID ${state.uid}`, avatar(account));
  presentReview(t('确认存档修改'), target + presentation, t('确认写入'));
}

async function preview(kind, payload, cleanup = null) {
  requireLease();
  const { uid, responseGeneration } = state;
  const { leaseId } = state.lease;
  const command = { operationId: operationId(), expectedRevision: state.data.revision, kind, payload };
  const result = await api.preview(uid, leaseId, command);
  if (uid !== state.uid || responseGeneration !== state.responseGeneration || !liveLease() || state.lease.leaseId !== leaseId) {
    throw new ApiError('maintenance_required', t('目标或维护状态已变化，请重新预览。'));
  }
  const presentation = readablePreview(result.changes);
  state.pending = { type: 'command', uid, command, cleanup, previewChanges: result.changes };
  renderCommandReview(presentation);
}

function renderCredentialReview() {
  const { type, name } = state.pending;
  if (type === 'create') {
    const body = nameCell(name, t('完成教程后首次进入主页时发放新号特典。'), '');
    presentReview(t('确认新建账号'), body, t('确认创建'));
  } else {
    const account = state.data.account;
    const body = `${nameCell(account.name, `UID ${state.uid}`, avatar(account))}
      <p class="warning">${t('旧的引继资料将失效。')}</p>`;
    presentReview(t('确认重新发行引继资料'), body, t('确认发行'));
  }
}

function showCredentialReview(type, name, password) {
  if (type === 'credentials') requireLease();
  state.pending = {
    type, uid: state.uid, name, password, operationId: operationId(), expectedRevision: state.data?.revision
  };
  renderCredentialReview();
}

function showCredentials(credentials, uid = state.uid) {
  clearNotice();
  const record = credentialRecord({ uid, takeoverId: credentials.takeoverId, password: credentials.password });
  if (!record) throw new ApiError('invalid_credentials', t("请重新发行引继资料。"));
  state.unreadCredentials = record;
  nativeCredentials('retain', record);
  const result = $('#credentials-result'); result.replaceChildren();
  for (const [field, label, value] of [['id', t("引继 ID"), record.takeoverId], ['password', t("密码"), record.password]]) {
    const term = document.createElement('dt'); term.textContent = label;
    const detail = document.createElement('dd');
    const input = document.createElement('input'); input.type = 'text'; input.id = `credential-value-${field}`;
    input.value = value; input.readOnly = true; input.autocomplete = 'off'; input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off'); input.setAttribute('aria-label', label);
    detail.append(input); result.append(term, detail);
  }
  if (!$('#credentials-dialog').open) $('#credentials-dialog').showModal();
}

async function commitPending() {
  const pending = state.pending; if (!pending) return;
  if (pending.type !== 'create') { requireLease(); if (pending.uid !== state.uid) throw new ApiError('stale_revision', t("目标账号已经变化。")); }
  let result;
  if (pending.type === 'command') result = await api.commit(pending.uid, state.lease.leaseId, pending.command);
  else if (pending.type === 'create') result = await api.create({ operationId: pending.operationId, name: pending.name, password: pending.password });
  else result = await api.credentials(pending.uid, state.lease.leaseId, { operationId: pending.operationId, expectedRevision: pending.expectedRevision, password: pending.password });
  pending.cleanup?.();
  if (pending.type === 'create') $('#create-form')?.reset();
  else if (pending.type === 'credentials') $('#credentials-form')?.reset();
  abandonReview();
  if (result.credentials) showCredentials(result.credentials, result.uid || pending.uid);
  // The mutation is already durable. Refresh failure must not turn success into a retry invitation.
  if (!result.credentials) notify(result.replayed ? t("操作已完成。") : t("已保存，请在游戏中重新登录。"));
  try { await refreshData(); } catch (error) { notify(t("已保存；刷新失败，请手动刷新。"), true); }
}

function growthField(key, [min, max], value) {
  return `<div class="field">
    <label for="growth-${key}">${growthNames[key]}
      <small id="range-${key}" data-growth-note="${key}">${min}–${max}</small>
    </label>
    <input id="growth-${key}" name="${key}" type="number" inputmode="numeric" step="1" required
      min="${min}" max="${max}" value="${esc(value)}" aria-describedby="range-${key}">
  </div>`;
}

function syncGrowthLimits() {
  const pending = state.pending;
  if (pending?.type !== 'growth-editor') return;
  const step = pending.category === 'cards' ? 'awakening' : 'breakthrough';
  const field = $(`#growth-${step}`);
  if (!field?.validity.valid) return;
  const limits = growthLimits(pending.definition, { [step]: Number(field.value) }, pending.category);
  for (const [key, [min, max]] of Object.entries(limits)) {
    if (!Number.isFinite(max)) continue;
    const input = $(`#growth-${key}`);
    input.min = min;
    input.max = max;
    $(`#range-${key}`).textContent = `${min}–${max}`;
  }
}

function openGrowth(category, id, draft = {}) {
  requireLease();
  const unit = category === 'cards';
  const owned = unit ? state.data.cards.find(row => row.cardId === Number(id))
    : state.data.equipment.find(row => row.id === id);
  const definitionId = unit ? owned?.cardId : owned?.equipId;
  const definition = state.catalog[category].find(row => row.id === definitionId);
  if (!definition) throw new ApiError('catalog_unavailable', t('此条目的成长目录不可用。'));
  const values = { ...owned, ...draft };
  const limits = growthLimits(definition, values, category);
  const fields = Object.entries(limits).map(([key, range]) => growthField(key, range, values[key]));
  const lock = unit ? '' : `<label>
    <input type="checkbox" name="locked" ${values.locked ? 'checked' : ''}>${t(' 锁定装备')}
  </label>`;
  state.pending = { type: 'growth-editor', category, id, definition };
  presentReview(
    names(category, definitionId),
    `<form id="growth-form" class="grow-editor">${fields.join('')}${lock}</form>`,
    t('预览'), { editor: true, image: `/management/images/${category}/${definitionId}.png` }
  );
}

function fillGrowth() {
  const pending = state.pending;
  if (pending?.type !== 'growth-editor' || !liveLease()) return;
  const { definition, category } = pending;
  const limits = growthLimits(definition, {
    awakening: definition.maxAwakening, breakthrough: definition.maxBreakthrough
  }, category);
  if (Object.values(limits).some(([, cap]) => !Number.isSafeInteger(cap))) {
    return notify(t('此条目的成长目录不可用。'), true);
  }
  for (const [key, [, cap]] of Object.entries(limits)) $(`#growth-${key}`).value = cap;
  syncGrowthLimits();
}

async function previewGrowth() {
  const { category, id } = state.pending;
  const form = $('#growth-form');
  if (!form.reportValidity()) return;
  const growth = Object.fromEntries([...new FormData(form)]
    .filter(([key]) => key !== 'locked')
    .map(([key, value]) => [key, Number(value)]));
  if (category === 'cards') {
    await preview('cards.growth', { cards: [{ cardId: Number(id), ...growth }] });
  } else {
    growth.locked = form.elements.locked.checked;
    await preview('equipment.growth', { equipment: [{ id, ...growth }] });
  }
}

function openGrant(id, draft = {}) {
  requireLease();
  const equipId = Number(id);
  const remaining = state.catalog.limits.maxEquipment - state.data.equipment.length;
  if (remaining <= 0) throw new ApiError('capacity_exceeded', t('装备库存已满'));
  const maximum = Math.min(remaining, state.catalog.limits.maxItemsPerCommand);
  state.pending = { type: 'grant-editor', equipId };
  const form = `<form id="grant-form">
    <div class="field">
      <label for="grant-quantity">${t('添加数量')}</label>
      <input id="grant-quantity" name="quantity" type="number" inputmode="numeric"
        min="1" max="${maximum}" value="${esc(draft.quantity ?? 1)}" required aria-describedby="grant-limit">
      <span id="grant-limit" class="field-note">${t('当前库存剩余容量 {p1} 件，本次最多添加 {p2} 件', {p1: remaining, p2: maximum})}</span>
    </div>
    <label class="field-spaced"><input name="locked" type="checkbox" ${draft.locked ? 'checked' : ''}>${t(' 添加后锁定')}</label>
  </form>`;
  presentReview(t('添加 {p0}', {p0: names('equipment', equipId)}), form, t('预览'),
    { editor: true, image: `/management/images/equipment/${equipId}.png` });
}

async function previewGrant() {
  const form = $('#grant-form');
  if (!form.reportValidity()) return;
  await preview('equipment.grant', {
    equipId: state.pending.equipId,
    quantity: Number(form.elements.quantity.value),
    locked: form.elements.locked.checked
  });
}

async function download(kind) {
  if (window.__BRSF_NATIVE_DOWNLOADS__ === true) {
    const path = kind === 'backup' ? '/management/v1/backup' : `/management/v1/accounts/${encodeURIComponent(state.uid)}/export`;
    window.location.assign(path);
    notify(t("请选择文件保存位置。"));
    return;
  }
  const result = kind === 'backup' ? await api.backup() : await api.export(state.uid);
  const url = URL.createObjectURL(result.blob); const link = document.createElement('a');
  link.href = url; link.download = kind === 'backup' ? `brsf-backup-${new Date().toISOString().slice(0, 10)}.sqlite3` : `account-${state.uid}.json`;
  document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify(kind === 'backup' ? t("已发起整服备份下载。") : t("已发起账号数据下载。"));
}

async function action(name, button) {
  if (name === 'begin') {
    state.lease = await api.begin(state.uid);
    state.leaseWasExpired = false;
    state.data = await api.account(state.uid);
    render();
  } else if (name === 'renew') {
    requireLease();
    state.lease = await api.renew(state.uid, state.lease.leaseId);
  } else if (name === 'release') {
    requireLease();
    await api.release(state.uid, state.lease.leaseId);
    state.lease = null;
    state.leaseWasExpired = false;
    abandonReview();
    render();
  }
  else if (name === 'expert-period-refresh') await refreshExpertPeriod();
  else if (name === 'expert-period-apply') await applyExpertPeriod();
  else if (name === 'backup' || name === 'export') await download(name);
  else if (name === 'stamina-full') {
    const field = $('#wallet-stamina');
    field.value = state.data.resources.staminaMax;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (button.matches(':focus-visible')) field.focus({ preventScroll: true });
  }
  else if (name === 'wallet-preview') {
    const payload = {}; const limits = state.catalog.limits;
    const submitted = new Map([...state.drafts].filter(([key]) => key.startsWith('wallet:')));
    const originals = new Map([...submitted].map(([key]) => [key, state.data.resources[key.slice(7)]]));
    for (const [key, value] of submitted) { const currency = key.slice(7); payload[currency] = numeric(value, 0, limits[`max${currency[0].toUpperCase()}${currency.slice(1)}`], currencyNames[currency]); }
    if (!Object.keys(payload).length) throw new ApiError('invalid_request', t("尚未修改钱包或体力。"));
    await preview('wallet.set', payload, () => clearSubmittedDrafts(submitted, originals));
  } else if (name === 'items-preview') {
    const items = [];
    const submitted = new Map([...state.drafts].filter(([key]) => key.startsWith('item:')));
    const originals = new Map();
    for (const [key, value] of submitted) {
      const [, type, id, eventId] = key.split(':'); const definition = state.catalog.items.find(row => row.type === Number(type) && row.id === Number(id) && String(row.eventId ?? '') === eventId);
      originals.set(key, state.data.items.find(row => row.type === Number(type) && row.id === Number(id) && String(row.eventId ?? '') === eventId)?.qty || 0);
      items.push({ type: Number(type), id: Number(id), qty: numeric(value, 0, definition.maxQty, definition.name), ...(eventId ? { eventId: Number(eventId) } : {}) });
    }
    if (!items.length) throw new ApiError('invalid_request', t("尚未修改道具或材料数量。"));
    if (items.length > state.catalog.limits.maxItemsPerCommand) throw new ApiError('invalid_request', t("每次最多调整 {p0} 项。", {p0: state.catalog.limits.maxItemsPerCommand}));
    await preview('items.set', { items }, () => clearSubmittedDrafts(submitted, originals));
  } else if (name === 'cards-ensure' || name === 'collection-grant' || name === 'fill-missing') {
    const cards = name === 'cards-ensure' || (name === 'fill-missing' && state.page === 'cards');
    const category = state.modes.collection;
    const key = cards ? 'cards:catalog' : `collection:${category}`;
    const ids = name === 'fill-missing' ? missingIds().slice(0, state.catalog.limits.maxItemsPerCommand) : selectedIds(key);
    if (!ids.length) return;
    const cleanup = () => clearSubmittedSelections(key, ids);
    if (cards) return preview('cards.ensure', { cardIds: ids }, cleanup);
    const payload = { skins: [], backgroundIds: [], titleIds: [] };
    if (category === 'skins') {
      payload.skins = ids.map(id => ({ cardId: state.catalog.skins.find(item => item.id === id).cardId, skinId: id }));
    } else payload[category === 'backgrounds' ? 'backgroundIds' : 'titleIds'] = ids;
    await preview('collection.grant', payload, cleanup);
  } else if (name === 'cards-max' || name === 'cards-max-all') {
    const ids = name.endsWith('-all') ? null : selectedIds('cards:owned');
    const submitted = ids || [...selectedSet('cards:owned')];
    await preview('cards.max', { cardIds: ids }, () => clearSubmittedSelections('cards:owned', submitted));
  } else if (name === 'equipment-max' || name === 'equipment-max-all') {
    const ids = name.endsWith('-all') ? null : selectedIds('equipment:owned', false);
    const submitted = ids || [...selectedSet('equipment:owned')];
    await preview('equipment.max', { equipmentIds: ids }, () => clearSubmittedSelections('equipment:owned', submitted));
  } else if (name === 'toggle-lock') {
    const row = state.data.equipment.find(entry => entry.id === button.dataset.equipmentId);
    if (row) await preview('equipment.lock', { equipmentIds: [row.id], locked: !row.locked });
  } else if (name === 'equipment-lock') {
    const ids = selectedIds('equipment:owned', false);
    await preview('equipment.lock', { equipmentIds: ids, locked: button.dataset.locked === 'true' }, () => clearSubmittedSelections('equipment:owned', ids));
  }
}

function navigate(page) {
  clearNotice();
  state.page = page;
  render();
  document.scrollingElement?.scrollTo?.(0, 0);
  if (state.page === 'settings') void run(refreshExpertPeriod);
}

function resetDrafts(prefix) {
  for (const key of state.drafts.keys()) {
    if (key.startsWith(prefix)) state.drafts.delete(key);
  }
  document.querySelectorAll('[data-draft]').forEach(field => {
    if (field.dataset.draft.startsWith(prefix)) {
      field.value = field.dataset.original;
      field.classList.remove('dirty');
    }
  });
  updateDraftCount();
}

function closeReview(back = false) {
  const pending = state.pending;
  if (back && pending?.type === 'command' && liveLease()) {
    // Restore exactly the values the user previewed, including unsaved lock state.
    const { kind, payload } = pending.command;
    if (kind === 'equipment.grant') return openGrant(payload.equipId, payload);
    if (kind === 'cards.growth') return openGrowth('cards', payload.cards[0].cardId, payload.cards[0]);
    if (kind === 'equipment.growth') return openGrowth('equipment', payload.equipment[0].id, payload.equipment[0]);
  }
  abandonReview();
  if (back && (pending?.type === 'create' || pending?.type === 'credentials')) openAccountForm(pending.type);
  else if (pending?.type === 'create') $('#create-form').reset();
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) {
    const row = event.target.closest('tr.has-selection');
    if (!row || event.target.closest('label, input') || window.getSelection?.()?.toString().trim()) return;
    $('[data-selection]:enabled', row)?.click();
    return;
  }
  if (button.disabled || button.getAttribute?.('aria-disabled') === 'true') return;
  const data = button.dataset;
  if (data.page) navigate(data.page);
  else if (data.modePage) {
    clearNotice();
    state.modes[data.modePage] = data.mode;
    state.pages[data.modePage] = 1;
    render();
    $(`[data-mode-page="${data.modePage}"][data-mode="${data.mode}"]`)?.focus({ preventScroll: true });
  } else if (data.pagination) {
    const key = data.pagination;
    state.pages[key] += Number(data.offset);
    refreshResults(key);
    const list = document.getElementById(`results-${key}`);
    list?.scrollIntoView?.({ block: 'start' });
    list?.querySelector?.('input:enabled, button:enabled')?.focus({ preventScroll: true });
  } else if (data.selectAccount) {
    const selection = data.accountIdentity ? window.getSelection?.() : null;
    if (selection && String(selection).trim() && selection.containsNode(button, true)) return;
    run(async () => {
      if (!await selectAccount(data.selectAccount)) return;
      if ($('#switch-dialog').open) $('#switch-dialog').close();
      const page = data.destination;
      if (page === 'cards' || page === 'equipment') {
        state.modes[page] = 'owned';
        state.search[page] = '';
        state.pages[page] = 1;
      }
      if (page) navigate(page);
      else render();
    });
  } else if (button.id === 'selected-account') openSwitcher();
  else if (data.accountForm) openAccountForm(data.accountForm);
  else if (data.dismiss) document.getElementById(data.dismiss).close();
  else if (data.resetDrafts) {
    const changed = $(`[data-draft^="${data.resetDrafts}"].dirty`);
    const keyboard = button.matches(':focus-visible');
    resetDrafts(data.resetDrafts);
    if (keyboard) (changed || $('#search-items'))?.focus();
  }
  else if (data.clearSelection) {
    const keyboard = button.matches(':focus-visible');
    selectedSet(data.clearSelection).clear();
    document.querySelectorAll(`[data-selection="${data.clearSelection}"]`).forEach(box => { box.checked = false; });
    syncSelectHeaders();
    const heading = $(`[data-select-visible="${data.clearSelection}"]:enabled`);
    if (keyboard) (heading || $('[data-search]'))?.focus();
  } else if (data.reveal) {
    const field = document.getElementById(data.reveal);
    const reveal = field.type === 'password';
    field.type = reveal ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(reveal));
    button.innerHTML = icon(reveal ? 'hide' : 'view');
  } else if (data.action) run(() => action(data.action, button));
  else if (button.id === 'growth-max') fillGrowth();
  else if (data.cardEdit) run(() => openGrowth('cards', data.cardEdit));
  else if (data.equipmentEdit) run(() => openGrowth('equipment', data.equipmentEdit));
  else if (data.equipmentGrant) run(() => openGrant(data.equipmentGrant));
  else if (data.copyCredentials) void copyCredentials(data.copyCredentials);
  else if (data.generatePassword) {
    document.getElementById(data.generatePassword).value = randomPassword();
    notify(t('已生成12位密码。'));
  } else if (button.hasAttribute('data-close-dialog')) closeReview(button.id === 'review-back');
});

function filterList(input) {
  if (input.id === 'switch-search') return renderSwitchList();
  const key = input.dataset.search;
  if (!key || state.search[key] === input.value) return;
  state.search[key] = input.value;
  state.pages[key] = 1;
  refreshResults(key);
}

// Replace a stored quantity in one keystroke. Revisiting a draft keeps normal caret behavior.
document.addEventListener('focusin', event => {
  const field = event.target;
  if (field.type === 'number' && field.value === field.defaultValue && !field.classList.contains('dirty')) {
    field.select();
  }
});

document.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.repeat || state.loading) return;
  const input = event.target;
  if (input.tagName !== 'INPUT') return;
  let next;
  if (input.dataset.draft) {
    const action = input.dataset.draft.startsWith('item:') ? 'items-preview' : 'wallet-preview';
    next = $(`[data-action="${action}"]`);
  } else if (input.type === 'number' && ['growth-form', 'grant-form'].includes(input.form?.id)) {
    next = $('#review-commit');
  } else if (input.id === 'switch-search' || input.id === 'search-accounts') {
    const list = input.id === 'switch-search' ? $('#switch-list') : $('#results-accounts');
    const matches = list.querySelectorAll('.switch-account, .account-identity-button');
    if (matches.length === 1) next = matches[0];
  }
  if (!next || next.disabled) return;
  event.preventDefault();
  next.click();
});

document.addEventListener('compositionend', event => filterList(event.target));
document.addEventListener('input', event => {
  const input = event.target;
  if (input.dataset.draft) {
    putDraft(input.dataset.draft, input.value, input.dataset.original);
    input.classList.toggle('dirty', state.drafts.has(input.dataset.draft));
  }
  if (!event.isComposing) filterList(input);
  if (input.id === 'growth-awakening' || input.id === 'growth-breakthrough') syncGrowthLimits();
});

document.addEventListener('change', event => {
  const input = event.target;
  if (input.id === 'material-category') {
    state.materialCategory = input.value;
    state.pages.items = 1;
    render();
    $('#material-category').focus({ preventScroll: true });
  }
  if (input.id === 'expert-period-select') {
    state.expertSelection = input.value;
    syncSettingsControls();
  }
  if (input.dataset.selection) {
    const selection = selectedSet(input.dataset.selection);
    input.checked ? selection.add(input.value) : selection.delete(input.value);
    syncSelectHeaders();
  }
  if (input.dataset.selectVisible) {
    const key = input.dataset.selectVisible;
    const selection = selectedSet(key);
    document.querySelectorAll(`[data-selection="${key}"]:not(:disabled)`).forEach(box => {
      box.checked = input.checked;
      input.checked ? selection.add(box.value) : selection.delete(box.value);
    });
    syncSelectHeaders();
  }
});

function missingImage(image) {
  if (image.tagName !== 'IMG') return;
  if (image.hasAttribute('data-portrait')) image.hidden = true;
  if (!image.hasAttribute('data-catalog-thumb')) return;
  image.hidden = true;
  if (image.nextElementSibling) image.nextElementSibling.hidden = false;
}
document.addEventListener('error', event => missingImage(event.target), true);
document.querySelectorAll('img[data-portrait]').forEach(image => {
  if (image.complete && !image.naturalWidth) missingImage(image);
});

$('#login-form').addEventListener('submit', event => {
  event.preventDefault();
  const key = $('#owner-key').value.trim();
  clearNotice();
  concealOwnerKey();
  run(async () => { await api.login(key); await loadWorkbench(); });
});
document.addEventListener('submit', event => {
  const form = event.target;
  if (form.id === 'growth-form' || form.id === 'grant-form') {
    event.preventDefault();
    $('#review-commit').click();
    return;
  }
  if (form.id !== 'create-form' && form.id !== 'credentials-form') return;
  event.preventDefault();
  if (state.loading || !form.reportValidity()) return;
  const create = form.id === 'create-form';
  const name = create ? form.elements.name.value.trim() : '';
  if (create && !name) {
    form.elements.name.value = '';
    form.reportValidity();
    return;
  }
  const password = form.elements.password.value;
  form.elements.password.value = '';
  $('#account-dialog').close();
  run(() => showCredentialReview(create ? 'create' : 'credentials', name, password));
});

$('#account-dialog').addEventListener('close', () => {
  $('#create-password').value = '';
  $('#reset-password').value = '';
  if (state.pending?.type !== 'create') $('#create-name').value = '';
});
$('#switch-dialog').addEventListener('close', () => {
  $('#switch-search').value = '';
  $('#switch-list').replaceChildren();
});
$('#review-commit').addEventListener('click', () => run(async () => {
  if (state.pending?.type === 'growth-editor') await previewGrowth();
  else if (state.pending?.type === 'grant-editor') await previewGrant();
  else await commitPending();
}));
$('#review-dialog').addEventListener('cancel', event => {
  event.preventDefault();
  if (!state.loading) closeReview();
});
$('#credentials-dialog').addEventListener('cancel', event => { event.preventDefault(); dismissCredentials(); });
$('#credentials-dismiss').addEventListener('click', dismissCredentials);
$('#logout').addEventListener('click', () => run(async () => {
  if (state.drafts.size && !confirm(t('退出会丢弃未保存的修改，继续退出？'))) return;
  try {
    await api.logout();
  } catch {
    notify(t('退出请求失败，请检查服务连接。'), true);
  } finally {
    dismissCredentials();
    showLogin();
  }
}));
$('#refresh').addEventListener('click', () => run(async () => {
  abandonReview();
  if (state.page === 'settings') await refreshExpertPeriod();
  else await refreshData();
  notify(state.drafts.size ? t('已刷新，草稿已保留。') : t('已刷新。'));
}));
window.addEventListener('beforeunload', event => {
  if (state.drafts.size || liveLease() || state.unreadCredentials) {
    event.preventDefault();
    event.returnValue = '';
  }
});
window.addEventListener('brsf-native-credentials-ready', restoreCredentials);
window.addEventListener('brsf-management-resume', () => { void resumeManagement(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') void resumeManagement(); });
function tickLease() {
  if (!state.lease) return;
  if (!liveLease()) {
    state.lease = null;
    state.leaseWasExpired = true;
    if (state.pending?.type !== 'create') abandonReview();
    if ($('#account-dialog').open && !$('#credentials-form').hidden) $('#account-dialog').close();
    renderAccountStrip();
    if ($('#maintenance-banner').hidden) notify(t('维护已到期，请重新进入。'), true);
    return;
  }
  const clock = $('#lease-countdown');
  if (clock) clock.textContent = leaseCountdown();
}
setInterval(tickLease, 1000);

function applyStaticLanguage() {
  document.documentElement.lang = getLocale();
  document.title = t('BRS FRAGMENT · 存档工作台');
  document.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = t(node.dataset.i18n); });
  for (const attribute of ['aria-label', 'placeholder']) document.querySelectorAll(`[data-i18n-${attribute}]`).forEach(node => { node.setAttribute(attribute, t(node.getAttribute(`data-i18n-${attribute}`))); });
  $('#language-select').value = getPreference();
}
function snapshotFields() {
  return [...document.querySelectorAll('input, select, textarea')].filter(node => node.id !== 'language-select').map(node => ({ id:node.id, form:node.form?.id, name:node.name, value:node.value, checked:node.checked, start:node.selectionStart, end:node.selectionEnd }));
}
function restoreFields(fields) {
  for (const saved of fields) {
    const node = saved.id ? document.getElementById(saved.id) : saved.form ? document.getElementById(saved.form)?.elements.namedItem(saved.name) : null;
    if (!node) continue;
    node.value = saved.value; if (typeof saved.checked === 'boolean') node.checked = saved.checked;
    try { if (saved.start != null) node.setSelectionRange(saved.start, saved.end); } catch {}
  }
}
function refreshLocalizedDialogs() {
  const pending = state.pending;
  if (pending && $('#review-dialog').open) {
    if (pending.type === 'command') renderCommandReview(readablePreview(pending.previewChanges));
    else if (pending.type === 'create' || pending.type === 'credentials') renderCredentialReview();
    else if (pending.type === 'growth-editor') openGrowth(pending.category, pending.id);
    else if (pending.type === 'grant-editor') openGrant(pending.equipId);
    state.pending = pending;
  }
  if (state.unreadCredentials && $('#credentials-dialog').open) {
    const terms = $('#credentials-result').querySelectorAll('dt');
    if (terms[0]) terms[0].textContent = t('引继 ID');
    if (terms[1]) terms[1].textContent = t('密码');
    $('#credential-value-id')?.setAttribute('aria-label', t('引继 ID'));
    $('#credential-value-password')?.setAttribute('aria-label', t('密码'));
  }
}
function refreshLanguageUi() {
  const fields = snapshotFields(), activeId = document.activeElement?.id;
  applyStaticLanguage();
  if (state.catalog) state.catalog = localizeCatalog(state.rawCatalog || state.catalog);
  if (state.authenticated && state.catalog) render();
  refreshLocalizedDialogs();
  restoreFields(fields);
  syncGrowthLimits();
  if ($('#account-dialog').open) labelAccountForm();
  if ($('#switch-dialog').open) renderSwitchList();
  setTheme(document.documentElement.getAttribute('data-theme'));
  if (activeId) document.getElementById(activeId)?.focus();
  if (!$('#notice').hidden) $('#notice').textContent = retranslate($('#notice').textContent);
  if (state.serverSchema != null) renderServerStatus();
  updateNavigationLabels();
}
// The maintenance strip can wrap with narrow windows and longer translations.
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(([entry]) => {
    const topbar = entry.target;
    topbar.parentElement.style.setProperty('--topbar-height', `${topbar.offsetHeight}px`);
    topbar.style.setProperty('--maintenance-offset', `${Math.max(0, $('#maintenance-banner').offsetTop - 4)}px`);
  }).observe($('.topbar'));
}
const mobileLayout = window.matchMedia?.('(max-width: 760px)');
mobileLayout?.addEventListener?.('change', positionPreferences);
const narrowNavigation = window.matchMedia?.('(max-width: 600px)');
function updateNavigationLabels() {
  const compact = {
    accounts: '选择账号（导航）', resources: '资源（导航）', cards: '兵装',
    equipment: '装备（导航）', collection: '收藏（导航）', settings: '设置'
  };
  document.querySelectorAll('[data-page]').forEach(button => {
    const title = titles[button.dataset.page];
    $('[data-i18n]', button).textContent = narrowNavigation?.matches ? t(compact[button.dataset.page]) : title;
    button.setAttribute('aria-label', title);
    button.title = title;
  });
}
narrowNavigation?.addEventListener?.('change', updateNavigationLabels);
onLanguageChange(refreshLanguageUi);
$('#language-select').addEventListener('change', event => setLanguagePreference(event.target.value));
applyStaticLanguage();
updateNavigationLabels();
let theme;
try { theme = globalThis.localStorage?.getItem('brsf.theme'); } catch { /* Private browsing. */ }
setTheme(theme);
$('#theme-toggle').addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  setTheme(next);
  try { globalThis.localStorage?.setItem('brsf.theme', next); } catch { /* Session only. */ }
});

run(async () => { const session = await api.session(); if (session.authenticated) await loadWorkbench(); else showLogin(); });
