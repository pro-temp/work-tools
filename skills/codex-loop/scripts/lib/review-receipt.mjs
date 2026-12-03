import { nonblank } from './review-io.mjs';

export function inconclusive(error_kind, summary, findings = []) {
  return { verdict: 'inconclusive', summary, findings, error_kind };
}

function normalizeJsonReceipt(candidate, fenced) {
  let value;
  let trailingVerdict;
  try {
    value = JSON.parse(candidate);
  } catch (error) {
    trailingVerdict = !fenced && /[\r\n][ \t]*VERDICT:[ \t]*(PASS|CHANGES_REQUESTED|INCONCLUSIVE)$/i.exec(candidate);
    if (!trailingVerdict) throw error;
    value = JSON.parse(candidate.slice(0, trailingVerdict.index).trimEnd());
  }
  const receipt = normalizeReceipt(value);
  if (trailingVerdict && !receipt.error_kind && receipt.verdict !== trailingVerdict[1].toLowerCase()) {
    return inconclusive('inconsistent_verdict', 'Trailing VERDICT line conflicts with JSON verdict', receipt.findings);
  }
  return receipt;
}

export function normalizeReceipt(value) {
  if (typeof value === 'string') {
    const text = value.trim();
    const fence = text.startsWith('{') ? null : text.match(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/i);
    const candidate = (fence?.[1] ?? text).trim();
    if (candidate.startsWith('{') || fence?.[0].startsWith('```json')) {
      try {
        return normalizeJsonReceipt(candidate, Boolean(fence));
      } catch (error) {
        return inconclusive('invalid_receipt', 'Invalid review JSON: ' + error.message);
      }
    }
    const verdicts = [...text.matchAll(/^\s*VERDICT:\s*(PASS|CHANGES_REQUESTED|INCONCLUSIVE)[ \t]*\r?$/gim)];
    if (verdicts.length !== 1) return inconclusive('invalid_receipt', 'Expected one VERDICT line');
    const findings = [];
    const summary = [];
    let finding;
    for (const line of text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
      if (/^VERDICT:/i.test(line)) continue;
      const item = /^(?:(?:[-*]|\d+[.)])\s*)?\[(BLOCKING|ADVISORY)\]\s*(.+)$/i.exec(line);
      if (item) {
        finding = { severity: item[1].toLowerCase(), issue: item[2], evidence: '', suggestion: '' };
        findings.push(finding);
      } else if (/\[BLOCKING\]/i.test(line)) {
        return inconclusive('invalid_receipt', 'Unparsed [BLOCKING] finding', findings);
      } else if (finding) {
        finding.evidence += (finding.evidence ? '\n' : '') + line;
      } else summary.push(line);
    }
    return normalizeReceipt({ verdict: verdicts[0][1], summary: summary.join('\n'), findings });
  }
  if (!value || typeof value !== 'object' || !nonblank(value.verdict) || !Array.isArray(value.findings)) {
    return inconclusive('invalid_receipt', 'Review JSON requires verdict and findings[]');
  }
  const verdict = value.verdict.toLowerCase();
  if (!['pass', 'changes_requested', 'inconclusive'].includes(verdict)
    || ('summary' in value && typeof value.summary !== 'string')) return inconclusive('invalid_receipt', 'Invalid verdict or summary');
  const findings = [];
  for (const item of value.findings) {
    if (!item || typeof item !== 'object' || !nonblank(item.severity) || !nonblank(item.issue)
      || !['blocking', 'advisory'].includes(item.severity.toLowerCase())
      || ['evidence', 'suggestion'].some((k) => k in item && typeof item[k] !== 'string')) {
      return inconclusive('invalid_receipt', 'Invalid finding', findings);
    }
    findings.push({ severity: item.severity.toLowerCase(), issue: item.issue, evidence: item.evidence ?? '', suggestion: item.suggestion ?? '' });
  }
  const blocking = findings.some((f) => f.severity === 'blocking');
  if ((verdict === 'pass' && blocking) || (verdict === 'changes_requested' && !blocking)) {
    return inconclusive('inconsistent_verdict', 'Verdict conflicts with [BLOCKING] findings', findings);
  }
  return { verdict, summary: value.summary ?? '', findings, error_kind: null };
}
