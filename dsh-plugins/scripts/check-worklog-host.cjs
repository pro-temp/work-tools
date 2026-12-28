const assert = require('node:assert/strict');
const { mountWindow, resolveAuthPeers } = require('./check-ui-connection.cjs');
const { createRequire, registerHooks } = require('node:module');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  const runtime = createRequire(pathToFileURL(join(process.argv[2], 'package.json')));
  const external = new Map(['@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/schemastery'].map(name => [name,pathToFileURL(runtime.resolve(name)).href]));
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(external.has(specifier) ? external.get(specifier) : specifier, context);
  } });
  const { Context } = runtime('@deepseek-ai/cordis');
  const { TypertRegistry } = runtime('@deepseek-ai/dsh-typert-registry');
  const { RemoteAccessService } = runtime('@deepseek-ai/dsh-api-remote-access');
  const { TypertGatewayService } = runtime('@deepseek-ai/dsh-api-gateway');
  const { Peer } = runtime('@deepseek-ai/dsh-client-connection');
  const { SystemPrompt } = runtime('@deepseek-ai/dsh-system-prompt');
  const { ToolRuntime } = runtime('@deepseek-ai/dsh-tools');
  const bundle = resolve(__dirname, '../worklog');
  const plugin = await import(pathToFileURL(join(bundle, 'index.mjs')));
  const { initialize, Store } = await import(pathToFileURL(join(bundle, 'core/storage.mjs')));
  const directory = mkdtempSync(join(tmpdir(), 'dsh-worklog-ui-check-'));
  const root = new Context();
  try {
    initialize(directory);
    await root.plugin(TypertRegistry);
    await root.plugin(RemoteAccessService);
    await root.plugin(TypertGatewayService);
    // No HTTP listener. DSH 0.3 admits the fixture through the actual Desktop provider.
    resolveAuthPeers(root, runtime);
    const browser = await mountWindow(root, runtime);
    if (SystemPrompt.inject?.includes('sessionProjections')) {
      await root.plugin(runtime('@deepseek-ai/dsh-session-data-persisted').default);
      await root.plugin(runtime('@deepseek-ai/dsh-session-projection').SessionProjectionRegistry);
    }
    await root.plugin(SystemPrompt);
    await root.plugin(ToolRuntime);
    if (root.tools.setRoot) await root.plugin(runtime('@deepseek-ai/dsh-tool-registry-native'));
    const visibleTools = () => root.tools.setRoot ? root.tools.getAll() : root.tools.schemas();
    const apiOwner = new Peer(root, { principal: { kind: 'owner' } });
    const guest = new Peer(root, { principal: { kind: 'worklog-test-guest' } });
    const config = { mode:'local',dataDir:directory,timezone:'Asia/Taipei' };
    const first = root.plugin(plugin, config);
    await first;
    const invoke=(method,args,peer=browser)=>root.typertGateway.invoke({namespace:'worklog',method,args,peer});
    const connection=await invoke('connect',{});
    assert.equal(connection.version, require('../worklog/package.json').version);
    assert.equal(connection.ready,true);
    assert.equal(connection.info.schema_version,3);
    assert.equal(visibleTools().some(tool=>tool.name.startsWith('worklog_')),false);
    await assert.rejects(invoke('connect',{},apiOwner),{code:'LOCAL_UI_REQUIRED'});
    if (browser !== root.connection.browserPeer) {
      await assert.rejects(invoke('connect', {}, root.connection.browserPeer), { code: 'LOCAL_UI_REQUIRED' });
    }
    root.connection.allowsRemoteAuthorities = true;
    await assert.rejects(invoke('connect', {}, browser), { code: 'LOCAL_UI_REQUIRED' });
    root.connection.allowsRemoteAuthorities = false;
    await assert.rejects(invoke('connect',{},guest),{code:'remote-access/denied'});
    await assert.rejects(root.worklog.connect(),{code:'SOURCE_FORBIDDEN'});
    const input={operation_id:'gateway-add',title:'Local UI fixture'};
    const args={binding:connection.binding,method:'add',params:input};
    const created=await invoke('request',args);
    assert.deepEqual(await invoke('request',args),created);
    const wire=await root.typertGateway.invokeRpc('worklog/request',{args:{...args,params:{...input,title:'Conflict'}}},new AbortController().signal,browser);
    assert.equal(wire.ok,false);assert.equal(wire.error.code,'OPERATION_CONFLICT');
    assert.deepEqual(wire.error.details, {});
    await assert.rejects(invoke('request',{...args,source:'ui'}),{code:'gateway/arguments-invalid'});
    await assert.rejects(invoke('request',{...args,binding:'old-binding'}),{code:'BINDING_CHANGED'});
    await assert.rejects(invoke('request',args,apiOwner),{code:'LOCAL_UI_REQUIRED'});
    for(const [method,params] of [['delete',{operation_id:'delete',task_id:created.task.id}],['restore',{operation_id:'restore',task_id:created.task.id}]]) await invoke('request',{...args,method,params});
    assert.equal((await invoke('request',{...args,method:'show',params:{task_id:created.task.id}})).activity.length,3);
    const oldLedger=root.worklog.ledger;
    const originalBackup=Store.prototype.backup;
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    Store.prototype.backup=async function(destination){started.resolve();await release.promise;return originalBackup.call(this,destination);};
    try{
      const backup=oldLedger.backup(join(directory,'before-unload.sqlite'));await started.promise;
      const accepted=oldLedger.call('note',{operation_id:'during-unload',task_id:created.task.id,text:'Accepted before draining'});
      let disposed=false;const disposal=Promise.resolve(first.dispose()).then(()=>{disposed=true;});
      await new Promise(resolve=>setImmediate(resolve));assert.equal(disposed,false);
      const deadline=setTimeout(()=>release.resolve(),2000);
      try{await assert.rejects(oldLedger.call('list',{}),{code:'SERVICE_CLOSED'});}finally{clearTimeout(deadline);release.resolve();}
      await Promise.all([backup,accepted,disposal]);
    }finally{release.resolve();Store.prototype.backup=originalBackup;}
    assert.equal(root.get('worklog'),undefined);
    const second=root.plugin(plugin,config);await second;
    await assert.rejects(invoke('request',args),{code:'BINDING_CHANGED'});
    await assert.rejects(oldLedger.call('list',{}),{code:'SERVICE_CLOSED'});
    assert.equal(visibleTools().some(tool=>tool.name.startsWith('worklog_')),false);
    await second.dispose();
    const legacy = join(directory, 'legacy');
    const { initializeFixture } = await import('../worklog/test/fixture-db.mjs');
    initializeFixture(legacy, 1);
    const upgrade = root.plugin(plugin, {...config, dataDir:legacy}); await upgrade;
    const beforeUpgrade = await invoke('connect', {});
    const legacyRequest = {binding:beforeUpgrade.binding,method:'add',params:{operation_id:'before-upgrade',title:'Legacy fixture'}};
    const legacyReceipt = await invoke('request',legacyRequest);
    await assert.rejects(invoke('migrate',{binding:beforeUpgrade.binding,input:{writersStopped:false}}),{code:'WRITERS_RUNNING'});
    const migrationStarted=Promise.withResolvers(),migrationRelease=Promise.withResolvers();
    Store.prototype.backup=async function(destination){migrationStarted.resolve();await migrationRelease.promise;return originalBackup.call(this,destination);};
    try {
      const migration=invoke('migrate',{binding:beforeUpgrade.binding,input:{writersStopped:true}});
      await migrationStarted.promise;
      const duringUpgrade=await invoke('connect',{});
      assert.equal(duringUpgrade.ready,false);
      await assert.rejects(invoke('migrate',{binding:duringUpgrade.binding,input:{writersStopped:true}}),{code:'MAINTENANCE_BUSY'});
      let settled=false;
      const disposal=Promise.resolve(upgrade.dispose()).then(()=>{settled=true;});
      await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
      migrationRelease.resolve();
      const result=await migration;
      assert.equal(result.schema_version,3);assert.notEqual(result.backup,null);
      await disposal;assert.equal(root.get('worklog'),undefined);
    } finally { migrationRelease.resolve();Store.prototype.backup=originalBackup; }
    const upgraded=root.plugin(plugin,{...config,dataDir:legacy});await upgraded;
    const afterUpgrade=await invoke('connect',{});
    assert.equal(afterUpgrade.info.schema_version,3);
    assert.deepEqual(await invoke('request',{...legacyRequest,binding:afterUpgrade.binding}),legacyReceipt);
    await upgraded.dispose();
    const unbound=root.plugin(plugin,{mode:'local',dataDir:'',timezone:'Asia/Taipei'});await unbound;
    assert.equal((await invoke('connect',{})).ready,false);
    await unbound.dispose();
    console.log(JSON.stringify({status:'passed',node:process.versions.node,sqlite:process.versions.sqlite,electron:process.versions.electron,checks:['native Cordis/Gateway/Connection load','browser-only access; API owner and guest rejected','no model tools','original receipts and errors','delete/restore','binding invalidation','async backup drain','migration confirmation, receipts and unload settlement','unbound setup']},null,2));
  }finally{
    await root.fiber.dispose();hook.deregister();
    const actual=realpathSync(directory);assert.equal(dirname(actual),realpathSync(tmpdir()));assert.ok(basename(actual).startsWith('dsh-worklog-ui-check-'));
    rmSync(actual,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
