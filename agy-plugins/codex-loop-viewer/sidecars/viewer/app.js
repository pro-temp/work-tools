(() => {
  const FAST_POLL_MS = 1500;
  const LIST_POLL_MS = 3000;
  const IDLE_POLL_MS = 5000;
  const MAX_IDLE_POLL_MS = 15000;
  const RAW_PAGE_BYTES = 512 * 1024;
  const ERROR_PREVIEW_CHARS = 100;
  const ANSI_CSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
  const params = new URLSearchParams(location.search);
  const conversationId = (window.sidecar && window.sidecar.conversationId) || params.get('conversationId') || '';
  const doFetch = (window.sidecar && window.sidecar.fetch) ? window.sidecar.fetch.bind(window.sidecar) : fetch.bind(window);

  const elApp = document.getElementById('app');
  const elSelect = document.getElementById('run-select');
  const elRunList = document.getElementById('run-list');
  const elLiveDot = document.getElementById('live-dot');
  const elActiveCount = document.getElementById('active-count');
  const elBtnOpenCodex = document.getElementById('btn-open-codex');
  const elBtnCopyLink = document.getElementById('btn-copy-link');
  const elMenu = document.getElementById('viewer-menu');
  const elOptMessagesOnly = document.getElementById('opt-messages-only');
  const elOptAutoFollow = document.getElementById('opt-autofollow');
  const elOptShowEcho = document.getElementById('opt-show-echo');
  const elOptStripAnsi = document.getElementById('opt-strip-ansi');
  const elRawDialog = document.getElementById('raw-dialog');
  const elRawTitle = document.getElementById('raw-dialog-title');
  const elRawSub = document.getElementById('raw-dialog-sub');
  const elRawContent = document.getElementById('raw-content');
  const elRawLoadMore = document.getElementById('raw-load-more');
  const elToast = document.getElementById('toast');

  let workspaces = [];
  let runsList = [];
  let lastSelectLabel = '';
  let listOpen = false;
  let listEtag = '';
  let selectedRunId = '';
  let userPickedRun = false;
  let currentDetail = null;
  let currentEtag = '';
  let renderedRunId = '';
  let renderedHeaderSig = '';
  const renderedTurnSigs = new Map(); // turnId -> signature string

  let listTimer = null;
  let detailTimer = null;
  let listGen = 0;
  let detailGen = 0;
  let paneVisible = true;
  let loadingDetail = false;
  let listWarning = '';
  let detailWarning = '';
  let reviewClock = null;
  let toastTimer = null;

  // Raw dialog state with generation counter to discard late responses
  let rawGen = 0;
  let rawState = { runId: '', turnId: '', kind: '', content: '', nextOffset: 0, totalBytes: 0, hasMore: false, truncated: false, path: '', filename: '', decompressed: false };

  // Scoped by `${runId}:${turnId}:...` so different runs never inherit each other's collapse state
  const openState = new Map();
  let suppressToggle = false;

  // Store verbatim copy strings per turn in memory instead of duplicating huge text into HTML attributes
  const copyPayloadsByTurn = new Map(); // turnId -> Map(key -> string)
  let copySeq = 0;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));

  function registerCopy(turnId, text) {
    let bucket = copyPayloadsByTurn.get(turnId);
    if (!bucket) {
      bucket = new Map();
      copyPayloadsByTurn.set(turnId, bucket);
    }
    const key = `cp${++copySeq}`;
    bucket.set(key, String(text ?? ''));
    return key;
  }

  function lookupCopy(key) {
    for (const bucket of copyPayloadsByTurn.values()) {
      if (bucket.has(key)) return bucket.get(key);
    }
    return undefined;
  }

  async function apiPost(path, payload) {
    const res = await doFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

  function showToast(msg) {
    elToast.textContent = msg;
    elToast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => elToast.classList.remove('show'), 2000);
  }

  async function copyText(text, label = '已复制') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(label);
  }

  function openWorkspaceFile(fileUri, fallbackPath) {
    if (fileUri && window.sidecar?.ui?.toggleAuxPane) {
      window.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: fileUri });
    } else {
      copyText(fallbackPath || fileUri, '已复制文件路径');
    }
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function fmtDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${fmtTime(iso)}`;
  }

  function fmtDuration(startIso, endIso) {
    const s = Date.parse(startIso || '');
    if (!s) return '';
    const e = Date.parse(endIso || '') || Date.now();
    return fmtElapsed(e - s);
  }

  function fmtElapsed(ms) {
    const sec = Math.max(0, Math.round(ms / 1000));
    if (sec < 60) return `${sec}s`;
    return `${Math.floor(sec / 60)}m ${sec % 60}s`;
  }

  function fmtTokens(usage) {
    if (!usage) return '';
    const parts = [];
    if (usage.input_tokens != null) parts.push(`入 ${usage.input_tokens.toLocaleString()}`);
    if (usage.cached_input_tokens) parts.push(`缓存 ${usage.cached_input_tokens.toLocaleString()}`);
    if (usage.output_tokens != null) parts.push(`出 ${usage.output_tokens.toLocaleString()}`);
    return parts.join(' · ');
  }

  function stateLabel(st) {
    const map = {
      running: ['运行中', 'running'],
      finished: ['运行结束', 'ok'],
      failed: ['失败', 'err'],
      stopped: ['已中止', 'warn'],
      interrupted: ['已中断', 'warn'],
    };
    return map[st] || [st || '未知', ''];
  }

  function handoffStatusLabel(st) {
    const map = {
      done: ['done · 本轮完成', 'ok'],
      needs_input: ['needs_input · 需确认', 'warn'],
      needs_permission: ['needs_permission · 需授权', 'warn'],
    };
    return map[st] || [st || '未知', ''];
  }

  function modeLabel(turn) {
    if (turn.source === 'codex_desktop') return 'Codex 桌面端续聊';
    if (turn.source === 'rollout_archive') return '归档会话（Rollout）';
    return turn.mode === 'resume' ? '原会话续跑 / 打回' : '首轮派单';
  }

  function gatePill(gate) {
    const labels = {
      skipped_unconfigured: ['免独审·未配置', ''], skipped_low: ['免独审·低分', ''],
      pending_score: ['待独审', 'warn'], pending_review: gate?.review_in_progress ? ['独审中', 'running'] : ['待独审', 'warn'], passed: ['独审通过', 'ok'],
      blocked: ['独审阻塞', 'err'], inconclusive: ['独审阻塞', 'err'], needs_user: ['独审阻塞', 'warn'],
      closed_by_user: ['人工收口', 'perm'],
    };
    const [label, cls] = gate && Object.hasOwn(labels, gate.final_status) ? labels[gate.final_status] : (gate ? ['独审阻塞', 'err'] : ['未记录门禁', '']);
    return `<span class="pill gate-pill ${cls}">${label}</span>`;
  }

  function openAttr(key, defaultOpen) {
    const open = openState.has(key) ? openState.get(key) : defaultOpen;
    return open ? ' open' : '';
  }

  function choiceLabel(r, inMenu = false) {
    const prefix = inMenu && r.effectiveState === 'running' ? '● ' : '';
    const subTag = r.subtaskId ? `[${r.subtaskId}] ` : '';
    const t = fmtDateTime(r.updatedAt);
    const label = `${prefix}${subTag}${r.title} (${r.taskKind}${t ? ` · ${t}` : ''})`;
    return `<span class="choice-title">${esc(label)}</span>${gatePill(r.gate)}`;
  }

  function renderSelect() {
    const count = runsList.filter((r) => r.effectiveState === 'running').length;
    if (count > 1 && elActiveCount.textContent !== `${count} 并发`) elActiveCount.textContent = `${count} 并发`;
    if (elActiveCount.hidden !== (count < 2)) elActiveCount.hidden = count < 2;

    const selected = runsList.find((r) => r.id === selectedRunId);
    if (!selected) {
      lastSelectLabel = '';
      elSelect.title = '';
      elSelect.textContent = '暂无 codex-loop 派单记录';
      elRunList.replaceChildren();
      elSelect.disabled = true;
      return;
    }

    const label = choiceLabel(selected);
    if (lastSelectLabel !== label) {
      lastSelectLabel = label;
      elSelect.disabled = false;
      elSelect.innerHTML = label;
      elSelect.title = selected.title;
    }
    if (listOpen) renderChoices();
  }

  function renderChoices() {
    const groups = [
      { key: 'conversation', label: '当前对话' },
      { key: 'workspace', label: '当前工作区' },
      { key: 'other', label: '其他历史派单' },
    ];
    let html = '';
    for (const g of groups) {
      const items = runsList.filter((r) => r.scope === g.key);
      if (!items.length) continue;
      html += `<fieldset><legend>${esc(g.label)}</legend>`;
      for (const r of items) {
        html += `<button type="button" data-run="${esc(r.id)}" aria-current="${r.id === selectedRunId}">${choiceLabel(r, true)}</button>`;
      }
      html += '</fieldset>';
    }

    const focusedId = elRunList.contains(document.activeElement) && document.activeElement.dataset.run;
    const top = elRunList.scrollTop;
    elRunList.innerHTML = html;
    if (focusedId) elRunList.querySelector(`[data-run="${CSS.escape(focusedId)}"]`)?.focus({ preventScroll: true });
    elRunList.scrollTop = top;
  }

  function updateTopBar(run) {
    if (!run) {
      elLiveDot.className = 'live-dot';
      elLiveDot.title = '暂无派单';
      elBtnOpenCodex.disabled = true;
      elBtnCopyLink.disabled = true;
      return;
    }
    const dotCls =
      run.effectiveState === 'running' ? 'running' :
      run.effectiveState === 'finished' ? 'finished' :
      run.effectiveState === 'failed' ? 'failed' : 'warn';
    elLiveDot.className = `live-dot ${dotCls}`;
    elLiveDot.title = stateLabel(run.effectiveState)[0];

    const hasSession = Boolean(run.sessionId && run.desktopUrl);
    elBtnOpenCodex.disabled = !hasSession;
    elBtnCopyLink.disabled = !hasSession;
  }

  function renderErrorDetails(key, title, text, actionHtml = '') {
    const lines = text.trim().split(/\r?\n/);
    const firstLine = lines[0].replace(ANSI_CSI_RE, '').trim() || lines[0];
    const preview = firstLine.length > ERROR_PREVIEW_CHARS
      ? `${firstLine.slice(0, ERROR_PREVIEW_CHARS)}…` : firstLine;
    const bodyText = elOptStripAnsi.checked ? text.replace(ANSI_CSI_RE, '') : text;
    return `
      <details class="block danger error-details" data-key="${esc(key)}"${openAttr(key, false)}>
        <summary>
          <span class="summary-label error-summary-label">
            <span class="error-summary-title">${esc(title)}</span>
            <span class="error-summary-preview">${esc(preview)}</span>
          </span>
          ${lines.length > 1 ? `<span class="summary-meta">${lines.length} 行</span>` : ''}
        </summary>
        ${actionHtml}
        <pre class="verbatim compact" data-scroll-key="${esc(key)}:text">${esc(bodyText)}</pre>
      </details>`;
  }

  function renderStreamItem(runId, turn, item, idx) {
    const key = `${runId}:${turn.turnId}:item:${item.id || idx}`;

    if (item.kind === 'reasoning') {
      return `
        <details class="stream-item reasoning" data-key="${esc(key)}"${openAttr(key, false)}>
          <summary>
            <span class="summary-label">思考摘要</span>
            <span class="summary-meta">${esc(item.text.length)} 字</span>
          </summary>
          <div class="item-body">
            <pre class="verbatim prose compact" data-scroll-key="${esc(key)}:txt">${esc(item.text)}</pre>
          </div>
        </details>`;
    }

    if (item.kind === 'agent_message') {
      if (item.isHandoffEcho && !elOptShowEcho.checked) {
        return `
          <details class="stream-item agent-msg" data-key="${esc(key)}"${openAttr(key, false)}>
            <summary>
              <span class="summary-label">Codex 最终回执原文（JSON，与下方结构化回执一致）</span>
              <span class="summary-meta">${esc(item.text.length)} 字</span>
            </summary>
            <div class="item-body">
              <pre class="code-box" data-scroll-key="${esc(key)}:echo">${esc(item.text)}</pre>
            </div>
          </details>`;
      }
      const copyKey = registerCopy(turn.turnId, item.text);
      return `
        <div class="block codex">
          <div class="block-head">
            <span class="block-title">Codex 消息</span>
            <button type="button" class="btn xs" data-copy-key="${esc(copyKey)}">复制</button>
          </div>
          <pre class="verbatim prose">${esc(item.text)}</pre>
        </div>`;
    }

    if (item.kind === 'command') {
      const exitCls = item.status === 'in_progress' ? 'running' : (item.exitCode === 0 ? 'ok' : (item.exitCode != null ? 'err' : ''));
      const exitText = item.status === 'in_progress' ? '运行中' : (item.exitCode != null ? `exit ${item.exitCode}` : item.status);
      return `
        <details class="stream-item" data-key="${esc(key)}"${openAttr(key, false)}>
          <summary>
            <span class="summary-label summary-code">${esc(item.command || '(空命令)')}</span>
            <span class="summary-meta"><span class="pill ${exitCls}">${esc(exitText)}</span></span>
          </summary>
          <div class="item-body">
            <div class="sub-label">命令</div>
            <pre class="code-box">${esc(item.command)}</pre>
            <div class="sub-label">输出${item.outputTruncated ? `（展示前 200K 字符，完整 ${item.outputFullChars.toLocaleString()} 字符可点顶栏 Events 原文）` : ''}</div>
            <pre class="code-box" data-scroll-key="${esc(key)}:out">${esc(item.output || '(无输出)')}</pre>
          </div>
        </details>`;
    }

    if (item.kind === 'mcp_tool') {
      const label = [item.server, item.tool].filter(Boolean).join('.') || 'MCP 工具';
      const stCls = item.status === 'in_progress' ? 'running' : (item.errorText ? 'err' : 'ok');
      return `
        <details class="stream-item" data-key="${esc(key)}"${openAttr(key, false)}>
          <summary>
            <span class="summary-label summary-code">${esc(label)}</span>
            <span class="summary-meta"><span class="pill ${stCls}">${esc(item.status)}</span></span>
          </summary>
          <div class="item-body">
            <div class="sub-label">参数</div>
            <pre class="code-box">${esc(item.argumentsText || '{}')}</pre>
            ${item.errorText ? `<div class="sub-label">错误</div><pre class="code-box">${esc(item.errorText)}</pre>` : ''}
            ${item.resultText ? `<div class="sub-label">结果${item.resultTruncated ? '（已截断，完整见 Events 原文）' : ''}</div><pre class="code-box" data-scroll-key="${esc(key)}:res">${esc(item.resultText)}</pre>` : ''}
          </div>
        </details>`;
    }

    if (item.kind === 'tool_call') {
      return `
        <details class="stream-item" data-key="${esc(key)}"${openAttr(key, false)}>
          <summary>
            <span class="summary-label summary-code">${esc(item.name)}</span>
            <span class="summary-meta"><span class="pill">${esc(item.status)}</span></span>
          </summary>
          <div class="item-body">
            ${item.argumentsText ? `<div class="sub-label">入参</div><pre class="code-box">${esc(item.argumentsText)}</pre>` : ''}
            ${item.outputText ? `<div class="sub-label">输出${item.outputTruncated ? '（已截断，完整见 Rollout 原文）' : ''}</div><pre class="code-box" data-scroll-key="${esc(key)}:out">${esc(item.outputText)}</pre>` : ''}
          </div>
        </details>`;
    }

    if (item.kind === 'file_change') {
      const changes = item.changes || [];
      return `
        <details class="stream-item" data-key="${esc(key)}"${openAttr(key, false)}>
          <summary>
            <span class="summary-label">文件变更（${changes.length}）</span>
            <span class="summary-meta"><span class="pill ok">${esc(item.status)}</span></span>
          </summary>
          <div class="item-body">
            ${changes.map((c) => `
              <div>
                <span class="pill">${esc(c.kind || 'edit')}</span>
                <button type="button" class="file-link" data-file-uri="${esc(c.fileUri || '')}" data-file-path="${esc(c.path)}">${esc(c.path)}</button>
              </div>`).join('')}
          </div>
        </details>`;
    }

    if (item.kind === 'web_search') {
      return `
        <div class="stream-item">
          <div class="block-head">
            <span class="block-title">Web 搜索</span>
            <span class="mono">${esc(item.query)}</span>
          </div>
        </div>`;
    }

    if (item.kind === 'user_message') {
      const copyKey = registerCopy(turn.turnId, item.text);
      const label = item.isFollowUp
        ? 'AGY → Codex · 打断后重开'
        : (item.isSteer ? 'AGY → Codex · 轮中纠偏' : '轮内追加指令');
      const badge = item.isFollowUp
        ? '<span class="pill xs warn">新回合</span>'
        : (item.isSteer ? '<span class="pill xs ok">已进入本轮</span>' : '');
      return `
        <div class="block agy">
          <div class="block-head">
            <span class="block-title">${label} ${badge}</span>
            <button type="button" class="btn xs" data-copy-key="${esc(copyKey)}">复制</button>
          </div>
          <pre class="verbatim prose">${esc(item.text)}</pre>
        </div>`;
    }

    if (item.kind === 'notice') {
      return `
        <div class="block warn">
          <div class="block-head"><span class="block-title">控制事件</span></div>
          <pre class="verbatim compact">${esc(item.message)}</pre>
        </div>`;
    }

    if (item.kind === 'error') {
      const message = String(item.message);
      const trimmed = message.trim();
      if (trimmed.length > ERROR_PREVIEW_CHARS || /[\r\n]/.test(trimmed)) {
        // Anonymous events keep their slot in turn.items even when rollout reasonings are prepended.
        const eventKey = item.id ? `id:${item.id}` : `index:${idx - turn.reasonings.length}`;
        return renderErrorDetails(`${runId}:${turn.turnId}:error:${eventKey}`, '错误事件', message);
      }
      const displayMsg = elOptStripAnsi.checked ? message.replace(ANSI_CSI_RE, '') : message;
      return `
        <div class="block danger">
          <div class="block-head"><span class="block-title">错误事件</span></div>
          <pre class="verbatim compact">${esc(displayMsg)}</pre>
        </div>`;
    }

    return `
      <details class="stream-item" data-key="${esc(key)}"${openAttr(key, false)}>
        <summary>
          <span class="summary-label summary-code">事件：${esc(item.itemType || item.kind)}</span>
          <span class="summary-meta"><span class="pill">${esc(item.status || '')}</span></span>
        </summary>
        <div class="item-body"><pre class="code-box">${esc(item.rawText || JSON.stringify(item, null, 2))}</pre></div>
      </details>`;
  }

  function renderHandoff(runId, turn) {
    const h = turn.handoff;
    if (!h) return '';
    const [stText, stCls] = handoffStatusLabel(h.status);

    const stanceLabels = { accept: 'accept · 接受', partial: 'partial · 部分接受', reject: 'reject · 拒绝' };
    const responsesHtml = h.review_responses?.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">打回质证回应（review_responses）</div>
        ${h.review_responses.map((r) => `
          <div class="handoff-card">
            <div class="meta-row"><strong>${esc(r.id)}</strong><span class="pill ${r.stance === 'accept' ? 'ok' : r.stance === 'partial' ? 'warn' : 'err'}">${esc(stanceLabels[r.stance] || r.stance)}</span>
              <span>${r.applied ? '已落地' : '未落地'}</span></div>
            <div>理由　${esc(r.rationale)}</div>
            ${r.evidence ? `<div>证据　${esc(r.evidence)}</div>` : ''}
            ${r.codex_proposal ? `<div>Codex 建议　${esc(r.codex_proposal)}</div>` : ''}
          </div>`).join('')}
      </div>` : '';

    const changedFilesHtml = Array.isArray(h.changed_files) && h.changed_files.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">改动文件（${h.changed_files.length}）</div>
        ${h.changed_files.map((f) => `
          <div class="handoff-card">
            <button type="button" class="file-link" data-file-uri="${esc(f.fileUri || '')}" data-file-path="${esc(f.path)}">${esc(f.path)}</button>
            <div class="dim">${esc(f.change)}</div>
          </div>`).join('')}
      </div>` : '';

    const guardsHtml = Array.isArray(h.guards_and_fallbacks) && h.guards_and_fallbacks.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">防御与兜底自报（${h.guards_and_fallbacks.length}）</div>
        ${h.guards_and_fallbacks.map((g) => `
          <div class="handoff-card">
            <div class="mono">${esc(g.location)}</div>
            <div>${esc(g.guard)}</div>
            <div class="dim">证据：${esc(g.evidence)}</div>
          </div>`).join('')}
      </div>` : '';

    const verifHtml = Array.isArray(h.verification) && h.verification.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">实测命令（${h.verification.length}）</div>
        ${h.verification.map((v) => `
          <div class="handoff-card">
            <div class="meta-row">
              <span class="pill ${v.exit_code === 0 ? 'ok' : 'err'}">exit ${esc(v.exit_code)}</span>
              <span class="mono">${esc(v.command)}</span>
            </div>
            <div class="dim">${esc(v.result)}</div>
          </div>`).join('')}
      </div>` : '';

    const concernsHtml = Array.isArray(h.design_concerns) && h.design_concerns.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">审查发现 / 设计隐患（${h.design_concerns.length}）</div>
        ${h.design_concerns.map((c) => {
          const isBlock = String(c.issue || '').includes('[BLOCKING]');
          return `
            <div class="handoff-card">
              <div><span class="pill ${isBlock ? 'err' : 'warn'}">${isBlock ? 'BLOCKING' : 'NOTE'}</span> ${esc(c.issue)}</div>
              <div class="dim">证据：${esc(c.evidence)}</div>
              <div>建议：${esc(c.suggestion)}</div>
            </div>`;
        }).join('')}
      </div>` : '';

    const questionsHtml = Array.isArray(h.questions) && h.questions.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">待确认问题（${h.questions.length}）</div>
        ${h.questions.map((q) => `
          <div class="handoff-card">
            <div><strong>${esc(q.question)}</strong></div>
            <div class="dim">代码事实：${esc(q.facts_found)}</div>
            <div>推荐：${esc(q.recommended_option)}</div>
            ${Array.isArray(q.alternatives) && q.alternatives.length ? `<div class="dim">备选：${esc(q.alternatives.join(' / '))}</div>` : ''}
          </div>`).join('')}
      </div>` : '';

    const permHtml = h.permission_request ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">权限申请</div>
        <div class="handoff-card">
          <div><strong>${esc(h.permission_request.action)}</strong></div>
          <div class="mono">${esc((h.permission_request.commands_or_paths || []).join('\n'))}</div>
          <div class="dim">原因：${esc(h.permission_request.reason)} · 可逆：${h.permission_request.reversible ? '是' : '否'}</div>
        </div>
      </div>` : '';

    const listSec = (title, arr) => (Array.isArray(arr) && arr.length ? `
      <div class="handoff-section">
        <div class="handoff-sec-title">${esc(title)}</div>
        <ul class="handoff-list">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
      </div>` : '');

    return `
      <div class="block handoff">
        <div class="block-head">
          <span class="block-title">Codex → AGY 结构化回执 <span class="pill ${stCls}">${esc(stText)}</span></span>
          <div class="block-head-actions">
            <button type="button" class="btn xs" data-run-id="${esc(runId)}" data-raw-turn="${esc(turn.turnId)}" data-raw-kind="handoff">回执 JSON</button>
          </div>
        </div>
        <div class="handoff-body">
          <div class="handoff-section">
            <div class="handoff-sec-title">Summary</div>
            <pre class="verbatim prose" style="padding:0">${esc(h.summary || '')}</pre>
          </div>
          ${h.root_cause ? `<div class="handoff-section"><div class="handoff-sec-title">Root Cause</div><pre class="verbatim prose" style="padding:0">${esc(h.root_cause)}</pre></div>` : ''}
          ${changedFilesHtml}
          ${responsesHtml}
          ${concernsHtml}
          ${guardsHtml}
          ${verifHtml}
          ${questionsHtml}
          ${permHtml}
          ${listSec('自主假设（assumptions）', h.assumptions)}
          ${listSec('未验证项（unverified_gaps）', h.unverified_gaps)}
        </div>
      </div>`;
  }

  function isDirectMessageItem(item) {
    if (item.kind === 'agent_message') return !item.isHandoffEcho || elOptShowEcho.checked;
    return item.kind === 'user_message' || item.kind === 'error' || item.kind === 'notice';
  }

  function formatToolGroupSummary(items) {
    let cmds = 0;
    let tools = 0;
    let changes = 0;
    let searches = 0;
    let reasonings = 0;
    let others = 0;
    let running = false;
    for (const it of items) {
      if (it.status === 'in_progress') running = true;
      if (it.kind === 'command') cmds++;
      else if (it.kind === 'mcp_tool' || it.kind === 'tool_call') tools++;
      else if (it.kind === 'file_change') changes++;
      else if (it.kind === 'web_search') searches++;
      else if (it.kind === 'reasoning') reasonings++;
      else others++;
    }
    const parts = [];
    if (cmds) parts.push(`${cmds} 条命令`);
    if (tools) parts.push(`${tools} 次工具`);
    if (changes) parts.push(`${changes} 处文件变更`);
    if (searches) parts.push(`${searches} 次搜索`);
    if (reasonings) parts.push(`${reasonings} 条思考`);
    if (others) parts.push(`${others} 项其他过程`);
    return { text: parts.join(' · ') || `${items.length} 步`, running };
  }

  function renderTurnFlow(runId, turn) {
    const allItems = [
      ...(turn.reasonings || []).map((text, rIdx) => ({ kind: 'reasoning', id: `rollout-reason-${rIdx}`, status: 'completed', text })),
      ...(turn.items || []),
    ];

    if (allItems.length === 0) {
      return turn.effectiveState === 'running'
        ? '<div class="block codex"><div class="dim" style="padding:8px 10px">Codex 已启动，等待输出…</div></div>'
        : '';
    }

    const hideTools = elOptMessagesOnly.checked;
    const segments = [];
    let toolBuf = [];
    let groupIdx = 0;

    const flushTools = () => {
      if (!toolBuf.length) return;
      if (hideTools) {
        toolBuf = [];
        return;
      }
      const gKey = `${runId}:${turn.turnId}:tools:${groupIdx++}`;
      const info = formatToolGroupSummary(toolBuf.map((x) => x.item));
      const inner = toolBuf.map(({ item, origIdx }) => renderStreamItem(runId, turn, item, origIdx)).join('');
      segments.push(`
        <details class="tool-group" data-key="${esc(gKey)}"${openAttr(gKey, false)}>
          <summary>
            <span class="summary-label">工具调用与过程 · ${esc(info.text)}</span>
            <span class="summary-meta">${info.running ? '<span class="pill running">运行中</span>' : ''}</span>
          </summary>
          <div class="stream-list">${inner}</div>
        </details>`);
      toolBuf = [];
    };

    for (let i = 0; i < allItems.length; i++) {
      const item = allItems[i];
      if (isDirectMessageItem(item)) {
        flushTools();
        segments.push(renderStreamItem(runId, turn, item, i));
      } else {
        toolBuf.push({ item, origIdx: i });
      }
    }
    flushTools();

    if (!segments.length && hideTools && turn.effectiveState === 'running') {
      return '<div class="dim" style="padding:2px 4px">Codex 执行中（工具调用已隐藏）…</div>';
    }

    return segments.join('');
  }

  function renderModelSettings(settings, source, turnNumber, pillClass) {
    if (!source) return { badges: '', stateTitle: '' };
    const { model, effort, service_tier: tier } = settings;
    const requested = source === 'requested';
    const sourceLabel = requested ? '请求参数（待生效）' : `本轮生效（${source}）`;
    const prefix = requested ? '请求 ' : '';
    const fast = /^(priority|fast)$/i.test(tier);
    const standard = tier === 'default';
    const mode = fast ? 'Fast 模式 ' : standard ? '标准模式 ' : '';
    const titleParts = [];
    if (model) titleParts.push(`模型: ${model}`);
    if (effort) titleParts.push(`Effort: ${effort}`);
    if (tier) titleParts.push(`${mode}(service_tier: ${tier})`);
    titleParts.push(sourceLabel, `第 ${turnNumber} 轮`);
    const title = ` title="${esc(titleParts.join(' · '))}"`;
    const badges = [];
    if (model || effort) {
      const inner = model && effort
        ? `${esc(prefix + model)}<span class="pill-sep">·</span><span class="pill-effort">${esc(effort)}</span>`
        : esc(prefix + (model || effort));
      badges.push(`<span class="${pillClass} model"${title}>${inner}</span>`);
    }
    if (tier && !standard) {
      badges.push(`<span class="${pillClass}${fast ? ' fast' : ' tier'}"${title}>${esc(prefix + (fast ? 'Fast' : tier))}</span>`);
    }
    if (requested && !badges.length) badges.push(`<span class="${pillClass} perm"${title}>请求</span>`);
    // A default tier on its own uses the existing state pill for its tooltip.
    return { badges: badges.join(''), stateTitle: badges.length ? '' : title };
  }

  function renderTurnInner(run, turn) {
    const runId = run.id;
    const [stText, stCls] = stateLabel(turn.effectiveState);
    const dur = fmtDuration(turn.startedAt, turn.finishedAt);
    const tok = fmtTokens(turn.usage);
    const settings = renderModelSettings(
      turn.effective || turn.requested, turn.effectiveSource || (turn.requested ? 'requested' : null), turn.turnNumber, 'pill xs',
    );

    const promptKey = `${runId}:${turn.turnId}:prompt`;

    const rawKindLabels = {
      prompt: 'Prompt',
      events: 'Events',
      handoff: 'Handoff',
      status: 'Status',
      stderr: 'Stderr',
      rollout: 'Rollout',
    };

    const rawButtons = (turn.rawFiles || []).map((k) =>
      `<button type="button" class="btn xs" data-run-id="${esc(runId)}" data-raw-turn="${esc(turn.turnId)}" data-raw-kind="${esc(k)}">${esc(rawKindLabels[k] || k)}</button>`
    ).join('');

    const sessionBtn = turn.sessionId && turn.sessionId !== run.sessionId
      ? `<button type="button" class="btn xs primary" data-open-codex="${esc(turn.sessionId)}">跳此会话</button>`
      : '';

    copyPayloadsByTurn.delete(turn.turnId);
    const promptCopyKey = turn.promptText ? registerCopy(turn.turnId, turn.promptText) : '';
    const promptHtml = turn.promptText ? `
      <div class="block agy">
        <details data-key="${esc(promptKey)}"${openAttr(promptKey, true)}>
          <summary>
            <span class="summary-label"><strong>AGY → Codex</strong> · 原样发送内容</span>
            <span class="summary-meta">${esc(turn.promptText.length)} 字</span>
          </summary>
          <div class="block-head" style="border-top:1px solid var(--line)">
            <span>来源：${esc(turn.promptSource)}</span>
            <button type="button" class="btn xs" data-copy-key="${esc(promptCopyKey)}">复制原文</button>
          </div>
          <pre class="verbatim" data-scroll-key="${esc(promptKey)}:pre">${esc(turn.promptText)}</pre>
        </details>
      </div>` : '';

    const streamHtml = renderTurnFlow(runId, turn);

    const errorText = [turn.errors.join('\n'), turn.stderr].filter((text) => text.trim()).join('\n\n');
    const errorsHtml = errorText ? renderErrorDetails(
      `${runId}:${turn.turnId}:errors`,
      turn.errorKind ? `异常 / Stderr (${turn.errorKind})` : '异常 / Stderr',
      errorText,
      turn.rawFiles.includes('stderr') ? `
        <div class="block-head">
          <span>Stderr 原文</span>
          <button type="button" class="btn xs" data-run-id="${esc(runId)}" data-raw-turn="${esc(turn.turnId)}" data-raw-kind="stderr">完整 Stderr</button>
        </div>` : '',
    ) : '';

    return `
      <div class="turn-head">
        <div class="turn-head-left">
          <span>第 ${turn.turnNumber} 轮 · ${esc(modeLabel(turn))}</span>
          <span class="pill ${esc(turn.taskKind)}">${esc(turn.taskKind)}</span>
          <span class="pill ${stCls}"${settings.stateTitle}>${esc(stText)}</span>
          ${dur ? `<span class="dim">${esc(dur)}</span>` : ''}
        </div>
        <div class="turn-head-right">
          ${sessionBtn}
          ${rawButtons}
        </div>
      </div>
      ${(settings.badges || turn.requestedMode || tok || turn.startedAt) ? `
        <div class="meta-row turn-meta">
          ${turn.startedAt ? `<span class="meta-time">${esc(fmtTime(turn.startedAt))}</span>` : ''}
          ${turn.requestedMode ? `<span class="pill xs perm">权限 ${esc(turn.requestedMode)}</span>` : ''}
          ${settings.badges}
          ${tok ? `<span class="meta-tok">${esc(tok)}</span>` : ''}
        </div>` : ''}
      <div class="turn-body">
        ${promptHtml}
        ${streamHtml}
        ${renderHandoff(runId, turn)}
        ${errorsHtml}
      </div>`;
  }

  function renderReviewerModelBadge(model, effort, pillClass = 'pill xs') {
    if (!model && !effort) return '';
    const titleParts = [];
    if (model) titleParts.push(`第三方模型: ${model}`);
    if (effort) titleParts.push(`Effort: ${effort}`);
    const title = ` title="${esc(titleParts.join(' · '))}"`;
    const inner = model && effort
      ? `${esc(model)}<span class="pill-sep">·</span><span class="pill-effort">${esc(effort)}</span>`
      : esc(model || `effort ${effort}`);
    return `<span class="${pillClass} model"${title}>${inner}</span>`;
  }

  function liveReviewTiming(r) {
    if (!r.started_at) return '';
    const clock = (iso) => `<span data-elapsed-from="${Date.parse(iso)}">${fmtElapsed(Date.now() - Date.parse(iso))}</span>`;
    const starting = r.adapter === 'dsh-headless' && !r.review_started_at;
    const parts = [`${starting ? '启动中' : '已运行'} ${clock(r.started_at)}`];
    if (r.timings_ms?.startup_ms != null) parts.push(`启动 ${fmtElapsed(r.timings_ms.startup_ms)}`);
    if (r.review_started_at) parts.push(`审查中 ${clock(r.review_started_at)}`);
    return `<span class="review-timing">${parts.join(' · ')}</span>`;
  }

  function syncReviewClock() {
    clearInterval(reviewClock);
    reviewClock = null;
    if (!canPoll()) return;
    const nodes = elApp.querySelectorAll('[data-elapsed-from]');
    if (!nodes.length) return;
    const tick = () => {
      const now = Date.now();
      for (const node of nodes) node.firstChild.data = fmtElapsed(now - Number(node.dataset.elapsedFrom));
    };
    tick();
    reviewClock = setInterval(tick, 1000);
  }

  function finishedReviewTiming(r) {
    const t = r.timings_ms;
    const parts = [];
    const details = [];
    // The MCP runner measures only the handoff. Its two ledger timestamps span the external call.
    if (r.adapter === 'mcp' && r.started_at && r.finished_at) {
      parts.push(`总耗时 ${fmtElapsed(Date.parse(r.finished_at) - Date.parse(r.started_at))}`);
    }
    if (t) {
      if (t.total_ms != null) {
        if (r.adapter === 'mcp') details.push(`交接 ${t.total_ms}ms`);
        else parts.push(`总耗时 ${fmtElapsed(t.total_ms)}`);
      }
      if (t.startup_ms != null) parts.push(`启动 ${fmtElapsed(t.startup_ms)}`);
      if (t.review_run_ms != null) parts.push(`审查 ${fmtElapsed(t.review_run_ms)}`);
      if (t.process_ms != null && t.review_run_ms == null) parts.push(`进程 ${fmtElapsed(t.process_ms)}`);
      for (const [key, label] of [['snapshot_verify_ms', '快照校验'], ['pre_fingerprint_ms', '审查前指纹'],
        ['post_fingerprint_ms', '审查后指纹'], ['process_ms', '进程']]) {
        if (t[key] != null) details.push(`${label} ${t[key]}ms`);
      }
    }
    const visible = (parts.length ? parts : details).join(' · ');
    return visible ? `<div class="review-timing" title="${details.join(' · ')}">${visible}</div>` : '';
  }

  const assessorReasons = new Map(Object.entries({
    provider_not_enabled: '未启用 Jev', missing_api_key: '缺少密钥', attribution_warnings: '改动归属待核实',
    binary_context_required: '二进制改动待核实', context_budget_exceeded: '超出上下文', timeout: '请求超时',
    auth_error: '认证失败', rate_limited: '请求限流', http_error: '接口错误', network_error: '网络故障',
    invalid_response: '响应无效', needs_caller_context: '缺调用方上下文', low_confidence_borderline: '临界评分置信度低',
    high_risk_probability_mass: '高风险档概率分歧', needs_high_risk_path_evidence: '缺高风险路径证据',
  }));

  function assessorLabel(a) {
    if (!a) return '';
    if (a.provider === 'rule') return '<span class="gate-assessor">评分：规则跳过</span>';
    const model = a.response_model || a.model;
    const parts = ['评分：' + (a.provider === 'typesafe' ? 'Jev' : '子代理') + (model ? ' (' + model + ')' : '')];
    if (a.latency_ms !== null) parts.push(a.latency_ms < 1000 ? a.latency_ms + 'ms' : (a.latency_ms / 1000).toFixed(1) + 's');
    if (a.fallback_reason) parts.push('回退：' + (assessorReasons.get(a.fallback_reason) ?? a.fallback_reason));
    return '<span class="gate-assessor">' + esc(parts.join(' · ')) + '</span>';
  }

  function renderGate(run) {
    const g = run.gate;
    if (!g) return '';
    const title = run.gateDir === run.runDir ? '整单独立审查' : `批次独立审查 · ${esc(run.batchId)}`;
    const raw = (kind, file, text) => `<button type="button" class="btn xs" data-run-id="${esc(run.id)}" data-raw-turn="${esc(file)}" data-raw-kind="${kind}">${text}</button>`;
    const scores = [['规模', g.volume, 3], ['范围', g.scope, 3], ['风险', g.risk, 4], ['总分', g.total_score, 10]]
      .filter(([, score]) => score != null).map(([label, score, max]) => `<span>${label} <b>${esc(score)} / ${max}</b></span>`).join('');
    const excluded = g.excluded_from_scoring;
    const excludedLabel = excluded?.files > 0
      ? `<span title="${esc(excluded.paths.join('\n'))}">已排除 ${esc(excluded.files)} 文件（+${esc(excluded.additions)}/-${esc(excluded.deletions)}）</span>` : '';
    const latestReview = g.third_party_reviews?.at(-1);
    const summaryModelBadge = renderReviewerModelBadge(
      latestReview?.model || g.reviewer?.model,
      latestReview?.effort || g.reviewer?.effort,
      'pill xs',
    );
    const key = run.id + ':gate';
    const verdictMap = {
      pass: ['PASS · 通过', 'ok'],
      changes_requested: ['需修改', 'err'],
      inconclusive: ['无定论', 'warn'],
    };
    const verdictMeta = (v) => (Object.hasOwn(verdictMap, v) ? verdictMap[v] : [v || '未知', 'warn']);
    const showTopReason = !g.review_in_progress && g.final_reason && (!latestReview || g.final_reason !== latestReview.summary);
    return `<details class="block gate-detail" data-key="${esc(key)}"${openAttr(key, ['blocked', 'inconclusive', 'needs_user'].includes(g.final_status))}>
      <summary><span class="summary-label">${title}${g.reviewer?.display_name ? ` · ${esc(g.reviewer.display_name)}` : ''}</span>${g.review_in_progress ? liveReviewTiming(latestReview) : ''}${summaryModelBadge ? `<span class="summary-meta">${summaryModelBadge}</span>` : ''}</summary>
      <div class="handoff-body">
        ${scores ? `<div class="gate-scores">${scores}${assessorLabel(g.assessor)}${excludedLabel}</div>` : ''}
        ${g.snapshot_id ? `<div class="gate-snapshot">snapshot_id <code>${esc(g.snapshot_id)}</code></div>` : ''}
        ${showTopReason ? `<div class="gate-summary-text">${esc(g.final_reason)}</div>` : ''}
        ${g.third_party_reviews.map((r) => {
          const revTitle = r.display_name && r.display_name !== r.reviewer ? `${r.display_name} (${r.reviewer})` : r.reviewer;
          const active = g.review_in_progress && r === latestReview;
          const [vText, vCls] = active ? ['独审中', 'running'] : verdictMeta(r.verdict);
          const modelBadge = renderReviewerModelBadge(r.model || g.reviewer?.model, r.effort || g.reviewer?.effort, 'pill xs');
          const tok = fmtTokens(r.usage);
          const outKey = `${run.id}:gate-r${r.round}:output`;
          const thinkKey = `${run.id}:gate-r${r.round}:thinking`;
          const isJsonOutput = Boolean(r.raw_output) && (/^```json\b/i.test(r.raw_output) || r.raw_output.startsWith('{'));
          const thinkCount = r.thinking ? r.thinking.split(/\n{2,}/).filter(Boolean).length : 0;
          return `<section class="handoff-card"><div class="meta-row">
            <strong>第 ${esc(r.round)} 轮 · ${esc(revTitle)}</strong>
            <span class="pill ${vCls}">${esc(vText)}</span>
            ${!active && r.error_kind ? `<span class="pill xs err">${esc(r.error_kind)}</span>` : ''}
            ${modelBadge}
            ${tok ? `<span class="meta-tok">${esc(tok)}</span>` : ''}
            ${r.metrics?.steps != null ? `<span>${r.metrics.steps} 步</span>` : ''}
            ${r.metrics?.tool_calls != null ? `<span>工具调用 ${r.metrics.tool_calls} 次</span>` : ''}
            ${r.rawFile ? raw('third_party_review', r.rawFile, '审查 JSON') : ''}
            ${r.logFile ? raw('third_party_log', r.logFile, '完整日志') : ''}</div>
            <div class="gate-snapshot"><code>${esc(r.snapshot_id)}</code></div>
            ${active ? '' : finishedReviewTiming(r)}
            ${r.reviewer_session_id ? `<div class="gate-snapshot">审查会话 <code>${esc(r.reviewer_session_id)}</code></div>` : ''}
            ${!active && r.summary ? `<div class="gate-summary-text">${esc(r.summary)}</div>` : ''}
            ${r.findings.map((f) => {
              const isBlock = f.severity === 'blocking';
              return `<div class="gate-finding">
                <div class="meta-row"><span class="pill xs ${isBlock ? 'err' : 'warn'}">${isBlock ? 'BLOCKING' : 'ADVISORY'}</span><strong>${esc(f.issue)}</strong></div>
                ${f.evidence ? `<div class="dim">证据：${esc(f.evidence)}</div>` : ''}
                ${f.suggestion ? `<div>建议：${esc(f.suggestion)}</div>` : ''}
              </div>`;
            }).join('')}
            ${r.thinking ? `<details class="gate-output" data-key="${esc(thinkKey)}"${openAttr(thinkKey, false)}>
              <summary><span class="summary-label">第三方思考过程（${thinkCount} 段）</span></summary>
              <pre class="verbatim prose compact">${esc(r.thinking)}</pre></details>` : ''}
            ${r.raw_output ? `<details class="gate-output" data-key="${esc(outKey)}"${openAttr(outKey, !isJsonOutput)}>
              <summary><span class="summary-label">${isJsonOutput ? '原始结构化回执' : '第三方模型输出'}</span></summary>
              <pre class="verbatim ${isJsonOutput ? '' : 'prose '}compact">${esc(r.raw_output)}</pre></details>` : ''}
          </section>`;
        }).join('')}
        <div>${raw('gate', 'gate-state.json', '查看原始门禁 JSON')}</div>
      </div></details>`;
  }

  function renderHeaderHtml(run, turnsCount) {
    const [stText, stCls] = stateLabel(run.effectiveState);
    const settings = renderModelSettings(
      { model: run.model, effort: run.effort, service_tier: run.serviceTier }, run.metaSource, run.metaTurnNumber, 'pill',
    );
    const metaBadges = [
      `<span class="pill ${esc(run.taskKind)}">${esc(run.taskKind)}</span>`,
      `<span class="pill ${stCls}"${settings.stateTitle}>${esc(stText)}</span>`,
      gatePill(run.gate),
      run.subtaskId ? `<span class="pill perm" title="${esc(run.batchId ? `批次 ${run.batchId}` : '并发子单')}">子单 ${esc(run.subtaskId)}</span>` : '',
      run.worktreePath ? `<span class="pill perm" title="${esc(`隔离 worktree: ${run.worktreePath}`)}">worktree</span>` : '',
      run.mode ? `<span class="pill perm">权限 ${esc(run.mode)}</span>` : '',
      settings.badges,
      run.rolloutOnly ? '<span class="pill warn">归档（读原生 rollout）</span>' : '',
    ].filter(Boolean).join('');

    return `
      <div class="run-header">
        <div class="run-title">${esc(run.title)}</div>
        <div class="meta-row">
          ${metaBadges}
          <span class="meta-tail">${turnsCount} 轮${run.sessionId ? ` · <span class="mono">${esc(run.sessionId.slice(0, 8))}</span>` : ''}</span>
        </div>
        ${run.workDir ? `<div class="meta-path">${esc(run.workDir)}</div>` : ''}
        ${renderGate(run)}
      </div>`;
  }

  function turnSignature(run, turn) {
    // Cover all rendered fields of this turn without depending on total turn count so adding a new turn never rebuilds earlier cards.
    return JSON.stringify({
      n: turn.turnNumber,
      src: turn.source,
      mode: turn.mode,
      tk: turn.taskKind,
      rm: turn.requestedMode,
      st: turn.effectiveState,
      start: turn.startedAt,
      fin: turn.finishedAt,
      eff: turn.effective,
      effectiveSource: turn.effectiveSource,
      requested: turn.requested,
      ctrl: turn.controlEvents,
      tok: turn.usage,
      ek: turn.errorKind,
      errs: turn.errors,
      ps: turn.promptSource,
      p: turn.promptText,
      items: turn.items,
      r: turn.reasonings,
      hr: turn.handoffRaw,
      h: turn.handoff,
      se: turn.stderr,
      rf: turn.rawFiles,
      sid: turn.sessionId,
      diffSid: Boolean(turn.sessionId && turn.sessionId !== run.sessionId),
      msgOnly: elOptMessagesOnly.checked,
      echo: elOptShowEcho.checked,
      stripAnsi: elOptStripAnsi.checked,
    });
  }

  function captureInnerScrolls(rootEl) {
    const map = new Map();
    for (const el of rootEl.querySelectorAll('[data-scroll-key]')) {
      if (el.scrollTop > 0) map.set(el.dataset.scrollKey, el.scrollTop);
    }
    return map;
  }

  function restoreInnerScrolls(rootEl, map) {
    for (const el of rootEl.querySelectorAll('[data-scroll-key]')) {
      const saved = map.get(el.dataset.scrollKey);
      if (saved != null) el.scrollTop = saved;
    }
  }

  function renderDetail(detail, forceFull = false) {
    const wasNearBottom = (document.documentElement.scrollHeight - (window.scrollY + window.innerHeight)) < 72;
    const prevScrollY = window.scrollY;
    const run = detail.run;
    updateTopBar(run);

    const sameRun = !forceFull && renderedRunId === run.id && elApp.querySelector('#turns-slot');

    suppressToggle = true;
    try {
      if (!sameRun) {
        copyPayloadsByTurn.clear();
        renderedTurnSigs.clear();
        renderedRunId = run.id;
        renderedHeaderSig = '';
        elApp.innerHTML = '<div id="run-header-slot"></div><div id="turns-slot"></div>';
      }

      const headerSlot = elApp.querySelector('#run-header-slot');
      const turnsSlot = elApp.querySelector('#turns-slot');

      const headerSig = JSON.stringify([
        run.title, run.taskKind, run.workDir, run.worktreePath, run.subtaskId, run.batchId,
        run.effectiveState, run.mode, run.model, run.effort,
        run.gateDir, run.gate,
        run.serviceTier, run.metaSource, run.metaTurnNumber, run.sessionId, run.rolloutOnly, detail.turns.length,
      ]);
      if (headerSig !== renderedHeaderSig) {
        renderedHeaderSig = headerSig;
        headerSlot.innerHTML = renderHeaderHtml(run, detail.turns.length);
        syncReviewClock();
      }

      // Incrementally patch ONLY turns whose content actually changed, keeping earlier turns' DOM, scroll, focus & selection intact.
      const existingByTurnId = new Map();
      for (const el of turnsSlot.querySelectorAll(':scope > section.turn-card[data-turn-id]')) {
        existingByTurnId.set(el.dataset.turnId, el);
      }

      const activeIds = new Set();
      let prevNode = null;

      for (let i = 0; i < detail.turns.length; i++) {
        const turn = detail.turns[i];
        activeIds.add(turn.turnId);
        const sig = turnSignature(run, turn);
        let card = existingByTurnId.get(turn.turnId);

        if (!card) {
          card = document.createElement('section');
          card.className = 'turn-card';
          card.dataset.turnId = turn.turnId;
          card.innerHTML = renderTurnInner(run, turn);
          renderedTurnSigs.set(turn.turnId, sig);
          if (prevNode) prevNode.after(card);
          else turnsSlot.prepend(card);
        } else {
          if (renderedTurnSigs.get(turn.turnId) !== sig) {
            const scrolls = captureInnerScrolls(card);
            card.innerHTML = renderTurnInner(run, turn);
            restoreInnerScrolls(card, scrolls);
            renderedTurnSigs.set(turn.turnId, sig);
          }
          if (prevNode && card.previousElementSibling !== prevNode) {
            prevNode.after(card);
          } else if (!prevNode && card !== turnsSlot.firstElementChild) {
            turnsSlot.prepend(card);
          }
        }
        prevNode = card;
      }

      for (const [tid, el] of existingByTurnId.entries()) {
        if (!activeIds.has(tid)) {
          el.remove();
          renderedTurnSigs.delete(tid);
          copyPayloadsByTurn.delete(tid);
        }
      }
    } finally {
      suppressToggle = false;
    }

    if (elOptAutoFollow.checked && run.effectiveState === 'running' && wasNearBottom) {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });
    } else if (!sameRun) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    } else {
      window.scrollTo({ top: prevScrollY, behavior: 'auto' });
    }
  }

  function renderEmptyOrError(html) {
    renderedRunId = '';
    renderedHeaderSig = '';
    renderedTurnSigs.clear();
    copyPayloadsByTurn.clear();
    currentEtag = '';
    currentDetail = null;
    elApp.innerHTML = html;
    syncReviewClock();
  }

  async function openCodexSession(sessionId) {
    if (!sessionId) return;
    try {
      const data = await apiPost('/api/open-codex', { sessionId, conversationId, workspaces });
      if (data.ok) {
        showToast('正在打开 Codex 桌面端…');
      } else {
        await copyText(`codex://threads/${sessionId}`, '唤起失败，已复制链接');
      }
    } catch {
      await copyText(`codex://threads/${sessionId}`, '唤起失败，已复制链接');
    }
  }

  function updateRawHeader() {
    const loadedKb = (rawState.nextOffset / 1024).toFixed(1);
    const totalKb = (rawState.totalBytes / 1024).toFixed(1);
    const decompNote = rawState.decompressed ? ' · 已解压 zstd' : '';
    const rangeNote = rawState.hasMore ? `已加载 ${loadedKb} / ${totalKb} KB` : `${totalKb} KB`;
    elRawTitle.textContent = rawState.filename || `${rawState.kind} 原文`;
    elRawSub.textContent = `${rawState.path} · ${rangeNote}${decompNote}`;
    elRawLoadMore.hidden = !rawState.hasMore;
    elRawLoadMore.disabled = false;
  }

  async function fetchRawPage(append) {
    const gen = append ? rawGen : ++rawGen;
    const offset = append ? rawState.nextOffset : 0;
    if (append) elRawLoadMore.disabled = true;

    try {
      const data = await apiPost('/api/raw', {
        runId: rawState.runId,
        turnId: rawState.turnId,
        kind: rawState.kind,
        offset,
        limit: RAW_PAGE_BYTES,
        conversationId,
        workspaces,
      });
      if (gen !== rawGen || !elRawDialog.open) return;
      if (data.error) {
        if (!append) {
          elRawSub.textContent = data.error;
          elRawContent.textContent = `无法读取原始文件：${data.message || data.error}`;
          elRawLoadMore.hidden = true;
        } else {
          showToast(`加载后续片段失败：${data.error}`);
          elRawLoadMore.disabled = false;
        }
        return;
      }
      rawState.filename = data.filename || rawState.filename;
      rawState.path = data.path || rawState.path;
      rawState.content = append ? (rawState.content + (data.content || '')) : (data.content || '');
      rawState.nextOffset = data.nextOffset ?? rawState.content.length;
      rawState.totalBytes = data.totalBytes ?? rawState.nextOffset;
      rawState.hasMore = Boolean(data.hasMore);
      rawState.truncated = Boolean(data.hasMore);
      rawState.decompressed = Boolean(data.decompressed);

      updateRawHeader();
      elRawContent.textContent = rawState.content || '(空文件)';
    } catch (err) {
      if (gen !== rawGen || !elRawDialog.open) return;
      if (!append) {
        elRawSub.textContent = '读取失败';
        elRawContent.textContent = String(err?.message || err);
        elRawLoadMore.hidden = true;
      } else {
        showToast('加载失败');
        elRawLoadMore.disabled = false;
      }
    }
  }

  function openRawModal(runId, turnId, kind) {
    const targetRunId = runId || renderedRunId || selectedRunId;
    if (!targetRunId) return;
    rawState = {
      runId: targetRunId,
      turnId,
      kind,
      content: '',
      nextOffset: 0,
      totalBytes: 0,
      hasMore: false,
      truncated: false,
      path: '',
      filename: '',
      decompressed: false,
    };
    elRawTitle.textContent = `${kind.toUpperCase()} 原文`;
    elRawSub.textContent = '读取中…';
    elRawContent.textContent = '';
    elRawLoadMore.hidden = true;
    if (!elRawDialog.open) elRawDialog.showModal();
    fetchRawPage(false);
  }

  function isActive(run) {
    return run && (run.effectiveState === 'running' || run.gate?.review_in_progress);
  }

  function canPoll() {
    return paneVisible && !document.hidden;
  }

  function showWarning() {
    elLiveDot.className = 'live-dot warn';
    elLiveDot.title = listWarning || detailWarning;
  }

  function cancelDetail() {
    clearTimeout(detailTimer);
    detailTimer = null;
    detailGen++;
    loadingDetail = false;
  }

  function requestDetail(reset = false) {
    cancelDetail();
    if (reset) currentEtag = '';
    if (canPoll() && selectedRunId) pollDetail(detailGen, selectedRunId, IDLE_POLL_MS);
  }

  async function pollDetail(gen, id, idleMs) {
    if (gen !== detailGen || !canPoll()) return;
    loadingDetail = true;
    let delay = IDLE_POLL_MS;
    try {
      const detail = await apiPost('/api/run', { id, etag: currentEtag, conversationId, workspaces });
      if (gen !== detailGen) return;
      const recovering = detailWarning;
      detailWarning = '';
      if (detail.error) {
        updateTopBar(null);
        renderEmptyOrError(`<p class="empty">读取派单详情失败：${esc(detail.message || detail.error)}</p>`);
        return;
      }
      if (!detail.unchanged) {
        currentEtag = detail.etag || '';
        currentDetail = detail;
        renderDetail(detail);
      } else if (recovering && currentDetail) {
        updateTopBar(currentDetail.run);
      }
      if (listWarning) showWarning();
      if (isActive(currentDetail?.run)) delay = FAST_POLL_MS;
      else if (detail.unchanged) delay = Math.min(idleMs, MAX_IDLE_POLL_MS);
    } catch {
      if (gen !== detailGen) return;
      detailWarning = '与 sidecar 连接中断，正在重试';
      showWarning();
    } finally {
      if (gen === detailGen) {
        loadingDetail = false;
        const nextIdle = delay === FAST_POLL_MS ? IDLE_POLL_MS : Math.min(delay + IDLE_POLL_MS, MAX_IDLE_POLL_MS);
        detailTimer = setTimeout(() => pollDetail(gen, id, nextIdle), delay);
      }
    }
  }

  function applyList(payload) {
    runsList = payload.runs;
    listEtag = payload.etag || '';
    if (!runsList.length) {
      selectedRunId = '';
      userPickedRun = false;
      cancelDetail();
      renderSelect();
      updateTopBar(null);
      renderEmptyOrError('<p class="empty">当前还没有检测到 <code>codex-loop</code> 派单记录。<br>在对话中通过 <code>/codex-loop</code> 派单后，这里会自动实时展示双向交互原文。</p>');
      return;
    }

    const selected = runsList.find((r) => r.id === selectedRunId);
    if (!selected) {
      selectedRunId = payload.defaultRunId || runsList[0].id;
      userPickedRun = false;
    } else if (!userPickedRun && !isActive(selected) && payload.defaultRunId !== selectedRunId) {
      const newest = runsList.find((r) => r.id === payload.defaultRunId && r.scope === 'conversation');
      if (newest) selectedRunId = newest.id;
    }
    renderSelect();
  }

  async function pollList(gen, force = false, syncDetail = false) {
    if (gen !== listGen || !canPoll()) return;
    try {
      const payload = await apiPost('/api/runs', { conversationId, workspaces, etag: listEtag, selectedRunId, force });
      if (gen !== listGen) return;
      if (payload.error) {
        listWarning = `刷新列表失败：${payload.message || payload.error}`;
        showWarning();
        return;
      }
      const recovering = listWarning;
      listWarning = '';
      const previous = runsList.find((r) => r.id === selectedRunId);
      if (!payload.unchanged) applyList(payload);
      if (!selectedRunId) {
        if (recovering) updateTopBar(null);
        return;
      }
      const selected = runsList.find((r) => r.id === selectedRunId);
      if (recovering && !detailWarning && currentDetail?.run.id === selectedRunId) updateTopBar(currentDetail.run);

      if (!previous || previous.id !== selectedRunId) {
        requestDetail(true);
      } else if (syncDetail || (!loadingDetail && detailTimer === null)) {
        requestDetail(force);
      } else if (!loadingDetail && !isActive(currentDetail?.run) && !payload.unchanged) {
        // A resumed task or a review starting while idle must not wait for the backoff.
        if (previous.updatedAt !== selected.updatedAt || previous.effectiveState !== selected.effectiveState
          || previous.gate?.final_status !== selected.gate?.final_status || isActive(selected)) requestDetail();
      }
    } catch {
      if (gen !== listGen) return;
      listWarning = '与 sidecar 连接中断，正在重试';
      showWarning();
    } finally {
      if (gen === listGen) listTimer = setTimeout(() => pollList(gen), LIST_POLL_MS);
    }
  }

  function syncPanel(force = false) {
    clearTimeout(listTimer);
    listGen++;
    cancelDetail();
    if (force) {
      listEtag = '';
      currentEtag = '';
    }
    if (canPoll()) pollList(listGen, force, true);
  }

  // Event bindings
  document.addEventListener('toggle', (event) => {
    if (suppressToggle) return;
    const target = event.target;
    if (target instanceof HTMLDetailsElement && target.dataset.key) {
      openState.set(target.dataset.key, target.open);
    }
  }, { capture: true });

  function switchSelectedRun(nextRunId) {
    selectedRunId = nextRunId;
    userPickedRun = true;
    renderSelect();
    // Prevent top-bar buttons from acting on the previously rendered run while the newly selected run loads.
    elBtnOpenCodex.disabled = true;
    elBtnCopyLink.disabled = true;
    elLiveDot.className = 'live-dot';
    elLiveDot.title = '切换中…';
    requestDetail(true);
  }

  elRunList.addEventListener('beforetoggle', (event) => {
    listOpen = event.newState === 'open';
    if (listOpen) {
      renderChoices();
      clearTimeout(listTimer);
      pollList(++listGen);
    }
  });

  elActiveCount.addEventListener('click', () => {
    const running = runsList.filter((r) => r.effectiveState === 'running');
    if (running.length < 2) return;
    const idx = running.findIndex((r) => r.id === selectedRunId);
    const next = running[(idx + 1) % running.length];
    switchSelectedRun(next.id);
  });

  elRunList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-run]');
    if (button) {
      elRunList.hidePopover();
      switchSelectedRun(button.dataset.run);
      elSelect.focus();
    }
  });

  elBtnOpenCodex.addEventListener('click', () => {
    if (!currentDetail?.run || currentDetail.run.id !== selectedRunId) return;
    openCodexSession(currentDetail.run.sessionId);
  });

  elBtnCopyLink.addEventListener('click', () => {
    if (!currentDetail?.run || currentDetail.run.id !== selectedRunId) return;
    const url = currentDetail.run.desktopUrl;
    if (url) copyText(url, '已复制 Codex 会话链接');
  });

  document.getElementById('menu-expand-all').addEventListener('click', () => {
    suppressToggle = true;
    try {
      for (const d of elApp.querySelectorAll('details[data-key]')) {
        d.open = true;
        openState.set(d.dataset.key, true);
      }
    } finally {
      suppressToggle = false;
    }
    elMenu.hidePopover?.();
  });

  document.getElementById('menu-collapse-all').addEventListener('click', () => {
    suppressToggle = true;
    try {
      for (const d of elApp.querySelectorAll('details[data-key]')) {
        d.open = false;
        openState.set(d.dataset.key, false);
      }
    } finally {
      suppressToggle = false;
    }
    elMenu.hidePopover?.();
  });

  document.getElementById('menu-copy-rundir').addEventListener('click', () => {
    const dir = currentDetail?.run?.runDir;
    if (dir) copyText(dir, '已复制运行目录');
    elMenu.hidePopover?.();
  });

  document.getElementById('menu-refresh').addEventListener('click', () => {
    syncPanel(true);
    elMenu.hidePopover?.();
  });

  elOptMessagesOnly.addEventListener('change', () => {
    if (currentDetail) renderDetail(currentDetail, true);
  });

  elOptShowEcho.addEventListener('change', () => {
    if (currentDetail) renderDetail(currentDetail, true);
  });

  elOptStripAnsi.addEventListener('change', () => {
    if (currentDetail) renderDetail(currentDetail, true);
  });

  elApp.addEventListener('click', (event) => {
    const summary = event.target.closest('details[data-key] > summary');
    if (summary) {
      // A refresh can replace the details before the browser delivers its queued toggle event.
      const details = summary.parentElement;
      openState.set(details.dataset.key, !details.open);
      return;
    }
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.dataset.copyKey) {
      const text = lookupCopy(btn.dataset.copyKey);
      if (text !== undefined) copyText(text, '已复制原文');
    } else if (btn.dataset.rawTurn && btn.dataset.rawKind) {
      openRawModal(btn.dataset.runId || '', btn.dataset.rawTurn, btn.dataset.rawKind);
    } else if (btn.dataset.fileUri !== undefined || btn.dataset.filePath) {
      openWorkspaceFile(btn.dataset.fileUri || '', btn.dataset.filePath || '');
    } else if (btn.dataset.openCodex) {
      openCodexSession(btn.dataset.openCodex);
    }
  });

  elRawLoadMore.addEventListener('click', () => fetchRawPage(true));
  document.getElementById('raw-copy').addEventListener('click', () => {
    const label = rawState.truncated ? '已复制当前已加载片段（非完整文件）' : '已复制完整原文';
    copyText(rawState.content, label);
  });
  document.getElementById('raw-close').addEventListener('click', () => elRawDialog.close());
  elRawDialog.addEventListener('close', () => { rawGen++; });
  elRawDialog.addEventListener('click', (event) => {
    if (event.target === elRawDialog) elRawDialog.close();
  });

  function syncVisibility() {
    syncReviewClock();
    syncPanel();
  }

  function start() {
    document.addEventListener('visibilitychange', syncVisibility);

    // The SDK replays an existing workspace on subscription. A missing or
    // delayed first host message must not block discovery by conversation ID.
    const applyWorkspaces = (uris) => {
      const next = uris.filter(Boolean);
      if (JSON.stringify(next) === JSON.stringify(workspaces)) return;
      workspaces = next;
      if (listGen) syncPanel(true);
    };
    if (window.sidecar?.onWorkspaceChange) {
      window.sidecar.onWorkspaceChange(applyWorkspaces);
    } else if (window.sidecar?.getWorkspaceUris) {
      window.sidecar.getWorkspaceUris().then(applyWorkspaces, (err) => {
        console.warn('无法读取工作区，按当前对话加载派单', err);
      });
    }

    if (window.top === window.self) {
      syncPanel();
      return;
    }
    // Start without waiting for the first intersection. The host may draw
    // overlays over a visible pane, so occlusion is not a reliable hidden flag.
    queueMicrotask(() => syncPanel());
    let intersects = true;
    const updatePane = () => {
      const visible = intersects && window.innerWidth > 0 && window.innerHeight > 0;
      if (visible === paneVisible) return;
      paneVisible = visible;
      syncVisibility();
    };
    window.addEventListener('resize', updatePane);
    const observer = new IntersectionObserver((entries) => {
      intersects = entries.at(-1).isIntersecting;
      updatePane();
    });
    observer.observe(document.documentElement);
  }

  start();
})();
