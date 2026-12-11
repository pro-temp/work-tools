import { nonblank } from './review-io.mjs';
import { defaultJevModel } from './config.mjs';

const scopeCriteria = ['仅注释或独立测试', '单个内部组件', '多个调用方或模块', '跨系统、公共协议或持久化契约'];
const riskCriteria = ['无执行行为改变', '局部可逆', '影响重要流程但可恢复', '实际触及权限、库存、金额、外部发送或核心写入',
  '可达越权、不可逆损失或大范围一致性后果'];
const domains = {
  touches_auth_or_permission: '身份认证或权限',
  touches_money_or_inventory: '金额或库存',
  touches_external_side_effect: '外部发送或其他外部副作用',
  touches_core_persistence_or_contract: '核心持久化或公共契约',
};
const questions = {
  scope: { type: 'choice', instructions: '按本次改动实际影响的消费者选择范围。', criteria: { ...scopeCriteria } },
  risk: { type: 'choice', instructions: '按改动可达的执行路径与后果选择风险等级。', criteria: { ...riskCriteria } },
  needs_caller_context: { type: 'noul', instructions: '仅凭任务和净 diff，是否因缺少跨文件调用方上下文而无法可靠判断范围或风险？' },
  ...Object.fromEntries(Object.entries(domains).map(([key, label]) => [key, { type: 'noul', instructions: '改动的执行路径是否触及' + label + '？' }])),
};

export const isProbability = value => typeof value === 'number' && value >= 0 && value <= 1;
export const isCount = value => Number.isSafeInteger(value) && value >= 0;

function validChoice(answer, criteria) {
  if (answer?.type !== 'choice' || typeof answer.choice !== 'string' || !Object.hasOwn(criteria, answer.choice)
    || !isProbability(answer.confidence)) return false;
  const p = answer.probabilities;
  const keys = Object.keys(criteria);
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length !== keys.length
    || !keys.every(key => isProbability(p[key]))) return false;
  const values = Object.values(p);
  // Each probability rounded to two decimals can shift the sum by 0.005.
  const tolerance = keys.length * 0.005 + 1e-9;
  return Math.abs(values.reduce((sum, v) => sum + v, 0) - 1) <= tolerance && Math.max(...values) - p[answer.choice] <= 1e-6;
}

function validResponse(result) {
  if (!nonblank(result?.model) || !isCount(result.usage?.input_tokens) || !isCount(result.usage?.output_tokens)) return false;
  return Object.entries(questions).every(([key, q]) => {
    const answer = result.answers?.[key];
    return q.type === 'choice' ? validChoice(answer, q.criteria) : answer?.type === 'noul' && isProbability(answer.noul);
  });
}

function prepareBody(model, task, state, patch, stat) {
  let unknownBinary = false;
  const diff = patch.toString().split(/(?=^diff --git )/m).map(section => {
    const start = section.indexOf('\nGIT binary patch\n');
    if (start < 0) return section;
    const header = section.slice(0, start);
    const file = section.slice(0, section.indexOf('\n'));
    if (!/\.(?:png|jpe?g|gif|webp|ico)"?$/i.test(file)) unknownBinary = true;
    return header + '\n[二进制文件内容已省略]\n';
  }).join('');
  if (unknownBinary) return { fallback_reason: 'binary_context_required' };
  const { lines, files, volume } = state.volume_metrics;
  const context = { task, snapshot_id: state.snapshot_id, volume_metrics: { lines, files, volume }, diff_stat: stat, diff };
  const excluded = state.volume_metrics.excluded_from_scoring;
  if (excluded?.files > 0) context.excluded_from_scoring = { files: excluded.files, lines: excluded.lines, paths: excluded.paths };
  const body = JSON.stringify({ model, state: context, questions });
  if (Buffer.byteLength(body) > 32 * 1024 * 1024) return { fallback_reason: 'context_budget_exceeded' };
  return { body };
}

function interpret(result, model, latency_ms, state, stat) {
  const { scope, risk, needs_caller_context } = result.answers;
  if (needs_caller_context.noul >= 0.6) return { fallback_reason: 'needs_caller_context' };
  const min = Math.min(scope.confidence, risk.confidence);
  const confidence = min < 0.55 ? 'low' : min < 0.8 ? 'medium' : 'high';
  const scopeScore = Number(scope.choice);
  const riskScore = Number(risk.choice);
  const { threshold, high_risk_floor } = state.config_snapshot.risk_gate;
  const total = state.volume_metrics.volume + scopeScore + riskScore;
  const highMass = Object.entries(risk.probabilities).reduce((sum, [k, p]) => Number(k) >= high_risk_floor ? sum + p : sum, 0);
  if (riskScore < high_risk_floor && highMass >= 0.35 - 1e-9) return { fallback_reason: 'high_risk_probability_mass' };
  if (total < threshold && riskScore >= high_risk_floor) return { fallback_reason: 'needs_high_risk_path_evidence' };
  if (total === threshold - 1 && confidence === 'low') return { fallback_reason: 'low_confidence_borderline' };
  const labels = Object.entries(domains).filter(([key]) => result.answers[key].noul >= 0.5).map(([, label]) => label);
  const overview = stat.trim().split('\n').slice(0, 4).map(line => line.trim()).filter(Boolean);
  const watch_points = [...labels, ...overview];
  if (!watch_points.length) watch_points.push('净补丁无文件改动');
  return { assessment: { scope: scopeScore, risk: riskScore, confidence, inconclusive: false, watch_points,
    rationale: [scopeCriteria[scopeScore], riskCriteria[riskScore], ...watch_points].join(' · '),
    assessor: { provider: 'typesafe', model, response_model: result.model, latency_ms, usage: result.usage, fallback_reason: null,
      raw_confidence: { scope: scope.confidence, risk: risk.confidence, needs_caller_context: needs_caller_context.noul } } } };
}

async function fetchJev(endpoint, request, body) {
  for (let attempt = 1; ; attempt++) {
    try {
      // A stream prevents fetch from replaying the POST internally on HTTP 421.
      return await fetch(endpoint, { ...request, body: body.stream(), duplex: 'half' });
    } catch (error) {
      const cause = error.cause;
      if (attempt === 3 || request.signal.aborted || cause?.code !== 'ECONNRESET'
        || cause.message !== 'Client network socket disconnected before secure TLS connection was established') throw error;
    }
  }
}

export async function assessJev({ gate, apiKey, state, task, patch, stat }) {
  const model = gate.jev_model ?? defaultJevModel;
  const prepared = prepareBody(model, task, state, patch, stat);
  if (prepared.fallback_reason) return prepared;
  const body = new Blob([prepared.body]);
  const headers = { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'Content-Length': String(body.size) };
  if (gate.jev_long_context) headers['TypeSafe-Danger-Zone-Long-Context'] = 'true';
  const signal = AbortSignal.timeout((gate.jev_timeout_sec ?? 15) * 1000);
  const endpoint = gate.jev_endpoint ?? 'https://api.typesafe.ai/v1/systemone';
  const request = { method: 'POST', headers, signal, redirect: 'manual' };
  const start = performance.now();
  let result;
  try {
    const response = await fetchJev(endpoint, request, body);
    if (!response.ok) {
      if (response.status === 400) {
        try {
          const parsed = JSON.parse(await response.text());
          return { fallback_reason: parsed?.detail?.error_type === 'max_tokens_exceeded' ? 'context_budget_exceeded' : 'http_error' };
        } catch {
          return { fallback_reason: 'http_error' };
        }
      }
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) return { fallback_reason: 'auth_error' };
      return { fallback_reason: response.status === 429 ? 'rate_limited' : 'http_error' };
    }
    result = await response.json();
  } catch (error) {
    if (signal.aborted) return { fallback_reason: 'timeout' };
    return { fallback_reason: error instanceof SyntaxError ? 'invalid_response' : 'network_error' };
  }
  if (!validResponse(result)) return { fallback_reason: 'invalid_response' };
  return interpret(result, model, Math.round(performance.now() - start), state, stat);
}
