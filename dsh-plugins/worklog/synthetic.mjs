import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fail } from './core/errors.mjs';

export const fixturePrefix = 'dsh-worklog-synthetic-';
export const markerName = '.dsh-worklog-synthetic.json';
export const marker = { format: 'dsh-worklog-synthetic', version: 1 };

// This release resolves the physical directory and rejects database symlinks.
// The marker prevents accidental selection; it is not a sandbox against other local code.
export function syntheticDirectory(dataDir) {
  if (typeof dataDir !== 'string' || !isAbsolute(dataDir) || /^(?:\\\\|\/\/)/.test(dataDir)) {
    fail('SYNTHETIC_ONLY', 'Choose an absolute local directory created by the synthetic fixture command.');
  }
  const directory = realpathSync(dataDir);
  if (dirname(directory) === realpathSync(tmpdir()) && basename(directory).startsWith(fixturePrefix)) {
    const info = lstatSync(join(directory, 'worklog.sqlite'));
    if (!info.isFile() || info.isSymbolicLink()) fail('SYNTHETIC_ONLY', 'The synthetic database must be a regular local file.');
    const value = JSON.parse(readFileSync(join(directory, markerName), 'utf8'));
    if (value.format === marker.format && value.version === marker.version && Object.keys(value).length === 2) return directory;
  }
  fail('SYNTHETIC_ONLY', 'Only an isolated temporary synthetic fixture is supported by this release.');
}
