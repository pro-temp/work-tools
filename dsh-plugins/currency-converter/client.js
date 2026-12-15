window.__ModuleLoader__.load({
  id: '@local/dsh-currency-converter',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const zh = {
      lang: 'zh-CN', title: '汇率换算', eyebrow: '多段换算', subtitleEmpty: '—',
      modeGroup: '汇率数据模式', modeReference: '参考汇率', modeLive: '盘中实时', refresh: '刷新汇率', settings: '设置',
      fresh_loading: '正在更新', fresh_idle: '等待数据', retrySettings: '重新读取设置',
      routeEyebrow: '换算路径', routeTitle: '货币链', reverse: '反转', reverseLabel: '反转整条换算链',
      sourceLabel: '原始金额', midLabel: '中转货币', targetLabel: '目标货币',
      pickSource: '选择原始货币', pickMid: '选择中转货币', pickTarget: '选择目标货币',
      multiplier: '倍数', times: '倍', decrease: '减少倍数', increase: '增加倍数', multiplied: '计算后的原始金额',
      amountError: '请输入非负十进制金额', multiplierError: '倍数请输入大于 0 的整数',
      legLoading: '正在获取汇率', legWaiting: '等待汇率', moveUp: '上移中转货币', moveDown: '下移中转货币', remove: '删除中转货币',
      add: '添加中转币种', addLimit: '已达到 6 个中转币种',
      summaryEyebrow: '换算结果', summaryTitle: '最终金额', resultLabel: '最终换算金额',
      fresh_live: '盘中实时', fresh_reference: '每日参考', 'fresh_cached-live': '实时缓存', 'fresh_cached-reference': '参考缓存',
      fellBack: '已回退到参考汇率：', usedCache: '已使用最近一次缓存：',
      effectiveRate: '累计汇率', source: '数据来源', updated: '更新时间', routeSummary: '当前换算路径',
      provider_frankfurter: 'Frankfurter · 央行参考', 'provider_twelve-data': 'Twelve Data · 盘中实时',
      disclaimer: '汇率仅供估算，不包含银行点差、手续费或交易报价。',
      pickTitle: '选择货币', search: '搜索币种、名称或代码', noMatch: '未找到匹配币种', current: '当前', close: '关闭',
      settingsEyebrow: '设置', liveTitle: '盘中实时数据',
      liveHelp: 'Twelve Data 个人免费档每日 800 次、每分钟 8 credits，每个币对消耗 1 credit；中转币种最多 6 个以适配分钟额度。额度和许可以供应商最新条款为准。',
      configured: '已配置', notConfigured: '未配置', apiKey: 'API Key', keyNew: '输入 Twelve Data API Key', keyReplace: '输入新 Key 以替换',
      showKey: '显示 API Key', hideKey: '隐藏 API Key', saveKey: '测试并保存', saving: '正在验证…', validated: 'API Key 验证成功', usage: '今日已用',
      'keyInvalid_auth': 'API Key 无效或没有访问权限', 'keyInvalid_rate-limit': 'API Key 已达到调用限额', removeKey: '移除已保存的密钥',
      pendingLive: '保存成功后切换到盘中实时。',
      keyNote: '密钥保存在本机 DSH 凭据文件中，只由 Host 在请求 Twelve Data 时读取，不会返回到页面或发送给模型。',
      error_auth: 'Twelve Data API Key 无效或没有访问权限', 'error_rate-limit': '实时接口额度已用尽，请稍后重试',
      error_network: '无法连接汇率服务，请检查网络后重试', error_parse: '汇率服务返回了无法识别的数据', error_upstream: '汇率服务暂时不可用，请稍后重试',
      'error_unsupported-pair': '实时数据源不支持该币对：', 'error_missing-key': '请先配置 Twelve Data API Key', error_aborted: '请求已取消',
      'error_invalid-request': '请求参数无效', error_closing: '插件正在关闭，请稍后重试',
    };
    const en = {
      lang: 'en', title: 'Currency converter', eyebrow: 'Multi-leg conversion', subtitleEmpty: '—',
      modeGroup: 'Rate data mode', modeReference: 'Reference', modeLive: 'Live', refresh: 'Refresh rates', settings: 'Settings',
      fresh_loading: 'Updating', fresh_idle: 'Waiting for data', retrySettings: 'Retry loading settings',
      routeEyebrow: 'Conversion route', routeTitle: 'Currency chain', reverse: 'Reverse', reverseLabel: 'Reverse the whole chain',
      sourceLabel: 'Source amount', midLabel: 'Intermediate', targetLabel: 'Target currency',
      pickSource: 'Choose source currency', pickMid: 'Choose intermediate currency', pickTarget: 'Choose target currency',
      multiplier: 'Multiplier', times: '×', decrease: 'Decrease multiplier', increase: 'Increase multiplier', multiplied: 'Multiplied source amount',
      amountError: 'Enter a non-negative decimal amount', multiplierError: 'The multiplier must be a whole number above 0',
      legLoading: 'Fetching rate', legWaiting: 'Waiting for rate', moveUp: 'Move intermediate up', moveDown: 'Move intermediate down', remove: 'Remove intermediate',
      add: 'Add intermediate currency', addLimit: 'Six intermediates reached',
      summaryEyebrow: 'Result', summaryTitle: 'Final amount', resultLabel: 'Final converted amount',
      fresh_live: 'Live intraday', fresh_reference: 'Daily reference', 'fresh_cached-live': 'Cached live', 'fresh_cached-reference': 'Cached reference',
      fellBack: 'Fell back to reference rates: ', usedCache: 'Showing the last cached rates: ',
      effectiveRate: 'Effective rate', source: 'Data source', updated: 'Updated', routeSummary: 'Current route',
      provider_frankfurter: 'Frankfurter · central bank reference', 'provider_twelve-data': 'Twelve Data · live intraday',
      disclaimer: 'Rates are estimates and exclude bank spreads, fees and tradable quotes.',
      pickTitle: 'Choose currency', search: 'Search by code or name', noMatch: 'No matching currency', current: 'current', close: 'Close',
      settingsEyebrow: 'Settings', liveTitle: 'Live intraday data',
      liveHelp: 'The Twelve Data free plan allows 800 requests a day and 8 credits a minute; each currency pair costs 1 credit, which is why a chain has at most six intermediates. Check the provider’s current terms.',
      configured: 'Configured', notConfigured: 'Not configured', apiKey: 'API key', keyNew: 'Enter a Twelve Data API key', keyReplace: 'Enter a new key to replace it',
      showKey: 'Show API key', hideKey: 'Hide API key', saveKey: 'Test and save', saving: 'Validating…', validated: 'API key validated', usage: 'Used today',
      'keyInvalid_auth': 'The API key is invalid or lacks access', 'keyInvalid_rate-limit': 'The API key has reached its limit', removeKey: 'Remove saved key',
      pendingLive: 'Live mode turns on after the key is saved.',
      keyNote: 'The key is stored in this machine’s DSH credentials file. Only the Host reads it to call Twelve Data; it never returns to the page or reaches the model.',
      error_auth: 'The Twelve Data API key is invalid or lacks access', 'error_rate-limit': 'The live quota is used up; try again later',
      error_network: 'Cannot reach the rate service; check the network and retry', error_parse: 'The rate service returned unrecognized data', error_upstream: 'The rate service is unavailable; try again later',
      'error_unsupported-pair': 'The live source does not support this pair: ', 'error_missing-key': 'Configure a Twelve Data API key first', error_aborted: 'Request cancelled',
      'error_invalid-request': 'Invalid request', error_closing: 'The plugin is closing; try again shortly',
    };
    const ERROR_CODES = new Set(['auth', 'rate-limit', 'network', 'parse', 'upstream', 'unsupported-pair', 'missing-key', 'aborted', 'invalid-request', 'closing']);

    const css = `
      .cc{height:100%;overflow:auto;box-sizing:border-box;padding:28px 32px 40px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font-size:14px}
      .cc *,.cc-dialog *{box-sizing:border-box}.cc-inner{max-width:1180px;margin:0 auto;display:flex;flex-direction:column;gap:18px;container-type:inline-size}
      .cc h1{margin:0;font-size:24px;font-weight:600}.cc h2,.cc-dialog h2{margin:0;font-size:17px;font-weight:600}.cc p,.cc-dialog p{margin:0}
      .cc button,.cc input,.cc-dialog button,.cc-dialog input{font:inherit;color:inherit}
      .cc :focus-visible,.cc-dialog :focus-visible{outline:2px solid var(--dsw-alias-border-selected);outline-offset:2px}
      .cc-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
      .cc-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap}.cc-head-copy{display:flex;flex-direction:column;gap:6px;min-width:0}
      .cc-eyebrow{font-size:11px;font-weight:600;letter-spacing:.16em;color:var(--dsw-alias-label-tertiary);text-transform:uppercase}
      .cc-muted{color:var(--dsw-alias-label-secondary)}.cc-path{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
      .cc-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
      .cc-badge{display:inline-flex;align-items:center;gap:8px;height:32px;padding:0 12px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:13px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
      .cc-badge i{width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}.cc-badge[data-tone=live] i{background:var(--dsw-alias-state-success-primary)}
      .cc-badge[data-tone=reference] i{background:var(--dsw-alias-state-business-primary)}.cc-badge[data-tone=loading] i{background:var(--dsw-alias-state-warn-primary)}
      .cc-button,.cc-icon{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;height:36px;padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:8px;cursor:pointer;white-space:nowrap;flex:none}
      .cc-button:hover:not(:disabled),.cc-icon:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.cc-button:disabled,.cc-icon:disabled{opacity:.5;cursor:default}
      .cc-icon{width:36px;padding:0}.cc-icon.cc-small{width:30px;height:30px;border-radius:8px}.cc-button.cc-small{height:32px;padding:0 12px}
      .cc-icon[data-tone=danger]:hover:not(:disabled){color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover-danger)}
      .cc-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)!important;border-color:transparent}.cc-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
      .cc-spin{animation:cc-spin 1s linear infinite}@keyframes cc-spin{to{transform:rotate(360deg)}}
      .cc-segment{display:inline-flex;padding:3px;gap:2px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
      .cc-segment button{border:0;background:transparent;height:30px;padding:0 12px;border-radius:9px;color:var(--dsw-alias-label-secondary);cursor:pointer;white-space:nowrap}
      .cc-segment button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .cc-segment button[aria-pressed=true]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);font-weight:600}
      .cc-grid{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;align-items:start}
      .cc-card{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:20px;min-width:0}
      .cc-section-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:16px}.cc-section-head>div{display:flex;flex-direction:column;gap:4px}
      .cc-route{list-style:none;margin:0;padding:0}
      .cc-leg,.cc-node{display:grid;grid-template-columns:32px minmax(0,1fr);column-gap:12px}
      .cc-leg{min-height:44px;align-items:center}.cc-leg>span:first-child{justify-self:center;align-self:stretch;width:2px;background:var(--dsw-alias-border-l2)}
      .cc-rail{display:flex;flex-direction:column;align-items:center}.cc-rail::after{content:'';flex:1;width:2px;margin-top:4px;background:var(--dsw-alias-border-l2)}
      .cc-route>li:last-child .cc-rail::after{display:none}
      .cc-step{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;flex:none;font-size:12px;font-weight:600;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary)}
      .cc-node[data-role=source] .cc-step{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
      .cc-node[data-role=target] .cc-step{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}
      .cc-panel{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);padding:12px 14px;display:flex;flex-direction:column;gap:10px;min-width:0}
      .cc-panel-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px}.cc-panel-top label,.cc-panel-top>span{font-size:13px;color:var(--dsw-alias-label-secondary)}
      .cc-node-actions{display:flex;gap:4px}
      .cc-node-main{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.cc-value{flex:1 1 240px;min-width:0;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      .cc-amount{display:flex;align-items:center;gap:8px;height:44px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);flex:1 1 140px;min-width:0}
      .cc-amount:focus-within,.cc-stepper:focus-within{border-color:var(--dsw-alias-border-selected)}.cc-amount[data-invalid=true],.cc-stepper[data-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
      .cc-amount span{color:var(--dsw-alias-label-tertiary);flex:none}.cc-amount input{border:0;background:transparent;outline:none;min-width:0;width:100%;font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}
      .cc-times{color:var(--dsw-alias-label-tertiary);flex:none}
      .cc-stepper{display:inline-flex;align-items:center;height:44px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);padding:0 4px;flex:none}
      .cc-stepper input{width:52px;border:0;background:transparent;outline:none;text-align:center;font-weight:600;font-variant-numeric:tabular-nums}.cc-stepper span{color:var(--dsw-alias-label-tertiary);padding-right:4px}
      .cc-stepper .cc-icon{border:0;background:transparent;width:30px;height:30px}
      .cc-computed{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;min-width:0}.cc-computed small{font-size:14px;font-weight:500;color:var(--dsw-alias-label-tertiary);margin-right:6px}
      .cc-note{font-size:12.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.cc-note strong{color:var(--dsw-alias-label-primary)}
      .cc-field-error{font-size:12.5px;color:var(--dsw-alias-state-error-primary)}
      .cc-currency{display:flex;align-items:center;gap:10px;height:44px;padding:0 10px 0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);cursor:pointer;flex:0 1 210px;min-width:170px;text-align:left}
      .cc-currency:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .cc-symbol{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;flex:none;font-size:13px;font-weight:600;background:var(--dsw-alias-bg-layer-3);overflow:hidden;white-space:nowrap}
      .cc-currency-copy{display:flex;flex-direction:column;min-width:0;flex:1;line-height:1.25}.cc-currency-copy small,.cc-option-copy small{color:var(--dsw-alias-label-secondary);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .cc-currency>svg{color:var(--dsw-alias-label-tertiary);flex:none}
      .cc-rate{display:inline-flex;align-items:center;width:max-content;max-width:100%;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);font-size:12.5px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      .cc-skeleton{display:block;height:22px;width:180px;max-width:100%;border-radius:999px;background:var(--dsw-alias-bg-skeleton)}
      .cc-add{margin-top:14px;margin-left:44px;width:calc(100% - 44px);height:40px;border:1px dashed var(--dsw-alias-border-l3);border-radius:12px;background:transparent;display:flex;align-items:center;justify-content:center;gap:8px;color:var(--dsw-alias-label-secondary);cursor:pointer}
      .cc-add:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.cc-add:disabled{opacity:.55;cursor:default}
      .cc-summary{display:flex;flex-direction:column;gap:16px}.cc-summary .cc-section-head{margin-bottom:0}
      .cc-alert{display:flex;gap:8px;align-items:flex-start;border-radius:10px;padding:10px 12px;font-size:13px;line-height:1.55;overflow-wrap:anywhere}.cc-alert svg{flex:none;margin-top:1px}
      .cc-alert[data-tone=error]{color:var(--dsw-alias-state-error-primary);border:1px solid var(--dsw-alias-state-error-primary)}
      .cc-alert[data-tone=warn]{color:var(--dsw-alias-state-warn-label);background:var(--dsw-alias-state-warn-tertiary)}
      .cc-result{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:18px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px;min-width:0}
      .cc-result strong{font-size:34px;line-height:1.15;font-weight:700;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.cc-result strong small{font-size:20px;font-weight:600;color:var(--dsw-alias-label-tertiary);margin-right:8px}
      .cc-result>span{color:var(--dsw-alias-label-secondary);font-weight:600;letter-spacing:.04em}.cc-result[data-updating=true] strong{opacity:.55}
      .cc-result .cc-skeleton{height:38px;width:70%;border-radius:10px}.cc-result .cc-skeleton+.cc-skeleton{height:16px;width:30%}
      .cc-fresh{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;white-space:nowrap;color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-state-business-tertiary)}
      .cc-fresh[data-tone=live]{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
      .cc-metrics{margin:0;display:flex;flex-direction:column}.cc-metrics>div{display:flex;justify-content:space-between;align-items:baseline;gap:16px;padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
      .cc-metrics dt{display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-label-secondary);flex:none}.cc-metrics dd{margin:0;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;min-width:0}
      .cc-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:var(--dsw-alias-label-tertiary)}.cc-chips b{padding:2px 8px;border-radius:6px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-size:12px}
      .cc-fine{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-tertiary)}
      .cc-dialog{padding:0;border:1px solid var(--dsw-alias-border-l2);border-radius:18px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);width:min(520px,calc(100vw - 32px));max-height:calc(100vh - 64px);font-size:14px}
      .cc-dialog:modal{overscroll-behavior:contain}.cc-dialog::backdrop{background:var(--dsw-alias-bg-mask-1);overflow:hidden;overscroll-behavior:contain}
      .cc-dialog-body{padding:22px;display:flex;flex-direction:column;gap:16px}
      .cc-dialog-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}.cc-dialog-head>div{display:flex;flex-direction:column;gap:4px}
      .cc-picker{overflow:hidden}.cc-picker .cc-dialog-body{height:min(600px,calc(100vh - 66px));padding-bottom:10px}
      .cc-search{display:flex;align-items:center;gap:8px;height:40px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);flex:none}
      .cc-search:focus-within{border-color:var(--dsw-alias-border-selected)}.cc-search input{flex:1;min-width:0;border:0;background:transparent;outline:none;color:var(--dsw-alias-label-primary)}
      .cc-options{list-style:none;margin:0 -8px;padding:0 4px;overflow:auto;flex:1;min-height:0}
      .cc-option{display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:10px;cursor:pointer}.cc-option[data-active=true]{background:var(--dsw-alias-interactive-bg-hover)}
      .cc-option-copy{display:flex;flex-direction:column;min-width:0;flex:1;line-height:1.3}.cc-option>svg{color:var(--dsw-alias-state-business-primary);flex:none}
      .cc-empty{padding:28px 12px;text-align:center;color:var(--dsw-alias-label-tertiary)}
      .cc-provider{display:flex;gap:12px;align-items:flex-start;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px;background:var(--dsw-alias-bg-layer-1)}
      .cc-provider>svg{flex:none;color:var(--dsw-alias-state-business-primary);margin-top:2px}.cc-provider>div{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
      .cc-key-state{font-size:12px;font-weight:600;padding:2px 10px;border-radius:999px;white-space:nowrap;flex:none;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-3)}
      .cc-key-state[data-on=true]{color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
      .cc-form{display:flex;flex-direction:column;gap:8px}.cc-form label{font-size:13px;color:var(--dsw-alias-label-secondary)}.cc-key-row{display:flex;gap:8px;flex-wrap:wrap}
      .cc-key-input{display:flex;align-items:center;gap:4px;height:38px;padding:0 4px 0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);flex:1 1 220px;min-width:0}
      .cc-key-input:focus-within{border-color:var(--dsw-alias-border-selected)}.cc-key-input input{flex:1;min-width:0;border:0;background:transparent;outline:none}
      .cc-key-input .cc-icon{border:0;background:transparent;width:30px;height:30px}.cc-key-row>.cc-button{height:38px}
      .cc-ok{color:var(--dsw-alias-state-success-primary);font-size:13px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}.cc-bad{color:var(--dsw-alias-state-error-primary);font-size:13px;overflow-wrap:anywhere}
      .cc-text-danger{align-self:flex-start;border:0;background:transparent;padding:4px 0;display:inline-flex;align-items:center;gap:6px;color:var(--dsw-alias-state-error-primary)!important;cursor:pointer}.cc-text-danger:disabled{opacity:.5;cursor:default}
      @container (min-width: 860px){.cc-grid{grid-template-columns:minmax(0,1.45fr) minmax(320px,1fr)}.cc-summary{position:sticky;top:16px}}
      @container (max-width: 520px){.cc-currency{flex:1 1 100%}.cc-result strong{font-size:28px}.cc-add{margin-left:0;width:100%}}
      @media(max-width:600px){.cc{padding:16px}}
      @media(prefers-reduced-motion:reduce){.cc-spin{animation:none}}
    `;

    // Exact decimal arithmetic on BigInt: a value is digits × 10^-scale. Products are never rounded,
    // so no display value feeds the next leg; only formatting rounds, half-up as upstream decimal.js did.
    const calc = (() => {
      const AMOUNT = /^(?:\d+\.?\d*|\.\d+)$/;
      const MULTIPLIER = /^[1-9]\d*$/;
      // Accepts validated amounts and Number#toString output from the Host, including exponent form such as 1e-7.
      function parse(text) {
        const [, whole, fraction = '', exponent = '0'] = /^(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text.trim());
        const scale = fraction.length - Number(exponent);
        const digits = BigInt(whole + fraction || '0');
        return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
      }
      const multiply = (left, right) => ({ digits: left.digits * right.digits, scale: left.scale + right.scale });
      function plain({ digits, scale }) {
        const text = digits.toString().padStart(scale + 1, '0');
        const fraction = text.slice(text.length - scale).replace(/0+$/, '');
        return text.slice(0, text.length - scale) + (fraction === '' ? '' : `.${fraction}`);
      }
      // Half-up to `places` decimals (negative places round to tens, hundreds…); values are never negative.
      function round({ digits, scale }, places) {
        if (scale <= places) return { digits: digits * 10n ** BigInt(places - scale), scale: places };
        const divisor = 10n ** BigInt(scale - places);
        const rounded = (digits + divisor / 2n) / divisor;
        return places >= 0 ? { digits: rounded, scale: places } : { digits: rounded * 10n ** BigInt(-places), scale: 0 };
      }
      const group = text => text.replace(/^\d+/, whole => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
      return {
        isValidAmount: text => AMOUNT.test(text.trim()),
        isValidMultiplier: text => MULTIPLIER.test(text.trim()),
        // Callers validate amount and multiplier first; rates come from the Host already validated as positive.
        calculateChain(amountText, rates, multiplierText = '1') {
          let amount = multiply(parse(amountText), parse(multiplierText));
          let effective = { digits: 1n, scale: 0 };
          const sourceAmount = plain(amount);
          const legs = rates.map(leg => {
            const rate = parse(leg.rate);
            const inputAmount = plain(amount);
            amount = multiply(amount, rate);
            effective = multiply(effective, rate);
            return { base: leg.base, quote: leg.quote, rate: plain(rate), asOf: leg.asOf, inputAmount, outputAmount: plain(amount) };
          });
          return { legs, sourceAmount, finalAmount: plain(amount), effectiveRate: plain(effective) };
        },
        // At least two decimals, or the currency's minor units when more, with trailing zeros removed.
        formatAmount(text, minorUnits) {
          const places = Math.max(2, minorUnits);
          return group(plain(round(parse(text), places)));
        },
        formatRate(text, significant = 8) {
          const value = parse(text);
          const length = value.digits.toString().length;
          if (value.digits === 0n || length <= significant) return plain(value);
          return plain(round(value, value.scale - (length - significant)));
        },
      };
    })();

    const PRIORITY = ['CNY', 'JPY', 'USD', 'EUR', 'GBP', 'HKD', 'KRW', 'TWD', 'SGD', 'AUD'];
    const CANDIDATES = ['USD', 'EUR', 'GBP', 'HKD', 'SGD', 'AUD', 'KRW', 'CAD'];
    const MAX_CODES = 8;

    // Names follow the DSH language; search always covers the code, both Chinese and English names, and the symbol.
    function buildCatalog(lang) {
      const local = new Intl.DisplayNames([lang], { type: 'currency' });
      const chinese = new Intl.DisplayNames(['zh-CN'], { type: 'currency' });
      const english = new Intl.DisplayNames(['en'], { type: 'currency' });
      const rank = code => (PRIORITY.includes(code) ? PRIORITY.indexOf(code) : PRIORITY.length);
      return Intl.supportedValuesOf('currency').map(code => {
        const symbol = new Intl.NumberFormat(lang, { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(part => part.type === 'currency').value;
        const minorUnits = new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits;
        return { code, name: local.of(code), symbol, minorUnits, search: [code, chinese.of(code), english.of(code), symbol].join(' ').toLowerCase() };
      }).sort((left, right) => rank(left.code) - rank(right.code) || left.name.localeCompare(right.name, lang));
    }

    function formatAsOf(value, lang) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
      return new Intl.DateTimeFormat(lang, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value));
    }

    // RPC errors carry `currency-converter/<code>`; fallback reasons carry the bare code. Other failures show their own message.
    function describeError(t, error) {
      const code = typeof error.code === 'string' ? error.code.replace(/^currency-converter\//, '') : '';
      if (!ERROR_CODES.has(code)) return error.message;
      return code === 'unsupported-pair' ? t('error_unsupported-pair') + error.message : t(`error_${code}`);
    }

    function quoteStatus(state) {
      return state.loading ? 'loading' : state.snapshot?.freshness ?? 'idle';
    }

    function createStore(rpc) {
      const listeners = new Set();
      let state = { settings: null, savingMode: false, codes: ['JPY', 'CNY'], amount: '1', multiplier: '1', snapshot: null, loading: true, error: null };
      let sequence = 0;
      let pending = null;
      const set = patch => {
        state = { ...state, ...patch };
        for (const listener of listeners) listener();
      };
      // Rates are fetched only on start, route or mode changes and manual refresh; amount edits recalculate locally.
      // A newer load aborts and supersedes the previous one, whose late result is discarded.
      async function load(refresh, preview) {
        pending?.abort();
        const controller = new AbortController();
        pending = controller;
        const id = ++sequence;
        set(preview ? { loading: true, error: null, snapshot: null } : { loading: true, error: null });
        if (state.settings === null) {
          try {
            const settings = await rpc('settings', {}, controller.signal);
            if (id !== sequence) return;
            set({ settings });
          } catch (error) {
            if (id !== sequence) return;
            pending = null;
            set({ error, loading: false });
            return;
          }
        }
        const params = { currencies: state.codes, mode: state.settings.mode };
        const fresh = rpc('quote', { ...params, refresh }, controller.signal).then(value => ({ value }), error => ({ error }));
        if (preview) {
          try {
            const cached = await rpc('cached', params, controller.signal);
            if (id === sequence && cached !== null) set({ snapshot: cached });
          } catch {
            // The preview is opportunistic; the fresh request decides the result and reports its own failure.
          }
        }
        const outcome = await fresh;
        if (id !== sequence) return;
        pending = null;
        set('error' in outcome ? { error: outcome.error, loading: false } : { snapshot: outcome.value, loading: false });
      }
      function route(codes) {
        set({ codes });
        void load(false, true);
      }
      async function switchMode(mode) {
        set({ savingMode: true });
        try {
          const settings = await rpc('setMode', { mode });
          set({ settings });
          void load(false, true);
        } finally {
          set({ savingMode: false });
        }
      }
      return {
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        get: () => state,
        start: () => load(false, true),
        setAmount: amount => set({ amount }),
        setMultiplier: multiplier => set({ multiplier }),
        changeCurrency(index, code) {
          if (state.codes[index] !== code) route(state.codes.map((current, position) => (position === index ? code : current)));
        },
        // Eight candidates and at most seven current codes always leave a free one.
        addIntermediate() {
          route([...state.codes.slice(0, -1), CANDIDATES.find(code => !state.codes.includes(code)), state.codes.at(-1)]);
        },
        removeIntermediate(index) { route(state.codes.filter((_, position) => position !== index)); },
        moveIntermediate(index, direction) {
          const codes = [...state.codes];
          [codes[index], codes[index + direction]] = [codes[index + direction], codes[index]];
          route(codes);
        },
        reverse() { route([...state.codes].reverse()); },
        refresh: () => load(true, false),
        // Returns false when live mode needs a key first, so the page can open the settings dialog.
        setMode(mode) {
          if (mode === state.settings.mode) return true;
          if (mode === 'live' && !state.settings.hasKey) return false;
          void switchMode(mode).catch(error => set({ error }));
          return true;
        },
        async saveKey(key, pendingLive) {
          const result = await rpc('saveKey', { key });
          set({ settings: result.settings });
          if (result.validation.valid && pendingLive) await switchMode('live');
          return result;
        },
        async removeKey() {
          const settings = await rpc('deleteKey', {});
          const changedMode = state.settings.mode !== settings.mode;
          set({ settings });
          if (changedMode) void load(false, true);
        },
        dispose() { listeners.clear(); },
      };
    }

    const svg = (size, paths, className) => h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className },
      paths.map((d, key) => h('path', { key, d })));
    const glyph = paths => ({ size = 18, className }) => svg(size, paths, className);
    const RefreshIcon = glyph(['M20 11a8 8 0 1 0-2.3 5.7L20 14', 'M20 6v5h-5']);
    const SlidersIcon = glyph(['M4 6h9', 'M17 6h3', 'M15 4v4', 'M4 12h3', 'M11 12h9', 'M9 10v4', 'M4 18h11', 'M19 18h1', 'M17 16v4']);
    const SwapIcon = glyph(['M8 4v16', 'M4 8l4-4 4 4', 'M16 20V4', 'M20 16l-4 4-4-4']);
    const PlusIcon = glyph(['M12 5v14', 'M5 12h14']);
    const MinusIcon = glyph(['M5 12h14']);
    const UpIcon = glyph(['M12 19V5', 'M6 11l6-6 6 6']);
    const DownIcon = glyph(['M12 5v14', 'M6 13l6 6 6-6']);
    const TrashIcon = glyph(['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3']);
    const ChevronsIcon = glyph(['M8 9l4-4 4 4', 'M8 15l4 4 4-4']);
    const SearchIcon = glyph(['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z', 'M20 20l-4-4']);
    const CheckIcon = glyph(['M5 12.5l4.5 4.5L19 7.5']);
    const CloseIcon = glyph(['M6 6l12 12', 'M18 6L6 18']);
    const AlertIcon = glyph(['M12 8v5', 'M12 16.5v.5', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z']);
    const ClockIcon = glyph(['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M12 7v5l3 2']);
    const TrendIcon = glyph(['M4 17l5-5 4 4 7-7', 'M15 9h5v5']);
    const DatabaseIcon = glyph(['M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3Z', 'M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5', 'M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3']);
    const KeyIcon = glyph(['M15.5 14a5.5 5.5 0 1 0-5.2-3.7L3 17.6V21h3.4v-2.2h2.2v-2.2h2.2l1.5-1.5a5.5 5.5 0 0 0 3.2.9Z', 'M16.5 7.5h.01']);
    const EyeIcon = glyph(['M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7Z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z']);
    const EyeOffIcon = glyph(['M3 3l18 18', 'M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 9.5 7 9.5 7a17 17 0 0 1-2.6 3.5', 'M6.6 6.6A17 17 0 0 0 2.5 12S6 19 12 19a9.4 9.4 0 0 0 4.3-1', 'M9.9 9.9a3 3 0 0 0 4.2 4.2']);
    const SidebarIcon = ({ size }) => svg(size, ['M4 7.5h14.5', 'M15 4l3.5 3.5L15 11', 'M20 16.5H5.5', 'M9 13l-3.5 3.5L9 20']);

    // Icon-only controls carry an accessible name and a native tooltip.
    const IconButton = ({ label, icon, size = 18, spin = false, className = '', ...props }) => h('button', { type: 'button', className: `cc-icon ${className}`, 'aria-label': label, title: label, ...props },
      h(icon, { size, className: spin ? 'cc-spin' : undefined }));

    function Modal({ label, className = '', onClose, children }) {
      const ref = React.useRef(null);
      React.useEffect(() => {
        const element = ref.current;
        element.showModal();
        return () => element.close();
      }, []);
      return h('dialog', { ref, className: `cc-dialog ${className}`, 'aria-label': label, onCancel: event => { event.preventDefault(); onClose(); }, onClick: event => { if (event.target === event.currentTarget) onClose(); } },
        h('div', { className: 'cc-dialog-body' }, children));
    }

    const DialogHead = ({ t, eyebrow, title, onClose }) => h('div', { className: 'cc-dialog-head' },
      h('div', null, eyebrow !== undefined && h('p', { className: 'cc-eyebrow' }, eyebrow), h('h2', null, title)),
      h(IconButton, { label: t('close'), icon: CloseIcon, onClick: onClose }));

    function CurrencyDialog({ t, title, value, catalog, onSelect, onClose }) {
      const listId = React.useId();
      const list = React.useRef(null);
      const input = React.useRef(null);
      // Modal's effect opens the dialog first (child effects run first), so the search box can take focus here.
      React.useEffect(() => { input.current.focus(); }, []);
      const [query, setQuery] = React.useState('');
      const [activeCode, setActiveCode] = React.useState(value);
      const needle = query.trim().toLowerCase();
      const options = React.useMemo(() => (needle === '' ? catalog : catalog.filter(currency => currency.search.includes(needle))), [catalog, needle]);
      const activeIndex = Math.max(0, options.findIndex(currency => currency.code === activeCode));
      const active = options[activeIndex];
      React.useEffect(() => { list.current.children[activeIndex]?.scrollIntoView({ block: 'nearest' }); }, [activeIndex, options]);
      function onKeyDown(event) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (options.length > 0) setActiveCode(options[(activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length].code);
          return;
        }
        // Enter that confirms an IME candidate must not pick a currency.
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (active !== undefined) onSelect(active.code);
      }
      return h(Modal, { label: title, className: 'cc-picker', onClose },
        h(DialogHead, { t, title, onClose }),
        h('div', { className: 'cc-search' }, h(SearchIcon, { size: 16 }),
          h('input', { ref: input, type: 'text', role: 'combobox', 'aria-label': t('search'), 'aria-expanded': true, 'aria-controls': listId, 'aria-autocomplete': 'list',
            'aria-activedescendant': active === undefined ? undefined : `${listId}-${active.code}`, placeholder: t('search'), value: query, autoComplete: 'off', spellCheck: false,
            onChange: event => setQuery(event.target.value), onKeyDown })),
        h('ul', { ref: list, id: listId, role: 'listbox', 'aria-label': title, className: 'cc-options' },
          options.map((currency, index) => h('li', {
            key: currency.code, id: `${listId}-${currency.code}`, role: 'option', className: 'cc-option', 'aria-selected': index === activeIndex, 'data-active': index === activeIndex,
            onMouseDown: event => event.preventDefault(), onMouseMove: () => setActiveCode(currency.code), onClick: () => onSelect(currency.code),
          },
          h('span', { className: 'cc-symbol', 'aria-hidden': true }, currency.symbol),
          h('span', { className: 'cc-option-copy' }, h('strong', null, currency.code), h('small', null, currency.name)),
          currency.code === value && h(React.Fragment, null, h(CheckIcon, { size: 16 }), h('span', { className: 'cc-sr' }, t('current')))))),
        options.length === 0 && h('p', { className: 'cc-empty' }, t('noMatch')));
    }

    function SettingsDialog({ t, store, settings, pendingLive, onClose }) {
      const [key, setKey] = React.useState('');
      const [visible, setVisible] = React.useState(false);
      const [busy, setBusy] = React.useState(false);
      const [validation, setValidation] = React.useState(null);
      const [error, setError] = React.useState(null);
      const input = React.useRef(null);
      React.useEffect(() => { input.current.focus(); }, []);
      async function save(event) {
        event.preventDefault();
        setBusy(true);
        setError(null);
        setValidation(null);
        try {
          const result = await store.saveKey(key, pendingLive);
          setValidation(result.validation);
          if (!result.validation.valid) return;
          setKey('');
          if (pendingLive) onClose();
        } catch (cause) {
          setError(cause);
        } finally {
          setBusy(false);
        }
      }
      async function remove() {
        setBusy(true);
        setError(null);
        setValidation(null);
        try { await store.removeKey(); }
        catch (cause) { setError(cause); }
        finally { setBusy(false); }
      }
      const usage = validation?.valid && validation.usage.daily !== undefined && validation.usage.limit !== undefined ? `${t('usage')} ${validation.usage.daily} / ${validation.usage.limit}` : null;
      return h(Modal, { label: t('liveTitle'), onClose },
        h(DialogHead, { t, eyebrow: t('settingsEyebrow'), title: t('liveTitle'), onClose }),
        h('div', { className: 'cc-provider' }, h(KeyIcon, { size: 20 }),
          h('div', null, h('strong', null, 'Twelve Data'), h('p', { className: 'cc-fine' }, t('liveHelp'))),
          h('span', { className: 'cc-key-state', 'data-on': settings.hasKey }, t(settings.hasKey ? 'configured' : 'notConfigured'))),
        h('form', { className: 'cc-form', onSubmit: save },
          h('label', { htmlFor: 'cc-api-key' }, t('apiKey')),
          h('div', { className: 'cc-key-row' },
            h('div', { className: 'cc-key-input' },
              h('input', { ref: input, id: 'cc-api-key', type: visible ? 'text' : 'password', value: key, autoComplete: 'off', spellCheck: false,
                placeholder: t(settings.hasKey ? 'keyReplace' : 'keyNew'), onChange: event => setKey(event.target.value) }),
              h(IconButton, { label: t(visible ? 'hideKey' : 'showKey'), icon: visible ? EyeOffIcon : EyeIcon, size: 17, onClick: () => setVisible(value => !value) })),
            h('button', { type: 'submit', className: 'cc-button cc-primary', disabled: busy || key.trim().length < 8 },
              h(busy ? RefreshIcon : CheckIcon, { size: 16, className: busy ? 'cc-spin' : undefined }), t(busy ? 'saving' : 'saveKey'))),
          pendingLive && h('p', { className: 'cc-fine' }, t('pendingLive'))),
        validation !== null && (validation.valid
          ? h('p', { className: 'cc-ok', role: 'status' }, h(CheckIcon, { size: 15 }), t('validated'), usage !== null && h('span', { className: 'cc-muted' }, `· ${usage}`))
          : h('p', { className: 'cc-bad', role: 'status' }, t(`keyInvalid_${validation.code}`))),
        error !== null && h('p', { className: 'cc-bad', role: 'alert' }, describeError(t, error)),
        settings.hasKey && h('button', { type: 'button', className: 'cc-text-danger', disabled: busy, onClick: () => { void remove(); } }, h(TrashIcon, { size: 15 }), t('removeKey')),
        h('p', { className: 'cc-fine' }, t('keyNote')));
    }

    function SourceValue({ t, state, store, currency, multiplied }) {
      const amountValid = calc.isValidAmount(state.amount);
      const multiplierValid = calc.isValidMultiplier(state.multiplier);
      const step = direction => store.setMultiplier((BigInt(state.multiplier.trim()) + BigInt(direction)).toString());
      return h(React.Fragment, null,
        h('div', { className: 'cc-value' },
          h('div', { className: 'cc-amount', 'data-invalid': !amountValid },
            h('span', { 'aria-hidden': true }, currency.symbol),
            h('input', { id: 'cc-source-amount', value: state.amount, inputMode: 'decimal', autoComplete: 'off', spellCheck: false, 'aria-invalid': !amountValid,
              'aria-describedby': !amountValid ? 'cc-amount-error' : undefined, onChange: event => store.setAmount(event.target.value) })),
          h('span', { className: 'cc-times', 'aria-hidden': true }, '×'),
          h('div', { className: 'cc-stepper', 'data-invalid': !multiplierValid },
            h(IconButton, { label: t('decrease'), icon: MinusIcon, size: 14, disabled: !multiplierValid || state.multiplier.trim() === '1', onClick: () => step(-1) }),
            h('input', { value: state.multiplier, inputMode: 'numeric', autoComplete: 'off', 'aria-label': t('multiplier'), 'aria-invalid': !multiplierValid,
              'aria-describedby': !multiplierValid ? 'cc-multiplier-error' : undefined, onChange: event => store.setMultiplier(event.target.value) }),
            h('span', { 'aria-hidden': true }, t('times')),
            h(IconButton, { label: t('increase'), icon: PlusIcon, size: 14, disabled: !multiplierValid, onClick: () => step(1) }))),
        multiplied !== null && h('p', { className: 'cc-note', 'aria-live': 'polite' }, `${t('multiplied')} `, h('strong', null, `${currency.symbol} ${calc.formatAmount(multiplied, currency.minorUnits)}`), ` ${currency.code}`),
        !amountValid && h('p', { id: 'cc-amount-error', className: 'cc-field-error' }, t('amountError')),
        !multiplierValid && h('p', { id: 'cc-multiplier-error', className: 'cc-field-error' }, t('multiplierError')));
    }

    function RouteCard({ t, state, store, byCode, result, onPick }) {
      const codes = state.codes;
      const intermediates = codes.length - 2;
      const multiplied = calc.isValidAmount(state.amount) && calc.isValidMultiplier(state.multiplier) && state.multiplier.trim() !== '1'
        ? calc.calculateChain(state.amount, [], state.multiplier).sourceAmount : null;
      return h('section', { className: 'cc-card', 'aria-labelledby': 'cc-route-title' },
        h('div', { className: 'cc-section-head' },
          h('div', null, h('p', { className: 'cc-eyebrow' }, t('routeEyebrow')), h('h2', { id: 'cc-route-title' }, t('routeTitle'))),
          h('button', { type: 'button', className: 'cc-button cc-small', 'aria-label': t('reverseLabel'), title: t('reverseLabel'), onClick: store.reverse }, h(SwapIcon, { size: 16 }), t('reverse'))),
        h('ol', { className: 'cc-route' }, codes.map((code, index) => {
          const role = index === 0 ? 'source' : index === codes.length - 1 ? 'target' : 'mid';
          const currency = byCode.get(code);
          const leg = index > 0 ? result?.legs[index - 1] : undefined;
          const label = role === 'source' ? t('sourceLabel') : role === 'target' ? t('targetLabel') : `${t('midLabel')} ${index}`;
          return h('li', { key: index },
            index > 0 && h('div', { className: 'cc-leg' }, h('span', { 'aria-hidden': true }),
              leg !== undefined ? h('span', { className: 'cc-rate' }, `1 ${leg.base} = ${calc.formatRate(leg.rate)} ${leg.quote}`)
                : state.loading ? h('span', { className: 'cc-skeleton', role: 'img', 'aria-label': t('legLoading') })
                  : h('span', { className: 'cc-rate' }, t('legWaiting'))),
            h('div', { className: 'cc-node', 'data-role': role },
              h('div', { className: 'cc-rail' }, h('span', { className: 'cc-step', 'aria-hidden': true }, index + 1)),
              h('div', { className: 'cc-panel' },
                h('div', { className: 'cc-panel-top' },
                  role === 'source' ? h('label', { htmlFor: 'cc-source-amount' }, label) : h('span', null, label),
                  role === 'mid' && h('div', { className: 'cc-node-actions' },
                    h(IconButton, { label: t('moveUp'), icon: UpIcon, size: 15, className: 'cc-small', disabled: index === 1, onClick: () => store.moveIntermediate(index, -1) }),
                    h(IconButton, { label: t('moveDown'), icon: DownIcon, size: 15, className: 'cc-small', disabled: index === codes.length - 2, onClick: () => store.moveIntermediate(index, 1) }),
                    h(IconButton, { label: t('remove'), icon: TrashIcon, size: 15, className: 'cc-small', 'data-tone': 'danger', onClick: () => store.removeIntermediate(index) }))),
                h('div', { className: 'cc-node-main' },
                  role === 'source' ? h(SourceValue, { t, state, store, currency, multiplied })
                    : h('div', { className: 'cc-value' }, h('span', { className: 'cc-computed' },
                      leg === undefined ? '—' : h(React.Fragment, null, h('small', null, currency.symbol), calc.formatAmount(leg.outputAmount, currency.minorUnits)))),
                  h('button', { type: 'button', className: 'cc-currency', 'aria-haspopup': 'dialog', 'aria-label': `${t(role === 'source' ? 'pickSource' : role === 'target' ? 'pickTarget' : 'pickMid')}: ${code}`, onClick: () => onPick(index, role) },
                    h('span', { className: 'cc-symbol', 'aria-hidden': true }, currency.symbol),
                    h('span', { className: 'cc-currency-copy' }, h('strong', null, code), h('small', null, currency.name)),
                    h(ChevronsIcon, { size: 16 }))))));
        })),
        h('button', { type: 'button', className: 'cc-add', disabled: intermediates >= MAX_CODES - 2, onClick: store.addIntermediate },
          h(PlusIcon, { size: 16 }), t(intermediates >= MAX_CODES - 2 ? 'addLimit' : 'add')));
    }

    function SummaryCard({ t, state, byCode, result, lang }) {
      const codes = state.codes;
      const target = byCode.get(codes.at(-1));
      const fallback = result?.fallback ?? null;
      return h('aside', { className: 'cc-card cc-summary', 'aria-labelledby': 'cc-summary-title' },
        h('div', { className: 'cc-section-head' },
          h('div', null, h('p', { className: 'cc-eyebrow' }, t('summaryEyebrow')), h('h2', { id: 'cc-summary-title' }, t('summaryTitle'))),
          result !== null && h('span', { className: 'cc-fresh', 'data-tone': result.freshness === 'live' ? 'live' : 'reference' },
            h(result.resolvedMode === 'live' ? CheckIcon : ClockIcon, { size: 14 }), t(`fresh_${result.freshness}`))),
        state.error !== null && h('div', { className: 'cc-alert', 'data-tone': 'error', role: 'alert' }, h(AlertIcon, { size: 16 }), h('span', null, describeError(t, state.error))),
        fallback !== null && h('div', { className: 'cc-alert', 'data-tone': 'warn' }, h(AlertIcon, { size: 16 }),
          h('span', null, (result.resolvedMode === 'reference' && result.requestedMode === 'live' ? t('fellBack') : t('usedCache')) + describeError(t, fallback))),
        h('div', { className: 'cc-result', 'data-updating': state.loading, 'aria-label': t('resultLabel'), 'aria-live': 'polite' },
          state.loading && result === null ? h(React.Fragment, null, h('span', { className: 'cc-skeleton' }), h('span', { className: 'cc-skeleton' }))
            : h(React.Fragment, null,
              h('strong', null, result === null ? '—' : h(React.Fragment, null, h('small', null, target.symbol), calc.formatAmount(result.finalAmount, target.minorUnits))),
              h('span', null, target.code))),
        h('dl', { className: 'cc-metrics' },
          h('div', null, h('dt', null, h(TrendIcon, { size: 15 }), t('effectiveRate')), h('dd', null, result === null ? '—' : `1 ${codes[0]} = ${calc.formatRate(result.effectiveRate)} ${target.code}`)),
          h('div', null, h('dt', null, h(DatabaseIcon, { size: 15 }), t('source')), h('dd', null, result === null ? '—' : t(`provider_${result.provider}`))),
          h('div', null, h('dt', null, h(ClockIcon, { size: 15 }), t('updated')), h('dd', null, result === null ? '—' : formatAsOf(result.asOf, lang)))),
        h('div', { className: 'cc-chips', 'aria-label': t('routeSummary') },
          codes.map((code, index) => h(React.Fragment, { key: index }, index > 0 && h('span', { 'aria-hidden': true }, '→'), h('b', null, code)))),
        h('p', { className: 'cc-fine' }, t('disclaimer')));
    }

    function Page({ t, store }) {
      const state = React.useSyncExternalStore(store.subscribe, store.get);
      const [dialog, setDialog] = React.useState(null);
      React.useEffect(() => { void store.start(); }, [store]);
      const selectedMode = state.settings?.mode;
      const settingsDisabled = state.settings === null || state.savingMode;
      const lang = t('lang');
      const catalog = React.useMemo(() => buildCatalog(lang), [lang]);
      const byCode = React.useMemo(() => new Map(catalog.map(currency => [currency.code, currency])), [catalog]);
      // A snapshot applies only to the route and mode it was fetched for; amounts are recalculated locally.
      const result = React.useMemo(() => {
        const snapshot = state.snapshot;
        if (snapshot === null || !calc.isValidAmount(state.amount) || !calc.isValidMultiplier(state.multiplier)) return null;
        if (snapshot.requestedMode !== selectedMode || snapshot.currencies.join('>') !== state.codes.join('>')) return null;
        return { ...snapshot, ...calc.calculateChain(state.amount, snapshot.legs, state.multiplier) };
      }, [state.snapshot, state.amount, state.multiplier, state.codes, selectedMode]);
      const tone = quoteStatus(state);
      const chooseMode = mode => { if (!store.setMode(mode)) setDialog({ kind: 'settings', pendingLive: true }); };
      const close = () => setDialog(null);
      const pickTitle = { source: 'pickSource', mid: 'pickMid', target: 'pickTarget' };
      return h('div', { className: 'cc' }, h('style', null, css),
        h('div', { className: 'cc-inner' },
          h('header', { className: 'cc-head' },
            h('div', { className: 'cc-head-copy' }, h('p', { className: 'cc-eyebrow' }, t('eyebrow')), h('h1', null, t('title')),
              h('p', { className: 'cc-muted cc-path' }, state.codes.join(' → '))),
            h('div', { className: 'cc-actions' },
              h('span', { className: 'cc-badge', 'data-tone': tone }, h('i'), t(`fresh_${tone}`)),
              h('div', { className: 'cc-segment', role: 'group', 'aria-label': t('modeGroup') },
                ['reference', 'live'].map(mode => h('button', { key: mode, type: 'button', disabled: settingsDisabled, 'aria-pressed': selectedMode === mode, onClick: () => chooseMode(mode) }, t(mode === 'live' ? 'modeLive' : 'modeReference')))),
              h(IconButton, { label: t(state.settings === null ? 'retrySettings' : 'refresh'), icon: RefreshIcon, size: 17, spin: state.loading, disabled: state.loading, onClick: store.refresh }),
              h('button', { type: 'button', className: 'cc-button', disabled: settingsDisabled, 'aria-haspopup': 'dialog', onClick: () => setDialog({ kind: 'settings', pendingLive: false }) }, h(SlidersIcon, { size: 16 }), t('settings')))),
          h('div', { className: 'cc-grid' },
            h(RouteCard, { t, state, store, byCode, result, onPick: (index, role) => setDialog({ kind: 'currency', index, role }) }),
            h(SummaryCard, { t, state, byCode, result, lang }))),
        dialog?.kind === 'currency' && h(CurrencyDialog, { t, title: t(pickTitle[dialog.role]), value: state.codes[dialog.index], catalog,
          onSelect: code => { store.changeCurrency(dialog.index, code); close(); }, onClose: close }),
        dialog?.kind === 'settings' && h(SettingsDialog, { t, store, settings: state.settings, pendingLive: dialog.pendingLive, onClose: close }));
    }

    return {
      inject: ['slots', 'locale', 'connection'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register('currencyConverter', { zh, en }), 'currency-converter: locale');
        const t = ctx.locale.bind('currencyConverter');
        const lifetime = new AbortController();
        async function rpc(action, params, signal = lifetime.signal) {
          const result = await ctx.connection.rpc.call('/api', 'currencyConverter/request', { args: { action, params } }, AbortSignal.any([signal, lifetime.signal]));
          if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code });
          return result.value;
        }
        // The store outlives page visits, so the route and amounts survive navigating away and back.
        const store = createStore(rpc);
        ctx.effect(() => () => { lifetime.abort(); store.dispose(); }, 'currency-converter: release UI requests');
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'currency-converter', locale: 'currencyConverter', inject: () => ({ store }) }, Page));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'currency-converter', order: 22, label: () => t('title'), locale: 'currencyConverter' }, SidebarIcon));
      },
      // Standalone Client logic exercised by the Node regression tests.
      calc, createStore, quoteStatus,
    };
  },
});
