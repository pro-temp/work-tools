import { lstat, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const mediaDirs = new Set(['.user_uploaded', 'browser_sandbox', 'browser_evidence']);
const mediaExt = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.webm', '.mov', '.pdf']);
const cacheDirs = new Set(['log', 'cache', 'crashes', 'scratch']);

export async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function mapLimit(items, limit, visit) {
  let next = 0;
  async function worker() {
    while (next < items.length) await visit(items[next++]);
  }
  const workers = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const failure = workers.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
}

function sessionId(top, name) {
  let id;
  if (top === 'brain') id = name;
  else if (top === 'conversations' && name.slice(36).startsWith('.db')) id = name.slice(0, 36);
  else if (top === 'annotations' && name.slice(36) === '.pbtxt') id = name.slice(0, 36);
  return id && UUID.test(id) ? id.toLowerCase() : '';
}

const sharedFile = name => name.startsWith('conversation_summaries.db') || name === 'agyhub_summaries_proto.pb';
export const ownBytes = usage => usage.db + usage.brain + usage.media + usage.annotations;
export const emptyUsage = () => ({ db: 0, brain: 0, media: 0, annotations: 0, hasDb: false, hasBrain: false, hasAnnotation: false });

// Both the overview and the before/after measurement use this file classifier.
// A scoped scan visits only the requested IDs and the shared index.
export async function scanStorage(root, onlyIds) {
  const segments = { conversation: 0, media: 0, cache: 0, other: 0 };
  const folders = new Map(), sessions = new Map();
  let totalBytes = 0, sharedBytes = 0, rootFileBytes = 0, skippedLinks = 0;

  function usage(id) {
    if (!sessions.has(id)) sessions.set(id, emptyUsage());
    return sessions.get(id);
  }

  let frontier = [[]];
  while (frontier.length) {
    const children = [];
    await mapLimit(frontier, 32, async parts => {
      const file = join(root, ...parts);
      const stat = await statIfPresent(file);
      if (!stat) {
        if (!parts.length) throw new Error('应用数据目录不存在：' + root);
        return; // AGY rotates WAL and cache files during a scan.
      }
      if (!parts.length && !stat.isDirectory()) throw new Error('应用数据路径不是目录：' + root);
      if (stat.isSymbolicLink()) { skippedLinks++; return; } // Includes Windows junctions.
      const [top, name] = parts;
      const id = parts.length >= 2 ? sessionId(top, name) : '';
      if (stat.isDirectory()) {
        if (parts.length === 1) folders.set(top, 0);
        if (parts.length === 2 && top === 'brain' && id) usage(id).hasBrain = true;
        let names;
        try { names = await readdir(file); }
        catch (error) {
          if (error.code === 'ENOENT') return;
          throw error;
        }
        for (const child of names) {
          if (onlyIds && !parts.length && !['brain', 'conversations', 'annotations'].includes(child) && !sharedFile(child)) continue;
          if (onlyIds && parts.length === 1 && !onlyIds.has(sessionId(top, child))) continue;
          children.push([...parts, child]);
        }
        return;
      }
      if (!stat.isFile()) return;
      let category = 'other';
      if (parts.length === 1 && sharedFile(top)) {
        category = 'conversation';
        sharedBytes += stat.size;
      } else if (parts.length === 2 && id && top === 'conversations') {
        category = 'conversation';
        const entry = usage(id);
        entry.db += stat.size;
        if (name.toLowerCase() === id + '.db') entry.hasDb = true;
      } else if (parts.length === 2 && id && top === 'annotations') {
        category = 'conversation';
        const entry = usage(id);
        entry.annotations += stat.size;
        entry.hasAnnotation = true;
      } else if (top === 'brain' && parts.length > 2) {
        if (name === 'tempmediaStorage') category = 'media';
        else if (id) {
          const media = mediaDirs.has(parts[2]) || mediaExt.has(extname(parts.at(-1)).toLowerCase());
          category = media ? 'media' : 'conversation';
          usage(id)[media ? 'media' : 'brain'] += stat.size;
        }
      } else if (cacheDirs.has(top) && parts.length > 1) category = 'cache';
      segments[category] += stat.size;
      totalBytes += stat.size;
      if (parts.length === 1) rootFileBytes += stat.size;
      else folders.set(top, folders.get(top) + stat.size);
    });
    frontier = children;
  }
  return { root, scannedAt: new Date().toISOString(), totalBytes, segments, sharedBytes, skippedLinks,
    rootFileBytes, folders: Object.fromEntries(folders), sessions };
}
