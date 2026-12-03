import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { normRealFsPath, withNamedPipeLock, writeFileAtomic } from './slots.mjs';

export const nonblank = (value) => typeof value === 'string' && Boolean(value.trim());

export function readOptional(path) {
  try {
    return readFileSync(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function writeJson(path, value) {
  writeFileAtomic(path, JSON.stringify(value, null, 2) + '\n');
}

// Config edits and gate transitions are read-modify-write operations across separate PS processes.
export function withFileLock(path, action) {
  const key = createHash('sha256').update(normRealFsPath(path)).digest('hex').slice(0, 24);
  return withNamedPipeLock(`codex-loop-review-${key}`, action);
}

export async function jsonCli(action) {
  try {
    const result = await action(process.argv[2], JSON.parse(readFileSync(0, 'utf8')));
    process.stdout.write(JSON.stringify(result) + '\n');
    if (result.ok === false || (result.verdict && result.verdict !== 'pass')) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, message: error.message }) + '\n');
    process.exitCode = 1;
  }
}
