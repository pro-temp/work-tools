window.__ModuleLoader__.load({
  id: '@local/dsh-worklog',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    function dateInZone(timezone, instant = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(instant).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDays(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function periodRange(today, period, offset = 0) {
  const date = new Date(`${today}T12:00:00Z`);
  if (period === 'week' || period === 'last-week') {
    const from = addDays(today, -((date.getUTCDay() + 6) % 7) + 7 * (offset - (period === 'last-week' ? 1 : 0)));
    return { from, to: addDays(from, 7) };
  }
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + offset - (period === 'last-month' ? 1 : 0));
  const from = date.toISOString().slice(0, 10);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return { from, to: date.toISOString().slice(0, 10) };
}

function editChanges(task, title, project) {
  const changes = {};
  if (title.trim() !== task.title) changes.title = title;
  const nextProject = project.trim() === '' ? null : project.trim();
  if (nextProject !== task.project) changes.project = nextProject;
  return changes;
}

function quickEntry(title, project) {
  const match = /^(.*?)\s+#([^#]+)$/.exec(title);
  if (project.trim() === '' && match !== null && match[1].trim() !== '') return { title: match[1].trim(), project: match[2].trim() };
  return { title: title.trim(), project: project.trim() === '' ? null : project.trim() };
}

function activityCycles(activity) {
  const cycles = [];
  for (const event of [...activity].sort((a, b) => a.seq - b.seq)) {
    if (cycles.length === 0 || event.kind === 'reopened') cycles.push({ number: cycles.length + 1, events: [] });
    cycles[cycles.length - 1].events.push(event);
  }
  return cycles.reverse().map(cycle => ({ ...cycle, events: cycle.events.reverse() }));
}

// Historical Todoist source JSON has optional fields and more than one comment shape.
function archivedSource(activity) {
  const event = activity.find(item => item.kind === 'created' && Object.hasOwn(item.payload, 'source_task'));
  if (event === undefined) return null;
  const source = event.payload.source_task;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return null;
  return {
    raw: source,
    description: typeof source.description === 'string' ? source.description : null,
    comments: (Array.isArray(source.comments) ? source.comments : []).flatMap(comment => {
      if (comment === null || typeof comment !== 'object') return [];
      if (typeof comment.content === 'string') return [comment.content];
      return typeof comment.text === 'string' ? [comment.text] : [];
    }),
  };
}

function errorKey(code) {
  const keys = {
    DATABASE_BUSY: 'errorBusy', INVALID_INPUT: 'errorInput', OPERATION_CONFLICT: 'errorConflict',
    CLOCK_ROLLBACK: 'errorClock', TASK_DELETED: 'errorDeleted', NOT_INITIALIZED: 'errorNotInitialized',
    NOT_CONNECTED: 'errorNotConnected', DIRECTORY_NOT_EMPTY: 'errorNotEmpty', INVALID_PATH: 'errorPath',
    BINDING_CHANGED: 'errorBinding', SERVICE_CLOSED: 'errorBinding', RESULT_UNCONFIRMED: 'errorUnconfirmed',
    MIGRATION_REQUIRED: 'errorMigration', LOCAL_UI_REQUIRED: 'errorLocal', SOURCE_FORBIDDEN: 'errorLocal',
  };
  return Object.hasOwn(keys, code) ? keys[code] : 'errorGeneric';
}

// Window-local pending requests outlive a panel unmount, but never enter browser storage or a session.
function createRequestController(rpc, uuid) {
  let snapshot = { pending: null, sending: false, error: null, receipt: null, revision: 0 };
  const listeners = new Set();
  let active = true;
  const publish = next => {
    if (!active) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };
  const send = async request => {
    if (snapshot.sending || (snapshot.pending !== null && snapshot.pending !== request)) throw new Error('Resolve the pending request first.');
    publish({ pending: request, sending: true, error: null });
    try {
      const receipt = await rpc('request', request);
      publish({ pending: null, receipt, revision: snapshot.revision + 1 });
      return receipt;
    } catch (error) {
      publish({ error, revision: snapshot.revision + 1 });
      return null;
    } finally { publish({ sending: false }); }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    write(binding, method, input) { return send({ binding, method, params: { ...structuredClone(input), operation_id: uuid() } }); },
    retry() { return send(snapshot.pending); },
    acknowledge() {
      if (snapshot.sending) throw new Error('A request is still running.');
      publish({ pending: null, error: null, revision: snapshot.revision + 1 });
    },
    dispose() { active = false; listeners.clear(); },
  };
}

    const zh = {
      title: 'Worklog 工作台账', subtitle: '任务、成果与工作记录', local: '仅本地界面', synthetic: '合成数据',
      today: '今天', active: '进行中', completed: '已完成', all: '全部任务', trash: '回收站', report: '报告', projects: '项目', noProject: '无项目',
      refresh: '刷新', settings: '设置与数据', search: '搜索', searchHint: '搜索任务标题或项目', searchLimit: '最多显示 200 条结果，可缩小搜索范围。',
      loading: '正在读取台账…', empty: '当前没有任务', selectTask: '选择任务查看详情', close: '关闭', cancel: '取消', save: '保存', confirm: '确认',
      quick: '快速添加', titleField: '任务标题', project: '项目', quickHint: '输入任务标题，也可使用 #项目', add: '添加任务', edit: '编辑任务',
      note: '工作记录', noteText: '记录本次实际工作', done: '完成任务', reopen: '重新打开', outcome: '实际成果', validation: '验证结果',
      not_run: '– 未验证', passed: '✓ 验证通过', failed: '✕ 验证失败', validationNote: '验证说明', evidence: '证据', addEvidence: '添加证据', remove: '移除',
      artifact: '产物', command: '命令', commit: '提交', deployment: '部署', url: '链接', other: '其他', evidenceText: '证据文本（不打开、不执行）',
      delete: '移入回收站', restore: '恢复任务', deleteTitle: '将任务移入回收站？', deleteHelp: '任务、历史和原操作收据都会保留，可随时恢复。', reason: '删除原因（可留空）',
      deleted: '已删除 · 只读', history: '历史与完成周期', cycle: '周期', raw: '原始记录', receipt: '最近操作的原始收据', receiptHelp: '收据记录原操作结果；当前状态以任务详情为准。',
      pending: '写入尚待处理', pendingHelp: '原操作 ID、内容和数据库绑定已保留。切换面板不会丢失此请求。', retry: '重试原请求', acknowledge: '我已核对台账，结束重试', acknowledgeHelp: '结束重试不会撤销可能已提交的操作。请先刷新并核对当前台账。',
      week: '本周', 'last-week': '上周', month: '本月', 'last-month': '上月', custom: '自定义', from: '开始日期（包含）', to: '结束日期（不含）', previous: '上一期', next: '下一期', copyMarkdown: '复制 Markdown', copied: '已复制报告 Markdown',
      completionCount: '完成事件', effectiveCount: '有效成果', reopenedCount: '重新打开', effective: '有效成果', completions: '全部完成事件', notes: '工作记录', cutoffDeleted: '截止时已删除', noRecords: '此区间没有记录',
      dataDir: '数据目录', chooseDir: '选择文件夹', timezone: '报告时区（IANA）', connect: '打开此台账', initialize: '初始化空目录并打开', setup: '打开你的本地台账', setupHelp: '选择已有 worklog.sqlite 所在目录，或在空目录中初始化。不会覆盖现有数据库。',
      initTitle: '初始化这个空目录？', initHelp: '仅创建新的空台账。目录必须为空；已有数据库不会被覆盖。', directorySaved: '数据目录与时区已保存',
      backups: '备份', createBackup: '创建一致性备份', refreshBackups: '刷新备份列表', backupEmpty: '尚无备份', backupCreated: '备份已保存', deleteBackup: '删除备份', deleteBackupTitle: '永久删除此备份？', deleteBackupHelp: '仅删除这个备份文件，不影响当前台账。此操作无法撤销。',
      restoreBackup: '恢复到新目录', restoreBackupTitle: '将备份恢复到空目录', restoreBackupHelp: '目标必须是已有的空目录；当前台账不会被覆盖。恢复后可选择打开该目录。', destination: '目标空目录', restored: '备份已恢复到新目录',
      export: '导出完整 JSON', exportHelp: '保留任务、活动、原收据与既有 Todoist 来源归档。JSON 导出不用于数据库恢复。', exported: '完整 JSON 已保存',
      migrate: '升级数据库', migrateTitle: '升级至 schema v3？', migrateHelp: '升级前自动创建一致性备份。必须先关闭原 Worklog 桌面及所有其他写入进程；普通打开和写入不会自动升级。', writersStopped: '我已关闭所有其他 Worklog 写入进程', migrated: '数据库升级已完成', currentSchema: '当前数据库版本',
      created: '创建任务', edited: '编辑任务', reopened: '重新打开', work_note: '工作记录', done_noop: '重复完成（状态未变）', reopen_noop: '重复重开（状态未变）', restoredEvent: '恢复任务', deletedEvent: '删除任务', delete_noop: '重复删除（状态未变）', restore_noop: '重复恢复（状态未变）',
      sortCreated: '按创建时间', sortUpdated: '按更新时间', more: '显示更多', currentState: '当前状态', schema: '数据库版本', version: '插件版本', pathHint: '输入本机绝对路径',
      errorBusy: '数据库正被其他进程写入，可以用原请求重试。', errorInput: '请检查必填字段、日期和文本内容。', errorConflict: '操作 ID 已用于其他内容，未执行本次请求。', errorClock: '系统时间早于台账最近记录，请校准时间后重试。', errorDeleted: '任务已删除，恢复后才能继续写入。', errorNotInitialized: '目录中还没有台账，可确认初始化或选择其他目录。', errorNotConnected: '请先打开一个本地台账。', errorNotEmpty: '目标目录不是空目录，未覆盖任何文件。', errorPath: '请选择已有的本机目录，不能使用网络路径或链接。', errorBinding: '台账绑定已变化，请刷新核对；旧请求不会自动转到新台账。', errorUnconfirmed: '结果未确认，请保留原请求并核对台账。', errorMigration: '此操作需要 schema v3，请在设置中显式升级。', errorLocal: '台账只允许本机 DSH 用户界面访问。', errorGeneric: '操作未完成，请查看错误信息。',
    };
    const en = {
      title:'Worklog',subtitle:'Tasks, outcomes and work notes',local:'Local UI only',synthetic:'Synthetic data',today:'Today',active:'Active',completed:'Completed',all:'All tasks',trash:'Trash',report:'Reports',projects:'Projects',noProject:'No project',refresh:'Refresh',settings:'Settings and data',search:'Search',searchHint:'Search task titles or projects',searchLimit:'Up to 200 results; narrow the query if needed.',loading:'Reading the ledger…',empty:'No tasks to show',selectTask:'Select a task to view details',close:'Close',cancel:'Cancel',save:'Save',confirm:'Confirm',quick:'Quick add',titleField:'Task title',project:'Project',quickHint:'Task title, optionally followed by #project',add:'Add task',edit:'Edit task',note:'Work note',noteText:'Describe the actual work',done:'Complete task',reopen:'Reopen',outcome:'Actual outcome',validation:'Validation',not_run:'– Not run',passed:'✓ Passed',failed:'✕ Failed',validationNote:'Validation note',evidence:'Evidence',addEvidence:'Add evidence',remove:'Remove',artifact:'Artifact',command:'Command',commit:'Commit',deployment:'Deployment',url:'URL',other:'Other',evidenceText:'Evidence text (never opened or executed)',delete:'Move to trash',restore:'Restore task',deleteTitle:'Move this task to trash?',deleteHelp:'The task, history and original receipts remain available for restoration.',reason:'Reason (optional)',deleted:'Deleted · read only',history:'History and completion cycles',cycle:'Cycle',raw:'Original record',receipt:'Latest original receipt',receiptHelp:'A receipt records the original result. Details show current state.',pending:'Write request pending',pendingHelp:'The original operation ID, content and database binding remain in this window across panel changes.',retry:'Retry original request',acknowledge:'I checked the ledger; stop retrying',acknowledgeHelp:'Stopping retries does not undo a possibly committed operation. Refresh and check the ledger first.',week:'This week','last-week':'Last week',month:'This month','last-month':'Last month',custom:'Custom',from:'Start date (inclusive)',to:'End date (exclusive)',previous:'Previous period',next:'Next period',copyMarkdown:'Copy Markdown',copied:'Report Markdown copied',completionCount:'Completion events',effectiveCount:'Effective outcomes',reopenedCount:'Reopened',effective:'Effective outcomes',completions:'All completion events',notes:'Work notes',cutoffDeleted:'Deleted at cutoff',noRecords:'No records in this period',dataDir:'Data directory',chooseDir:'Choose folder',timezone:'Report timezone (IANA)',connect:'Open this ledger',initialize:'Initialize empty directory and open',setup:'Open your local ledger',setupHelp:'Select a directory containing worklog.sqlite, or initialize an empty directory. Existing databases are never overwritten.',initTitle:'Initialize this empty directory?',initHelp:'Creates a new empty ledger only. Existing databases are not overwritten.',directorySaved:'Directory and timezone saved',backups:'Backups',createBackup:'Create consistent backup',refreshBackups:'Refresh backups',backupEmpty:'No backups yet',backupCreated:'Backup saved',deleteBackup:'Delete backup',deleteBackupTitle:'Permanently delete this backup?',deleteBackupHelp:'Only this backup file is removed. The current ledger is unaffected. This cannot be undone.',restoreBackup:'Restore to a new directory',restoreBackupTitle:'Restore backup into an empty directory',restoreBackupHelp:'The destination must be an existing empty directory. The current ledger is never overwritten. Open the restored directory afterward if desired.',destination:'Empty destination directory',restored:'Backup restored to the new directory',export:'Export complete JSON',exportHelp:'Includes tasks, activities, original receipts and existing Todoist source archives. JSON export is not a database restore format.',exported:'Complete JSON saved',migrate:'Upgrade database',migrateTitle:'Upgrade to schema v3?',migrateHelp:'Creates a consistent backup first. Close the original Worklog desktop and all other writers. Ordinary reads and writes never upgrade automatically.',writersStopped:'I closed all other Worklog writers',migrated:'Database upgrade completed',currentSchema:'Current database version',created:'Task created',edited:'Task edited',reopened:'Reopened',work_note:'Work note',done_noop:'Repeated completion (unchanged)',reopen_noop:'Repeated reopen (unchanged)',restoredEvent:'Task restored',deletedEvent:'Task deleted',delete_noop:'Repeated deletion (unchanged)',restore_noop:'Repeated restoration (unchanged)',sortCreated:'Created time',sortUpdated:'Updated time',more:'Show more',currentState:'Current state',schema:'Database schema',version:'Plugin version',pathHint:'Enter an absolute local path',errorBusy:'The database is busy. Retry the original request.',errorInput:'Check required fields, dates and text.',errorConflict:'This operation ID was used for different content.',errorClock:'The system clock is earlier than the latest ledger event.',errorDeleted:'Restore this task before writing to it.',errorNotInitialized:'No ledger exists here. Initialize explicitly or choose another directory.',errorNotConnected:'Open a local ledger first.',errorNotEmpty:'The destination is not empty. No files were overwritten.',errorPath:'Choose an existing local directory, not a network path or link.',errorBinding:'The ledger binding changed. Refresh and inspect before a new request.',errorUnconfirmed:'Result unconfirmed. Retain the original request and inspect the ledger.',errorMigration:'This operation requires schema v3. Upgrade explicitly in settings.',errorLocal:'Only the local authenticated DSH UI can access the ledger.',errorGeneric:'The operation did not complete. See the error details.',
    };
    Object.assign(zh, {sourceArchive:'Todoist 来源归档（只读）',sourceDescription:'源描述',sourceComments:'源评论',sourceNotice:'保留原始来源，不推断缺失的历史或验证结果。',createdAt:'创建时间',updatedAt:'更新时间',taskId:'任务 ID',projectChanged:'项目改为',imported:'导入记录 · 历史不完整',dateRange:'当地日期'});
    Object.assign(en, {sourceArchive:'Todoist source archive (read only)',sourceDescription:'Original description',sourceComments:'Original comments',sourceNotice:'Retained source data; missing history and validation are never inferred.',createdAt:'Created',updatedAt:'Updated',taskId:'Task ID',projectChanged:'Project changed to',imported:'Imported · incomplete history',dateRange:'Local date'});
    const css = `
      .wl{height:100%;overflow:auto;box-sizing:border-box;padding:24px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font:inherit}.wl *{box-sizing:border-box}.wl h1{font-size:23px;margin:0}.wl h2{font-size:16px;margin:0 0 14px}.wl h3{font-size:14px;margin:18px 0 10px}.wl p{line-height:1.6}.wl button,.wl input,.wl textarea,.wl select{font:inherit;color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px 10px;min-width:0}.wl button{cursor:pointer}.wl button:hover{background:var(--dsw-alias-interactive-bg-hover)}.wl button:disabled{opacity:.5;cursor:default}.wl :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.wl textarea{min-height:90px;resize:vertical;width:100%}.wl label{display:grid;gap:6px;font-size:13px}.wl fieldset{border:0;margin:0;padding:0;min-width:0}.wl input{width:100%}.wl input[type=checkbox]{width:auto}.wl .wl-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}.wl .wl-danger{color:var(--dsw-alias-state-error-primary)}.wl-head,.wl-bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.wl-head{justify-content:space-between;margin-bottom:22px}.wl-muted{color:var(--dsw-alias-label-secondary);font-size:12px}.wl-badge{display:inline-flex;padding:4px 8px;border-radius:6px;font-size:11px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}.wl-grid{display:grid;grid-template-columns:140px minmax(260px,1fr) minmax(280px,1fr);gap:18px;align-items:start}.wl-nav{display:grid;gap:4px;position:sticky;top:0}.wl-nav button{text-align:left;border-color:transparent;background:transparent}.wl-nav button[aria-current=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-brand-primary)}.wl-project{display:flex;justify-content:space-between;gap:6px;overflow-wrap:anywhere}.wl-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px;background:var(--dsw-alias-bg-layer-2);margin-bottom:14px}.wl-stack{display:grid;gap:12px}.wl-quick{display:grid;grid-template-columns:minmax(160px,1fr) 140px auto;gap:8px;margin-bottom:18px}.wl-row{display:block;width:100%;text-align:start;margin:0 0 7px;padding:12px!important;overflow-wrap:anywhere}.wl-row[aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-3)}.wl-row small{display:block;margin-top:6px}.wl-error{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-state-error-primary);font-size:13px}.wl-notice{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-state-success-primary);font-size:13px}.wl pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:320px;overflow:auto;font-size:12px}.wl-code{overflow-wrap:anywhere;font-size:12px}.wl-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0}.wl-stat{padding:12px;background:var(--dsw-alias-bg-layer-3);border-radius:8px}.wl-stat strong{display:block;font-size:24px;margin-top:8px}.wl-report{grid-column:2/-1}.wl-event{padding:10px 0;border-top:1px solid var(--dsw-alias-border-l1)}.wl-event p{margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere}.wl-evidence{display:grid;grid-template-columns:100px minmax(120px,1fr) auto;gap:6px}.wl-dialog{width:min(580px,90vw);max-height:85vh;overflow:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:24px}.wl-dialog::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 30%,transparent)}.wl-dialog .wl-bar{justify-content:flex-end;margin-top:20px}.wl-backup{display:flex;gap:8px;align-items:center;justify-content:space-between;border-top:1px solid var(--dsw-alias-border-l1);padding:12px 0}.wl-backup code{overflow-wrap:anywhere}.wl-search{display:flex;gap:8px}.wl-search input{min-width:180px}.wl-setting-grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}.wl hr{border:0;border-top:1px solid var(--dsw-alias-border-l2);margin:18px 0}
      .wl .wl-primary:hover{background:var(--dsw-alias-button-primary-hover)}
      .wl-search button,.wl-backup button{flex-shrink:0;white-space:nowrap}.wl-search input{flex:1;width:0;min-width:0}.wl-backup>div:first-child{min-width:0}
      @media(max-width:1100px){.wl-grid{grid-template-columns:130px minmax(0,1fr)}.wl-detail{grid-column:2}.wl-report{grid-column:2}.wl-setting-grid{grid-template-columns:1fr}}@media(max-width:760px){.wl{padding:14px}.wl-grid{display:block}.wl-nav{position:static;display:flex;flex-wrap:wrap;margin-bottom:14px}.wl-nav h3,.wl-nav .wl-projects{display:none}.wl-quick{grid-template-columns:1fr}.wl-search input{min-width:0}}
    `;

    function Dialog({ t, title, children, onClose, onSubmit, busy }) {
      const ref = React.useRef(null);
      React.useEffect(() => { const element = ref.current; element.showModal(); return () => element.close(); }, []);
      return h('dialog', { ref, className:'wl-dialog', onCancel:event => { event.preventDefault(); if (!busy) onClose(); }, 'aria-label':t(title) },
        h('h2', null, t(title)), h('form', { onSubmit:event => { event.preventDefault(); onSubmit(new FormData(event.currentTarget)); } }, children,
          h('div',{className:'wl-bar'},h('button',{type:'button',disabled:busy,onClick:onClose},t('cancel')),h('button',{type:'submit',className:'wl-primary',disabled:busy},t('confirm')))));
    }

    function TaskEditor({ t, editor, onSubmit, onClose, busy }) {
      const [validation, setValidation] = React.useState('not_run');
      const [evidence, setEvidence] = React.useState([]);
      return h('div',{className:'wl-card'},h('h2',null,t(editor.mode)),h('form',{onSubmit:event=>{event.preventDefault();onSubmit(new FormData(event.currentTarget),evidence);}},
        h('fieldset',{disabled:busy,className:'wl-stack'},
          editor.mode === 'edit' ? h(React.Fragment,null,
            h('label',null,t('titleField'),h('input',{name:'title',required:true,defaultValue:editor.task.title})),
            h('label',null,t('project'),h('input',{name:'project',list:'wl-project-options',defaultValue:editor.task.project===null?'':editor.task.project}))) :
            h(React.Fragment,null,h('label',null,t(editor.mode==='done'?'outcome':'noteText'),h('textarea',{name:'text',required:true})),
              editor.mode==='done' && h(React.Fragment,null,
                h('label',null,t('validation'),h('select',{name:'validation',value:validation,onChange:event=>setValidation(event.target.value)},['not_run','passed','failed'].map(value=>h('option',{key:value,value},t(value))))),
                h('label',null,t('validationNote'),h('textarea',{name:'validation_note',required:validation!=='not_run'}))),
              h('div',{className:'wl-stack'},h('h3',null,t('evidence')),evidence.map((item,index)=>h('div',{className:'wl-evidence',key:index},
                h('select',{'aria-label':`${t('evidence')} ${index+1}`,value:item.kind,onChange:event=>setEvidence(items=>items.map((value,i)=>i===index?{...value,kind:event.target.value}:value))},['artifact','command','commit','deployment','url','other'].map(kind=>h('option',{key:kind,value:kind},t(kind)))),
                h('input',{required:true,'aria-label':t('evidenceText'),placeholder:t('evidenceText'),value:item.value,onChange:event=>setEvidence(items=>items.map((value,i)=>i===index?{...value,value:event.target.value}:value))}),
                h('button',{type:'button',onClick:()=>setEvidence(items=>items.filter((_value,i)=>i!==index))},t('remove')))),
                h('button',{type:'button',disabled:evidence.length>=100,onClick:()=>setEvidence(items=>[...items,{kind:'artifact',value:''}])},t('addEvidence')))),
          h('div',{className:'wl-bar'},h('button',{type:'submit',className:'wl-primary'},t('save')),h('button',{type:'button',onClick:onClose},t('cancel'))))));
    }

    function WorklogPage({ t, rpc, controller, onReset }) {
      const writes = React.useSyncExternalStore(controller.subscribe,controller.getSnapshot);
      const [connection,setConnection] = React.useState(null);
      const [view,setView] = React.useState('settings');
      const [project,setProject] = React.useState(null);
      const [tasks,setTasks] = React.useState([]);
      const [projects,setProjects] = React.useState([]);
      const [report,setReport] = React.useState(null);
      const [selected,setSelected] = React.useState(null);
      const [detail,setDetail] = React.useState(null);
      const [editor,setEditor] = React.useState(null);
      const [loading,setLoading] = React.useState(true);
      const [refresh,setRefresh] = React.useState(0);
      const [search,setSearch] = React.useState('');
      const [period,setPeriod] = React.useState('week');
      const [offset,setOffset] = React.useState(0);
      const [from,setFrom] = React.useState(dateInZone('Asia/Taipei'));
      const [to,setTo] = React.useState(addDays(dateInZone('Asia/Taipei'),1));
      const [sort,setSort] = React.useState('created');
      const [limit,setLimit] = React.useState(200);
      const [error,setError] = React.useState(null);
      const [notice,setNotice] = React.useState('');
      const [busy,setBusy] = React.useState(false);
      const [modal,setModal] = React.useState(null);
      const [backups,setBackups] = React.useState(null);
      const [dataDir,setDataDir] = React.useState('');
      const [zone,setZone] = React.useState('Asia/Taipei');
      const [quick,setQuick] = React.useState('');
      const [quickProject,setQuickProject] = React.useState('');
      const [focusTarget,setFocusTarget] = React.useState(null);
      const quickRef = React.useRef(null);
      const searchRef = React.useRef(null);
      const ready = connection!==null && connection.ready;
      const source = detail===null ? null : archivedSource(detail.activity);
      const locked = busy || writes.sending || writes.pending!==null;
      const reload = () => setRefresh(value=>value+1);
      const message = failure => `${t(errorKey(failure.code))}\n${failure.message} [${failure.code}]`;
      const time = value => h('time',{dateTime:value,title:value},new Intl.DateTimeFormat(undefined,{timeZone:connection===null?'Asia/Taipei':connection.timezone,dateStyle:'medium',timeStyle:'short'}).format(new Date(value)));
      const navigate = (next,nextProject=null) => {setView(next);setProject(nextProject);setLimit(200);setEditor(null);setNotice('');};

      React.useEffect(()=>{
        const reset=()=>setRefresh(value=>value+1);
        const release=onReset(reset);
        const key=event=>{
          if(ready&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'){event.preventDefault();setView('all');setFocusTarget('search');return;}
          if(['INPUT','TEXTAREA','SELECT'].includes(event.target.tagName)||modal!==null)return;
          if(ready&&event.key.toLowerCase()==='q'){event.preventDefault();setView('all');setFocusTarget('quick');}
          if(detail!==null&&!locked&&detail.task.deleted_at===null&&view!=='settings'&&view!=='report'){
            const shortcut={e:'edit',n:'note',d:'done'}[event.key.toLowerCase()];
            if(shortcut!==undefined&&(shortcut!=='done'||detail.task.status==='active')){event.preventDefault();setEditor({mode:shortcut,task:structuredClone(detail.task)});}
            if(event.key.toLowerCase()==='r'&&detail.task.status==='completed'){event.preventDefault();write('reopen',{task_id:detail.task.id});}
          }
          if(event.key==='Escape'){setSelected(null);setEditor(null);}
        };
        window.addEventListener('focus',reset);window.addEventListener('keydown',key);
        return()=>{release();window.removeEventListener('focus',reset);window.removeEventListener('keydown',key);};
      },[onReset,modal,ready,detail,locked,view,connection]);
      React.useEffect(()=>{
        if(focusTarget===null)return;
        const element=focusTarget==='search'?searchRef.current:quickRef.current;
        if(element!==null){element.focus();setFocusTarget(null);}
      },[focusTarget,view,ready]);

      React.useEffect(()=>{
        let active=true,timer;
        const cancellation=new AbortController();
        setLoading(true);setError(null);
        async function load(){
          try{
            const current=await rpc('connect',{},cancellation.signal);
            if(!active)return;
            setConnection(current);setDataDir(current.data_dir);setZone(current.timezone);
            if(!current.ready){setTasks([]);setProjects([]);setReport(null);setDetail(null);setLoading(false);return;}
            const params=view==='project'?{status:'all',project}:view==='trash'?{status:'all',deleted:'only'}:{status:view==='active'||view==='today'?'active':view==='completed'?'completed':'all'};
            const call=(method,params)=>rpc('request',{binding:current.binding,method,params},cancellation.signal);
            const range=view==='today'?{from:dateInZone(current.timezone),to:addDays(dateInZone(current.timezone),1)}:period==='custom'?{from,to}:periodRange(dateInZone(current.timezone),period,offset);
            const [rows,groups,summary,files]=await Promise.all([
              ['report','settings'].includes(view)?Promise.resolve([]):call(view==='search'?'search':'list',view==='search'?{query:search,status:'all',limit:200}:params),
              view==='settings'?Promise.resolve([]):call('projects',{}), ['today','report'].includes(view)?call('report',{...range,timezone:current.timezone}):Promise.resolve(null),
              view==='settings'?call('backups',{}):Promise.resolve(null),
            ]);
            if(!active)return;
            setTasks(rows);setProjects(groups);setReport(summary);setBackups(files);setLoading(false);
            async function observe(){
              try{
                const revision=await rpc('revision',{binding:current.binding},cancellation.signal);
                if(!active)return;
                if(revision!==current.info.revision){setRefresh(value=>value+1);return;}
                timer=setTimeout(observe,1500);
              }catch(failure){if(active)setError(failure);}
            }
            await observe();
          }catch(failure){if(active){setError(failure);setLoading(false);}}
        }
        load();
        return()=>{active=false;cancellation.abort();clearTimeout(timer);};
      },[rpc,view,project,search,period,offset,from,to,refresh,writes.revision]);

      const binding=connection===null?null:connection.binding;
      React.useEffect(()=>{
        let active=true;const cancellation=new AbortController();
        if(selected===null||!ready){setDetail(null);return()=>cancellation.abort();}
        rpc('request',{binding,method:'show',params:{task_id:selected}},cancellation.signal).then(value=>{if(active)setDetail(value);},failure=>{if(active){setError(failure);setDetail(null);}});
        return()=>{active=false;cancellation.abort();};
      },[rpc,binding,ready,selected,refresh,writes.revision]);

      async function write(method,params){
        const result=await controller.write(connection.binding,method,params);
        if(result!==null){setSelected(result.task.id);setEditor(null);if(method==='add'){setQuick('');setQuickProject('');}}
      }
      async function action(work,success){
        setBusy(true);setError(null);setNotice('');
        try{const result=await work();setNotice(success(result));reload();return result;}
        catch(failure){setError(failure);return null;}
        finally{setBusy(false);}
      }
      const request=(method,params={})=>rpc('request',{binding:connection.binding,method,params});
      async function configure(initialize){
        const result=await action(()=>rpc('configure',{binding:connection.binding,input:{dataDir,timezone:zone,...(initialize?{initialize:true}:{})}}),()=>t('directorySaved'));
        if(result!==null){setSelected(null);setDetail(null);setView('settings');setModal(null);}
      }
      async function saveEditor(form,evidence){
        if(editor.mode==='edit'){
          const changes=editChanges(editor.task,form.get('title'),form.get('project'));
          if(Object.keys(changes).length===0){setEditor(null);return;}
          await write('edit',{task_id:editor.task.id,...changes});return;
        }
        const text=form.get('text');
        await write(editor.mode,{task_id:editor.task.id,evidence,...(editor.mode==='note'?{text}:{outcome:text,validation:form.get('validation'),validation_note:form.get('validation_note')||null})});
      }
      const btn=(key,onClick,options={})=>h('button',{type:'button',onClick,...options},t(key));
      const evidenceView=items=>h('div',{className:'wl-stack'},items.map((item,index)=>h('div',{key:index,className:'wl-code'},h('span',{className:'wl-badge'},t(item.kind)),' ',h('code',null,item.value))));
      const recordView=(item,note=false)=>h('article',{className:'wl-event',key:item.seq},h('div',{className:'wl-bar'},h('button',{type:'button',onClick:()=>{setSelected(item.task_id);setView('all');}},item.title),h('span',{className:'wl-muted'},time(item.occurred_at))),h('p',null,note?item.text:item.outcome),!note&&h('span',{className:'wl-badge'},t(item.validation)),!note&&item.validation_note!==null&&h('p',null,item.validation_note),item.deleted_at_end!==null&&h('span',{className:'wl-badge'},t('cutoffDeleted')),evidenceView(item.evidence));
      const renderReport=()=>report===null?null:h(React.Fragment,null,
        h('div',{className:'wl-stats'},[['completionCount',report.completion_event_count],['effectiveCount',report.effective_outcome_count],['reopenedCount',report.reopened_event_count]].map(([key,value])=>h('div',{className:'wl-stat',key},h('span',{className:'wl-muted'},t(key)),h('strong',null,value)))),
        h('p',{className:'wl-muted'},`${report.range.from} ≤ ${t('dateRange')} < ${report.range.to} · ${report.range.timezone}`),
        Object.hasOwn(report,'history_notice')&&h('p',{className:'wl-muted'},`${t('imported')} · ${t('sourceNotice')}`),
        h('div',{className:'wl-bar'},['passed','failed','not_run'].map(key=>h('span',{className:'wl-badge',key},`${t(key)} ${report.effective_validation_counts[key]}`))),
        h('h3',null,t('effective')),report.effective_outcomes.length===0?h('p',{className:'wl-muted'},t('noRecords')):report.effective_outcomes.map(item=>recordView(item)),
        h('details',null,h('summary',null,`${t('completions')} (${report.completion_events.length})`),report.completion_events.map(item=>recordView(item))),
        h('h3',null,t('notes')),report.work_notes.length===0?h('p',{className:'wl-muted'},t('noRecords')):report.work_notes.map(item=>recordView(item,true)),
        h('details',null,h('summary',null,`${t('report')} · ${t('raw')}`),h('pre',null,JSON.stringify(report,null,2))));

      const renderSettings=()=>h('div',{className:'wl-setting-grid'},
        h('div',{className:'wl-card'},h('h2',null,t(ready?'dataDir':'setup')),h('p',{className:'wl-muted'},t('setupHelp')),
          h('form',{className:'wl-stack',onSubmit:event=>{event.preventDefault();configure(false);}},
            h('label',null,t('dataDir'),h('input',{required:true,value:dataDir,placeholder:t('pathHint'),onChange:event=>setDataDir(event.target.value)})),
            connection!==null&&connection.canPickDirectory&&btn('chooseDir',()=>action(()=>rpc('pickDirectory',{binding:connection.binding}),path=>{if(path!==null)setDataDir(path);return ''; }),{disabled:locked}),
            h('label',null,t('timezone'),h('input',{required:true,value:zone,onChange:event=>setZone(event.target.value)})),
            h('div',{className:'wl-bar'},h('button',{type:'submit',className:'wl-primary',disabled:locked||connection===null||!connection.configurable},t('connect')),btn('initialize',()=>setModal({kind:'initialize'}),{disabled:locked||connection===null||!connection.configurable}))),
          ready&&h('p',{className:'wl-muted'},`${t('schema')}: ${connection.info.schema_version} · ${t('version')}: ${connection.version}`),
          ready&&connection.info.schema_version<3&&btn('migrate',()=>setModal({kind:'migrate'}),{disabled:locked})),
        ready&&h('div',null,
          h('div',{className:'wl-card'},h('h2',null,t('backups')),h('div',{className:'wl-bar'},btn('createBackup',()=>action(()=>request('backup'),result=>`${t('backupCreated')}\n${result.destination}`),{disabled:locked}),btn('refreshBackups',reload,{disabled:busy})),
            backups===null?h('p',null,t('loading')):backups.items.length===0?h('p',{className:'wl-muted'},t('backupEmpty')):backups.items.map(file=>h('div',{className:'wl-backup',key:file.name},
              h('div',null,h('code',null,file.name),h('p',{className:'wl-muted'},`${(file.bytes/1024).toFixed(1)} KB`)),h('div',{className:'wl-stack'},btn('restoreBackup',()=>setModal({kind:'restore_backup',name:file.name}),{disabled:locked}),btn('deleteBackup',()=>setModal({kind:'delete_backup',name:file.name}),{disabled:locked,className:'wl-danger'}))))),
          h('div',{className:'wl-card'},h('h2',null,t('export')),h('p',{className:'wl-muted'},t('exportHelp')),btn('export',()=>action(()=>request('export_file'),result=>`${t('exported')}\n${result.destination}`),{disabled:locked}))));

      const renderHistory=()=>detail===null?null:activityCycles(detail.activity).map((cycle,index)=>h('details',{key:cycle.number,open:index===0},h('summary',null,`${t('cycle')} ${cycle.number}`),cycle.events.map(event=>{
        const payload=event.payload;
        const key=event.kind==='deleted'?'deletedEvent':event.kind==='restored'?'restoredEvent':event.kind;
        return h('article',{key:event.seq,className:'wl-event'},h('div',{className:'wl-bar'},h('strong',null,t(key)),h('span',{className:'wl-muted'},time(event.occurred_at))),
          Object.hasOwn(payload,'outcome')&&h('p',null,payload.outcome),Object.hasOwn(payload,'text')&&h('p',null,payload.text),Object.hasOwn(payload,'title')&&h('p',null,payload.title),
          Object.hasOwn(payload,'project')&&h('p',{className:'wl-muted'},`${t('projectChanged')}: ${payload.project===null?t('noProject'):payload.project}`),
          Object.hasOwn(payload,'import_id')&&h('span',{className:'wl-badge'},t('imported')),
          Object.hasOwn(payload,'validation')&&h('span',{className:'wl-badge'},t(payload.validation)),Object.hasOwn(payload,'validation_note')&&payload.validation_note!==null&&h('p',null,payload.validation_note),
          Object.hasOwn(payload,'reason')&&payload.reason!==null&&h('p',null,payload.reason),Object.hasOwn(payload,'evidence')&&evidenceView(payload.evidence),
          h('details',null,h('summary',null,t('raw')),h('pre',null,JSON.stringify(event,null,2))));
      })));
      const ordered=[...tasks].sort((a,b)=>sort==='updated'?b.updated_at.localeCompare(a.updated_at):b.created_at.localeCompare(a.created_at));

      return h('section',{className:'wl'},h('style',null,css),
        h('header',{className:'wl-head'},h('div',null,h('h1',null,t('title')),h('p',{className:'wl-muted'},t('subtitle'))),h('div',{className:'wl-bar'},h('span',{className:'wl-badge'},t(connection!==null&&connection.mode==='synthetic'?'synthetic':'local')),ready&&view==='settings'&&btn('today',()=>navigate('today')),btn('refresh',reload),btn('settings',()=>navigate('settings')))),
        h('datalist',{id:'wl-project-options'},projects.filter(item=>item.project!==null).map(item=>h('option',{key:item.project,value:item.project}))),
        error!==null&&h('p',{className:'wl-error',role:'alert'},message(error)),connection!==null&&connection.error!==null&&h('p',{className:'wl-error',role:'alert'},message(connection.error)),
        notice!==''&&h('p',{className:'wl-notice',role:'status'},notice),
        writes.pending!==null&&h('div',{className:'wl-card',role:'status'},h('h2',null,t('pending')),h('p',null,t('pendingHelp')),h('code',{className:'wl-code'},writes.pending.params.operation_id),writes.error!==null&&h('p',{className:'wl-error'},message(writes.error)),h('div',{className:'wl-bar'},btn('retry',()=>controller.retry(),{disabled:writes.sending}),btn('acknowledge',()=>setModal({kind:'acknowledge'}),{disabled:writes.sending}))),
        loading&&h('p',{className:'wl-muted',role:'status'},t('loading')),
        !ready||view==='settings'?renderSettings():h(React.Fragment,null,
          h('form',{className:'wl-quick',onSubmit:event=>{event.preventDefault();write('add',quickEntry(quick,quickProject));}},
            h('input',{ref:quickRef,'aria-label':t('titleField'),placeholder:t('quickHint'),value:quick,onChange:event=>setQuick(event.target.value),required:true,disabled:locked}),
            h('input',{'aria-label':t('project'),placeholder:t('project'),value:quickProject,onChange:event=>setQuickProject(event.target.value),list:'wl-project-options',disabled:locked}),h('button',{type:'submit',className:'wl-primary',disabled:locked||quick.trim()===''},t('add'))),
          h('div',{className:'wl-grid'},
            h('nav',{className:'wl-nav','aria-label':t('title')},['today','active','completed','all','trash','report'].map(key=>h('button',{key,type:'button','aria-current':view===key,onClick:()=>navigate(key)},t(key))),h('h3',null,t('projects')),h('div',{className:'wl-projects'},projects.map(item=>h('button',{key:item.project===null?'none':`p:${item.project}`,type:'button',className:'wl-project','aria-current':view==='project'&&project===item.project,onClick:()=>navigate('project',item.project)},h('span',null,item.project===null?t('noProject'):item.project),h('span',{className:'wl-muted'},item.active))))),
            view==='report'?h('div',{className:'wl-card wl-report'},h('h2',null,t('report')),h('div',{className:'wl-bar'},h('select',{'aria-label':t('report'),value:period,onChange:event=>{setPeriod(event.target.value);setOffset(0);}},['week','last-week','month','last-month','custom'].map(key=>h('option',{key,value:key},t(key)))),
              period==='custom'?h(React.Fragment,null,h('label',null,t('from'),h('input',{type:'date',value:from,onChange:event=>setFrom(event.target.value)})),h('label',null,t('to'),h('input',{type:'date',value:to,onChange:event=>setTo(event.target.value)}))):h(React.Fragment,null,btn('previous',()=>setOffset(value=>value-1)),btn('next',()=>setOffset(value=>value+1))),
              btn('copyMarkdown',()=>action(async()=>{const text=await request('report_markdown',{from:report.range.from,to:report.range.to,timezone:report.range.timezone});await navigator.clipboard.writeText(text);return null;},()=>t('copied')),{disabled:report===null||loading||busy})),renderReport()):
              h(React.Fragment,null,
                h('div',null,h('div',{className:'wl-card'},h('h2',null,view==='project'?(project===null?t('noProject'):project):t(view)),
                  h('form',{className:'wl-search',onSubmit:event=>{event.preventDefault();const value=new FormData(event.currentTarget).get('query').trim();if(value!==''){setSearch(value);navigate('search');}}},h('input',{ref:searchRef,name:'query','aria-label':t('searchHint'),placeholder:t('searchHint'),maxLength:200}),h('button',{type:'submit'},t('search'))),
                  h('div',{className:'wl-bar',style:{marginTop:12}},h('select',{'aria-label':t('sortCreated'),value:sort,onChange:event=>setSort(event.target.value)},h('option',{value:'created'},t('sortCreated')),h('option',{value:'updated'},t('sortUpdated')))),
                  view==='search'&&h('p',{className:'wl-muted'},t('searchLimit'))),
                  !loading&&ordered.length===0&&h('p',{className:'wl-muted'},t('empty')),
                  ordered.slice(0,limit).map(task=>h('button',{type:'button',className:'wl-row',key:task.id,'aria-pressed':selected===task.id,onClick:()=>{setSelected(task.id);setEditor(null);}},task.title,h('small',{className:'wl-muted'},`${t(task.deleted_at===null?task.status:'deleted')} · ${task.project===null?t('noProject'):task.project}`))),
                  ordered.length>limit&&btn('more',()=>setLimit(value=>value+200)),view==='today'&&h('div',{className:'wl-card'},renderReport())),
                h('aside',{className:'wl-detail'},editor!==null&&h(TaskEditor,{key:`${editor.mode}:${editor.task.id}`,t,editor,onSubmit:saveEditor,onClose:()=>setEditor(null),busy:locked,projects}),
                  h('div',{className:'wl-card'},detail===null?h('p',{className:'wl-muted'},t('selectTask')):h(React.Fragment,null,
                    h('div',{className:'wl-bar'},h('h2',null,detail.task.title),btn('close',()=>{setSelected(null);setEditor(null);})),
                    h('p',{className:'wl-muted'},`${t('currentState')}: ${t(detail.task.deleted_at===null?detail.task.status:'deleted')} · ${detail.task.project===null?t('noProject'):detail.task.project}`),
                    h('p',{className:'wl-muted'},t('createdAt'),' ',time(detail.task.created_at),' · ',t('updatedAt'),' ',time(detail.task.updated_at)),
                    h('div',{className:'wl-bar'},detail.task.deleted_at!==null?btn('restore',()=>write('restore',{task_id:detail.task.id}),{disabled:locked}):h(React.Fragment,null,
                      btn('edit',()=>setEditor({mode:'edit',task:structuredClone(detail.task)}),{disabled:locked}),btn('note',()=>setEditor({mode:'note',task:structuredClone(detail.task)}),{disabled:locked}),
                      detail.task.status==='active'?btn('done',()=>setEditor({mode:'done',task:structuredClone(detail.task)}),{disabled:locked,className:'wl-primary'}):btn('reopen',()=>write('reopen',{task_id:detail.task.id}),{disabled:locked}),
                      btn('delete',()=>setModal({kind:'delete',task:detail.task}),{disabled:locked,className:'wl-danger'}))),
                    h('h3',null,t('history')),renderHistory(),
                    source!==null&&h('details',null,h('summary',null,t('sourceArchive')),h('p',{className:'wl-muted'},t('sourceNotice')),source.description!==null&&h(React.Fragment,null,h('h3',null,t('sourceDescription')),h('p',{style:{whiteSpace:'pre-wrap'}},source.description)),h('h3',null,t('sourceComments')),source.comments.map((comment,index)=>h('p',{key:index,style:{whiteSpace:'pre-wrap'}},comment)),h('details',null,h('summary',null,t('raw')),h('pre',null,JSON.stringify(source.raw,null,2)))),
                    h('p',{className:'wl-muted wl-code'},`${t('taskId')}: ${detail.task.id}`))))))),
        writes.receipt!==null&&h('details',{className:'wl-card'},h('summary',null,t('receipt')),h('p',{className:'wl-muted'},t('receiptHelp')),h('pre',null,JSON.stringify(writes.receipt,null,2))),
        modal!==null&&h(Dialog,{t,title:{delete:'deleteTitle',initialize:'initTitle',delete_backup:'deleteBackupTitle',restore_backup:'restoreBackupTitle',migrate:'migrateTitle',acknowledge:'acknowledge'}[modal.kind],busy:busy||writes.sending,onClose:()=>setModal(null),onSubmit:async form=>{
          if(modal.kind==='acknowledge'){controller.acknowledge();setModal(null);reload();return;}
          if(modal.kind==='delete'){await write('delete',{task_id:modal.task.id,reason:form.get('reason')||null});setModal(null);return;}
          if(modal.kind==='initialize'){await configure(true);return;}
          if(modal.kind==='delete_backup'){const result=await action(()=>request('delete_backup',{name:modal.name}),()=>t('deleteBackup'));if(result!==null)setModal(null);return;}
          if(modal.kind==='restore_backup'){const result=await action(()=>request('restore_backup',{name:modal.name,destination:form.get('destination')}),value=>`${t('restored')}\n${value.data_dir}`);if(result!==null)setModal(null);return;}
          const result=await action(()=>rpc('migrate',{binding:connection.binding,input:{writersStopped:form.get('writersStopped')==='on'}}),value=>`${t('migrated')}${value.backup===null?'':`\n${t('backupCreated')}: ${value.backup}`}`);if(result!==null){setModal(null);setSelected(null);}
        }},
          h('p',null,t({delete:'deleteHelp',initialize:'initHelp',delete_backup:'deleteBackupHelp',restore_backup:'restoreBackupHelp',migrate:'migrateHelp',acknowledge:'acknowledgeHelp'}[modal.kind])),
          modal.kind==='delete'&&h('label',null,t('reason'),h('textarea',{name:'reason'})),
          modal.kind==='initialize'&&h('code',{className:'wl-code'},dataDir),
          ['delete_backup','restore_backup'].includes(modal.kind)&&h('p',{className:'wl-code'},modal.name),
          modal.kind==='restore_backup'&&h('label',null,t('destination'),h('input',{name:'destination',required:true,placeholder:t('pathHint')})),
          modal.kind==='migrate'&&h('label',null,h('input',{type:'checkbox',name:'writersStopped',required:true}),t('writersStopped'))));
    }

    function Icon({size}){return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,'aria-hidden':true},h('rect',{x:4,y:2,width:16,height:20,rx:3}),h('path',{d:'M8 7h8M8 11h5m-5 5 3 3 6-6'}));}
    return {
      inject:['slots','locale','connection'],
      apply(ctx){
        ctx.effect(()=>ctx.locale.register('worklog',{zh,en}),'worklog: locale');
        const t=ctx.locale.bind('worklog');
        async function rpc(method,args,signal){
          let result;
          try{result=await ctx.connection.rpc.call('/api',`worklog/${method}`,{args},signal);}
          catch{throw Object.assign(new Error(t('errorUnconfirmed')),{code:'RESULT_UNCONFIRMED'});}
          if(!result.ok)throw Object.assign(new Error(result.error.message),{code:result.error.code});
          return result.value;
        }
        const controller=createRequestController(rpc,()=>crypto.randomUUID());
        ctx.effect(()=>()=>controller.dispose(),'worklog: window requests');
        const onReset=listener=>ctx.on('connection/reset',listener);
        ctx.slots.inject('main',()=>ctx.slots.register({name:'main',key:'local-worklog',locale:'worklog',inject:()=>({rpc,controller,onReset})},WorklogPage));
        ctx.slots.inject('sidebar.panellist',()=>ctx.slots.register({name:'sidebar.panellist',id:'local-worklog',order:20,label:()=>t('title'),locale:'worklog'},Icon));
      },
    };
  },
});
