import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { emptyUsage, mapLimit, ownBytes, scanStorage, statIfPresent, UUID } from './storage.mjs';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function checkedId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new InputError('会话 ID 必须是 UUID。');
  return value.toLowerCase();
}

function runProtection(state) {
  if (state === 'RUN_STATE_RUNNING') return '运行中';
  if (state === 'RUN_STATE_CANCELLING') return '取消中';
  return '';
}

async function readIndex(root) {
  const file = join(root, 'conversation_summaries.db');
  if (!(await statIfPresent(file))?.isFile()) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare('SELECT conversation_id, title, preview, last_modified_time, workspace_uris, '
      + 'status, project_id, agent_name, parent_conversation_id, nesting_depth FROM conversation_summaries').all();
  } finally { db.close(); }
}

async function readTextIfPresent(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function projectNames(directory, ids) {
  const names = new Map(ids.filter(id => id && id !== 'outside-of-project').map(id => [id, '']));
  if (!names.size) return names;
  let files;
  try { files = await readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return names;
    throw error;
  }
  const wanted = files.filter(f => f.isFile() && f.name.endsWith('.json') && names.has(f.name.slice(0, -5)));
  await mapLimit(wanted, 8, async f => {
    const text = await readTextIfPresent(join(directory, f.name));
    if (text !== null) names.set(f.name.slice(0, -5), JSON.parse(text).name);
  });
  return names;
}

function projectLabel(id, rawUris, names) {
  if (id === 'outside-of-project') return '项目外会话';
  if (names.get(id)) return names.get(id);
  const [uri] = rawUris ? JSON.parse(rawUris) : [];
  const folder = uri && decodeURIComponent(uri.replace(/\/+$/, '').split('/').at(-1));
  return folder || id || '未关联项目';
}

async function readFlags(root, disk, records) {
  const flags = new Map();
  await mapLimit(records, 16, async record => {
    const id = checkedId(record.conversation_id);
    if (!disk.sessions.get(id)?.hasAnnotation) return;
    const text = await readTextIfPresent(join(root, 'annotations', id + '.pbtxt'));
    if (text === null) return;
    // AGY can place all fields on one line. Quoted titles can contain the same field names.
    const fields = text.replace(/"(?:\\.|[^"\\])*"/g, ' ');
    flags.set(id, Object.fromEntries([...fields.matchAll(/(?:^|\s)(archived|pinned|starred):[ \t]*true\b/g)].map(m => [m[1], true])));
  });
  return flags;
}

function bytesOnDisk(disk, ids) {
  let bytes = 0;
  for (const id of ids) {
    const size = disk.sessions.get(id);
    if (size) bytes += ownBytes(size);
  }
  return bytes;
}

function scope(rows, ids, includeChildren) {
  const found = new Set(ids);
  if (includeChildren) {
    for (const id of found) {
      const row = rows.get(id);
      if (row) for (const child of row.children) found.add(child);
    }
  }
  return found;
}

function deletionPlan(rows, ids, includeChildren) {
  const targets = [], skipped = [];
  let mains = 0, agents = 0, bytes = 0;
  for (const id of scope(rows, ids, includeChildren)) {
    const row = rows.get(id);
    const reason = row ? row.deleteReason : '会话已不存在';
    if (reason) { skipped.push({ id, title: row?.title || id, status: 'skipped', reason }); continue; }
    targets.push(id);
    if (row.parentId) agents++; else mains++;
    bytes += row.ownBytes;
  }
  return { targets, skipped, mains, agents, bytes };
}

export class Catalog {
  constructor(root, projectsDir, service) {
    this.root = root;
    this.projectsDir = projectsDir;
    this.service = service;
    this.official = new Map();
    this.loaded = new Set();
  }

  async loadGroup(parentId) {
    const entries = await this.service.list(parentId);
    const ids = entries.map(value => value.metadata?.projectId).filter(id => !this.names.has(id));
    for (const [id, name] of await projectNames(this.projectsDir, ids)) this.names.set(id, name);
    for (const [id, item] of this.official) {
      if (item.parentId === parentId) this.official.delete(id);
    }
    for (const value of entries) this.official.set(checkedId(value.id), { value, parentId });
    this.loaded.add(parentId);
  }

  scan() {
    // The first paint and the catalog join the same in-flight filesystem walk.
    this.scanning ??= scanStorage(this.root).finally(() => { this.scanning = null; });
    return this.scanning;
  }

  async storage() {
    const { sessions, ...storage } = await this.scan();
    return storage;
  }

  async refresh(active) {
    // Stage the snapshot so a failed refresh leaves the previous view usable.
    const [disk, records, top] = await Promise.all([
      this.scan(), readIndex(this.root), this.service.list(''),
    ]);
    const index = new Map(records.map(row => [checkedId(row.conversation_id), row]));
    const official = new Map(top.map(value => [checkedId(value.id), { value, parentId: '' }]));
    const [flags, names] = await Promise.all([
      readFlags(this.root, disk, records.filter(r => !official.has(checkedId(r.conversation_id)))),
      projectNames(this.projectsDir, [...records.map(r => r.project_id), ...top.map(value => value.metadata?.projectId)]),
    ]);
    Object.assign(this, { disk, index, names, official, flags, loaded: new Set(['']) });
    return this.snapshot(active);
  }

  rows(active) {
    const rows = new Map();
    for (const id of new Set([...this.index.keys(), ...this.official.keys()])) {
      const local = this.index.get(id), official = this.official.get(id), size = this.disk.sessions.get(id);
      if (!official && !size?.hasDb && !size?.hasBrain) continue;
      const value = official?.value;
      const parentId = official ? official.parentId : (local.parent_conversation_id && checkedId(local.parent_conversation_id));
      const flags = official ? value.annotations : this.flags.get(id);
      const runState = value?.state?.runState || local?.status.replace('CASCADE_RUN_STATUS_', 'RUN_STATE_');
      const projectId = value?.metadata?.projectId || local?.project_id || '';
      const updated = value?.state?.updateTime || local?.last_modified_time || value?.metadata?.createTime;
      const bytes = size || emptyUsage();
      const own = ownBytes(bytes);
      const current = active.has(id);
      const reason = current ? '当前会话' : runProtection(runState);
      rows.set(id, {
        id, parentId, depth: local?.nesting_depth || 0, children: [], childrenLoaded: this.loaded.has(id), childCount: 0,
        bytes, ownBytes: own, totalBytes: own,
        title: flags?.title || local?.title || local?.agent_name || '未命名会话',
        preview: value?.state?.summary || local?.preview || '',
        updated: updated ? Date.parse(updated) : null, projectId, project: projectLabel(projectId, local?.workspace_uris, this.names),
        archived: Boolean(flags?.archived), pinned: Boolean(flags?.pinned), starred: Boolean(flags?.starred),
        runState, current, deleteReason: reason,
      });
    }
    const roots = [];
    for (const row of rows.values()) {
      const parent = rows.get(row.parentId);
      if (parent) parent.children.push(row.id); else roots.push(row);
    }
    function sum(row) {
      for (const childId of row.children) {
        const child = rows.get(childId);
        child.depth = row.depth + 1;
        sum(child);
        row.totalBytes += child.totalBytes;
        row.childCount += 1 + child.childCount;
        // A parent RPC can cascade even when the child itself is skipped.
        if (child.deleteReason && !row.deleteReason) row.deleteReason = '含受保护子会话';
      }
    }
    roots.forEach(sum);
    return rows;
  }

  snapshot(active) {
    const { sessions, ...storage } = this.disk;
    const rows = this.rows(active);
    const breakdown = { mainActive: 0, agentActive: 0, mainArchived: 0, agentArchived: 0, shared: storage.sharedBytes };
    for (const [id, usage] of sessions) {
      const row = rows.get(id);
      const key = row ? (row.parentId ? 'agent' : 'main') + (row.archived ? 'Archived' : 'Active') : 'residual';
      breakdown[key] = (breakdown[key] ?? 0) + usage.db + usage.brain + usage.annotations;
    }
    return { storage, breakdown, rows: [...rows.values()] };
  }

  async children(id, active) {
    await this.loadGroup(id);
    return this.snapshot(active);
  }

  async resolveScope(ids, includeChildren, active) {
    let rows = this.rows(active);
    while (includeChildren) {
      const parents = [...scope(rows, ids, true)].filter(id => rows.get(id)?.children.length > 0 && !this.loaded.has(id));
      if (!parents.length) break;
      await mapLimit(parents, 4, id => this.loadGroup(id));
      rows = this.rows(active);
    }
    return rows;
  }

  async archive(ids, archived, includeChildren, active) {
    const rows = await this.resolveScope(ids, includeChildren, active);
    const results = [];
    for (const id of scope(rows, ids, includeChildren)) {
      const row = rows.get(id);
      if (!row || row.archived === archived) {
        results.push({ id, status: 'skipped', reason: !row ? '会话已不存在' : archived ? '已归档' : '已恢复' });
        continue;
      }
      try {
        const value = await this.service.archive(id, archived);
        this.official.set(id, { value, parentId: row.parentId });
        results.push({ id, status: archived ? 'archived' : 'restored' });
      } catch (error) { results.push({ id, status: 'failed', reason: error.message }); }
    }
    let scanError = '';
    try { this.disk = await scanStorage(this.root); }
    catch (error) { scanError = error.message; }
    return { results, scanError, snapshot: this.snapshot(active) };
  }

  async preview(ids, active) {
    const rows = await this.resolveScope(ids, true, active);
    const family = deletionPlan(rows, ids, true), selected = deletionPlan(rows, ids, false);
    const explicit = new Set(ids);
    const possible = [...scope(rows, selected.targets, true)].filter(id => !explicit.has(id));
    selected.possibleCascade = { count: possible.length, bytes: possible.reduce((n, id) => n + rows.get(id).ownBytes, 0) };
    return { family, selected, snapshot: this.snapshot(active) };
  }

  async remove(id, results) {
    try { await this.service.delete(id); }
    catch (error) {
      if (error.status === 404 || error.code === 'not_found') {
        const disk = await scanStorage(this.root, new Set([id]));
        if (!disk.sessions.has(id)) { results.push({ id, status: 'deleted' }); return; }
      }
      results.push({ id, status: 'failed', reason: error.message });
      return;
    }
    results.push({ id, status: 'deleted' });
  }

  async measureBeforeDelete(rows, affected) {
    // The dialog can stay open while AGY starts an agent. Check local changes
    // during the required disk measurement, without a second List RPC.
    const latest = new Map((await readIndex(this.root)).map(r => [checkedId(r.conversation_id), r]));
    const changes = new Map();
    for (const [id, record] of latest) {
      const previous = this.index.get(id);
      const reason = runProtection(record.status.replace('CASCADE_RUN_STATUS_', 'RUN_STATE_'));
      if (reason && (previous?.status !== record.status || previous?.last_modified_time !== record.last_modified_time)) changes.set(id, reason);
      else if (!rows.has(id) && record.parent_conversation_id) changes.set(id, '关联会话已变化');
    }
    const before = await scanStorage(this.root, new Set([...affected, ...changes.keys()]));
    const blocked = new Map();
    for (const [id, reason] of changes) {
      const usage = before.sessions.get(id);
      if (!rows.has(id) && !usage?.hasDb && !usage?.hasBrain) continue;
      const cached = this.official.get(id);
      if (cached) cached.value.state = { ...cached.value.state, runState: latest.get(id).status.replace('CASCADE_RUN_STATUS_', 'RUN_STATE_') };
      let parent = id;
      while (parent && !blocked.has(parent)) {
        blocked.set(parent, parent === id ? reason : '关联会话已变化');
        parent = rows.get(parent)?.parentId ?? latest.get(parent)?.parent_conversation_id;
      }
    }
    return { before, latest, blocked };
  }

  async delete(ids, includeChildren, active) {
    const rows = this.rows(active);
    const plan = deletionPlan(rows, ids, includeChildren);
    const results = [...plan.skipped];
    const { before, latest, blocked } = await this.measureBeforeDelete(rows, scope(rows, plan.targets, true));
    const targets = plan.targets.filter(id => !blocked.has(id));
    const explicit = new Set(ids);
    const possible = includeChildren ? [] : [...scope(rows, targets, true)].filter(id => !explicit.has(id));
    const affected = new Set([...targets, ...possible]);
    for (const id of plan.targets) {
      if (blocked.has(id)) results.push({ id, title: rows.get(id).title, status: 'skipped', reason: blocked.get(id) });
    }
    const direct = new Set(targets.filter(id => explicit.has(id)));
    // Overlapping parent/child selections still send the top parent first.
    const hasDirectAncestor = id => {
      let parent = rows.get(id).parentId;
      while (rows.has(parent)) {
        if (direct.has(parent)) return true;
        parent = rows.get(parent).parentId;
      }
      return false;
    };
    const first = new Set([...direct].filter(id => !hasDirectAncestor(id)));
    for (const id of first) await this.remove(id, results);
    const rest = targets.filter(id => !first.has(id)).sort((a, b) => rows.get(b).depth - rows.get(a).depth);
    let scanError = '', remaining = null;
    if (rest.length) {
      try { remaining = await scanStorage(this.root, new Set(rest)); }
      catch (error) { scanError = error.message; }
      for (const id of rest) {
        if (remaining && before.sessions.has(id) && !remaining.sessions.has(id)) results.push({ id, status: 'deleted' });
        else await this.remove(id, results);
      }
    }
    let rescanOk = false;
    try {
      this.disk = await scanStorage(this.root);
      rescanOk = true;
    } catch (error) {
      scanError = scanError || error.message;
    }
    this.index = latest;
    const cascaded = rescanOk ? possible.filter(id => before.sessions.has(id) && !this.disk.sessions.has(id)) : [];
    for (const id of [...results.filter(r => r.status === 'deleted').map(r => r.id), ...cascaded]) {
      this.official.delete(id);
      this.loaded.delete(id);
    }
    try {
      this.flags = await readFlags(this.root, this.disk, [...latest.values()].filter(r => !this.official.has(checkedId(r.conversation_id))));
    } catch (error) {
      scanError = scanError || error.message;
    }
    const releasedBytes = rescanOk ? Math.max(0, bytesOnDisk(before, affected) - bytesOnDisk(this.disk, affected)) : null;
    return { results, cascaded, releasedBytes, sharedBefore: before.sharedBytes, sharedAfter: rescanOk ? this.disk.sharedBytes : null,
      scanError, snapshot: this.snapshot(active) };
  }
}
