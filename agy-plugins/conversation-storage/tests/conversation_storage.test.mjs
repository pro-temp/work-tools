import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import { Catalog, checkedId } from '../sidecars/panel/catalog.mjs';
import { ConversationService } from '../sidecars/panel/ls-client.mjs';
import { appDataDir, createHandlers, openFolder, registerRoutes } from '../sidecars/panel/main.mjs';
import { ownBytes, scanStorage } from '../sidecars/panel/storage.mjs';

const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [A, B, C, D, E, F, G, H, I] = Array.from({ length: 9 }, (_, i) => uuid(i + 1));
const active = new Set([I]);
const sum = object => Object.values(object).reduce((a, b) => a + b, 0);
const methodIds = (fx, method) => fx.calls.filter(c => c.method === method).map(c => c.data.conversationId);

async function fixture(t, { cascade = false, pageSize = 100 } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'agy-storage-test-'));
  const root = join(base, 'antigravity'), projects = join(base, 'config', 'projects');
  await mkdir(root);
  await mkdir(projects, { recursive: true });
  const db = new DatabaseSync(join(root, 'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, '
    + 'step_count INTEGER, last_modified_time TEXT, workspace_uris TEXT, status TEXT, project_id TEXT, agent_name TEXT, '
    + 'parent_conversation_id TEXT, nesting_depth INTEGER, last_user_input_time TEXT, not_fully_idle INTEGER, killed INTEGER)');
  t.after(async () => {
    db.close();
    assert.equal(dirname(resolve(base)), resolve(tmpdir()));
    assert.ok(basename(base).startsWith('agy-storage-test-'));
    await rm(base, { recursive: true, force: true });
  });
  const calls = [], entries = new Map(), failures = new Map();
  async function put(path, content) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, typeof content === 'number' ? Buffer.alloc(content) : content);
  }
  function add(id, { parent = '', depth = 0, project = 'outside-of-project', workspaces = [], archived = false,
    state = 'RUN_STATE_IDLE', official = true, indexed = true, flags = {} } = {}) {
    if (indexed) db.prepare('INSERT INTO conversation_summaries VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      id, '本地 ' + id, '摘要', 3, '2026-01-01 08:00:00+00:00', JSON.stringify(workspaces),
      state.replace('RUN_STATE_', 'CASCADE_RUN_STATUS_'), project, '', parent, depth, '', 0, 0);
    if (official) entries.set(id, {
      id, metadata: { projectId: project, parentConversationId: parent },
      annotations: { title: '会话 ' + id, archived, ...flags }, state: { runState: state, updateTime: '2026-01-03T00:00:00Z' },
    });
  }
  async function erase(id) {
    checkedId(id);
    const files = ['brain/' + id, 'annotations/' + id + '.pbtxt'];
    const directory = join(root, 'conversations');
    await mkdir(directory, { recursive: true });
    for (const name of await readdir(directory)) if (name.startsWith(id + '.db')) files.push('conversations/' + name);
    for (const path of files) {
      const file = resolve(root, path), rel = relative(root, file);
      assert.ok(rel && !rel.startsWith('..') && !isAbsolute(rel));
      await rm(file, { recursive: true, force: true });
    }
    entries.delete(id); // The SQLite row deliberately survives.
  }
  async function request(url, options) {
    const method = url.split('/').at(-1), data = JSON.parse(options.body);
    assert.equal(url, 'http://mock.invalid/product.v1.ConversationService/' + method);
    assert.equal(options.method, 'POST');
    assert.deepEqual(options.headers, { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': 'mock-csrf' });
    calls.push({ method, data });
    if (method === 'ListConversations') {
      assert.equal(data.includeArchived, true);
      assert.equal(data.pageSize, 100);
      const items = [...entries.values()].filter(r => r.metadata.parentConversationId === data.parentConversationId);
      const offset = Number(data.pageToken || 0);
      const conversations = items.slice(offset, offset + pageSize);
      const body = conversations.length ? { conversations } : {};
      if (offset + pageSize < items.length) body.nextPageToken = String(offset + pageSize);
      return Response.json(body);
    }
    const id = data.conversationId, row = entries.get(id);
    if (failures.has(id)) return failures.get(id)(id);
    if (!row) return Response.json({ code: 'not_found', message: '会话不存在' }, { status: 404 });
    if (method === 'UpdateConversation') {
      assert.deepEqual(Object.keys(data.annotations), ['archived']);
      row.annotations.archived = data.annotations.archived;
      await put('annotations/' + id + '.pbtxt', 'archived: ' + data.annotations.archived);
      return Response.json(row);
    }
    assert.equal(method, 'DeleteConversation');
    const ids = new Set([id]);
    if (cascade) for (const p of ids) for (const child of entries.values()) if (child.metadata.parentConversationId === p) ids.add(child.id);
    for (const target of ids) await erase(target);
    return Response.json({});
  }
  const service = new ConversationService('mock.invalid', 'mock-csrf', request);
  return { root, base, projects, db, calls, entries, failures, put, add, erase, service, catalog: new Catalog(root, projects, service) };
}

async function family(t, options) {
  const fx = await fixture(t, options);
  fx.add(A, { flags: { pinned: true, starred: true, tags: ['work'] } });
  fx.add(B, { parent: A, depth: 1 });
  fx.add(C, { parent: B, depth: 2 });
  for (const [id, bytes] of [[A, 17], [B, 23], [C, 31]]) await fx.put('conversations/' + id + '.db', bytes);
  await fx.catalog.refresh(active);
  return fx;
}

test('four disjoint categories, five detail buckets plus unassociated UUIDs, physical folders and links', async t => {
  const fx = await fixture(t);
  fx.add(A, { project: 'mapped' });
  fx.add(B, { parent: A, depth: 1, project: 'absent', workspaces: ['file:///D:/work/space%20name/'] });
  fx.add(C, { parent: B, depth: 2, archived: true });
  fx.add(D, { archived: true, project: 'raw-id' });
  fx.add(E, { official: false }); // Side files without the canonical DB do not revive a SQLite ghost.
  fx.add(G, { indexed: false }); // Official-only root is still a valid conversation.
  await writeFile(join(fx.projects, 'mapped.json'), JSON.stringify({ name: '工作项目', metadata: 'x'.repeat(4000) }));
  await writeFile(join(fx.projects, 'unrelated.json'), 'unrelated project being edited');
  const annotation = 'title: "archived: true"\narchived: true\n';
  const files = {
    ['conversations/' + A + '.db']: 100, ['conversations/' + A + '.db-wal']: 11, ['conversations/' + A + '.db-shm']: 13,
    ['brain/' + A + '/.system_generated/logs/transcript.jsonl']: 19, ['brain/' + A + '/scratch/a.txt']: 3,
    ['brain/' + A + '/.user_uploaded/notes.txt']: 17, ['brain/' + A + '/browser_evidence/page.json']: 23,
    ['brain/' + A + '/browser_sandbox/report.html']: 29, ['brain/' + A + '/nested/clip.MP4']: 31,
    ['brain/' + A + '/diagram.svg']: 5, ['brain/' + A + '/a.pdf']: 7, ['annotations/' + A + '.pbtxt']: 2,
    ['conversations/' + B + '.db']: 37, ['brain/' + B + '/scratch.txt']: 41,
    ['brain/' + C + '/art.gif']: 43, ['annotations/' + C + '.pbtxt']: annotation,
    ['conversations/' + D + '.db']: 47, ['annotations/' + E + '.pbtxt']: 53, ['conversations/' + E + '.db-wal']: 3,
    ['conversations/' + E + '.db.backup.db']: 5,
    ['conversations/' + F + '.db']: 59, ['brain/' + F + '/lost.md']: 61, ['brain/' + F + '/lost.webp']: 67,
    'brain/tempmediaStorage/blob': 71, 'log/app.log': 73, 'cache/speech/a': 79, 'crashes/dump': 83, 'scratch/top.mp4': 89,
    'bin/tool': 97, 'knowledge/note.png': 101, 'sidecar_data/content': 103, 'other': 107, 'agyhub_summaries_proto.pb': 109,
  };
  // SQLite owns its actual index. Create real live shared-memory/WAL side files.
  fx.db.exec("PRAGMA journal_mode=WAL; UPDATE conversation_summaries SET step_count=4");
  for (const [file, data] of Object.entries(files)) await fx.put(file, data);
  const linked = join(fx.base, 'external');
  await mkdir(linked);
  await writeFile(join(linked, 'outside.log'), Buffer.alloc(1000));
  await symlink(linked, join(fx.root, 'linked-directory'), process.platform === 'win32' ? 'junction' : 'dir');
  await symlink(join(linked, 'outside.log'), join(fx.root, 'cli.log'), 'file');
  const dbFiles = ['conversation_summaries.db', 'conversation_summaries.db-wal', 'conversation_summaries.db-shm'];
  const indexBytes = (await Promise.all(dbFiles.map(async name => (await stat(join(fx.root, name))).size))).reduce((a, b) => a + b);
  const { storage, breakdown, rows } = await fx.catalog.refresh(active);
  const aYellow = 100 + 11 + 13 + 19 + 3 + 2, aBlue = 17 + 23 + 29 + 31 + 5 + 7;
  const cYellow = Buffer.byteLength(annotation), residue = 53 + 3 + 5 + 59 + 61;
  assert.deepEqual(breakdown, { mainActive: aYellow, agentActive: 37 + 41, mainArchived: 47, agentArchived: cYellow, shared: indexBytes + 109, residual: residue });
  assert.deepEqual(storage.segments, { conversation: sum(breakdown), media: aBlue + 43 + 67 + 71, cache: 73 + 79 + 83 + 89, other: 97 + 101 + 103 + 107 });
  const logicalBytes = Object.values(files).reduce((n, data) => n + (typeof data === 'number' ? data : Buffer.byteLength(data)), indexBytes);
  assert.equal(storage.totalBytes, logicalBytes);
  assert.equal(sum(storage.segments), logicalBytes);
  assert.equal(sum(storage.folders) + storage.rootFileBytes, logicalBytes);
  assert.equal(storage.skippedLinks, 2);
  assert.ok(Date.parse(storage.scannedAt));
  assert.ok(!('linked-directory' in storage.folders));
  const byId = new Map(rows.map(r => [r.id, r]));
  assert.deepEqual([...byId.keys()].sort(), [A, B, C, D, G]);
  assert.equal(byId.get(A).project, '工作项目');
  assert.equal(byId.get(B).project, 'space name');
  assert.equal(byId.get(C).project, '项目外会话');
  assert.equal(byId.get(D).project, 'raw-id');
  assert.equal(byId.get(A).totalBytes, aYellow + aBlue + 37 + 41 + cYellow + 43);
  assert.equal(byId.get(A).childCount, 2);
  assert.equal(byId.get(C).archived, true);
  const scoped = await scanStorage(fx.root, new Set([A]));
  assert.deepEqual([...scoped.sessions.keys()], [A]);
  assert.equal(ownBytes(scoped.sessions.get(A)), aYellow + aBlue);
  assert.equal(scoped.totalBytes, aYellow + aBlue + storage.sharedBytes);
  assert.deepEqual(fx.calls.map(c => c.data.parentConversationId), ['']);
  fx.entries.get(B).annotations.archived = true;
  const hydrated = await fx.catalog.children(A, active);
  assert.equal(hydrated.breakdown.agentArchived, 37 + 41 + cYellow);
  assert.deepEqual(fx.calls.map(c => c.data.parentConversationId), ['', A]);
});

test('real single-line pbtxt flags ignore quoted titles and use canonical UUIDs for official rows', async t => {
  const fx = await fixture(t);
  const rootId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  fx.add(rootId);
  fx.add(B, { parent: rootId, depth: 1 });
  fx.add(C, { parent: rootId, depth: 1 });
  fx.add(D);
  fx.db.prepare('UPDATE conversation_summaries SET conversation_id=? WHERE conversation_id=?').run(rootId.toUpperCase(), rootId);
  for (const id of [rootId, B, C, D]) await fx.put('conversations/' + id + '.db', 8);
  await fx.put('annotations/' + rootId + '.pbtxt', 'archived:true');
  await fx.put('annotations/' + B + '.pbtxt', 'title:"probe archived: true in title"  archived:true  archival_status_timestamp:{seconds:1796012181  nanos:409010800}  starred:true  pinned:true');
  await fx.put('annotations/' + C + '.pbtxt', 'title:"probe \\"quoted archived: true pinned:true\\" and starred:true"\nstarred: true');
  const initial = await fx.catalog.refresh(active);
  assert.equal(fx.catalog.flags.has(rootId), false);
  const deletion = await fx.catalog.delete([D], false, active);
  for (const snapshot of [initial, deletion.snapshot]) {
    const flags = id => {
      const { archived, pinned, starred } = snapshot.rows.find(row => row.id === id);
      return [archived, pinned, starred];
    };
    assert.deepEqual(flags(B), [true, true, true]);
    assert.deepEqual(flags(C), [false, false, true]);
    assert.deepEqual(flags(rootId), [false, false, false]);
  }
  assert.equal(fx.catalog.flags.has(rootId), false);
});

test('Connect pagination, omitted repeated fields, empty response and explicit false', async t => {
  const fx = await fixture(t, { pageSize: 1 });
  fx.add(A); fx.add(B);
  assert.deepEqual((await fx.service.list('')).map(r => r.id), [A, B]);
  assert.deepEqual(fx.calls.map(c => c.data.pageToken), [undefined, '1']);
  assert.deepEqual(await fx.service.list(A), []);
  await fx.service.archive(A, false);
  assert.deepEqual(fx.calls.at(-1).data, { conversationId: A, annotations: { archived: false } });
  assert.deepEqual(await fx.service.delete(A), {});
});

test('archive, exact undo, partial restore and opting out of child actions', async t => {
  const fx = await family(t);
  fx.entries.get(B).annotations.archived = true;
  const archived = await fx.catalog.archive([A, B], true, true, active);
  const changed = archived.results.filter(r => r.status === 'archived').map(r => r.id);
  assert.deepEqual(changed, [A, C]);
  assert.deepEqual(methodIds(fx, 'UpdateConversation'), [A, C]);
  assert.equal(archived.results.find(r => r.id === B).status, 'skipped');
  assert.deepEqual(fx.entries.get(A).annotations.tags, ['work']);
  assert.ok(archived.snapshot.rows.find(r => r.id === A).pinned);
  const undone = await fx.catalog.archive(changed, false, false, active);
  assert.ok(undone.results.every(r => r.status === 'restored'));
  assert.equal(fx.entries.get(B).annotations.archived, true);
  assert.equal(fx.entries.get(C).annotations.archived, false);
  await fx.catalog.archive([A], true, false, active);
  assert.equal(fx.entries.get(C).annotations.archived, false);
  fx.failures.set(B, () => Response.json({ code: 'unavailable', message: '更新失败' }, { status: 503 }));
  const partial = await fx.catalog.archive([A], false, true, active);
  assert.deepEqual(partial.results.map(r => [r.id, r.status]), [[A, 'restored'], [B, 'failed'], [C, 'skipped']]);
  assert.equal(partial.results[1].reason, '更新失败');
});

for (const cascade of [true, false]) {
  test('parent first, measured cleanup and no List RPC after confirmation, cascade=' + cascade, async t => {
    const fx = await family(t, { cascade });
    const plan = await fx.catalog.preview([B, A], active);
    assert.equal(plan.family.mains, 1);
    assert.equal(plan.family.agents, 2);
    assert.equal(plan.family.bytes, 71);
    assert.equal(plan.family.skipped.length, 0); // Starred and pinned are informational.
    await fx.put('brain/' + C + '/new.webp', 19); // Grew after preview.
    const offset = fx.calls.length;
    const result = await fx.catalog.delete([B, A], true, active);
    assert.deepEqual(methodIds(fx, 'DeleteConversation'), cascade ? [A] : [A, C, B]);
    assert.ok(fx.calls.slice(offset).every(c => c.method === 'DeleteConversation'));
    assert.equal(result.releasedBytes, 90);
    assert.equal(result.sharedBefore, result.sharedAfter);
    assert.ok(result.sharedAfter > 0);
    assert.deepEqual(result.results.map(r => r.status), ['deleted', 'deleted', 'deleted']);
    assert.equal(result.snapshot.rows.length, 0);
    assert.equal(fx.db.prepare('SELECT count(conversation_id) AS n FROM conversation_summaries').get().n, 3);
  });
}

test('selected IDs only, the host cascade is disclosed and measured if it happens', async t => {
  for (const cascade of [false, true]) {
    const fx = await family(t, { cascade });
    const plan = await fx.catalog.preview([A], active);
    assert.equal(plan.selected.bytes, 17);
    assert.deepEqual(plan.selected.possibleCascade, { count: 2, bytes: 54 });
    const offset = fx.calls.length;
    const result = await fx.catalog.delete([A], false, active);
    assert.deepEqual(methodIds(fx, 'DeleteConversation'), [A]);
    assert.deepEqual(fx.calls.slice(offset).map(c => c.method), ['DeleteConversation']);
    assert.equal(result.releasedBytes, cascade ? 71 : 17);
    assert.deepEqual(result.cascaded.sort(), cascade ? [B, C] : []);
    assert.deepEqual(result.snapshot.rows.map(r => r.id), cascade ? [] : [B, C]);
  }
});

test('shared index shrink stays separate from released conversation bytes', async t => {
  const fx = await fixture(t);
  fx.add(A);
  await fx.put('conversations/' + A + '.db', 123);
  await fx.put('agyhub_summaries_proto.pb', 80);
  await fx.catalog.refresh(active);
  fx.failures.set(A, async id => {
    await fx.erase(id);
    await fx.put('agyhub_summaries_proto.pb', 5);
    return Response.json({});
  });
  const result = await fx.catalog.delete([A], false, active);
  assert.equal(result.releasedBytes, 123);
  assert.equal(result.sharedBefore - result.sharedAfter, 75);
});

test('running, cancelling, current, and a cascading ancestor are skipped; independent targets still delete', async t => {
  const fx = await family(t, { cascade: true });
  fx.entries.get(B).state.runState = 'RUN_STATE_RUNNING';
  fx.add(D, { state: 'RUN_STATE_CANCELLING' }); fx.add(E); fx.add(I);
  await fx.catalog.refresh(active);
  const plan = await fx.catalog.preview([A, D, E, I], active);
  assert.deepEqual(plan.family.skipped.map(r => [r.id, r.reason]).sort(), [
    [A, '含受保护子会话'], [B, '运行中'], [D, '取消中'], [I, '当前会话'],
  ]);
  const result = await fx.catalog.delete([A, D, E, I], true, active);
  assert.deepEqual(methodIds(fx, 'DeleteConversation'), [E, C]);
  assert.equal(result.releasedBytes, 31);
  assert.ok(fx.entries.has(A) && fx.entries.has(B));
});

test('a second pane can refresh, expand and preview while the first confirms its own IDs', async t => {
  const fx = await family(t);
  const api = createHandlers(fx.catalog, { token: 'fixture' });
  const first = await api['/api/preview']({ ids: [A], activeConversationId: I });
  assert.deepEqual(first.selected.targets, [A]);
  await api['/api/overview']({ activeConversationId: C });
  await api['/api/children']({ conversationId: A, activeConversationId: C });
  const second = await api['/api/preview']({ ids: [B], activeConversationId: C });
  assert.deepEqual(second.selected.targets, []);
  const offset = fx.calls.length;
  const result = await api['/api/delete']({ ids: [A], includeChildren: false, activeConversationId: I });
  assert.deepEqual(result.results, [{ id: A, status: 'deleted' }]);
  assert.deepEqual(fx.calls.slice(offset), [{ method: 'DeleteConversation', data: { conversationId: A } }]);
  assert.deepEqual(result.snapshot.rows.map(row => row.id), [B, C]);
});

test('partial failures, not_found with remaining disk and already removed 404', async t => {
  const fx = await family(t);
  fx.add(D); await fx.put('conversations/' + D + '.db', 41);
  fx.failures.set(B, () => Response.json({ message: '仍有文件', code: 'not_found' }, { status: 404 }));
  fx.failures.set(C, () => Response.json({ message: '服务繁忙', code: 'unavailable' }, { status: 503 }));
  fx.failures.set(D, async id => { await fx.erase(id); return Response.json({ code: 'not_found' }, { status: 404 }); });
  await fx.catalog.refresh(active);
  await fx.catalog.preview([A, D], active);
  const result = await fx.catalog.delete([A, D], true, active);
  assert.deepEqual(result.results.filter(r => r.status === 'failed'), [
    { id: C, status: 'failed', reason: '服务繁忙' }, { id: B, status: 'failed', reason: '仍有文件' },
  ]);
  assert.equal(result.results.find(r => r.id === D).status, 'deleted');
  assert.equal(result.releasedBytes, 17 + 41);
  assert.deepEqual(result.snapshot.rows.map(r => r.id).sort(), [B, C]);
});

test('a child starting or appearing while the dialog is open protects its ancestor without a second list', async t => {
  const fx = await family(t, { cascade: true });
  await fx.catalog.preview([A], active);
  const offset = fx.calls.length;
  fx.db.prepare('UPDATE conversation_summaries SET status=? WHERE conversation_id=?').run('CASCADE_RUN_STATUS_RUNNING', C);
  const result = await fx.catalog.delete([A], true, active);
  assert.deepEqual(fx.calls.slice(offset), []);
  assert.equal(result.releasedBytes, 0);
  assert.ok(result.results.every(r => r.status === 'skipped'));
  assert.equal(result.snapshot.rows.find(r => r.id === C).deleteReason, '运行中');
  fx.db.prepare('UPDATE conversation_summaries SET status=? WHERE conversation_id=?').run('CASCADE_RUN_STATUS_IDLE', C);
  await fx.catalog.refresh(active);
  await fx.catalog.preview([A], active);
  fx.add(H, { parent: A, depth: 1 });
  await fx.put('conversations/' + H + '.db', 5);
  const changed = await fx.catalog.delete([A], false, active);
  assert.deepEqual(methodIds(fx, 'DeleteConversation'), []);
  assert.equal(changed.results[0].reason, '关联会话已变化');
});

test('changes to a newly skipped family do not contribute to measured deletion bytes', async t => {
  const fx = await family(t);
  fx.add(D); await fx.put('conversations/' + D + '.db', 11);
  await fx.catalog.refresh(active);
  await fx.catalog.preview([A, D], active);
  fx.db.prepare('UPDATE conversation_summaries SET status=? WHERE conversation_id=?').run('CASCADE_RUN_STATUS_CANCELLING', A);
  fx.failures.set(D, async () => {
    await fx.put('conversations/' + A + '.db', 1);
    await fx.put('conversations/' + B + '.db', 1);
    await fx.erase(D);
    return Response.json({});
  });
  const result = await fx.catalog.delete([A, D], false, active);
  assert.deepEqual(methodIds(fx, 'DeleteConversation'), [D]);
  assert.equal(result.releasedBytes, 11);
  assert.deepEqual(result.cascaded, []);
});

test('archiving and previewing a batch of leaves makes zero additional ListConversations calls', async t => {
  const fx = await fixture(t);
  const roots = Array.from({ length: 12 }, (_, i) => uuid(20 + i));
  fx.add(A);
  fx.add(B, { parent: A, depth: 1 });
  for (const id of roots) fx.add(id);
  const leaves = [B, ...roots];
  for (const id of [A, ...leaves]) await fx.put('conversations/' + id + '.db', 17);
  const initial = await fx.catalog.refresh(active);
  assert.ok(initial.rows.filter(row => leaves.includes(row.id)).every(row => row.childCount === 0 && !row.childrenLoaded));
  const archived = await fx.catalog.archive(leaves, true, true, active);
  assert.deepEqual(archived.results.map(r => r.status), leaves.map(() => 'archived'));
  const plan = await fx.catalog.preview(leaves, active);
  assert.deepEqual(plan.family.targets, leaves);
  assert.deepEqual(fx.calls.filter(c => c.method === 'ListConversations').map(c => c.data.parentConversationId), ['']);
});

test('scope hydration loads only uncached parents and snapshots mark the loaded groups', async t => {
  const fx = await family(t);
  const expanded = await fx.catalog.children(A, active);
  assert.deepEqual(expanded.rows.filter(row => row.childrenLoaded).map(row => row.id), [A]);
  const plan = await fx.catalog.preview([A], active);
  assert.equal(plan.family.agents, 2);
  assert.deepEqual(plan.snapshot.rows.filter(row => row.childrenLoaded).map(row => row.id), [A, B]);
  await fx.catalog.preview([A, B], active);
  await fx.catalog.archive([A], true, true, active);
  assert.deepEqual(fx.calls.filter(c => c.method === 'ListConversations').map(c => c.data.parentConversationId), ['', A, B]);
});

test('UUID, open-folder allowlist, directory junction, token and active panel boundaries', async t => {
  const fx = await family(t);
  const opened = [], open = async path => opened.push(path);
  await fx.put('brain/' + A + '/file', 1);
  for (const name of ['log', 'cache', 'sidecar_data']) await mkdir(join(fx.root, name));
  for (const target of ['root', 'brain', 'conversations', 'log', 'cache', 'sidecar_data']) await openFolder(fx.root, { target }, open);
  await openFolder(fx.root, { target: 'conversation', conversationId: A }, open);
  assert.deepEqual(opened, [fx.root, ...['brain', 'conversations', 'log', 'cache', 'sidecar_data'].map(d => join(fx.root, d)), join(fx.root, 'brain', A)]);
  for (const data of [{ target: '../config' }, { target: 'root', path: fx.base }, { target: 'conversation', conversationId: 1 },
    { target: 'conversation', conversationId: '../../etc' }, { target: 'conversation', conversationId: E }]) {
    await assert.rejects(openFolder(fx.root, data, open));
  }
  await symlink(fx.projects, join(fx.root, 'brain', H), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(openFolder(fx.root, { target: 'conversation', conversationId: H }, open), /链接/);
  assert.equal(opened.length, 7);
  for (const id of [null, 15, {}, [A], A + '/x', A + '\n', A + ' ', '']) assert.throws(() => checkedId(id));
  assert.equal(checkedId('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'), 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  for (const token of [undefined, '', '  ']) {
    for (const handler of Object.values(createHandlers(fx.catalog, { token, hostId: I, open }))) assert.equal((await handler({})).status, 401);
  }
  const h = createHandlers(fx.catalog, { token: 'fixture', hostId: A, open });
  assert.equal((await h['/api/archive']({ ids: [A], archived: 'false', includeChildren: false })).status, 400);
  assert.equal((await h['/api/preview']({ ids: ['invalid'] })).status, 400);
  assert.equal((await h['/api/delete']({ ids: ['invalid'] })).status, 400);
  assert.equal((await h['/api/delete']({ ids: [A], includeChildren: 'false' })).status, 400);
  assert.equal((await h['/api/children']({ conversationId: '../bad' })).status, 400);
  assert.equal((await h['/api/preview']({ ids: [B], activeConversationId: '../bad' })).status, 400);
  const preview = await h['/api/preview']({ ids: [A], activeConversationId: C });
  assert.deepEqual(preview.family.skipped.map(r => r.id).sort(), [A, B, C]);
  const protectedResult = await h['/api/delete']({ ids: [A], includeChildren: false, activeConversationId: B });
  assert.equal(protectedResult.results[0].reason, '当前会话');
  assert.deepEqual(methodIds(fx, 'DeleteConversation'), []);
  const standalone = createHandlers(fx.catalog, { token: 'fixture' });
  const standalonePreview = await standalone['/api/preview']({ ids: [C] });
  assert.deepEqual(standalonePreview.family.targets, [C]);
  const deleted = await standalone['/api/delete']({ ids: [C], activeConversationId: '' });
  assert.deepEqual(deleted.results, [{ id: C, status: 'deleted' }]);
  assert.deepEqual(methodIds(fx, 'DeleteConversation'), [C]);
});

test('cold start, static routes, no-store and manifests match the registered pane', async t => {
  const fx = await fixture(t);
  // Start the catalog against a new data directory without a summaries DB.
  const empty = join(fx.base, 'empty');
  await mkdir(empty);
  const catalog = new Catalog(empty, join(empty, 'missing-projects'), fx.service);
  const routes = new Map();
  const app = { page: (path, h) => routes.set('GET ' + path, h), api: (path, h, method) => routes.set(method + ' ' + path, h) };
  class SDKResponse { constructor(body, options) { this.body = body; Object.assign(this, options); } }
  registerRoutes(app, SDKResponse, catalog, { token: 'test' });
  const getRoutes = [...routes.keys()].filter(k => k.startsWith('GET'));
  assert.deepEqual(getRoutes, ['GET /', 'GET /styles.css', 'GET /app.js']);
  for (const route of getRoutes) {
    const response = await routes.get(route)();
    assert.equal(response.headers['Cache-Control'], 'no-store');
    assert.ok(response.body.length > 100);
    if (route === 'GET /') {
      assert.match(response.body, /<script\b(?=[^>]*\bsrc=["']\/app\.js["'])(?=[^>]*\bdefer\b)(?![^>]*\btype=["']module["'])[^>]*>/i);
      const ids = [...response.body.matchAll(/\bid=(?:"([^"]+)"|'([^']+)')/g)].map(m => m[1] || m[2]);
      assert.equal(ids.length, new Set(ids).size, 'index.html must not contain duplicate id attributes');
      assert.match(response.body, /<button\b[^>]*\bid=["']refresh["']/i);
    }
    if (route === 'GET /app.js') {
      // Compile as classic script to ensure ESM syntax (import/export) never sneaks in.
      new vm.Script(response.body, { filename: 'app.js' });
    }
  }
  await assert.rejects(scanStorage(join(fx.base, 'does-not-exist')), /不存在/);
  const fileAsRoot = join(fx.base, 'not-a-dir');
  await writeFile(fileAsRoot, 'x');
  await assert.rejects(scanStorage(fileAsRoot), /不是目录/);
  assert.equal((await routes.get('POST /api/archive')({ ids: [A], archived: true, includeChildren: true })).status, 409);
  assert.equal((await routes.get('POST /api/storage')({})).totalBytes, 0);
  const ready = await routes.get('POST /api/overview')({});
  assert.equal(ready.storage.totalBytes, 0);
  assert.deepEqual(ready.rows, []);
  assert.equal(appDataDir({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: join(empty, 'sidecar_data', 'plugin', 'panel') }), empty);
  assert.equal(appDataDir({ ANTIGRAVITY_GEMINI_DIR: fx.base }), fx.root);
  assert.equal(appDataDir({ ANTIGRAVITY_APP_DATA_DIR: empty }), empty);
  const manifest = JSON.parse(await readFile(new URL('../plugin.json', import.meta.url)));
  const sidecar = JSON.parse(await readFile(new URL('../sidecars/panel/sidecar.json', import.meta.url)));
  assert.deepEqual(Object.keys(manifest).sort(), ['description', 'displayName', 'logo', 'name', 'version']);
  assert.equal(manifest.name, 'conversation-storage');
  assert.equal(manifest.displayName, sidecar.display_name);
  assert.deepEqual(sidecar.ui_config.views, [{ path: '/', entrypoint: 'SIDECAR_UI_ENTRYPOINT_AUX_PANE', title: manifest.displayName }]);
  assert.deepEqual([sidecar.command, sidecar.args, sidecar.restart_policy, sidecar.has_web_ui], ['node', ['main.mjs'], 'always', true]);
  assert.ok((await readFile(new URL('../' + manifest.logo, import.meta.url), 'utf8')).includes('viewBox="0 0 128 128"'));
});

test('post-write disk rescan failure preserves archive and delete receipts with scanError', async t => {
  const fx = await fixture(t);
  fx.add(A);
  fx.add(B);
  await fx.put('conversations/' + A + '.db', 100);
  await fx.put('conversations/' + B + '.db', 120);
  await fx.catalog.refresh(active);
  // Simulate root disappearing right after the write RPC completes.
  const origArchive = fx.service.archive.bind(fx.service);
  fx.service.archive = async (id, archived) => {
    const res = await origArchive(id, archived);
    fx.catalog.root = join(fx.base, 'vanished-after-archive');
    return res;
  };
  const archived = await fx.catalog.archive([A], true, false, active);
  assert.deepEqual(archived.results, [{ id: A, status: 'archived' }]);
  assert.match(archived.scanError, /不存在/);

  fx.catalog.root = fx.root;
  const origDelete = fx.service.delete.bind(fx.service);
  fx.service.delete = async id => {
    const res = await origDelete(id);
    fx.catalog.root = join(fx.base, 'vanished-after-delete');
    return res;
  };
  const deleted = await fx.catalog.delete([B], false, active);
  assert.deepEqual(deleted.results, [{ id: B, status: 'deleted' }]);
  assert.equal(deleted.releasedBytes, null);
  assert.match(deleted.scanError, /不存在/);
});
