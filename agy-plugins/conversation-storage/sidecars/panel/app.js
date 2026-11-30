(() => {
'use strict';

const $ = id => document.getElementById(id);
const day = 86_400_000;
const categories = [
  ['conversation', '会话存储空间', '--yellow'], ['media', '可视化与媒体内容', '--blue'],
  ['cache', '日志与缓存', '--green'], ['other', '其他本地数据', '--gray'],
];
const breakdownLabels = {
  mainActive: '主会话（活跃）', agentActive: '子智能体（活跃）', mainArchived: '主会话（已归档）',
  agentArchived: '子智能体（已归档）', shared: '共享索引数据库', residual: '待关联残留',
};
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const selected = new Set(), expanded = new Set();
let rows = new Map(), report, view = 'overview', matches = [], preview, undo;

function size(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1000 && unit < units.length - 1) { bytes /= 1000; unit++; }
  return number.format(bytes) + ' ' + units[unit];
}

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function button(text, action) {
  const el = element('button', text);
  el.addEventListener('click', action);
  return el;
}

function metric(name, value) {
  const div = element('div');
  div.append(element('dt', name), element('dd', value));
  return div;
}

function showItems(container, title, items, open = false) {
  container.replaceChildren();
  if (!items.length) return;
  const detail = element('details'), list = element('ul');
  detail.open = open;
  detail.append(element('summary', title + '（' + items.length + '）'), list);
  for (const item of items) list.append(element('li', (item.title || rows.get(item.id)?.title || item.id) + ' · ' + item.reason));
  container.append(detail);
}

async function post(route, data = {}) {
  const body = route === 'open-folder' ? data : { ...data, activeConversationId: window.sidecar.conversationId };
  const response = await window.sidecar.fetch('/api/' + route, { method: 'POST', body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error);
  return json;
}

function feedback(message, items = [], reversal = null) {
  undo = reversal;
  $('message').textContent = message;
  $('undo').hidden = !undo;
  showItems($('result-details'), '查看结果', items);
  $('feedback').hidden = false;
}

async function run(label, action, refreshing = false) {
  $('panel').inert = Boolean(report);
  $('refresh').disabled = true;
  if (refreshing) {
    $('refresh').classList.add('spinning');
    $('refresh').setAttribute('aria-busy', 'true');
    $('refresh-label').textContent = '刷新中…';
  }
  $('progress').textContent = label;
  $('progress').hidden = false;
  try { await action(); }
  catch (error) {
    feedback(error.message, [], undo);
    if (!report) {
      if ($('overview').hidden) $('loading').replaceChildren(button('重新读取', () => refresh(true)));
      else $('old-count').textContent = $('archived-count').textContent = '会话列表读取失败';
    }
  } finally {
    $('panel').inert = false;
    $('refresh').disabled = false;
    $('refresh').classList.remove('spinning');
    $('refresh').removeAttribute('aria-busy');
    $('refresh-label').textContent = '刷新';
    $('progress').hidden = true;
  }
}

function listed(rows, age) {
  const cutoff = Date.now() - age * day;
  return rows.filter(row => row.updated !== null && row.updated < cutoff);
}

function summary(items) {
  return items.length + ' 个 · ' + size(items.reduce((n, row) => n + row.ownBytes, 0));
}

function browse(target, id) {
  return post('open-folder', id ? { target, conversationId: id } : { target }).catch(error => feedback(error.message, [], undo));
}

function renderOverview() {
  const { storage, breakdown } = report;
  $('old-count').textContent = '超过 30 天 · ' + summary(listed(report.rows.filter(r => !r.archived), 30));
  $('archived-count').textContent = summary(report.rows.filter(r => r.archived));
  $('old').disabled = $('manage').disabled = false;
  $('breakdown').replaceChildren(...Object.entries(breakdown).map(([key, bytes]) => metric(breakdownLabels[key], size(bytes))));
  renderStorage(storage);
}

function renderStorage(storage) {
  $('total-bytes').textContent = size(storage.totalBytes);
  $('segments').replaceChildren();
  $('legend').replaceChildren();
  for (const [key, label, color] of categories) {
    const bytes = storage.segments[key], part = element('span');
    part.style.flex = bytes + ' 1 0';
    part.style.background = 'var(' + color + ')';
    $('segments').append(part);
    const line = metric(label, size(bytes)), dot = element('i');
    dot.style.background = part.style.background;
    line.firstChild.prepend(dot);
    $('legend').append(line);
  }
  $('folder-size').textContent = size(storage.totalBytes);
  $('root-path').textContent = storage.root;
  const folders = Object.entries(storage.folders).sort((a, b) => b[1] - a[1]);
  $('folders').replaceChildren(...folders.map(([name, bytes]) => {
    const line = metric(name, size(bytes));
    if (['brain', 'conversations', 'log', 'cache', 'sidecar_data'].includes(name)) {
      const link = button('浏览', () => browse(name));
      link.setAttribute('aria-label', '浏览 ' + name);
      line.lastChild.append(' ', link);
    }
    return line;
  }), metric('根目录文件', size(storage.rootFileBytes)));
  $('scan-time').textContent = new Date(storage.scannedAt).toLocaleString('zh-CN', { hour12: false }) + ' · 跳过 ' + storage.skippedLinks + ' 个链接';
}

function setReport(data) {
  report = data;
  rows = new Map(data.rows.map(r => [r.id, r]));
  for (const id of selected) {
    if (!rows.has(id)) selected.delete(id);
  }
  const previous = $('project').value;
  const projects = new Map(data.rows.map(row => [row.projectId || row.project, row.project]));
  const options = [...projects].sort((a, b) => a[1].localeCompare(b[1], 'zh-CN')).map(([key, name]) => new Option(name, key));
  $('project').replaceChildren(new Option('全部项目', ''), ...options);
  if (projects.has(previous)) $('project').value = previous;
  $('loading').hidden = true;
  for (const tab of $('tabs').children) tab.disabled = false;
  render();
}

function refresh(manual = false) {
  return run('正在扫描设备存储…', async () => {
    const overview = post('overview');
    if (!report) {
      const firstPaint = post('storage').then(storage => {
        renderStorage(storage);
        $('loading').hidden = true;
        $('overview').hidden = false;
        $('old-count').textContent = $('archived-count').textContent = '正在读取会话…';
        $('progress').textContent = '正在读取会话列表…';
      });
      const results = await Promise.allSettled([firstPaint, overview]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
    if (manual) clearSelection();
    setReport(await overview);
    if (manual) {
      const archived = report.rows.filter(r => r.archived).length;
      feedback('已刷新 · ' + report.rows.length + ' 个会话（已归档 ' + archived + '）');
    }
  }, true);
}

function changeView(next, age = 0) {
  view = next;
  $('search').value = '';
  $('project').value = '';
  $('age').value = String(age);
  $('content').scrollTop = 0;
  clearSelection();
  render();
}

function clearSelection() { selected.clear(); }

function render() {
  for (const tab of $('tabs').children) {
    if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  $('overview').hidden = view !== 'overview';
  $('manager').hidden = view === 'overview';
  $('batch').hidden = view === 'overview';
  if (view === 'overview') renderOverview(); else renderManager();
}

function compare(a, b) {
  const key = $('sort').value;
  return (b[key] - a[key]) || a.title.localeCompare(b.title, 'zh-CN');
}

function renderManager() {
  const query = $('search').value.trim().toLowerCase(), project = $('project').value, age = Number($('age').value);
  matches = report.rows.filter(r => {
    if (view === 'archived' && !r.archived || view === 'active' && r.archived) return false;
    if (project && (r.projectId || r.project) !== project) return false;
    return !query || [r.title, r.preview, r.id, r.project].some(value => value.toLowerCase().includes(query));
  });
  if (age) matches = listed(matches, age);
  matches.sort(compare);
  const matching = new Set(matches.map(r => r.id));
  const top = matches.filter(row => {
    let parent = row.parentId;
    while (rows.has(parent)) {
      if (matching.has(parent)) return false;
      parent = rows.get(parent).parentId;
    }
    return true;
  });
  $('matches').textContent = matches.length + ' 个会话';
  $('rows').replaceChildren(...top.map(r => sessionRow(r, false)));
  if (!top.length) $('rows').append(element('p', '没有符合条件的会话', 'empty'));
  updateSelection();
}

function sessionRow(row, nested) {
  const article = element('article', undefined, nested ? 'session child' : 'session');
  const head = element('div', undefined, 'session-title');
  const check = element('input');
  check.type = 'checkbox';
  check.dataset.select = row.id;
  check.setAttribute('aria-label', '选择 ' + row.title);
  check.addEventListener('change', () => {
    if (check.checked) selected.add(row.id); else selected.delete(row.id);
    updateSelection();
  });
  head.append(check, element('h3', row.title), element('strong', size(row.totalBytes), 'size number'));
  const tags = element('div', undefined, 'tags');
  const tag = (text, mark = false) => tags.append(element('span', text, mark ? 'tag mark' : 'tag'));
  tag(row.project);
  if (row.parentId) tag('子会话');
  if (row.runState === 'RUN_STATE_RUNNING') tag('运行中', true);
  if (row.runState === 'RUN_STATE_CANCELLING') tag('取消中', true);
  if (row.current) tag('当前', true);
  if (row.pinned) tag('置顶', true);
  if (row.starred) tag('星标', true);
  if (row.archived) tag('已归档');
  if (row.childCount) tag(row.childCount + ' 子会话');
  const actions = element('div', undefined, 'actions'), isOpen = expanded.has(row.id);
  const expand = button(isOpen ? '收起' : '明细', async () => {
    if (!isOpen && row.childCount > 0 && !row.childrenLoaded) {
      await run('正在读取子会话…', async () => {
        const data = await post('children', { conversationId: row.id });
        expanded.add(row.id);
        setReport(data);
      });
    } else {
      if (isOpen) expanded.delete(row.id); else expanded.add(row.id);
      renderManager();
    }
    document.querySelector('[data-expand="' + row.id + '"]')?.focus({ preventScroll: true });
  });
  expand.dataset.expand = row.id;
  expand.setAttribute('aria-expanded', String(isOpen));
  const remove = button('删除', () => beginDelete([row.id]));
  remove.dataset.remove = row.id;
  remove.disabled = Boolean(row.deleteReason);
  remove.title = row.deleteReason;
  remove.className = 'danger-text';
  actions.append(expand, button('打开', () => window.sidecar.ui.toggleConversation(row.id)),
    button(row.archived ? '恢复' : '归档', () => archive([row.id], !row.archived, $('include').checked)), remove);
  article.append(head, tags, actions);
  if (row.deleteReason) article.append(element('p', '删除已禁用 · ' + row.deleteReason, 'reason'));
  if (isOpen) {
    const detail = element('div', undefined, 'row-detail');
    detail.append(element('p', row.id, 'path'));
    if (row.preview) detail.append(element('p', row.preview));
    if (row.updated !== null) detail.append(element('p', '更新于 ' + new Date(row.updated).toLocaleString('zh-CN'), 'hint'));
    const amounts = element('dl', undefined, 'metrics');
    amounts.append(metric('自身占用', size(row.ownBytes)), metric('会话数据库', size(row.bytes.db)),
      metric('brain 非媒体', size(row.bytes.brain)), metric('媒体', size(row.bytes.media)), metric('会话标注', size(row.bytes.annotations)));
    detail.append(amounts);
    if (row.bytes.hasBrain) detail.append(button('浏览会话文件夹', () => browse('conversation', row.id)));
    for (const child of row.children.map(id => rows.get(id)).sort(compare)) detail.append(sessionRow(child, true));
    article.append(detail);
  }
  return article;
}

function updateSelection() {
  for (const box of $('rows').querySelectorAll('[data-select]')) box.checked = selected.has(box.dataset.select);
  const n = matches.filter(r => selected.has(r.id)).length;
  $('select-all').checked = n > 0 && n === matches.length;
  $('select-all').indeterminate = n > 0 && n < matches.length;
  $('select-all').disabled = !matches.length;
  const ids = new Set(selected);
  if ($('include').checked) for (const id of ids) for (const child of rows.get(id).children) ids.add(child);
  const targets = [...ids].map(id => rows.get(id));
  const deletable = targets.filter(r => !r.deleteReason);
  const agents = deletable.filter(r => r.parentId).length;
  $('selection').textContent = '已选 ' + selected.size + ' · 可删主会话 ' + (deletable.length - agents) + ' · 子智能体 ' + agents
    + ' · 预计释放 ' + size(deletable.reduce((n, r) => n + r.ownBytes, 0));
  showItems($('batch-skips'), '删除时跳过', targets.filter(r => r.deleteReason).map(r => ({ id: r.id, reason: r.deleteReason })));
  $('bulk-archive').disabled = $('bulk-restore').disabled = !selected.size;
  $('bulk-delete').disabled = !deletable.length;
}

function archive(ids, archived, includeChildren) {
  return run(archived ? '正在归档…' : '正在恢复…', async () => {
    const result = await post('archive', { ids, archived, includeChildren });
    const changed = result.results.filter(r => r.status === 'archived' || r.status === 'restored').map(r => r.id);
    const issues = result.results.filter(r => r.status === 'failed' || r.status === 'skipped');
    clearSelection();
    setReport(result.snapshot);
    const failed = issues.filter(r => r.status === 'failed').length;
    let message = (archived ? '已归档 ' : '已恢复 ') + changed.length + ' 个会话' + (failed ? ' · 失败 ' + failed : '');
    if (result.scanError) message += ' · 磁盘统计未刷新';
    feedback(message, issues, changed.length ? { ids: changed, archived: !archived } : null);
  });
}

function beginDelete(ids, opener = '[data-remove="' + ids[0] + '"]') {
  return run('正在核对删除范围…', async () => {
    preview = { ...await post('preview', { ids }), ids, opener };
    setReport(preview.snapshot);
    $('confirm-include').checked = $('include').checked;
    renderPreview();
    $('confirm').showModal();
  });
}

function renderPreview() {
  const include = $('confirm-include').checked;
  const plan = include ? preview.family : preview.selected;
  $('confirm-mains').textContent = plan.mains;
  $('confirm-agents').textContent = plan.agents;
  $('confirm-bytes').textContent = size(plan.bytes);
  showItems($('confirm-skips'), '保护跳过', plan.skipped, true);
  const possible = preview.selected.possibleCascade;
  $('cascade-note').hidden = include || !possible.count;
  $('cascade-note').textContent = '宿主若级联删除，还会影响 ' + possible.count + ' 个子会话（' + size(possible.bytes) + '）。';
  $('commit').disabled = !plan.targets.length;
}

$('old').onclick = () => changeView('active', 30);
$('manage').onclick = () => changeView('archived');
$('refresh').onclick = () => refresh(true);
$('browse').onclick = () => browse('root');
for (const tab of $('tabs').children) tab.onclick = () => changeView(tab.dataset.view);
for (const id of ['search', 'age', 'project', 'sort']) {
  $(id).addEventListener(id === 'search' ? 'input' : 'change', () => { clearSelection(); renderManager(); });
}
$('select-all').onchange = () => {
  const checked = $('select-all').checked;
  clearSelection();
  if (checked) for (const row of matches) selected.add(row.id);
  updateSelection();
};
$('include').onchange = updateSelection;
$('bulk-archive').onclick = () => archive([...selected], true, $('include').checked);
$('bulk-restore').onclick = () => archive([...selected], false, $('include').checked);
$('bulk-delete').onclick = () => beginDelete([...selected], '#bulk-delete');
$('undo').onclick = () => archive(undo.ids, undo.archived, false);
$('dismiss').onclick = () => { $('feedback').hidden = true; undo = null; };
$('cancel').onclick = () => $('confirm').close();
$('confirm-include').onchange = renderPreview;
$('confirm').onclose = () => {
  const opener = document.querySelector(preview.opener);
  (opener && !opener.disabled ? opener : $('tabs').querySelector('[aria-current=page]')).focus({ preventScroll: true });
};
$('commit').onclick = () => {
  const includeChildren = $('confirm-include').checked;
  $('confirm').close();
  run('正在删除会话…', async () => {
    const result = await post('delete', { ids: preview.ids, includeChildren });
    const titles = rows;
    clearSelection();
    setReport(result.snapshot);
    const deleted = result.results.filter(r => r.status === 'deleted').length;
    const issues = result.results.filter(r => r.status !== 'deleted').map(r => ({ ...r, title: titles.get(r.id)?.title }));
    const failed = issues.filter(r => r.status === 'failed').length;
    const freed = result.releasedBytes === null ? '未取得' : size(result.releasedBytes);
    let message = '已删除 ' + deleted + ' 个会话 · 实测释放 ' + freed;
    if (result.cascaded.length) message += ' · 宿主另删 ' + result.cascaded.length + ' 个子会话';
    if (failed) message += ' · 失败 ' + failed;
    if (result.scanError) message += ' · 磁盘统计未刷新';
    feedback(message, issues);
  });
};
refresh();
})();
