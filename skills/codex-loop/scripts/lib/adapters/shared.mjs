import { accessSync, constants, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { normalizeReceipt } from '../review-receipt.mjs';

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

export function resolveExecutable(command, configDir, fallbackPaths = []) {
  if (!command) return null; // A disabled CLI entry may be saved before its command is selected.
  const paths = isAbsolute(command) || dirname(command) !== '.' || command.startsWith('.')
    ? [resolve(configDir, command)]
    : (process.env.PATH || '').split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  const extensions = process.platform === 'win32' && !extname(command)
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const path of paths) {
    for (const extension of extensions) {
      if (executable(path + extension)) return path + extension;
    }
  }
  return fallbackPaths.find(executable) ?? null;
}

// v1 doctor checks a configured patch on every reviewer, including CLI and MCP.
export function reviewerPatch(reviewer, configDir) {
  return reviewer.patch_file ? resolve(configDir, reviewer.patch_file) : null;
}

export function patchDoctor(reviewer, configDir, command, available) {
  const patch = reviewerPatch(reviewer, configDir);
  const exists = patch === null || statSync(patch, { throwIfNoEntry: false })?.isFile() === true;
  return { command, patch, available: available && exists };
}

export function parseText(stdout, stderr) {
  return { receipt: normalizeReceipt(stdout), raw_output: stdout.trim() || stderr.trim() };
}

// Preparation can fail before the runner receives the directory to clean up.
export function writeTempFiles(prefix, files) {
  const dir = mkdtempSync(prefix);
  try {
    for (const [name, content] of files) writeFileSync(join(dir, name), content, { mode: 0o600 });
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
