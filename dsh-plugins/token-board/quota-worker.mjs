// Runs one Codex log scan off the Host thread. Only aggregates and whitelisted pricing
// fields are posted back; log lines never leave this Worker.
import { parentPort, workerData } from 'node:worker_threads';
import { scanCodexQuota } from './codex-quota.mjs';

scanCodexQuota(workerData).then(
  result => parentPort.postMessage({ ok: true, result }),
  error => parentPort.postMessage({ ok: false, message: error.message }),
);
