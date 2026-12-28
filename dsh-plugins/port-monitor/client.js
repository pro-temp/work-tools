window.__ModuleLoader__.load({
  id: '@local/dsh-port-monitor',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const batchLimit = 32;
    // DSH serves this standalone module. The panel dictionaries are embedded from locale/*.json.
    const zh = {
      "title": "本地端口",
      "close": "关闭",
      "refresh": "刷新",
      "refreshing": "正在刷新…",
      "updated": "更新于",
      "help": "列出本机正在监听的 TCP 端口。面板打开时自动刷新，关闭后不在后台运行。结束操作会强制结束进程及其子进程，不会提权。",
      "showSystem": "显示系统服务",
      "filter": "筛选",
      "filterPlaceholder": "端口、PID、进程或命令行",
      "empty": "没有正在监听的端口",
      "noMatch": "没有匹配的端口",
      "port": "端口",
      "address": "地址",
      "process": "进程",
      "started": "启动时间",
      "command": "命令行",
      "action": "操作",
      "loopback": "仅本机",
      "network": "所有网卡",
      "unknownProcess": "未知进程",
      "commandHidden": "无权读取",
      "end": "结束",
      "failed": "操作失败",
      "blocked_system": "系统服务或系统进程",
      "blocked_host": "DSH 自身",
      "blocked_forwarder": "Docker/WSL 端口转发",
      "blocked_unknown": "无法确认进程身份",
      "confirmTitle": "确认结束进程",
      "otherPorts": "其他受影响端口",
      "confirmEnd": "结束进程",
      "cancel": "取消",
      "ending": "正在结束…",
      "warning": "将强制结束该进程及其子进程，未保存的数据会丢失。父进程不受影响，若它会自动重启服务，端口可能再次被占用。",
      "killed": "已结束，端口已释放。",
      "killedShared": "已结束该进程，端口仍被其他已有进程占用：",
      "gone": "该进程已不再占用此端口，未执行操作。",
      "changed": "该 PID 已属于另一个进程，未执行操作。请刷新后重试。",
      "protected": "受保护的进程，未执行操作。",
      "failedKill": "进程仍在占用端口，可能需要管理员权限。",
      "restarted": "端口已被新进程重新占用，可能有工具在自动重启服务：",
      "exitCode": "taskkill 退出码",
      "selectRow": "选择端口 {port}（PID {pid}）",
      "selectAll": "全选可结束的可见项",
      "selected": "已选 {count} 项",
      "clear": "清空选择",
      "endBatch": "批量结束",
      "limit": "每批最多 {limit} 项，请减少勾选。",
      "confirmBatch": "确认批量结束",
      "scope": "将结束 {processes} 个进程，涉及 {ports} 个端口",
      "selectedPorts": "已选端口",
      "batchWarning": "将强制结束所列进程及其子进程，未保存的数据会丢失。服务可能自动重启。",
      "batchResult": "批量结果（{count} 项）",
      "stillListening": "仍在占用",
      "newListener": "新监听进程",
      "status_killed": "已结束",
      "status_restarted": "重新占用",
      "status_failed": "失败",
      "status_gone": "不再监听",
      "status_changed": "身份变更",
      "status_protected": "受保护"
    };
    const en = {
      "title": "Local ports",
      "close": "Close",
      "refresh": "Refresh",
      "refreshing": "Refreshing…",
      "updated": "Updated",
      "help": "Lists TCP ports listening on this computer. Refreshes while this panel is open and never runs in the background. Ending a process force-ends it and its child processes, without elevation.",
      "showSystem": "Show system services",
      "filter": "Filter",
      "filterPlaceholder": "Port, PID, process or command line",
      "empty": "No listening ports",
      "noMatch": "No matching ports",
      "port": "Port",
      "address": "Address",
      "process": "Process",
      "started": "Started",
      "command": "Command line",
      "action": "Action",
      "loopback": "This computer only",
      "network": "All interfaces",
      "unknownProcess": "Unknown process",
      "commandHidden": "Not readable",
      "end": "End",
      "failed": "Request failed",
      "blocked_system": "System service or process",
      "blocked_host": "DSH itself",
      "blocked_forwarder": "Docker/WSL port forwarding",
      "blocked_unknown": "Process identity unknown",
      "confirmTitle": "End this process?",
      "otherPorts": "Other affected ports",
      "confirmEnd": "End process",
      "cancel": "Cancel",
      "ending": "Ending…",
      "warning": "The process and its child processes are force-ended and unsaved data is lost. Its parent keeps running; if the parent restarts the service, the port may be taken again.",
      "killed": "Ended. The port is free.",
      "killedShared": "Ended. Other existing processes still hold the port:",
      "gone": "That process no longer holds this port. Nothing was ended.",
      "changed": "This PID now belongs to another process. Nothing was ended; refresh and try again.",
      "protected": "Protected process. Nothing was ended.",
      "failedKill": "The process still holds the port. Administrator rights may be required.",
      "restarted": "A new process took the port, so a tool may be restarting the service:",
      "exitCode": "taskkill exit code",
      "selectRow": "Select port {port} (PID {pid})",
      "selectAll": "Select all visible eligible listeners",
      "selected": "Selected: {count}",
      "clear": "Clear selection",
      "endBatch": "End selected",
      "limit": "Select up to {limit} listeners per batch.",
      "confirmBatch": "End selected processes?",
      "scope": "Processes to end: {processes} · Affected ports: {ports}",
      "selectedPorts": "Selected ports",
      "batchWarning": "These processes and their children will be force-ended. Unsaved data will be lost. Services may restart.",
      "batchResult": "Batch results ({count})",
      "stillListening": "Still listening",
      "newListener": "New listener",
      "status_killed": "Ended",
      "status_restarted": "Reoccupied",
      "status_failed": "Failed",
      "status_gone": "No longer listening",
      "status_changed": "Identity changed",
      "status_protected": "Protected"
    };
    const entryCss = `
      /* The two slot hosts are siblings in DSH 0.4. Keep the narrow rail in its native layout. */
      [data-slot="sidebar"] :has(> * > [data-slot="sidebar.settings"]):has(> * > [data-slot="sidebar.footer.action"] .pm-entry[data-wide]) {
        display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0; align-items: center; reading-flow: grid-rows;
        & > :has(> [data-slot="sidebar.settings"]) { grid-area: 1 / 1; min-width: 0; }
        & > :has(> [data-slot="sidebar.footer.action"]) {
          grid-area: 1 / 2; display: flex; flex-flow: row nowrap; align-items: center; gap: 4px;
          width: auto; padding: 0; margin-inline-end: var(--dsh-sidebar-inline-padding, 8px);
        }
      }
      .pm-entry {
        display: inline-flex; flex: none; align-items: center; justify-content: center;
        width: 32px; height: 32px; padding: 0; border: 0; border-radius: 8px;
        color: var(--dsw-alias-label-secondary); background: transparent; cursor: pointer;
      }
      .pm-entry:hover,.pm-entry[aria-expanded="true"] {
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover);
      }
      .pm-entry:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
    `;

    const css = `
      .pm-button{font:inherit;color:var(--dsw-alias-label-primary);background:transparent;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:8px 12px;cursor:pointer}
      .pm-button:hover{background:var(--dsw-alias-interactive-bg-hover)}.pm-button:disabled{opacity:.5;cursor:default}
      .pm-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}.pm-small{padding:4px 10px}
      .pm-dialog{box-sizing:border-box;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:20px;width:min(1100px,calc(100vw - 40px));max-height:calc(100vh - 80px);padding:24px;overflow:auto;font:14px/1.5 inherit}
      .pm-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}.pm-header,.pm-toolbar,.pm-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.pm-header{justify-content:space-between}.pm-header h2{font-size:20px;margin:0}
      .pm-toolbar{margin:16px 0}.pm-toolbar label{display:flex;align-items:center;gap:8px}
      .pm-toolbar label>span,.pm-toolbar small,.pm-toolbar .pm-button{flex:none;white-space:nowrap}.pm-filter{flex:1 1 260px;min-width:0}.pm-filter input{flex:1;min-width:0}
      .pm-dialog input[type=search]{box-sizing:border-box;font:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:7px 10px}
      .pm-note,.pm-dialog small{color:var(--dsw-alias-label-secondary)}.pm-error{color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
      .pm-scroll{overflow-x:auto}.pm-table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}.pm-table th,.pm-table td{padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);text-align:left;vertical-align:top}
      .pm-table th{color:var(--dsw-alias-label-secondary);font-weight:500;white-space:nowrap}.pm-table td small{display:block}.pm-nowrap{white-space:nowrap}
      .pm-cmd{max-width:360px;font:12px/1.5 Consolas,"Cascadia Mono",ui-monospace,monospace}.pm-cmd summary{display:block;list-style:none;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:4px}
      .pm-cmd summary::-webkit-details-marker{display:none}.pm-cmd summary:hover{background:var(--dsw-alias-interactive-bg-hover)}.pm-cmd[open] summary{white-space:pre-wrap;overflow-wrap:anywhere}
      .pm-tag{margin-left:6px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;font-size:12px}
      .pm-confirm{border:1px solid var(--dsw-alias-state-error-primary);border-radius:12px;padding:16px;margin:0 0 16px}.pm-confirm h3{margin:0 0 12px;font-size:16px}
      .pm-confirm dl{display:grid;grid-template-columns:fit-content(40%) minmax(0,1fr);gap:6px 16px;margin:0}.pm-confirm dt{color:var(--dsw-alias-label-secondary)}.pm-confirm dd{margin:0;overflow-wrap:anywhere}
      .pm-confirm pre{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.5 Consolas,"Cascadia Mono",ui-monospace,monospace}
      .pm-confirm-list,.pm-results ul{max-height:36vh;overflow:auto}.pm-confirm dl+dl{border-top:1px solid var(--dsw-alias-border-l2);margin-top:12px;padding-top:12px}
      .pm-selection,.pm-results{margin:0 0 16px}.pm-results summary{cursor:pointer;overflow-wrap:anywhere}.pm-results ul{padding-inline-start:22px}.pm-results li{padding-block:3px;overflow-wrap:anywhere}
      @media(max-width:600px){.pm-dialog{padding:16px;width:calc(100vw - 16px)}.pm-header h2{font-size:17px}.pm-cmd{max-width:200px}}
    `;

    function Glyph() {
      return h('svg', { viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 5H17V14H13V16.5H7V14H3Z', stroke: 'currentColor', strokeWidth: 1.6, strokeLinejoin: 'round' }),
        h('path', { d: 'M7 8.5V10.5M10 8.5V10.5M13 8.5V10.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }));
    }

    function describe(result, t) {
      const holders = () => ' ' + result.rows.map(row => `PID ${row.pid} (${row.name ?? t('unknownProcess')})`).join(', ');
      if (result.status === 'killed') return result.rows.length === 0 ? t('killed') : t('killedShared') + holders();
      if (result.status === 'restarted') return t('restarted') + holders();
      if (result.status === 'failed') return t('failedKill') + ` ${t('exitCode')}: ${result.exitCode}`;
      return t(result.status);
    }

    function matches(row, query) {
      return query === '' || [String(row.port), String(row.pid), row.name, row.label, row.command].some(value => value !== null && value.toLowerCase().includes(query));
    }

    function rowKey({ port, pid, createdAt }) { return `${port}:${pid}:${createdAt}`; }

    function SelectAll({ total, selected, busy, onChange, t }) {
      const box = React.useRef(null);
      const partial = selected > 0 && selected < total;
      React.useLayoutEffect(() => { box.current.indeterminate = partial; }, [partial]);
      return h('input', { ref: box, type: 'checkbox', checked: total > 0 && selected === total,
        disabled: busy || total === 0, 'aria-label': t('selectAll'), onChange });
    }

    function Row({ row, busy, checked, onSelect, onEnd, t }) {
      return h('tr', null,
        h('td', null, h('input', { type: 'checkbox', checked, disabled: busy || row.blocked !== null,
          'aria-label': t('selectRow', row), onChange: event => onSelect(row, event.target.checked) })),
        h('td', { className: 'pm-nowrap' }, h('strong', null, row.port)),
        h('td', { className: 'pm-nowrap' }, t(row.loopback ? 'loopback' : 'network'), h('small', null, row.addresses.join(', '))),
        h('td', null, h('span', null, row.name ?? t('unknownProcess')), row.label !== null && h('span', { className: 'pm-tag' }, row.label), h('small', null, 'PID ' + row.pid)),
        h('td', { className: 'pm-nowrap' }, row.createdAt === null ? '—' : new Date(row.createdAt).toLocaleString()),
        // Click or Enter expands the truncated command line in place.
        h('td', null, row.command === null ? h('span', { className: 'pm-note' }, t('commandHidden')) : h('details', { className: 'pm-cmd' }, h('summary', null, row.command))),
        h('td', { className: 'pm-nowrap' }, row.blocked === null
          ? h('button', { type: 'button', className: 'pm-button pm-small', disabled: busy, onClick: event => onEnd(row, event.currentTarget), 'aria-label': `${t('end')} ${row.port} (PID ${row.pid})` }, t('end'))
          : h('small', null, t('blocked_' + row.blocked))));
    }

    function Confirm({ target, rows, busy, onConfirm, onCancel, t }) {
      const groups = Map.groupBy(target.rows, row => row.pid);
      const affected = rows.filter(row => groups.has(row.pid));
      const batch = target.action === 'killBatch';
      return h('section', { className: 'pm-confirm', 'aria-labelledby': 'pm-confirm-title' },
        h('h3', { id: 'pm-confirm-title' }, t(batch ? 'confirmBatch' : 'confirmTitle')),
        batch && h('p', null, t('scope', { processes: groups.size, ports: new Set(affected.map(row => row.port)).size })),
        h('div', { className: 'pm-confirm-list' }, Array.from(groups, ([pid, selected]) => {
          const row = selected[0];
          const ports = selected.map(item => item.port);
          const others = affected.filter(item => item.pid === pid && !ports.includes(item.port)).map(item => item.port);
          return h('dl', { key: pid },
            h('dt', null, t(batch ? 'selectedPorts' : 'port')), h('dd', null, ports.join(', ')),
            others.length > 0 && h(React.Fragment, null, h('dt', null, t('otherPorts')), h('dd', null, others.join(', '))),
            h('dt', null, t('process')), h('dd', null, `${row.name} (PID ${pid})`),
            h('dt', null, t('started')), h('dd', null, new Date(row.createdAt).toLocaleString()),
            h('dt', null, t('command')), h('dd', null, row.command === null ? t('commandHidden') : h('pre', null, row.command)));
        })),
        h('p', { className: 'pm-error' }, t(batch ? 'batchWarning' : 'warning')),
        h('div', { className: 'pm-actions' },
          h('button', { type: 'button', className: 'pm-button pm-danger', disabled: busy, onClick: onConfirm }, t(busy ? 'ending' : batch ? 'endBatch' : 'confirmEnd')),
          h('button', { type: 'button', className: 'pm-button', disabled: busy, onClick: onCancel, autoFocus: true }, t('cancel'))));
    }

    function BatchResult({ results, t }) {
      const counts = Array.from(Map.groupBy(results, item => item.status), ([status, items]) => t('status_' + status) + ' ' + items.length);
      const holders = rows => rows.map(row => `${row.name ?? t('unknownProcess')} (PID ${row.pid})`).join(', ');
      function detail(item) {
        if (item.status === 'killed' && item.remainingListeners.length > 0) return t('stillListening') + ' · ' + holders(item.remainingListeners);
        if (item.status === 'restarted') return t('newListener') + ' · ' + holders(item.rows);
        if (item.status === 'failed') return 'error' in item ? item.error : t('stillListening') + ' · ' + t('exitCode') + ' ' + item.exitCode;
        if (item.status === 'protected') return t('blocked_' + item.row.blocked);
        return '';
      }
      return h('details', { className: 'pm-results', open: true },
        h('summary', null, h('span', { role: 'status' }, t('batchResult', { count: results.length }) + ' · ' + counts.join(' / '))),
        h('ul', null, results.map(item => {
          const description = detail(item);
          return h('li', { key: rowKey(item) },
            h('strong', null, item.port), ' · PID ' + item.pid + ' · ',
            h('span', { className: item.status === 'failed' ? 'pm-error' : undefined }, t('status_' + item.status)),
            description && ' · ' + description);
        })));
    }

    function Panel({ controller, t }) {
      const dialog = React.useRef(null);
      const search = React.useRef(null);
      const opener = React.useRef(null);
      const [lifetime] = React.useState(() => new AbortController());
      const [scan, setScan] = React.useState({ data: null, error: '', busy: true });
      const [showSystem, setShowSystem] = React.useState(false);
      const [filter, setFilter] = React.useState('');
      const [selection, setSelection] = React.useState(() => new Set());
      const [target, setTarget] = React.useState(null);
      const [ending, setEnding] = React.useState(false);
      const [outcome, setOutcome] = React.useState(null);
      const confirming = target !== null;
      const rows = scan.data === null ? [] : scan.data.rows;
      const query = filter.trim().toLowerCase();
      const visible = rows.filter(row => (showSystem || !row.system) && matches(row, query));
      const eligible = visible.filter(row => row.blocked === null);
      const selected = eligible.filter(row => selection.has(rowKey(row)));
      // Drop hidden or replaced identities before the next interaction can select them again.
      if (selected.length !== selection.size) setSelection(new Set(selected.map(rowKey)));

      function refresh() { setScan(previous => ({ ...previous, busy: true })); }
      function select(row, checked) {
        const next = new Set(selection);
        if (checked) next.add(rowKey(row));
        else next.delete(rowKey(row));
        setSelection(next);
      }
      function confirm(action, rows, button) {
        opener.current = button;
        setScan(previous => previous.busy ? { ...previous, busy: false } : previous);
        setOutcome(null);
        setTarget({ action, rows });
      }
      React.useEffect(() => {
        const element = dialog.current;
        element.showModal();
        return () => { lifetime.abort(); element.close(); };
      }, []);
      React.useLayoutEffect(() => {
        if (confirming || opener.current === null) return;
        const button = opener.current;
        opener.current = null;
        (button.isConnected && !button.disabled ? button : search.current).focus();
      }, [confirming]);
      React.useEffect(() => {
        if (confirming || !scan.busy) return;
        const abort = new AbortController();
        controller.query('list', {}, abort.signal).then(data => {
          if (!abort.signal.aborted) setScan({ data, error: '', busy: false });
        }, error => {
          if (!abort.signal.aborted) setScan(previous => ({ ...previous, error: error.message, busy: false }));
        });
        return () => abort.abort();
      }, [confirming, scan.busy]);
      React.useEffect(() => {
        if (confirming || scan.busy || scan.error !== '') return;
        const timer = window.setTimeout(refresh, scan.data.refreshSeconds * 1000);
        return () => window.clearTimeout(timer);
      }, [confirming, scan]);
      async function end() {
        setEnding(true);
        const targets = target.rows.map(({ port, pid, createdAt }) => ({ port, pid, createdAt }));
        try {
          if (target.action === 'killBatch') {
            const { results, snapshot } = await controller.query('killBatch', { targets }, lifetime.signal);
            setScan({ data: snapshot, error: '', busy: false });
            setSelection(new Set(results.filter(item => item.status === 'failed').map(rowKey)));
            setOutcome({ results });
          } else {
            const result = await controller.query('kill', targets[0], lifetime.signal);
            setOutcome({ text: describe(result, t), error: result.status !== 'killed' });
            refresh();
          }
        } catch (error) {
          if (lifetime.signal.aborted) return;
          setOutcome({ text: t('failed') + ': ' + error.message, error: true });
          refresh();
        }
        setEnding(false);
        setTarget(null);
      }
      return h('dialog', { ref: dialog, className: 'pm-dialog', 'aria-label': t('title'), onCancel: event => { event.preventDefault(); controller.close(); }, onClick: event => { if (event.target === event.currentTarget) controller.close(); } },
        h('header', { className: 'pm-header' }, h('h2', null, t('title')), h('button', { type: 'button', className: 'pm-button', onClick: controller.close }, t('close'))),
        h('p', { className: 'pm-note' }, t('help')),
        h('div', { className: 'pm-toolbar' },
          h('label', { className: 'pm-filter' }, h('span', null, t('filter')), h('input', { ref: search, type: 'search', value: filter, disabled: confirming, placeholder: t('filterPlaceholder'), onChange: event => setFilter(event.target.value) })),
          h('label', null, h('input', { type: 'checkbox', checked: showSystem, disabled: confirming, onChange: event => setShowSystem(event.target.checked) }), h('span', null, t('showSystem'))),
          h('button', { type: 'button', className: 'pm-button', disabled: scan.busy || confirming, onClick: refresh }, scan.busy ? t('refreshing') : t('refresh')),
          scan.data !== null && h('small', null, `${t('updated')} ${new Date(scan.data.scannedAt).toLocaleTimeString()}`)),
        scan.error !== '' && h('p', { className: 'pm-error', role: 'alert' }, t('failed') + ': ' + scan.error),
        h('div', { className: 'pm-actions pm-selection' },
          h('output', null, t('selected', { count: selected.length })),
          h('button', { type: 'button', className: 'pm-button pm-danger', disabled: confirming || selected.length === 0 || selected.length > batchLimit,
            onClick: event => confirm('killBatch', selected, event.currentTarget) }, t('endBatch')),
          h('button', { type: 'button', className: 'pm-button', disabled: confirming || selected.length === 0, onClick: () => setSelection(new Set()) }, t('clear')),
          selected.length > batchLimit && h('span', { className: 'pm-error', role: 'status' }, t('limit', { limit: batchLimit }))),
        outcome !== null && ('results' in outcome ? h(BatchResult, { results: outcome.results, t })
          : h('p', { className: outcome.error ? 'pm-error' : 'pm-note', role: 'status' }, outcome.text)),
        confirming && h(Confirm, { target, rows, busy: ending, onConfirm: end, onCancel: () => setTarget(null), t }),
        scan.data !== null && (visible.length === 0
          ? h('p', { className: 'pm-note' }, t(rows.length === 0 ? 'empty' : 'noMatch'))
          : h('div', { className: 'pm-scroll' }, h('table', { className: 'pm-table' },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, h(SelectAll, { total: eligible.length, selected: selected.length, busy: confirming,
                onChange: event => setSelection(new Set(event.target.checked ? eligible.map(rowKey) : [])), t })),
              ['port', 'address', 'process', 'started', 'command', 'action'].map(key => h('th', { key, scope: 'col' }, t(key))))),
            h('tbody', null, visible.map(row => h(Row, { key: rowKey(row), row, checked: selection.has(rowKey(row)), busy: confirming,
              onSelect: select, onEnd: (item, button) => confirm('kill', [item], button), t })))))));
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('portMonitor', { zh, en }), 'port-monitor: locale');
        const t = ctx.locale.bind('portMonitor');
        const listeners = new Set();
        let open = false;
        const abort = new AbortController();
        const controller = {
          subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
          snapshot() { return open; },
          show() { open = true; for (const listener of listeners) listener(); },
          close() { open = false; for (const listener of listeners) listener(); },
          async query(action, params, signal) {
            const result = await ctx.connection.rpc.call('/api', 'portMonitor/request', { args: { action, params } }, AbortSignal.any([signal, abort.signal]));
            if (!result.ok) throw result.error;
            return result.value;
          },
        };
        function Entry({ wide }) {
          const opened = React.useSyncExternalStore(controller.subscribe, controller.snapshot);
          return h(React.Fragment, null, h('style', null, entryCss), h('button', {
            className: 'pm-entry', type: 'button', 'data-wide': wide ? '' : undefined, onClick: controller.show,
            title: t('title'), 'aria-label': t('title'), 'aria-haspopup': 'dialog', 'aria-expanded': opened,
          }, h(Glyph)));
        }
        function Overlay() {
          const opened = React.useSyncExternalStore(controller.subscribe, controller.snapshot);
          return h(React.Fragment, null, h('style', null, css), opened && h(Panel, { controller, t }));
        }
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({ name: 'sidebar.footer.action', id: 'port-monitor', order: -1, locale: 'portMonitor' }, props => h(Entry, props)));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'port-monitor-panel', locale: 'portMonitor' }, () => h(Overlay)));
        ctx.effect(() => () => { controller.close(); abort.abort(); listeners.clear(); }, 'port-monitor: release UI requests');
      },
    };
  },
});
