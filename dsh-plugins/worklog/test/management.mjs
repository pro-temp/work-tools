import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../core/storage.mjs';
import { Worklog } from '../core/core.mjs';
import { markdownReport } from '../core/report.mjs';
import { prepareDirectory } from '../files.mjs';
import { fixture } from './helpers.mjs';

test('local management creates, restores, lists and deletes only owned backups and preserves export archives', async t => {
  const {directory,service}=fixture(t);
  const input={operation_id:'management-add',title:'Management fixture',project:'Example'};
  const created=await service.call('add',input);
  await service.call('done',{operation_id:'management-done',task_id:created.task.id,outcome:'Verified fixture',validation:'passed',validation_note:'Synthetic check',evidence:[{kind:'url',value:'https://example.invalid/not-opened'}]});
  const store=new Store(directory);
  try{store.db.prepare("INSERT INTO source_imports VALUES (?,'todoist',?,?,?,?)").run('archived-import','2020-01-01T00:00:00.000Z','2020-01-01T00:00:00.000Z','{"retained":"historical archive"}','{}');}finally{store.close();}
  const exported=await service.call('export',{});
  const backup=await service.call('backup',{});
  const listing=await service.call('backups',{});
  assert.equal(listing.items.length,1);
  assert.equal(backup.destination,join(listing.directory,listing.items[0].name));
  writeFileSync(join(listing.directory,'unrelated.sqlite'),'not ours');
  assert.equal((await service.call('backups',{})).items.length,1);
  await assert.rejects(service.call('delete_backup',{name:'unrelated.sqlite'}),{code:'BACKUP_NOT_FOUND'});
  const destination=join(directory,'restored');mkdirSync(destination);
  await service.call('restore_backup',{name:listing.items[0].name,destination});
  const restored=new Store(destination);
  try{assert.deepEqual(new Worklog(restored).export(),exported);}finally{restored.close();}
  await assert.rejects(service.call('restore_backup',{name:listing.items[0].name,destination}),{code:'DIRECTORY_NOT_EMPTY'});
  const file=await service.call('export_file',{});
  assert.deepEqual(JSON.parse(readFileSync(file.destination,'utf8')),exported);
  assert.equal(exported.source_imports[0].raw_json,'{"retained":"historical archive"}');
  await service.call('delete_backup',{name:listing.items[0].name});
  assert.deepEqual(readdirSync(listing.directory),['unrelated.sqlite']);
});

test('delete/restore retain original receipts and report cutoff semantics; Markdown stays identical',async t=>{
  const {service}=fixture(t);
  const created=await service.call('add',{operation_id:'delete-add',title:'Delete fixture'});
  const completion={operation_id:'delete-done',task_id:created.task.id,outcome:'Original outcome',validation:'not_run'};
  const original=await service.call('done',completion);
  const deleting={operation_id:'delete-task',task_id:created.task.id,reason:'Fixture reason'};
  const deleted=await service.call('delete',deleting);
  assert.equal((await service.call('list',{})).length,0);
  assert.equal((await service.call('list',{status:'all',deleted:'only'})).length,1);
  await assert.rejects(service.call('note',{operation_id:'deleted-note',task_id:created.task.id,text:'No write'}),{code:'TASK_DELETED'});
  assert.deepEqual(await service.call('done',completion),original);
  await service.call('restore',{operation_id:'restore-task',task_id:created.task.id});
  assert.deepEqual(await service.call('delete',deleting),deleted);
  assert.equal((await service.call('show',{task_id:created.task.id})).task.deleted_at,null);
  const range={from:'2020-01-01',to:'2100-01-01',timezone:'Asia/Taipei'};
  assert.equal(await service.call('report_markdown',range),markdownReport(await service.call('report',range)));
});

test('explicit initialization accepts only empty directories and does not overwrite existing files',async t=>{
  const {directory}=fixture(t);
  const empty=join(directory,'new-ledger');mkdirSync(empty);
  assert.throws(()=>prepareDirectory({dataDir:empty}),{code:'NOT_INITIALIZED'});
  assert.deepEqual(readdirSync(empty),[]);
  assert.equal(prepareDirectory({dataDir:empty,initialize:true}).schema_version,3);
  const before=readFileSync(join(empty,'worklog.sqlite'));
  prepareDirectory({dataDir:empty,initialize:true});
  assert.deepEqual(readFileSync(join(empty,'worklog.sqlite')),before);
  const nonempty=join(directory,'nonempty');mkdirSync(nonempty);writeFileSync(join(nonempty,'keep.txt'),'Keep');
  assert.throws(()=>prepareDirectory({dataDir:nonempty,initialize:true}),{code:'DIRECTORY_NOT_EMPTY'});
  assert.deepEqual(readdirSync(nonempty),['keep.txt']);
});
