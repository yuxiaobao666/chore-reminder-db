'use strict';

const TOKEN_KEY = 'chore_token_v1';

const state = {
  chores: [],
  completions: [],
  tab: 'chores',
  category: '全部',
  sort: 'status',
  historyFilter: 'all',
};

const editing = { id: null };
const completing = { id: null };

const ICONS = {
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L18 10l-4-4L4 16v4z"/><path d="M14.5 5.5l4 4"/></svg>',
  remove: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/></svg>',
};

/* ---------------- 基础工具 ---------------- */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const pad2 = (num) => String(num).padStart(2, '0');

function dateToStr(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function todayStr() {
  return dateToStr(new Date());
}

function parseUTC(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function daysBetween(from, to) {
  return Math.round((parseUTC(to) - parseUTC(from)) / 86400000);
}

function daysSince(dateStr) {
  return daysBetween(dateStr, todayStr());
}

function startOfWeek(date) {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const offset = (result.getDay() + 6) % 7;
  result.setDate(result.getDate() - offset);
  return result;
}

function fmtDateLabel(dateStr) {
  const today = todayStr();
  if (dateStr === today) return '今天';
  if (daysBetween(dateStr, today) === 1) return '昨天';
  const [y, m, d] = dateStr.split('-');
  const sameYear = Number(y) === new Date().getFullYear();
  return `${sameYear ? '' : `${y} 年 `}${Number(m)} 月 ${Number(d)} 日`;
}

function fmtInterval(days) {
  if (days % 30 === 0 && days >= 30) return `每 ${days / 30} 个月`;
  if (days % 7 === 0 && days >= 7) return `每 ${days / 7} 周`;
  return `每 ${days} 天`;
}

function fmtTodayLabel() {
  const date = new Date();
  const week = ['日', '一', '二', '三', '四', '五', '六'][date.getDay()];
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日 · 星期${week}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function toast(message, type = '') {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast show ${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.className = 'toast'; }, 2400);
}

/* ---------------- 请求 ---------------- */
function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    method: options.method || 'GET',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${getToken()}`,
    },
    body: options.body,
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    setToken('');
    showLogin();
    throw new Error('登录已失效');
  }
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}

/* ---------------- 状态计算 ---------------- */
const STATUS_RANK = { overdue: 0, soon: 1, ok: 2, new: 3 };

function derive(chore) {
  const interval = Math.max(1, Number(chore.interval_days) || 7);
  const last = chore.last_done || null;
  const since = last ? daysSince(last) : null;
  const ratio = since === null ? 0 : since / interval;

  let status = 'ok';
  if (since === null) status = 'new';
  else if (since >= interval) status = 'overdue';
  else if (since >= interval * 0.8) status = 'soon';

  return { interval, last, since, ratio, status };
}

function statusInfo(meta) {
  if (meta.status === 'new') return { text: '尚未记录', cls: 'neutral' };
  if (meta.status === 'overdue') {
    const overdue = meta.since - meta.interval;
    return { text: overdue > 0 ? `已逾期 ${overdue} 天` : '今天到期', cls: 'danger' };
  }
  const left = meta.interval - meta.since;
  return { text: `还有 ${left} 天`, cls: meta.status === 'soon' ? 'warn' : 'ok' };
}

function sortedChores() {
  const rows = state.chores
    .filter((chore) => state.category === '全部' || (chore.category || '未分类') === state.category)
    .map((chore) => ({ chore, meta: derive(chore) }));

  const comparators = {
    status: (a, b) => STATUS_RANK[a.meta.status] - STATUS_RANK[b.meta.status]
      || b.meta.ratio - a.meta.ratio
      || a.chore.name.localeCompare(b.chore.name, 'zh'),
    progress: (a, b) => b.meta.ratio - a.meta.ratio,
    recent: (a, b) => String(b.meta.last || '').localeCompare(String(a.meta.last || '')),
    name: (a, b) => a.chore.name.localeCompare(b.chore.name, 'zh'),
    category: (a, b) => (a.chore.category || '').localeCompare(b.chore.category || '', 'zh')
      || a.chore.name.localeCompare(b.chore.name, 'zh'),
  };

  rows.sort(comparators[state.sort] || comparators.status);
  return rows.map((row) => row.chore);
}

/* ---------------- 渲染：清单 ---------------- */
function cardHtml(chore) {
  const meta = derive(chore);
  const pct = Math.min(100, Math.round(meta.ratio * 100));
  const barClass = meta.status === 'overdue' ? 'danger' : meta.status === 'soon' ? 'warn' : '';
  const info = statusInfo(meta);

  const daysHtml = meta.since === null
    ? '<div class="chore-days"><span class="num dim">—</span><span class="unit">还没完成过</span></div>'
    : `<div class="chore-days"><span class="num">${meta.since === 0 ? '今天' : meta.since}</span><span class="unit">${meta.since === 0 ? '完成' : '天前完成'}</span></div>`;

  return `
    <article class="chore-card is-${meta.status}" data-id="${chore.id}">
      <div class="chore-head">
        <div>
          <div class="chore-name">${escapeHtml(chore.name)}</div>
          <div class="chore-meta">
            <span>${escapeHtml(chore.category || '未分类')}</span>
            <span>${fmtInterval(meta.interval)}</span>
            ${meta.last ? `<span>上次 ${fmtDateLabel(meta.last)}</span>` : ''}
          </div>
        </div>
        <div class="card-actions">
          <button class="icon-mini" data-action="edit" title="编辑" aria-label="编辑">${ICONS.edit}</button>
          <button class="icon-mini danger" data-action="delete" title="删除" aria-label="删除">${ICONS.remove}</button>
        </div>
      </div>
      ${daysHtml}
      <div class="bar"><i class="${barClass}" style="width:${pct}%"></i></div>
      <div class="chore-foot">
        <span class="pill ${info.cls}">${info.text}</span>
        <div class="foot-actions">
          <button class="btn ghost mini" data-action="backfill">补记</button>
          <button class="btn primary mini" data-action="done">完成</button>
        </div>
      </div>
      ${chore.note ? `<div class="chore-note">${escapeHtml(chore.note)}</div>` : ''}
    </article>`;
}

function renderChores() {
  const chores = state.chores;
  const overdue = chores.filter((chore) => derive(chore).status === 'overdue').length;
  const doneToday = state.completions.filter((item) => item.completed_at === todayStr()).length;

  $('#summary').innerHTML = `
    <div class="stat-pill"><b>${chores.length}</b><span>项家务</span></div>
    <div class="stat-pill ${overdue ? 'danger' : ''}"><b>${overdue}</b><span>项已到期</span></div>
    <div class="stat-pill"><b>${doneToday}</b><span>今日完成</span></div>
  `;

  const categories = ['全部', ...new Set(chores.map((chore) => chore.category || '未分类'))];
  if (!categories.includes(state.category)) state.category = '全部';

  $('#category-chips').innerHTML = categories.map((category) => {
    const count = category === '全部'
      ? chores.length
      : chores.filter((chore) => (chore.category || '未分类') === category).length;
    return `<button class="chip ${state.category === category ? 'active' : ''}" data-cat="${escapeHtml(category)}">${escapeHtml(category)}<i>${count}</i></button>`;
  }).join('');

  $('#sort-select').value = state.sort;

  const rows = sortedChores();
  $('#chore-grid').innerHTML = rows.map(cardHtml).join('');
  $('#chore-grid').classList.toggle('hidden', rows.length === 0);

  const empty = $('#chore-empty');
  empty.classList.toggle('hidden', rows.length > 0);
  if (rows.length === 0) {
    empty.innerHTML = chores.length === 0
      ? '<p>还没有家务</p><p class="muted">点右下角的 + 添加第一项</p>'
      : '<p>这个分类下没有家务</p><p class="muted">换个分类或添加一项</p>';
  }
}

/* ---------------- 渲染：历史 ---------------- */
function renderHistory() {
  const filter = $('#history-filter');
  const options = [
    '<option value="all">全部家务</option>',
    ...state.chores.map((chore) => `<option value="${chore.id}">${escapeHtml(chore.name)}</option>`),
  ];
  filter.innerHTML = options.join('');
  if (state.historyFilter !== 'all' && !state.chores.some((chore) => chore.id === state.historyFilter)) {
    state.historyFilter = 'all';
  }
  filter.value = state.historyFilter;

  const rows = state.completions.filter(
    (item) => state.historyFilter === 'all' || item.chore_id === state.historyFilter,
  );

  const list = $('#history-list');
  if (!rows.length) {
    list.innerHTML = '<div class="empty"><p>还没有完成记录</p><p class="muted">在清单里点「完成」就会记在这里</p></div>';
    return;
  }

  const choreMap = new Map(state.chores.map((chore) => [chore.id, chore]));
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.completed_at)) groups.set(row.completed_at, []);
    groups.get(row.completed_at).push(row);
  }

  list.innerHTML = Array.from(groups.entries()).map(([date, items]) => `
    <div class="history-group">
      <div class="history-date"><span>${fmtDateLabel(date)}</span><i>${items.length} 项</i></div>
      ${items.map((item) => {
        const chore = choreMap.get(item.chore_id);
        return `
          <div class="history-row">
            <div>
              <span class="hname">${chore ? escapeHtml(chore.name) : '（已删除的家务）'}</span>
              ${chore ? `<span class="tag">${escapeHtml(chore.category || '未分类')}</span>` : ''}
            </div>
            <button class="icon-mini" data-undo="${item.id}" title="撤销这条记录" aria-label="撤销">${ICONS.undo}</button>
          </div>`;
      }).join('')}
    </div>`).join('');
}

/* ---------------- 渲染：统计 ---------------- */
function renderStats() {
  const completions = state.completions;
  const today = todayStr();
  const monthPrefix = today.slice(0, 7);

  const monthCount = completions.filter((item) => item.completed_at.startsWith(monthPrefix)).length;
  const weekStart = startOfWeek(new Date());
  const weekStartStr = dateToStr(weekStart);
  const weekCount = completions.filter(
    (item) => item.completed_at >= weekStartStr && item.completed_at <= today,
  ).length;
  const overdueCount = state.chores.filter((chore) => derive(chore).status === 'overdue').length;

  const weeks = [];
  for (let i = 7; i >= 0; i -= 1) {
    const start = new Date(weekStart);
    start.setDate(start.getDate() - i * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    const startStr = dateToStr(start);
    const endStr = dateToStr(end);
    const count = completions.filter(
      (item) => item.completed_at >= startStr && item.completed_at < endStr,
    ).length;
    weeks.push({ label: `${start.getMonth() + 1}/${start.getDate()}`, count });
  }
  const maxWeek = Math.max(1, ...weeks.map((week) => week.count));

  const choreRows = state.chores.map((chore) => {
    const dates = completions
      .filter((item) => item.chore_id === chore.id)
      .map((item) => item.completed_at)
      .sort();

    let avg = null;
    if (dates.length >= 2) {
      let total = 0;
      for (let i = 1; i < dates.length; i += 1) total += daysBetween(dates[i - 1], dates[i]);
      avg = total / (dates.length - 1);
    }

    return {
      name: chore.name,
      category: chore.category || '未分类',
      interval: chore.interval_days,
      count: dates.length,
      avg,
      last: dates.length ? dates[dates.length - 1] : null,
    };
  }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));

  $('#view-stats').innerHTML = `
    <div class="stats-summary">
      <div class="stat-card"><b>${completions.length}</b><span>累计完成次数</span></div>
      <div class="stat-card"><b>${monthCount}</b><span>本月完成</span></div>
      <div class="stat-card"><b>${weekCount}</b><span>本周完成</span></div>
      <div class="stat-card"><b>${overdueCount}</b><span>当前已到期</span></div>
    </div>
    <div class="panel">
      <h3>最近 8 周完成情况</h3>
      <div class="week-chart">
        ${weeks.map((week) => `
          <div class="wc-col">
            <span class="wc-val">${week.count || ''}</span>
            <div class="wc-track"><i class="${week.count ? '' : 'zero'}" style="height:${week.count ? Math.max(6, Math.round((week.count / maxWeek) * 100)) : 3}%"></i></div>
            <span class="wc-label">${week.label}</span>
          </div>`).join('')}
      </div>
    </div>
    <div class="panel">
      <h3>各项家务</h3>
      ${choreRows.length ? `
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>家务</th><th>分类</th><th>周期</th><th>完成次数</th><th>平均间隔</th><th>最近完成</th></tr>
            </thead>
            <tbody>
              ${choreRows.map((row) => `
                <tr>
                  <td class="strong">${escapeHtml(row.name)}</td>
                  <td>${escapeHtml(row.category)}</td>
                  <td>${fmtInterval(row.interval)}</td>
                  <td class="num">${row.count}</td>
                  <td class="num">${row.avg === null ? '—' : `${row.avg.toFixed(1)} 天`}</td>
                  <td>${row.last ? fmtDateLabel(row.last) : '—'}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>` : '<p class="muted">还没有家务数据</p>'}
    </div>
  `;
}

/* ---------------- 页面结构 ---------------- */
function renderAll() {
  $('#today-label').textContent = fmtTodayLabel();
  renderChores();
  renderHistory();
  renderStats();
  renderDatalist();
}

function renderDatalist() {
  const preset = ['厨房', '卫生间', '卧室', '客厅', '阳台', '全屋', '其他'];
  const categories = [...new Set([...state.chores.map((chore) => chore.category || '未分类'), ...preset])];
  $('#category-options').innerHTML = categories
    .map((category) => `<option value="${escapeHtml(category)}"></option>`)
    .join('');
}

function switchTab(tab) {
  state.tab = tab;
  $$('#tabs button').forEach((button) => {
    button.classList.toggle('active', button.dataset.tab === tab);
  });
  $('#view-chores').classList.toggle('hidden', tab !== 'chores');
  $('#view-history').classList.toggle('hidden', tab !== 'history');
  $('#view-stats').classList.toggle('hidden', tab !== 'stats');
  $('#add-btn').classList.toggle('hidden', tab !== 'chores');
}

function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  setTimeout(() => $('#passcode').focus(), 60);
}

function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  renderAll();
}

/* ---------------- 弹窗 ---------------- */
function openModal(id) {
  $(`#${id}`).classList.remove('hidden');
}

function closeModal(id) {
  $(`#${id}`).classList.add('hidden');
}

function openChoreModal(chore = null) {
  editing.id = chore ? chore.id : null;
  $('#modal-title').textContent = chore ? '编辑家务' : '添加家务';
  $('#f-name').value = chore ? chore.name : '';
  $('#f-category').value = chore
    ? chore.category || ''
    : (state.category !== '全部' ? state.category : '');

  const interval = chore ? Number(chore.interval_days) || 7 : 7;
  let unit = 1;
  let value = interval;
  if (interval % 30 === 0 && interval >= 30) {
    unit = 30;
    value = interval / 30;
  } else if (interval % 7 === 0 && interval >= 7) {
    unit = 7;
    value = interval / 7;
  }
  $('#f-interval').value = value;
  $('#f-unit').value = String(unit);
  $('#f-note').value = chore ? chore.note || '' : '';

  renderDatalist();
  openModal('modal');
  setTimeout(() => $('#f-name').focus(), 60);
}

function openCompleteModal(chore) {
  completing.id = chore.id;
  $('#complete-chore-name').textContent = `${chore.name} · ${fmtInterval(chore.interval_days)}`;
  const dateInput = $('#complete-date');
  dateInput.max = todayStr();
  dateInput.value = todayStr();
  openModal('complete-modal');
}

/* ---------------- 数据操作 ---------------- */
async function loadData() {
  const data = await api('/data');
  state.chores = data.chores || [];
  state.completions = data.completions || [];
  renderAll();
}

async function complete(choreId, date) {
  try {
    const result = await api(`/chores/${choreId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ date }),
    });
    closeModal('complete-modal');
    await loadData();
    toast(result.duplicate ? '这天已经记录过了' : '已完成');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function undoCompletion(completionId) {
  try {
    await api(`/completions/${completionId}`, { method: 'DELETE' });
    await loadData();
    toast('已撤销');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function removeChore(chore) {
  if (!confirm(`删除「${chore.name}」以及它的全部完成记录？`)) return;
  try {
    await api(`/chores/${chore.id}`, { method: 'DELETE' });
    if (state.historyFilter === chore.id) state.historyFilter = 'all';
    await loadData();
    toast('已删除');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function saveChore(event) {
  event.preventDefault();
  const isEdit = Boolean(editing.id);
  const unit = Number($('#f-unit').value) || 1;
  const amount = Math.max(1, Math.round(Number($('#f-interval').value) || 1));
  const payload = {
    name: $('#f-name').value.trim(),
    category: $('#f-category').value.trim() || '未分类',
    interval_days: Math.min(amount * unit, 3650),
    note: $('#f-note').value.trim(),
  };
  if (!payload.name) return;

  try {
    if (isEdit) {
      await api(`/chores/${editing.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
    } else {
      await api('/chores', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal('modal');
    editing.id = null;
    await loadData();
    toast(isEdit ? '已更新' : '已添加');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function exportBackup() {
  try {
    const data = await api('/export');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `家务清单备份-${todayStr()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast('备份已导出');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function importBackup(file) {
  try {
    const payload = JSON.parse(await file.text());
    if (!payload || !Array.isArray(payload.chores)) throw new Error('文件格式不正确');
    if (!confirm(`导入会覆盖当前所有数据（备份中有 ${payload.chores.length} 项家务），确定继续？`)) return;
    const result = await api('/import', { method: 'POST', body: JSON.stringify(payload) });
    closeModal('settings-modal');
    await loadData();
    toast(`已导入 ${result.chores} 项家务、${result.completions} 条记录`);
  } catch (error) {
    toast(error.message || '导入失败', 'error');
  } finally {
    $('#import-file').value = '';
  }
}

/* ---------------- 登录 ---------------- */
async function handleLogin(event) {
  event.preventDefault();
  const errorNode = $('#login-error');
  const button = $('#login-form button[type="submit"]');
  errorNode.textContent = '';

  const passcode = $('#passcode').value.trim();
  if (!passcode) return;

  button.disabled = true;
  button.textContent = '验证中…';

  try {
    const response = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || '登录失败');
    setToken(data.token);
    $('#passcode').value = '';
    await loadData();
    showApp();
    toast('欢迎回来');
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = '进入';
  }
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  $('#login-form').addEventListener('submit', handleLogin);
  $('#chore-form').addEventListener('submit', saveChore);

  $('#tabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tab]');
    if (button) switchTab(button.dataset.tab);
  });

  $('#chore-grid').addEventListener('click', (event) => {
    const card = event.target.closest('.chore-card');
    if (!card) return;
    const actionNode = event.target.closest('[data-action]');
    const action = actionNode ? actionNode.dataset.action : '';
    const chore = state.chores.find((item) => item.id === card.dataset.id);
    if (!chore) return;

    if (action === 'done') complete(chore.id, todayStr());
    else if (action === 'backfill') openCompleteModal(chore);
    else if (action === 'edit') openChoreModal(chore);
    else if (action === 'delete') removeChore(chore);
  });

  $('#category-chips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-cat]');
    if (!chip) return;
    state.category = chip.dataset.cat;
    renderChores();
  });

  $('#sort-select').addEventListener('change', (event) => {
    state.sort = event.target.value;
    renderChores();
  });

  $('#history-filter').addEventListener('change', (event) => {
    state.historyFilter = event.target.value;
    renderHistory();
  });

  $('#history-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-undo]');
    if (button) undoCompletion(button.dataset.undo);
  });

  $('#add-btn').addEventListener('click', () => openChoreModal());

  $('#refresh-btn').addEventListener('click', async () => {
    try {
      await loadData();
      toast('已刷新');
    } catch (error) {
      if (error.message !== '登录已失效') toast(error.message, 'error');
    }
  });

  $('#settings-btn').addEventListener('click', () => openModal('settings-modal'));
  $('#export-btn').addEventListener('click', exportBackup);
  $('#import-btn').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    if (file) importBackup(file);
  });
  $('#logout-btn').addEventListener('click', () => {
    setToken('');
    closeModal('settings-modal');
    showLogin();
  });

  $('#complete-save').addEventListener('click', () => {
    const date = $('#complete-date').value;
    if (!date) {
      toast('请选择完成日期', 'error');
      return;
    }
    if (completing.id) complete(completing.id, date);
  });

  document.addEventListener('click', (event) => {
    const closer = event.target.closest('[data-close]');
    if (closer) closeModal(closer.dataset.close);
    if (event.target.classList.contains('modal-backdrop')) closeModal(event.target.id);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      $$('.modal-backdrop:not(.hidden)').forEach((node) => node.classList.add('hidden'));
    }
  });
}

/* ---------------- 启动 ---------------- */
async function init() {
  bindEvents();
  $('#today-label').textContent = fmtTodayLabel();

  if (!getToken()) {
    showLogin();
    return;
  }

  try {
    await loadData();
    showApp();
  } catch (error) {
    if (error.message !== '登录已失效') {
      showLogin();
      $('#login-error').textContent = `无法连接服务：${error.message}`;
    }
  }
}

document.addEventListener('DOMContentLoaded', init);
