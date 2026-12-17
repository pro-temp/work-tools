window.__ModuleLoader__.load({
  id: 'token-board',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const zh = {
      lang: 'zh', title: 'Token 用量', subtitle: '聚合本机编码代理的 Token 消耗与成本，数据由 ccusage 提供。', eyebrow: 'LOCAL · PRIVATE',
      settings: '设置', refresh: '刷新数据', close: '关闭', cancel: '取消', apply: '应用并查询',
      statusPending: '正在检测 ccusage', statusMissing: '未安装 ccusage', statusError: 'ccusage 状态异常', statusReady: 'ccusage {version}',
      sourceFilter: '来源筛选', allSources: '全部来源', modelFilter: '模型筛选', allModels: '全部模型', rangeFilter: '日期范围',
      today: '今日', last7: '7 天', last30: '30 天', allTime: '全部', custom: '自定义',
      totalTokens: '真实消耗 Tokens', cachedData: '上次结果', activeDays: '活跃天数', totalCost: '总成本', pricedCost: '已计价成本',
      unpriced: '未计价', partialCost: '{cost}（部分）', costHint: '由系统 ccusage 离线计价。', costIncompleteHint: '缺少模型信息或可用价格的记录未计入金额。',
      input: '新增输入', output: '模型输出', cacheCreation: '缓存创建', cacheRead: '缓存读取', cacheRatio: '缓存占比', cacheRatioHint: '缓存读取 / 总 Tokens',
      modelStats: '模型统计', model: '模型', tokens: '总 Tokens', inputShort: '输入', outputShort: '输出', cost: '成本',
      empty: '当前筛选条件下没有使用记录', loading: '正在查询…', waiting: '等待首次查询', refreshFailed: '数据刷新失败', updated: '{time} 已更新', duration: '本地查询 {seconds}s',
      quotaTitle: 'Codex 额度', localOnly: '仅本机读取', quotaLoading: '正在读取 Codex 额度…', quotaFailed: '额度读取失败',
      quotaEmpty: '尚未找到 Codex 额度快照', quotaEmptyHint: '使用 Codex 完成一次请求后，再点击刷新。',
      leftShare: '剩余 {percent}', pastShare: '当时剩余 {percent}', expiredWindow: '额度快照已过期',
      weeklyPeriod: '每周限额', dailyPeriod: '每日限额', windowDays: '{n} 天限额', windowHours: '{n} 小时限额', windowMinutes: '{n} 分钟限额',
      resetPending: '等待额度快照更新', resetDays: '{d} 天 {h} 小时后重置', resetHours: '{h} 小时 {m} 分钟后重置', resetMinutes: '{m} 分钟后重置',
      ageNow: '刚刚更新', ageMinutes: '{n} 分钟前更新', ageHours: '{n} 小时前更新', ageDays: '{n} 天前更新',
      estimateTotal: '预计周期总 Token', estimatePartial: '样本不完整', estimateCost: 'API 等效金额', estimatePricedPart: 'API 等效金额（部分）',
      costUnavailable: '暂无可用定价', estimateUnavailable: '暂不可用', estimateUnavailableHint: '当前进度或本地 Token 样本不足，暂时无法折算总量。',
      sampleTokens: '本周期本机 Token', includedSessions: '{n} 个会话', remainingTokens: '预计剩余 Token', sampleCost: '本机 {value}',
      rateLabel: '每 1% Token 中位数', intervals: '{n} 个有效区间', historical: '含上周期 {n} 个', previousCycle: '上周期',
      intervalTitle: '每 1% Token 消耗', intervalRange: '剩余额度', intervalTime: '本地时段', intervalTokens: '实际 Token',
      normalizedRate: '折合每 1% 约 {value}', intervalHint: '只用连续、完整的区间估算。标为「不完整」的记录仍计入本机用量。', estimateNotes: '估算说明',
      incompleteCount: '{n} 个不完整', gap: '不完整 · 中断后', jump: '不完整 · 跳变后', lateStart: '不完整 · 途中开始',
      forkHint: '分叉计数提示', estimatedTotalCost: '预计总额 {value}', remainingCost: '预计剩余 {value}',
      confidenceLow: '样本可信度低', confidenceMedium: '样本可信度中等', confidenceHigh: '样本可信度较高',
      awaitingRate: '等待首个有效区间', awaitingHint: '途中开始记录、中断或跳变后，首次下降只确定起点。再下降 1 个百分点后刷新即可查看估算。',
      exhaustedHint: '本周期额度已用完。重置后在本机使用 Codex，再刷新数据。',
      refreshHint: '换电脑后，先在本机使用一次 Codex，再点「刷新数据」。',
      omittedNotice: '样本不完整：另有 {n} 个会话未计入（{details}），Token 与金额估值可能偏低，缺失幅度未知。每日明细也仅包含已纳入的样本。',
      omittedItem: '{label} {n} 个', replayedNotice: '其中 {n} 个分叉按连续 Token 序列识别继承记录并去重，仍存在识别误差的可能。',
      independentNotice: '另有 {n} 个分叉根据连续统计推断为从零计数，仍存在识别误差的可能。',
      unpricedNote: '{value} Token 缺少定价{models}，未计入金额。',
      pricedNote: '金额按本周期本机样本的 ccusage 平均单价折算，仅供参考。',
      estimateBasis: '每个区间按实际进度折算到 1%，取中位数乘以剩余百分点。多台设备同时使用可能低估。',
      missingModel: '缺少模型信息',
      readFailed: '日志读取或解析失败', missingParent: '缺少父会话日志', parentUnavailable: '父会话日志或继承关系不可用',
      ambiguousParent: '多份父日志均匹配，无法唯一确认', unverifiedFork: '无法确认继承边界或独立计数', invalidUsage: '用量数值无法安全汇总',
      dailyTitle: '本周期每日用量', dailyDays: '{n} 天', dailyNone: '暂无样本', dailyEmpty: '当前周期尚未找到可用的本地 Token 样本。', date: '日期', codexTokens: '本机 Token',
      dailyDetail: '输入 {input} · 缓存输入 {cached} · 输出 {output} · 推理 {reasoning}',
      snapshotSource: '服务端快照 · 本地 JSONL', pool: '额度池 {name}', legacyPool: '旧版 Codex', planUnknown: '套餐标识未知', planRaw: '服务端套餐标识 {plan}',
      engine: 'ccusage 数据引擎', checking: '正在检测安装状态…', notInstalled: '未检测到 ccusage，可通过右侧按钮一键安装。', currentVersion: '当前版本 {version}',
      versionUnknown: '无法读取 ccusage 版本。', install: '一键安装', upgrade: '一键升级', upgrading: '正在安装…', ready: 'ccusage {version} 已就绪',
      engineNote: '总览与周期金额均使用系统 ccusage 的离线默认计价，升级后手动刷新生效。',
      upgradeNote: '安装与升级执行 npm install --global ccusage@latest：会访问 npm 网络，并以完全访问权限运行（npm 全局目录不在工作区内）。普通查询固定使用 --offline。',
      privacyNote: '使用记录与 Codex 额度均在本机解析，原始日志和对话内容不进入界面或模型工具。',
      rangeTitle: '自定义日期范围', rangeStart: '开始日期', rangeEnd: '结束日期', rangeNote: '按自然日查询并包含结束日期，日期分组遵循本机时区。',
      rangeInvalid: '请选择有效的开始和结束日期', rangeOrder: '开始日期不能晚于结束日期',
    };
    const en = {
      lang: 'en', title: 'Token usage', subtitle: 'Token consumption and cost of local coding agents, reported by ccusage.', eyebrow: 'LOCAL · PRIVATE',
      settings: 'Settings', refresh: 'Refresh data', close: 'Close', cancel: 'Cancel', apply: 'Apply and query',
      statusPending: 'Checking ccusage', statusMissing: 'ccusage not installed', statusError: 'ccusage error', statusReady: 'ccusage {version}',
      sourceFilter: 'Source filter', allSources: 'All sources', modelFilter: 'Model filter', allModels: 'All models', rangeFilter: 'Date range',
      today: 'Today', last7: '7 days', last30: '30 days', allTime: 'All', custom: 'Custom',
      totalTokens: 'Tokens consumed', cachedData: 'Previous result', activeDays: 'Active days', totalCost: 'Total cost', pricedCost: 'Priced cost',
      unpriced: 'Unpriced', partialCost: '{cost} (partial)', costHint: 'Priced offline by the installed ccusage.', costIncompleteHint: 'Records without a model or available price are excluded from the amount.',
      input: 'New input', output: 'Output', cacheCreation: 'Cache writes', cacheRead: 'Cache reads', cacheRatio: 'Cache share', cacheRatioHint: 'Cache reads / total tokens',
      modelStats: 'Models', model: 'Model', tokens: 'Total tokens', inputShort: 'Input', outputShort: 'Output', cost: 'Cost',
      empty: 'No usage for the current filters', loading: 'Querying…', waiting: 'Waiting for the first query', refreshFailed: 'Refresh failed', updated: 'Updated {time}', duration: 'Local query {seconds}s',
      quotaTitle: 'Codex quota', localOnly: 'Read locally', quotaLoading: 'Reading the Codex quota…', quotaFailed: 'Quota read failed',
      quotaEmpty: 'No Codex quota snapshot found', quotaEmptyHint: 'Complete one Codex request, then refresh.',
      leftShare: '{percent} remaining', pastShare: '{percent} remaining at snapshot', expiredWindow: 'Quota snapshot expired',
      weeklyPeriod: 'Weekly limit', dailyPeriod: 'Daily limit', windowDays: '{n}-day limit', windowHours: '{n}-hour limit', windowMinutes: '{n}-minute limit',
      resetPending: 'Waiting for a new snapshot', resetDays: 'Resets in {d}d {h}h', resetHours: 'Resets in {h}h {m}m', resetMinutes: 'Resets in {m}m',
      ageNow: 'Updated just now', ageMinutes: 'Updated {n} min ago', ageHours: 'Updated {n} h ago', ageDays: 'Updated {n} d ago',
      estimateTotal: 'Estimated cycle tokens', estimatePartial: 'Incomplete sample', estimateCost: 'API-equivalent cost', estimatePricedPart: 'API-equivalent cost (partial)',
      costUnavailable: 'No price available', estimateUnavailable: 'Unavailable', estimateUnavailableHint: 'Progress or local token samples are not sufficient for an estimate yet.',
      sampleTokens: 'Local tokens this cycle', includedSessions: '{n} sessions', remainingTokens: 'Estimated tokens left', sampleCost: 'Local {value}',
      rateLabel: 'Median tokens per 1%', intervals: '{n} valid intervals', historical: '{n} from last cycle', previousCycle: 'Last cycle',
      intervalTitle: 'Token usage per 1%', intervalRange: 'Quota remaining', intervalTime: 'Local time', intervalTokens: 'Actual tokens',
      normalizedRate: '≈ {value} per 1%', intervalHint: 'Only complete intervals inform the estimate. Partial intervals still count toward local usage.', estimateNotes: 'How estimates work',
      incompleteCount: '{n} partial', gap: 'Partial · after gap', jump: 'Partial · after jump', lateStart: 'Partial · late start',
      forkHint: 'Fork counting note', estimatedTotalCost: 'Estimated total {value}', remainingCost: 'Estimated left {value}',
      confidenceLow: 'Low confidence', confidenceMedium: 'Medium confidence', confidenceHigh: 'Higher confidence',
      awaitingRate: 'Waiting for a complete interval', awaitingHint: 'After a late start, gap or jump, the first drop sets the baseline. Refresh after the next full percentage point.',
      exhaustedHint: 'No quota remains this cycle. After the reset, use Codex on this device and refresh.',
      refreshHint: 'After switching devices, use Codex on this device once, then select Refresh data.',
      omittedNotice: 'Incomplete sample: {n} more sessions were excluded ({details}). Token and cost estimates may be low by an unknown amount. Daily rows include only counted samples.',
      omittedItem: '{label}: {n}', replayedNotice: '{n} forks had inherited records identified from continuous token sequences and removed; identification may be imperfect.',
      independentNotice: '{n} forks were inferred to count from zero; the inference may be imperfect.',
      unpricedNote: '{value} tokens without pricing{models} were excluded from costs.',
      pricedNote: 'Cost uses the average ccusage price for local tokens this cycle. It is not a subscription bill.',
      estimateBasis: 'The median tokens per 1% is multiplied by the remaining percentage points. Concurrent use across devices may lower the estimate.',
      missingModel: 'missing model',
      readFailed: 'log unreadable', missingParent: 'parent log missing', parentUnavailable: 'parent log or lineage unavailable',
      ambiguousParent: 'several parent logs match', unverifiedFork: 'fork boundary unverified', invalidUsage: 'usage values cannot be summed safely',
      dailyTitle: 'Daily usage this cycle', dailyDays: '{n} days', dailyNone: 'No samples', dailyEmpty: 'No usable local token samples in this cycle yet.', date: 'Date', codexTokens: 'Local tokens',
      dailyDetail: 'Input {input} · cached input {cached} · output {output} · reasoning {reasoning}',
      snapshotSource: 'Server snapshot · local JSONL', pool: 'Pool {name}', legacyPool: 'Legacy Codex', planUnknown: 'Plan unknown', planRaw: 'Server plan {plan}',
      engine: 'ccusage data engine', checking: 'Checking installation…', notInstalled: 'ccusage was not found. Install it with the button.', currentVersion: 'Version {version}',
      versionUnknown: 'The ccusage version could not be read.', install: 'Install', upgrade: 'Upgrade', upgrading: 'Installing…', ready: 'ccusage {version} is ready',
      engineNote: 'Overview and cycle amounts use the offline default pricing of the installed ccusage; refresh after upgrading.',
      upgradeNote: 'Install and upgrade run npm install --global ccusage@latest. This contacts the npm registry and runs with full access, because the global npm directory is outside the workspace. Queries always use --offline.',
      privacyNote: 'Usage records and the Codex quota are parsed locally; raw logs and conversations never reach this page or model tools.',
      rangeTitle: 'Custom date range', rangeStart: 'Start date', rangeEnd: 'End date', rangeNote: 'Whole days, end date included, grouped in the local time zone.',
      rangeInvalid: 'Choose valid start and end dates', rangeOrder: 'The start date cannot be after the end date',
    };

    const css = `
      .tp{height:100%;overflow:auto;box-sizing:border-box;padding:28px 32px 40px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font:inherit;font-size:14px}
      .tp *,.tp-dialog *{box-sizing:border-box}.tp-inner{max-width:1280px;margin:0 auto;display:flex;flex-direction:column;gap:18px}
      .tp h1{margin:0;font-size:24px;font-weight:600}.tp h2{margin:0;font-size:17px;font-weight:600}.tp p{margin:0}
      .tp-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}.tp-head-copy{display:flex;flex-direction:column;gap:6px}
      .tp-eyebrow{font-size:11px;font-weight:600;letter-spacing:.16em;color:var(--dsw-alias-label-tertiary)}.tp-muted{color:var(--dsw-alias-label-secondary)}
      .tp-actions,.tp-toolbar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
      .tp-badge{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:13px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
      .tp-badge i{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}.tp-badge[data-tone=ready] i{background:var(--dsw-alias-state-success-primary)}
      .tp-badge[data-tone=missing] i,.tp-badge[data-tone=error] i{background:var(--dsw-alias-state-error-primary)}
      .tp button,.tp select,.tp-dialog button,.tp-dialog input{font:inherit;color:var(--dsw-alias-label-primary)}
      .tp-button,.tp-icon{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;height:36px;padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;white-space:nowrap}
      .tp-button:hover:not(:disabled),.tp-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.tp-button:disabled,.tp-icon:disabled{opacity:.55;cursor:default}
      .tp-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)!important;border-color:transparent}.tp-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
      .tp-icon{width:36px;padding:0}.tp-icon[data-busy=true] svg{animation:tp-spin 1s linear infinite}@keyframes tp-spin{to{transform:rotate(360deg)}}
      .tp-segment{display:inline-flex;flex-wrap:wrap;padding:3px;gap:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
      .tp-segment button{border:0;background:transparent;height:30px;padding:0 12px;border-radius:9px;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;gap:7px;cursor:pointer;white-space:nowrap}
      .tp-segment button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .tp-segment button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font-weight:600}
      .tp-dot{width:8px;height:8px;border-radius:50%;display:inline-block;flex:none}
      .tp-select{height:36px;min-width:170px;max-width:260px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
      .tp-card{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:20px}
      .tp-notice{border:1px solid var(--dsw-alias-state-error-primary);border-radius:12px;padding:12px 14px;display:flex;gap:10px;flex-wrap:wrap;overflow-wrap:anywhere}.tp-notice strong{color:var(--dsw-alias-state-error-primary)}
      .tp-error{color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
      .tp-summary-top{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;align-items:center}.tp-hero{display:flex;gap:16px;align-items:center;min-width:0}
      .tp-hero-icon{width:52px;height:52px;border-radius:14px;display:grid;place-items:center;flex:none;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-state-business-primary)}
      .tp-label-row{display:flex;gap:8px;align-items:center;color:var(--dsw-alias-label-secondary);font-weight:500}
      .tp-chip{font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}
      .tp-hero-value{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-top:4px;color:var(--dsw-alias-label-secondary)}
      .tp-hero-value strong{font-size:40px;line-height:1.1;font-weight:700;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
      .tp-aside{display:flex;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}
      .tp-aside>div{padding:12px 20px;display:flex;flex-direction:column;gap:4px;min-width:110px}.tp-aside>div+div{border-left:1px solid var(--dsw-alias-border-l2)}
      .tp-aside span{font-size:12px;color:var(--dsw-alias-label-secondary)}.tp-aside strong{font-size:18px;font-variant-numeric:tabular-nums}.tp-cost{color:var(--dsw-alias-state-success-primary)}
      .tp-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-top:18px}
      .tp-metric{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px 16px;background:var(--dsw-alias-bg-layer-1);min-width:0}
      .tp-metric>span{display:flex;gap:8px;align-items:center;justify-content:space-between;color:var(--dsw-alias-label-secondary);font-size:13px}
      .tp-metric>strong{display:block;font-size:20px;margin:8px 0 4px;font-variant-numeric:tabular-nums}.tp-metric small{color:var(--dsw-alias-label-tertiary);font-size:12px}
      .tp-legend{display:inline-flex;align-items:center;gap:8px}
      .tp-track{height:8px;border-radius:999px;background:var(--dsw-alias-bg-layer-3);overflow:hidden;margin:10px 0}
      .tp-track span{display:block;height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary)}.tp-track span[data-tone=warning]{background:var(--dsw-alias-state-warn-primary)}
      .tp-track span[data-tone=critical]{background:var(--dsw-alias-state-error-primary)}.tp-track span[data-tone=success]{background:var(--dsw-alias-state-success-primary)}
      .tp-quota{container:quota / inline-size;display:grid;grid-template-columns:minmax(0,1fr);gap:14px}
      .tp-quota-head,.tp-title-line,.tp-quota-status{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
      .tp-quota-head{justify-content:space-between}.tp-quota-status{font-size:12px;color:var(--dsw-alias-label-secondary)}
      .tp-plan{
        position:relative;isolation:isolate;overflow:hidden;display:inline-flex;align-items:center;flex:none;gap:5px;height:25px;padding:0 11px 0 4px;
        border-radius:999px;border:1px solid;font-size:11.5px;font-weight:800;line-height:1;letter-spacing:.11em;text-transform:uppercase;
        transition:transform .16s ease,box-shadow .16s ease;
      }
      .tp-plan::before{content:'';position:absolute;inset:2px;z-index:0;border-radius:999px;pointer-events:none}
      .tp-plan::after{content:'';position:absolute;inset:0;z-index:2;pointer-events:none;transform:translateX(-110%);animation:tp-plan-sheen var(--tp-shine)}
      .tp-plan:hover{transform:translateY(-1px)}
      .tp-plan-coin{position:relative;z-index:1;width:17px;height:17px;border-radius:50%;flex:none;display:grid;place-items:center;border:1px solid}
      .tp-plan-text{position:relative;z-index:1;-webkit-background-clip:text;background-clip:text;color:transparent}
      .tp-plan[data-plan=plus]{
        border-color:#4b96ee;--tp-shine:5.2s ease-in-out .8s infinite;
        background:linear-gradient(120deg,#f5fbff 0%,#cde8ff 22%,#70b8ff 50%,#d0ebff 76%,#f0f9ff 100%);
        box-shadow:inset 0 1px 0 #ffffff,inset 0 -1px 0 #357ad4,0 1px 2px #1d57b83d,0 0 9px #60b4ff40;
      }
      .tp-plan[data-plan=plus]::before{
        background:linear-gradient(135deg,#8acbff 0%,#52a4fc 30%,#3182eb 58%,#59a9fd 84%,#96d1ff 100%);
        box-shadow:inset 0 1px 1px #1a5bb847,inset 0 -1px 0 #eaf6ffbd;
      }
      .tp-plan[data-plan=plus]::after{background:linear-gradient(112deg,transparent 30%,#eef8ff38 44%,#ffffffe6 50%,#dcefff40 56%,transparent 70%)}
      .tp-plan[data-plan=plus] .tp-plan-coin{
        background:radial-gradient(circle at 30% 25%,#def2ff 0%,#63b2fc 48%,#2b7ae2 84%,#84caff 100%);
        border-color:#eaf7ff;box-shadow:0 1px 1.5px #1a52ab78,inset 0 -1px 1px #1d5bc266;
      }
      .tp-plan[data-plan=plus] .tp-plan-coin svg{filter:drop-shadow(0 .5px 0 #1b56b8d9)}
      .tp-plan[data-plan=plus] .tp-plan-text{
        background-image:linear-gradient(180deg,#ffffff 0%,#f2f9ff 50%,#d0e9ff 100%);
        filter:drop-shadow(0 1px 0 #1d57b8e6) drop-shadow(0 0 .8px #2667ce75);
      }
      .tp-plan[data-plan=plus]:hover{box-shadow:inset 0 1px 0 #ffffff,inset 0 -1px 0 #357ad4,0 2px 5px #1d57b852,0 0 13px #60b4ff6b}
      .tp-plan[data-plan=pro]{
        border-color:#d99310;--tp-shine:4.2s ease-in-out .4s infinite;
        background:linear-gradient(120deg,#fff9cc 0%,#ffe166 20%,#f5b418 48%,#ffe473 74%,#fff6be 100%);
        box-shadow:inset 0 1px 0 #fffef5,inset 0 -1px 0 #c97f06,0 1px 2px #a6640047,0 0 10px #ffd03847;
      }
      .tp-plan[data-plan=pro]::before{
        background:linear-gradient(135deg,#ffe169 0%,#f6ba22 28%,#e2990d 55%,#f7c22e 82%,#ffdf68 100%);
        box-shadow:inset 0 1px 1px #b2660052,inset 0 -1px 0 #fffad2b8;
      }
      .tp-plan[data-plan=pro]::after{background:linear-gradient(112deg,transparent 30%,#fffdeb38 44%,#fffff8eb 50%,#fffad240 56%,transparent 70%)}
      .tp-plan[data-plan=pro] .tp-plan-coin{
        background:radial-gradient(circle at 30% 25%,#ffec8a 0%,#f5b61a 46%,#d98c08 82%,#f8c83c 100%);
        border-color:#fff6bd;box-shadow:0 1px 1.5px #a65e008c,inset 0 -1px 1px #ba6c0073;
      }
      .tp-plan[data-plan=pro] .tp-plan-coin svg{filter:drop-shadow(0 .5px 0 #a25c00e0)}
      .tp-plan[data-plan=pro] .tp-plan-text{
        background-image:linear-gradient(180deg,#ffffff 0%,#fffbe0 48%,#ffe588 100%);
        filter:drop-shadow(0 1px 0 #a25c00eb) drop-shadow(0 0 .8px #b86c007a);
      }
      .tp-plan[data-plan=pro]:hover{box-shadow:inset 0 1px 0 #ffffff,inset 0 -1px 0 #c97f06,0 2px 5px #a6640059,0 0 14px #ffd03875}
      .tp-pro-glint{
        position:absolute;top:1px;right:6px;width:9px;height:9px;z-index:3;pointer-events:none;opacity:0;
        background:radial-gradient(circle,#ffffff 0%,#fff9d2 45%,transparent 72%);
        clip-path:polygon(50% 0,58% 42%,100% 50%,58% 58%,50% 100%,42% 58%,0 50%,42% 42%);
        transform:scale(.3);animation:tp-plan-glint var(--tp-shine);
      }
      @keyframes tp-plan-sheen{0%{transform:translateX(-110%)}30%,100%{transform:translateX(115%)}}
      @keyframes tp-plan-glint{0%,14%,32%,100%{opacity:0;transform:scale(.3) rotate(0deg)}22%{opacity:1;transform:scale(1) rotate(22deg)}}
      @media(prefers-reduced-motion:reduce){
        .tp-plan{transition:none}
        .tp-plan:hover{transform:none}
        .tp-plan::after,.tp-pro-glint{animation:none}
      }
      .tp-local{display:inline-flex;align-items:center;gap:8px;font-size:12px;font-weight:600;padding:5px 12px;border-radius:999px;color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
      .tp-local i{width:7px;height:7px;border-radius:50%;background:currentColor}
      .tp-quota-grid{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:14px;align-items:start}
      .tp-stack{display:grid;gap:12px;min-width:0;grid-template-columns:minmax(0,1fr)}
      .tp-panel{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px;background:var(--dsw-alias-bg-layer-1);min-width:0}
      .tp-windows{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px 28px}
      .tp-window-top{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px}
      .tp-window-label{border-radius:999px;padding:6px 13px;background:var(--dsw-alias-bg-layer-3);font-size:14px;line-height:1.4;font-weight:600;font-variant-numeric:tabular-nums}
      .tp-window-meta{font-size:13px;color:var(--dsw-alias-label-secondary)}
      .tp-windows .tp-track{margin:12px 0 0}.tp-windows .tp-track [data-tone=expired]{background:var(--dsw-alias-label-tertiary)}
      .tp-estimate{border-top:1px solid var(--dsw-alias-border-l2);margin-top:16px;padding-top:16px}
      .tp-estimate-values{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));row-gap:16px}
      .tp-stat{display:grid;align-content:start;gap:5px;font-size:13px;color:var(--dsw-alias-label-secondary);padding:0 16px;overflow-wrap:anywhere}
      .tp-stat+.tp-stat{border-inline-start:1px solid var(--dsw-alias-border-l2)}.tp-stat:first-child{padding-inline-start:0}
      .tp-stat strong{font-size:23px;line-height:1.25;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
      .tp-estimate-values .tp-stat:first-child strong{color:var(--dsw-alias-state-success-primary)}.tp-stat small{font-size:12px}
      .tp-stats{display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px;color:var(--dsw-alias-label-secondary)}
      .tp-cost-info{display:grid;gap:9px;overflow-wrap:anywhere}.tp-cost-info>div:first-child{display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap}
      .tp-cost-info details{border-top:1px solid var(--dsw-alias-border-l2);padding-top:10px}
      .tp-records{container:records / inline-size}.tp-records>summary,.tp-cost-info>div:first-child{font-size:14px;font-weight:600}
      .tp-records .tp-muted,.tp-cost-info .tp-muted{font-size:12px;font-weight:400}
      .tp-records .tp-table-wrap{max-height:310px;overflow:auto}
      .tp .tp-records table{font-size:13px;border-collapse:separate;border-spacing:0}
      .tp .tp-records th,.tp .tp-records td{padding:10px 8px}.tp .tp-records th{position:sticky;top:0;background:var(--dsw-alias-bg-layer-2);font-size:12px;z-index:1}
      .tp-records tbody tr:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .tp-records .tp-when{text-align:left;color:var(--dsw-alias-label-secondary)}
      .tp-records .tp-value{display:flex;align-items:center;justify-content:flex-end;gap:12px;font-weight:600}
      .tp-value .tp-track{flex:1;min-width:32px;max-width:108px;height:5px;margin:0}.tp-value b{min-width:10ch;font-weight:inherit}
      .tp-records .tp-compact-time{display:none}.tp-records small{display:block;font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:4px}
      .tp-records .tp-previous{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-3);font-size:11px}
      .tp-records .tp-incomplete{display:block;width:fit-content;margin-top:4px;padding:2px 6px;border-radius:4px;background:var(--dsw-alias-state-warn-tertiary);color:var(--dsw-alias-label-secondary);font-size:11px}
      .tp-records .tp-table-wrap+.tp-fine{margin-top:10px}
      .tp-fine{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-tertiary)}
      .tp-warn{font-size:12.5px;line-height:1.6;color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary);border-radius:8px;padding:8px 10px;overflow-wrap:anywhere}
      .tp details>summary{cursor:pointer;display:flex;align-items:center;gap:8px;list-style:none}.tp details>summary::-webkit-details-marker{display:none}
      .tp details>summary>span:first-child{margin-inline-end:auto}
      .tp details>summary::after{content:'';width:6px;height:6px;flex:none;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);margin:0 3px}
      .tp details[open]>summary::after{transform:rotate(45deg)}.tp details[open]>summary{margin-bottom:10px}
      .tp-table-wrap{overflow-x:auto}.tp table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
      .tp th,.tp td{padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);text-align:right;white-space:nowrap}.tp th:first-child,.tp td:first-child{text-align:left}
      .tp th{font-weight:500;color:var(--dsw-alias-label-secondary);font-size:13px}.tp tr:last-child td{border-bottom:0}.tp-name{display:inline-flex;align-items:center;gap:8px}
      .tp-meta{display:flex;gap:6px 14px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}.tp-section-head{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px}
      .tp-empty{padding:28px 12px;text-align:center;color:var(--dsw-alias-label-tertiary)}
      .tp-skeleton{height:14px;border-radius:7px;background:var(--dsw-alias-bg-skeleton);margin:10px 0}.tp-skeleton:nth-child(2){width:70%}.tp-skeleton:nth-child(3){width:45%}
      .tp-dialog{padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:18px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);width:min(560px,calc(100vw - 32px));max-height:calc(100vh - 64px)}
      .tp-dialog::backdrop{background:var(--dsw-alias-bg-mask-1)}.tp-dialog-body{padding:22px;display:flex;flex-direction:column;gap:16px}
      .tp-dialog-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.tp-dialog h2{margin:4px 0 0;font-size:18px}
      .tp-dialog .tp-fine,.tp-dialog .tp-muted{margin:0}.tp-dialog .tp-eyebrow{margin:0}
      .tp-setting{display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px;background:var(--dsw-alias-bg-layer-1)}
      .tp-setting>div{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}.tp-code{font:12px/1.5 ui-monospace,monospace;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;white-space:pre-wrap;margin:0}
      .tp-output{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;padding:10px 12px;max-height:180px;overflow:auto}
      .tp-fields{display:grid;grid-template-columns:1fr 1fr;gap:12px}.tp-fields label{display:flex;flex-direction:column;gap:6px;font-size:13px;color:var(--dsw-alias-label-secondary)}
      .tp-fields input{height:38px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color-scheme:light dark}
      .tp-dialog-actions{display:flex;justify-content:flex-end;gap:10px}
      .tp-dialog .tp-button{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;height:36px;padding:0 14px;display:inline-flex;align-items:center;gap:8px;cursor:pointer}
      .tp-dialog .tp-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
      .tp-dialog .tp-button:disabled{opacity:.55;cursor:default}
      @container quota (max-width:850px){.tp-quota-grid{grid-template-columns:minmax(0,1fr)}}
      @container quota (max-width:700px){
        .tp-estimate-values{grid-template-columns:repeat(2,minmax(0,1fr))}
        .tp-stat:nth-child(odd){padding-inline-start:0;border:0}.tp-stat:nth-child(even){padding-inline-end:0}
        .tp-stat strong{font-size:20px}
      }
      @container quota (max-width:420px){.tp-panel{padding:12px}.tp-stat{padding:0 8px;font-size:12px}.tp-stat strong{font-size:17px}}
      @container records (max-width:510px){
        .tp-records .tp-when{display:none}.tp-records .tp-compact-time{display:block;white-space:normal}
        .tp-records .tp-previous{display:block;width:fit-content;margin:3px 0 0}
      }
      @container records (max-width:385px){.tp-value .tp-track{display:none}.tp .tp-records th,.tp .tp-records td{padding:9px 4px}}
      @media(max-width:600px){.tp{padding:16px}.tp-hero-value strong{font-size:30px}.tp-fields{grid-template-columns:1fr}.tp-select{min-width:0;flex:1}.tp-aside{width:100%}.tp-aside>div{flex:1}}
    `;

    const AGENT_COLORS = { all: '#1685ff', codex: '#35d39a', claude: '#f59f5b', kimi: '#8b6cff', grok: '#f0527c', gemini: '#58a6ff', opencode: '#f1c75b', openclaw: '#63d3e5' };
    const RANGES = [['today', 'today'], ['7d', 'last7'], ['30d', 'last30'], ['all', 'allTime']];
    const OMISSIONS = ['readFailed', 'missingParent', 'parentUnavailable', 'ambiguousParent', 'unverifiedFork', 'invalidUsage'];
    const EMPTY = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, total: 0, cost: 0, incomplete: false };

    const pad = value => String(value).padStart(2, '0');
    const toDateKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const addMetrics = (left, right) => ({
      input: left.input + right.input, output: left.output + right.output, cacheRead: left.cacheRead + right.cacheRead,
      cacheCreation: left.cacheCreation + right.cacheCreation, total: left.total + right.total, cost: left.cost + right.cost,
      incomplete: left.incomplete || right.incomplete,
    });
    const scopeOf = (day, source) => (source === 'all' ? day : day.agents.find(agent => agent.agent === source));
    const unique = values => [...new Set(values)].sort((left, right) => left.localeCompare(right));

    function agentColor(agent) {
      const known = AGENT_COLORS[agent.toLowerCase()];
      if (known !== undefined) return known;
      let hash = 0;
      for (const character of agent) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
      return `hsl(${hash % 360} 70% 58%)`;
    }

    function usageParams(state) {
      const now = new Date();
      const until = toDateKey(now);
      if (state.range === 'custom') return { since: state.customStart, until: state.customEnd };
      if (state.range === 'all') return { since: null, until };
      const back = state.range === 'today' ? 0 : state.range === '7d' ? 6 : 29;
      return { since: toDateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back)), until };
    }

    function planKind(planType) {
      const plan = planType?.trim().toLowerCase();
      if (plan === undefined) return null;
      if (plan === 'plus' || plan === 'chatgpt-plus' || plan.startsWith('plus-')) return 'plus';
      if (['pro', 'prolite', 'pro-lite', 'codex-pro'].includes(plan) || plan.startsWith('pro-') || plan.startsWith('codex-pro-')) return 'pro';
      return null;
    }

    // Source and model filters only reshape the loaded report; they never start a query.
    function deriveView(days, selectedSource, selectedModel) {
      if (days === null) return { sources: [], models: [], source: 'all', model: 'all', rows: [], summary: EMPTY, activeDays: 0, modelRows: [] };
      const sources = unique(days.flatMap(day => day.agents.map(agent => agent.agent)));
      const source = sources.includes(selectedSource) ? selectedSource : 'all';
      const models = unique(days.flatMap(day => scopeOf(day, source)?.models.map(model => model.name) ?? []));
      const model = models.includes(selectedModel) ? selectedModel : 'all';
      const rows = days.flatMap(day => {
        const scope = scopeOf(day, source);
        if (scope === undefined) return [];
        const metrics = model === 'all' ? scope.metrics : scope.models.find(item => item.name === model);
        return metrics === undefined ? [] : [metrics];
      });
      const byModel = new Map();
      for (const day of days) {
        for (const item of scopeOf(day, source)?.models ?? []) {
          if (model === 'all' || item.name === model) byModel.set(item.name, addMetrics(byModel.get(item.name) ?? EMPTY, item));
        }
      }
      return {
        sources, models, source, model, rows,
        summary: rows.reduce(addMetrics, EMPTY), activeDays: rows.filter(row => row.total > 0).length,
        modelRows: [...byModel].map(([name, metrics]) => ({ name, ...metrics })).sort((left, right) => right.total - left.total),
      };
    }

    function formatters(t) {
      const tag = t('lang') === 'zh' ? 'zh-CN' : 'en-US';
      const integer = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
      const compact = new Intl.NumberFormat(tag, { notation: 'compact', maximumFractionDigits: 2 });
      const money = new Intl.NumberFormat(tag, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const time = new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      const dateTime = new Intl.DateTimeFormat(tag, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
      const preciseTime = new Intl.DateTimeFormat(tag, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      const cost = value => `$${money.format(value)}`;
      return {
        int: value => integer.format(Math.round(value)), compact: value => compact.format(value), cost,
        share: (value, total) => `${(total === 0 ? 0 : value / total * 100).toFixed(1)}%`,
        quotaLeft: used => `${Number((100 - used).toFixed(2))}%`,
        time: value => time.format(value), dateTime: value => dateTime.format(value),
        intervalTime: (start, end) => {
          const from = Date.parse(start);
          const to = Date.parse(end);
          return (to - from < 60000 ? preciseTime : dateTime).formatRange(from, to);
        },
        metricsCost: metrics => (metrics.incomplete && metrics.cost === 0 ? t('unpriced') : metrics.incomplete ? t('partialCost', { cost: cost(metrics.cost) }) : cost(metrics.cost)),
        window: minutes => {
          if (minutes === 10080) return t('weeklyPeriod');
          if (minutes === 1440) return t('dailyPeriod');
          if (minutes % 1440 === 0) return t('windowDays', { n: minutes / 1440 });
          if (minutes % 60 === 0) return t('windowHours', { n: minutes / 60 });
          return t('windowMinutes', { n: minutes });
        },
        countdown: resetsAt => {
          const left = Math.max(0, Math.ceil((resetsAt * 1000 - Date.now()) / 60000));
          if (left === 0) return t('resetPending');
          const [d, hours, m] = [Math.floor(left / 1440), Math.floor((left % 1440) / 60), left % 60];
          return d > 0 ? t('resetDays', { d, h: hours }) : hours > 0 ? t('resetHours', { h: hours, m }) : t('resetMinutes', { m });
        },
        age: observedAt => {
          const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(observedAt)) / 60000));
          return minutes < 1 ? t('ageNow') : minutes < 60 ? t('ageMinutes', { n: minutes }) : minutes < 1440 ? t('ageHours', { n: Math.floor(minutes / 60) }) : t('ageDays', { n: Math.floor(minutes / 1440) });
        },
      };
    }

    function createStore(rpc) {
      const today = toDateKey(new Date());
      let state = {
        range: 'today', customStart: today, customEnd: today, source: 'all', model: 'all',
        usage: { days: null, loading: false, error: null, updatedAt: null, durationMs: null, previous: false },
        quota: { data: null, loading: false, loaded: false, error: null },
        status: { data: null, error: null },
        upgrade: { busy: false, output: null, failed: false },
      };
      const listeners = new Set();
      const previous = new Map();
      let started = false;
      let generation = 0;
      let usageTask = null;
      let quotaTask = null;
      let dashboardTask = null;
      let statusTask = null;
      const update = (key, patch) => {
        state = { ...state, [key]: { ...state[key], ...patch } };
        for (const listener of listeners) listener();
      };
      const set = patch => {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
      };

      // Only the latest range is queried; ranges selected while a query runs collapse into one follow-up.
      function requestUsage() {
        generation += 1;
        usageTask ??= (async () => {
          try {
            for (;;) {
              const current = generation;
              const range = state.range;
              update('usage', { loading: true, error: null });
              try {
                const result = await rpc('usage', usageParams(state));
                if (current === generation) {
                  if (range !== 'custom') previous.set(range, { days: result.days, updatedAt: Date.now() });
                  update('usage', { days: result.days, updatedAt: Date.now(), durationMs: result.durationMs, previous: false });
                }
              } catch (error) {
                if (current === generation) update('usage', { error: error.message });
              }
              if (current === generation) { update('usage', { loading: false }); return; }
            }
          } finally {
            usageTask = null;
          }
        })();
        return usageTask;
      }

      function refreshQuota() {
        quotaTask ??= (async () => {
          update('quota', { loading: true, error: null });
          try { update('quota', { data: await rpc('quota', {}), error: null }); }
          catch (error) { update('quota', { error: error.message }); }
          finally { update('quota', { loading: false, loaded: true }); quotaTask = null; }
        })();
        return quotaTask;
      }

      function refreshStatus() {
        statusTask ??= rpc('status', {}).then(data => update('status', { data, error: null }), error => update('status', { data: null, error: error.message }))
          .finally(() => { statusTask = null; });
        return statusTask;
      }

      // The CLI can change outside the panel when the active Node version changes.
      function refreshAll() {
        dashboardTask ??= (async () => {
          void refreshStatus();
          await requestUsage();
          await refreshQuota();
        })().finally(() => { dashboardTask = null; });
        return dashboardTask;
      }

      function selectRange(range, custom = {}) {
        const kept = range === 'custom' ? undefined : previous.get(range);
        set({ range, ...custom });
        update('usage', { days: kept?.days ?? null, updatedAt: kept?.updatedAt ?? null, durationMs: null, error: null, previous: kept !== undefined });
        void requestUsage();
      }

      return {
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        get: () => state,
        start() {
          if (started) return;
          started = true;
          void refreshAll();
        },
        refreshAll,
        setRange(range) { if (range !== state.range) selectRange(range); },
        setCustom(customStart, customEnd) { selectRange('custom', { customStart, customEnd }); },
        setSource(source) { set({ source, model: 'all' }); },
        setModel(model) { set({ model }); },
        async upgrade() {
          if (state.upgrade.busy) return;
          update('upgrade', { busy: true, output: null, failed: false });
          try {
            const result = await rpc('upgrade', {});
            update('status', { data: result.status, error: null });
            update('upgrade', { busy: false, output: result.output, failed: false, version: result.status.version });
          } catch (error) {
            update('upgrade', { busy: false, output: error.message, failed: true });
          }
        },
        dispose() { listeners.clear(); },
      };
    }

    const svg = (size, children) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, children);
    const UsageIcon = ({ size }) => svg(size, [h('rect', { key: 1, x: 4, y: 13, width: 4, height: 7, rx: 1.5 }), h('rect', { key: 2, x: 10, y: 9, width: 4, height: 11, rx: 1.5 }), h('rect', { key: 3, x: 16, y: 4, width: 4, height: 16, rx: 1.5 })]);
    const GearIcon = () => svg(16, [h('circle', { key: 1, cx: 12, cy: 12, r: 3 }), h('path', { key: 2, d: 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.9 2.9-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21H9.9v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1-2.9-2.9.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H2.7V9.9h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 2.9-2.9.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.5V2.7h4.2v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1 2.9 2.9-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.5 1h.1v4.2h-.1a1.7 1.7 0 0 0-1.5 1Z' })]);
    const RefreshIcon = () => svg(17, [h('path', { key: 1, d: 'M20 11a8 8 0 1 0-2.3 5.7L20 14' }), h('path', { key: 2, d: 'M20 6v5h-5' })]);
    const CalendarIcon = () => svg(15, [h('path', { key: 1, d: 'M7 3v3M17 3v3M4 9h16' }), h('rect', { key: 2, x: 4, y: 5, width: 16, height: 15, rx: 2 })]);
    const BoltIcon = () => svg(24, h('path', { d: 'm13 2-9 12h7l-1 8 9-12h-7l1-8Z' }));
    const PlanCoin = ({ plan }) => h('span', { className: 'tp-plan-coin', 'aria-hidden': true },
      svg(13, [
        h('circle', { key: 1, cx: 12, cy: 12, r: 10.6, stroke: plan === 'pro' ? '#fff7c4' : '#e8f6ff', strokeWidth: .9, strokeDasharray: '1.6 1.6', opacity: .7 }),
        plan === 'pro'
          ? h('path', { key: 2, fill: '#ffffff', stroke: 'none', d: 'M12 4.2 13.8 10.2 19.8 12 13.8 13.8 12 19.8 10.2 13.8 4.2 12 10.2 10.2Z' })
          : h('path', { key: 2, stroke: '#ffffff', strokeWidth: 2.6, d: 'M12 6.2v11.6M6.2 12h11.6' }),
      ]));

    function Modal({ label, onClose, children }) {
      const ref = React.useRef(null);
      React.useEffect(() => {
        const element = ref.current;
        element.showModal();
        return () => element.close();
      }, []);
      return h('dialog', { ref, className: 'tp-dialog', 'aria-label': label, onCancel: event => { event.preventDefault(); onClose(); }, onClick: event => { if (event.target === event.currentTarget) onClose(); } },
        h('div', { className: 'tp-dialog-body' }, children));
    }

    function DialogHead({ t, eyebrow, title, onClose }) {
      return h('div', { className: 'tp-dialog-head' }, h('div', null, h('p', { className: 'tp-eyebrow' }, eyebrow), h('h2', null, title)),
        h('button', { type: 'button', className: 'tp-button', onClick: onClose, autoFocus: true }, t('close')));
    }

    function SettingsDialog({ t, state, store, onClose }) {
      const status = state.status;
      const upgrade = state.upgrade;
      const info = status.data;
      const summary = info === null ? (status.error ?? t('checking')) : !info.installed ? t('notInstalled')
        : info.error !== null ? info.error : t('currentVersion', { version: info.version });
      const output = upgrade.output === null ? null : upgrade.failed || upgrade.output !== '' ? upgrade.output : t('ready', { version: upgrade.version });
      return h(Modal, { label: t('settings'), onClose },
        h(DialogHead, { t, eyebrow: 'SETTINGS', title: t('settings'), onClose }),
        h('div', { className: 'tp-setting' },
          h('div', null, h('strong', null, t('engine')), h('span', { className: status.error !== null || info?.error ? 'tp-error' : 'tp-muted' }, summary),
            info?.path ? h('p', { className: 'tp-code' }, info.path) : null),
          h('button', { type: 'button', className: 'tp-button tp-primary', disabled: upgrade.busy || (info === null && status.error === null), onClick: () => { void store.upgrade(); } },
            upgrade.busy ? t('upgrading') : info?.installed === false ? t('install') : t('upgrade'))),
        output !== null && h('div', { className: 'tp-output', role: 'status' }, h('pre', { className: upgrade.failed ? 'tp-code tp-error' : 'tp-code' }, output)),
        h('p', { className: 'tp-fine' }, t('engineNote')), h('p', { className: 'tp-fine' }, t('upgradeNote')), h('p', { className: 'tp-fine' }, t('privacyNote')));
    }

    function RangeDialog({ t, state, store, onClose }) {
      const [start, setStart] = React.useState(state.customStart);
      const [end, setEnd] = React.useState(state.customEnd);
      const [error, setError] = React.useState(null);
      const submit = event => {
        event.preventDefault();
        if (start === '' || end === '') return setError(t('rangeInvalid'));
        if (start > end) return setError(t('rangeOrder'));
        onClose();
        store.setCustom(start, end);
      };
      return h(Modal, { label: t('rangeTitle'), onClose },
        h(DialogHead, { t, eyebrow: 'TIME RANGE', title: t('rangeTitle'), onClose }),
        h('form', { onSubmit: submit, className: 'tp-dialog-body', style: { padding: 0 } },
          h('div', { className: 'tp-fields' },
            h('label', null, t('rangeStart'), h('input', { type: 'date', required: true, value: start, onChange: event => setStart(event.target.value) })),
            h('label', null, t('rangeEnd'), h('input', { type: 'date', required: true, value: end, onChange: event => setEnd(event.target.value) }))),
          h('p', { className: 'tp-fine' }, t('rangeNote')),
          error !== null && h('p', { className: 'tp-error', role: 'alert' }, error),
          h('div', { className: 'tp-dialog-actions' }, h('button', { type: 'button', className: 'tp-button', onClick: onClose }, t('cancel')),
            h('button', { type: 'submit', className: 'tp-button tp-primary' }, t('apply')))));
    }

    function StatusBadge({ t, status }) {
      const info = status.data;
      const [tone, label] = info === null ? (status.error === null ? ['pending', t('statusPending')] : ['error', t('statusError')])
        : !info.installed ? ['missing', t('statusMissing')] : info.error !== null ? ['error', t('statusError')] : ['ready', t('statusReady', { version: info.version })];
      return h('span', { className: 'tp-badge', 'data-tone': tone, title: info?.path ?? status.error ?? undefined }, h('i'), label);
    }

    function Summary({ t, f, view, usage }) {
      const summary = view.summary;
      const blank = usage.days === null;
      const value = text => (blank ? '—' : text);
      const metric = (key, amount, color) => h('article', { className: 'tp-metric', key },
        h('span', null, h('span', { className: 'tp-legend' }, h('i', { className: 'tp-dot', style: { background: color } }), t(key))),
        h('strong', null, value(f.compact(amount))), h('small', null, value(f.share(amount, summary.total))));
      const ratio = summary.total === 0 ? 0 : summary.cacheRead / summary.total * 100;
      return h('section', { className: 'tp-card', 'aria-busy': usage.loading },
        h('div', { className: 'tp-summary-top' },
          h('div', { className: 'tp-hero' }, h('span', { className: 'tp-hero-icon' }, h(BoltIcon)),
            h('div', null,
              h('div', { className: 'tp-label-row' }, t('totalTokens'), usage.previous && h('span', { className: 'tp-chip' }, t('cachedData'))),
              h('div', { className: 'tp-hero-value' }, h('strong', null, value(f.int(summary.total))), !blank && h('span', null, `≈ ${f.compact(summary.total)}`)))),
          h('div', { className: 'tp-aside' },
            h('div', null, h('span', null, t('activeDays')), h('strong', null, value(f.int(view.activeDays)))),
            h('div', null, h('span', null, t(summary.incomplete ? 'pricedCost' : 'totalCost')),
              h('strong', { className: 'tp-cost', title: t(summary.incomplete ? 'costIncompleteHint' : 'costHint') }, value(f.metricsCost(summary)))))),
        h('div', { className: 'tp-metrics' },
          metric('input', summary.input, '#3b82f6'), metric('output', summary.output, '#22c55e'),
          metric('cacheCreation', summary.cacheCreation, '#f59e0b'), metric('cacheRead', summary.cacheRead, '#a855f7'),
          h('article', { className: 'tp-metric', key: 'ratio' },
            h('span', null, t('cacheRatio'), h('strong', { className: 'tp-cost' }, value(`${ratio.toFixed(1)}%`))),
            h('div', { className: 'tp-track', role: 'progressbar', 'aria-label': t('cacheRatio'), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Number(ratio.toFixed(1)) },
              h('span', { 'data-tone': 'success', style: { width: `${Math.min(100, ratio)}%` } })),
            h('small', null, t('cacheRatioHint')))));
    }

    function ModelTable({ t, f, view, usage }) {
      const body = usage.days === null ? h('p', { className: 'tp-empty' }, usage.loading ? t('loading') : t('waiting'))
        : view.modelRows.length === 0 ? h('p', { className: 'tp-empty' }, t('empty'))
          : h('div', { className: 'tp-table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, ['model', 'tokens', 'inputShort', 'outputShort', 'cacheRead', 'cost'].map(key => h('th', { key, scope: 'col' }, t(key))))),
            h('tbody', null, view.modelRows.map(row => h('tr', { key: row.name },
              h('td', null, h('span', { className: 'tp-name' }, h('i', { className: 'tp-dot', style: { background: agentColor(row.name) } }), row.name)),
              h('td', null, f.int(row.total)), h('td', null, f.compact(row.input)), h('td', null, f.compact(row.output)),
              h('td', null, f.compact(row.cacheRead)), h('td', { className: 'tp-cost' }, f.metricsCost(row)))))));
      return h('section', { className: 'tp-card' },
        h('div', { className: 'tp-section-head' }, h('h2', null, t('modelStats')),
          h('div', { className: 'tp-meta' },
            usage.durationMs !== null && h('span', null, t('duration', { seconds: (usage.durationMs / 1000).toFixed(2) })),
            h('span', null, usage.loading ? t('loading') : usage.updatedAt === null ? t('waiting') : t('updated', { time: f.time(usage.updatedAt) })))),
        body);
    }

    function QuotaWindow({ t, f, window }) {
      const expired = window.resetsAt * 1000 <= Date.now();
      const label = f.window(window.windowMinutes);
      const remaining = 100 - window.usedPercent;
      const share = t(expired ? 'pastShare' : 'leftShare', { percent: f.quotaLeft(window.usedPercent) });
      const tone = expired ? 'expired' : remaining <= 10 ? 'critical' : remaining <= 25 ? 'warning' : 'normal';
      return h('article', null,
        h('div', { className: 'tp-window-top' },
          h('span', { className: 'tp-window-label' }, label, ' · ', share),
          h('span', { className: 'tp-window-meta', title: f.dateTime(new Date(window.resetsAt * 1000)) },
            expired ? t('expiredWindow') : f.countdown(window.resetsAt))),
        h('div', { className: 'tp-track', role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': remaining, 'aria-valuetext': share },
          h('span', { 'data-tone': tone, style: { width: `${remaining}%` } })));
    }

    function Estimate({ t, f, snapshot, period }) {
      const estimate = snapshot.estimate;
      const sample = estimate ?? snapshot.pendingSample;
      if (!sample) {
        return h('div', { className: 'tp-estimate' }, h('strong', null, t('estimateUnavailable')),
          h('p', { className: 'tp-fine' }, snapshot.estimateError ?? t('estimateUnavailableHint')));
      }
      const local = h('div', { className: 'tp-stat' }, h('span', null, t('sampleTokens')),
        h('strong', { title: f.int(sample.sampledTokens) }, f.compact(sample.sampledTokens)),
        h('small', null, t('includedSessions', { n: sample.includedSessions })));
      if (estimate === null) {
        return h('div', { className: 'tp-estimate tp-window-top' },
          h('div', null, h('strong', null, t('awaitingRate')),
            h('p', { className: 'tp-fine' }, t(quotaWindow(snapshot).usedPercent === 100 ? 'exhaustedHint' : 'awaitingHint'))), local);
      }
      const confidence = { low: 'confidenceLow', medium: 'confidenceMedium', high: 'confidenceHigh' };
      const stat = (label, tokens, caption) => h('div', { className: 'tp-stat' }, h('span', null, t(label)),
        h('strong', { title: f.int(tokens) }, '≈ ', f.compact(tokens)), h('small', null, caption));
      return h('div', { className: 'tp-estimate tp-estimate-values' },
        stat('remainingTokens', estimate.estimatedRemainingTokens, t('leftShare', { percent: f.quotaLeft(quotaWindow(snapshot).usedPercent) })),
        stat('estimateTotal', estimate.estimatedTotalTokens, estimate.omittedSessions > 0 ? t('estimatePartial') : period),
        stat('rateLabel', estimate.tokensPerPercent, t(confidence[estimate.confidence])), local);
    }

    function EstimateNotes({ t, f, snapshot }) {
      const estimate = snapshot.estimate;
      const sample = estimate ?? snapshot.pendingSample;
      if (!sample) return null;
      const details = OMISSIONS.filter(key => sample.omittedReasons[key] !== undefined)
        .map(key => t('omittedItem', { label: t(key), n: sample.omittedReasons[key] })).join(t('lang') === 'zh' ? '；' : ', ');
      const forks = [
        sample.replayedForkSessions > 0 ? t('replayedNotice', { n: sample.replayedForkSessions }) : null,
        sample.independentForkSessions > 0 ? t('independentNotice', { n: sample.independentForkSessions }) : null,
      ].filter(Boolean);
      const models = sample.unpricedModels.map(model => model === '[missing-model]' ? t('missingModel') : model);
      const partial = sample.unpricedTokens > 0 && sample.sampledCostUsd !== null;
      return h('section', { className: 'tp-panel tp-cost-info' },
        h('div', null, h('span', null, t(partial ? 'estimatePricedPart' : 'estimateCost')),
          h('span', { className: 'tp-muted' }, sample.sampledCostUsd === null ? t('costUnavailable') : t('sampleCost', { value: f.cost(sample.sampledCostUsd) }))),
        estimate !== null && estimate.estimatedTotalCostUsd !== null && h('div', { className: 'tp-stats' },
          h('span', null, t('estimatedTotalCost', { value: f.cost(estimate.estimatedTotalCostUsd) })),
          h('span', null, t('remainingCost', { value: f.cost(estimate.estimatedRemainingCostUsd) }))),
        snapshot.pricingError !== null ? h('p', { className: 'tp-warn', role: 'status' }, snapshot.pricingError)
          : sample.unpricedTokens > 0 && h('p', { className: 'tp-fine' }, t('unpricedNote', {
            value: f.compact(sample.unpricedTokens), models: models.length === 0 ? '' : ' (' + models.join(', ') + ')',
          })),
        sample.omittedSessions > 0 && h('p', { className: 'tp-warn', role: 'status' }, t('omittedNotice', { n: sample.omittedSessions, details })),
        h('details', null,
          h('summary', null, h('span', null, t('estimateNotes')), forks.length > 0 && h('span', { className: 'tp-muted' }, t('forkHint'))),
          h('div', { className: 'tp-stack' },
            forks.length > 0 && h('p', { className: 'tp-warn' }, forks.join(' ')),
            h('p', { className: 'tp-fine' }, t('estimateBasis')),
            sample.sampledCostUsd !== null && h('p', { className: 'tp-fine' }, t('pricedNote')),
            h('p', { className: 'tp-fine' }, t('refreshHint')))));
    }

    function IntervalUsage({ t, f, estimate, period, incompleteIntervals = [] }) {
      const valid = estimate === null ? [] : estimate.intervals;
      const rows = [...valid, ...incompleteIntervals].sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
      const peak = Math.max(0, ...valid.map(row => row.tokens));
      const count = rows.length === 0 ? t('dailyNone') : t('intervals', { n: valid.length });
      const partial = incompleteIntervals.length === 0 ? '' : ' · ' + t('incompleteCount', { n: incompleteIntervals.length });
      const history = estimate !== null && estimate.historicalIntervals > 0 ? ' · ' + t('historical', { n: estimate.historicalIntervals }) : '';
      return h('details', { className: 'tp-panel tp-records', open: true },
        h('summary', null, h('span', null, t('intervalTitle')), h('span', { className: 'tp-muted' }, period, ' · ', count, history, partial)),
        rows.length === 0 ? h('p', { className: 'tp-fine' }, t('intervalHint')) : h(React.Fragment, null,
          h('div', { className: 'tp-table-wrap', tabIndex: 0, role: 'region', 'aria-label': t('intervalTitle') },
            h('table', { 'aria-label': t('intervalTitle') },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('intervalRange')), h('th', { scope: 'col', className: 'tp-when' }, t('intervalTime')),
                h('th', { scope: 'col' }, t('intervalTokens')))),
              h('tbody', null, rows.map(row => {
                const range = f.intervalTime(row.startedAt, row.endedAt);
                return h('tr', { key: row.startedAt + '/' + row.endedAt },
                  h('td', null, f.quotaLeft(row.fromPercent), ' → ', f.quotaLeft(row.toPercent),
                    row.historical && h('span', { className: 'tp-previous' }, t('previousCycle')),
                    row.incompleteReason && h('span', { className: 'tp-incomplete' }, t(row.incompleteReason)),
                    h('small', { className: 'tp-compact-time' }, range)),
                  h('td', { className: 'tp-when' }, range),
                  h('td', null, h('div', { className: 'tp-value' },
                    !row.incompleteReason && h('div', { className: 'tp-track', 'aria-hidden': true }, h('span', { style: { width: f.share(row.tokens, peak) } })),
                    h('b', null, f.int(row.tokens))),
                  !row.incompleteReason && Math.abs(row.toPercent - row.fromPercent - 1) > 1e-9 && h('small', null, t('normalizedRate', { value: f.int(row.tokensPerPercent) }))));
              })))),
          h('p', { className: 'tp-fine' }, t('intervalHint'))));
    }

    function DailyUsage({ t, f, snapshot }) {
      const rows = snapshot.dailyUsage;
      return h('details', { className: 'tp-panel tp-records', open: true },
        h('summary', null, h('span', null, t('dailyTitle')), h('span', { className: 'tp-muted' }, rows.length === 0 ? t('dailyNone') : t('dailyDays', { n: rows.length }))),
        rows.length === 0 ? h('p', { className: 'tp-fine' }, t('dailyEmpty')) : h('div', { className: 'tp-table-wrap' }, h('table', { 'aria-label': t('dailyTitle') },
          h('thead', null, h('tr', null, h('th', { scope: 'col' }, t('date')), h('th', { scope: 'col' }, t('codexTokens')))),
          h('tbody', null, [...rows].reverse().map(row => h('tr', { key: row.date }, h('td', null, row.date),
            h('td', { title: t('dailyDetail', { input: f.int(row.inputTokens), cached: f.int(row.cachedInputTokens), output: f.int(row.outputTokens), reasoning: f.int(row.reasoningOutputTokens) }) }, f.int(row.tokens))))))));
    }

    function quotaWindow(snapshot) {
      return snapshot.secondary?.windowMinutes === 10080 ? snapshot.secondary : snapshot.primary;
    }

    function Quota({ t, f, quota }) {
      const snapshot = quota.data;
      const plan = snapshot === null ? null : planKind(snapshot.planType);
      let body;
      if (!quota.loaded && snapshot === null) body = h('div', { 'aria-label': t('quotaLoading') }, h('div', { className: 'tp-skeleton' }), h('div', { className: 'tp-skeleton' }), h('div', { className: 'tp-skeleton' }));
      else if (quota.error !== null) body = h('div', { className: 'tp-panel' }, h('strong', { className: 'tp-error' }, t('quotaFailed')), h('p', { className: 'tp-fine tp-error' }, quota.error));
      else if (snapshot === null) body = h('div', { className: 'tp-panel' }, h('strong', null, t('quotaEmpty')), h('p', { className: 'tp-fine' }, t('quotaEmptyHint')));
      else {
        const pool = snapshot.limitName?.trim() || snapshot.limitId?.trim() || t('legacyPool');
        const selected = quotaWindow(snapshot);
        const period = f.window(selected.windowMinutes);
        // The panel can reopen with a cached snapshot after the selected limit resets.
        const expired = selected.resetsAt * 1000 <= Date.now();
        body = h(React.Fragment, null,
          h('div', { className: 'tp-panel' },
            h('div', { className: 'tp-windows' },
              h(QuotaWindow, { t, f, window: snapshot.primary }),
              snapshot.secondary !== null && h(QuotaWindow, { t, f, window: snapshot.secondary })),
            expired ? h('div', { className: 'tp-estimate tp-fine' }, t('quotaEmptyHint')) : h(Estimate, { t, f, snapshot, period })),
          !expired && snapshot.estimateError === null && h('div', { className: 'tp-quota-grid' },
            h(IntervalUsage, { t, f, estimate: snapshot.estimate, period, incompleteIntervals: snapshot.incompleteIntervals }),
            h('div', { className: 'tp-stack' }, h(DailyUsage, { t, f, snapshot }), h(EstimateNotes, { t, f, snapshot }))),
          h('div', { className: 'tp-meta' },
            h('span', null, t('snapshotSource')),
            h('span', null, t('pool', { name: pool })), h('span', null, snapshot.planType === null ? t('planUnknown') : t('planRaw', { plan: snapshot.planType }))));
      }
      return h('section', { className: 'tp-card tp-quota', 'aria-busy': quota.loading, 'aria-live': 'polite' },
        h('div', { className: 'tp-quota-head' },
          h('div', { className: 'tp-title-line' }, h('h2', null, t('quotaTitle')),
            plan !== null && h('span', { className: 'tp-plan', 'data-plan': plan, title: snapshot.planType },
              h(PlanCoin, { plan }), h('span', { className: 'tp-plan-text' }, plan === 'pro' ? 'Pro' : 'Plus'),
              plan === 'pro' && h('i', { className: 'tp-pro-glint', 'aria-hidden': true }))),
          h('div', { className: 'tp-quota-status' },
            snapshot !== null && h('time', { dateTime: snapshot.observedAt }, f.age(snapshot.observedAt), ' · ', f.dateTime(new Date(snapshot.observedAt))),
            h('span', { className: 'tp-local' }, h('i'), t('localOnly')))),
        body);
    }

    function Page({ t, store }) {
      const state = React.useSyncExternalStore(store.subscribe, store.get);
      const [dialog, setDialog] = React.useState(null);
      React.useEffect(() => { store.start(); }, []);
      const lang = t('lang');
      const f = React.useMemo(() => formatters(t), [t, lang]);
      const view = React.useMemo(() => deriveView(state.usage.days, state.source, state.model), [state.usage.days, state.source, state.model]);
      const busy = state.usage.loading || state.quota.loading;
      const close = () => setDialog(null);
      return h('div', { className: 'tp' }, h('style', null, css),
        h('div', { className: 'tp-inner' },
          h('header', { className: 'tp-head' },
            h('div', { className: 'tp-head-copy' }, h('p', { className: 'tp-eyebrow' }, t('eyebrow')), h('h1', null, t('title')), h('p', { className: 'tp-muted' }, t('subtitle'))),
            h('div', { className: 'tp-actions' }, h(StatusBadge, { t, status: state.status }),
              h('button', { type: 'button', className: 'tp-button', 'aria-haspopup': 'dialog', onClick: () => setDialog('settings') }, h(GearIcon), t('settings')))),
          h('div', { className: 'tp-toolbar' },
            h('div', { className: 'tp-segment', role: 'group', 'aria-label': t('sourceFilter') },
              ['all', ...view.sources].map(source => h('button', { key: source, type: 'button', 'aria-pressed': view.source === source, onClick: () => store.setSource(source) },
                h('i', { className: 'tp-dot', style: { background: agentColor(source) } }), source === 'all' ? t('allSources') : source))),
            h('select', { className: 'tp-select', 'aria-label': t('modelFilter'), value: view.model, onChange: event => store.setModel(event.target.value) },
              h('option', { value: 'all' }, t('allModels')), view.models.map(model => h('option', { key: model, value: model }, model))),
            h('div', { className: 'tp-segment', role: 'group', 'aria-label': t('rangeFilter') },
              RANGES.map(([range, label]) => h('button', { key: range, type: 'button', 'aria-pressed': state.range === range, onClick: () => store.setRange(range) }, t(label))),
              h('button', { type: 'button', 'aria-pressed': state.range === 'custom', 'aria-haspopup': 'dialog', title: state.range === 'custom' ? `${state.customStart} – ${state.customEnd}` : undefined, onClick: () => setDialog('range') },
                h(CalendarIcon), state.range === 'custom' ? `${state.customStart.slice(5)} – ${state.customEnd.slice(5)}` : t('custom'))),
            h('button', { type: 'button', className: 'tp-icon', 'aria-label': t('refresh'), title: t('refresh'), disabled: busy, 'data-busy': busy, onClick: () => { void store.refreshAll(); } }, h(RefreshIcon))),
          state.usage.error !== null && h('div', { className: 'tp-notice', role: 'alert' }, h('strong', null, t('refreshFailed')), h('span', null, state.usage.error)),
          h(Summary, { t, f, view, usage: state.usage }),
          h(Quota, { t, f, quota: state.quota }),
          h(ModelTable, { t, f, view, usage: state.usage })),
        dialog === 'settings' && h(SettingsDialog, { t, state, store, onClose: close }),
        dialog === 'range' && h(RangeDialog, { t, state, store, onClose: close }));
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('tokenBoard', { zh, en }), 'token-board: locale');
        const t = ctx.locale.bind('tokenBoard');
        const abort = new AbortController();
        async function rpc(action, params) {
          const result = await ctx.connection.rpc.call('/api', 'tokenBoard/request', { args: { action, params } }, abort.signal);
          if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
          return result.value;
        }
        // The store outlives page visits so returning to the panel does not rerun ccusage.
        const store = createStore(rpc);
        ctx.effect(() => () => { abort.abort(); store.dispose(); }, 'token-board: release UI requests');
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'token-board', locale: 'tokenBoard', inject: () => ({ store }) }, Page));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'token-board', order: 21, label: () => t('title'), locale: 'tokenBoard' }, UsageIcon));
      },
    };
  },
});
