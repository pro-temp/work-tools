import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Catalog, checkedId, InputError } from './catalog.mjs';
import { ConversationService } from './ls-client.mjs';
import { statIfPresent } from './storage.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const headers = { 'Cache-Control': 'no-store' };
const folderTargets = new Set(['root', 'brain', 'conversations', 'log', 'cache', 'sidecar_data']);

export function appDataDir(env = process.env) {
  for (let dir = env.ANTIGRAVITY_EXECUTABLE_DATA_DIR; dir && dir !== dirname(dir); dir = dirname(dir)) {
    if (basename(dir) === 'sidecar_data') return dirname(dir);
  }
  return env.ANTIGRAVITY_APP_DATA_DIR || join(env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini'), 'antigravity');
}

function openDirectory(path) {
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  return new Promise((accept, reject) => {
    execFile(command, [path], { windowsHide: true }).once('error', reject).once('spawn', accept);
  });
}

export async function openFolder(root, data, open = openDirectory) {
  const { target } = data;
  const conversation = target === 'conversation';
  const fields = conversation ? ['target', 'conversationId'] : ['target'];
  if ((!conversation && !folderTargets.has(target)) || Object.keys(data).some(key => !fields.includes(key))) {
    throw new InputError('只能浏览面板列出的文件夹。');
  }
  const parts = conversation ? ['brain', checkedId(data.conversationId)] : target === 'root' ? [] : [target];
  let path = resolve(root);
  for (const part of ['', ...parts]) {
    path = join(path, part);
    if (!(await statIfPresent(path))?.isDirectory()) throw new InputError('文件夹不存在或为链接。', 404);
  }
  await open(path);
  return { opened: true };
}

function selection(data) {
  if (!Array.isArray(data.ids) || !data.ids.length) throw new InputError('请选择会话。');
  return [...new Set(data.ids.map(checkedId))];
}

function boolean(value) {
  if (typeof value !== 'boolean') throw new InputError('操作选项必须为布尔值。');
  return value;
}

export function createHandlers(catalog, { token, hostId, open }) {
  let tail = Promise.resolve();
  const active = data => new Set([hostId, data.activeConversationId].filter(id => id != null && id !== '').map(checkedId));
  const actions = {
    '/api/storage': () => catalog.storage(),
    '/api/overview': data => catalog.refresh(active(data)),
    '/api/children': data => catalog.children(checkedId(data.conversationId), active(data)),
    '/api/archive': ({ includeChildren = true, ...data }) => catalog.archive(selection(data), boolean(data.archived), boolean(includeChildren), active(data)),
    '/api/preview': data => catalog.preview(selection(data), active(data)),
    '/api/delete': ({ includeChildren = true, ...data }) => catalog.delete(selection(data), boolean(includeChildren), active(data)),
    '/api/open-folder': data => openFolder(catalog.root, data, open),
  };
  function requireTokenConfigured(route, handler) {
    return async data => {
      try {
        if (!token?.trim()) throw new InputError('侧栏鉴权令牌未配置。', 401);
        if (route === '/api/open-folder' || route === '/api/storage') return await handler(data);
        // Two panes can share this SDK process. Publish refreshes and mutations in order.
        const result = tail.then(() => {
          if (route !== '/api/overview' && !catalog.disk) throw new InputError('请先刷新设备存储。', 409);
          return handler(data);
        });
        tail = result.then(() => {}, () => {});
        return await result;
      } catch (error) {
        if (!(error instanceof InputError)) throw error; // The SDK sends other failures as HTTP 500.
        return { status: error.status, contentType: 'application/json', headers, body: JSON.stringify({ error: error.message }) };
      }
    };
  }
  return Object.fromEntries(Object.entries(actions).map(([route, handler]) => [route, requireTokenConfigured(route, handler)]));
}

export function registerRoutes(app, Response, catalog, options) {
  function asset(file, mime) {
    return async () => new Response(await readFile(join(here, file), 'utf8'), { contentType: mime + '; charset=utf-8', headers });
  }
  app.page('/', asset('index.html', 'text/html'));
  app.api('/styles.css', asset('styles.css', 'text/css'), 'GET');
  app.api('/app.js', asset('app.js', 'application/javascript'), 'GET');
  for (const [route, handler] of Object.entries(createHandlers(catalog, options))) app.api(route, handler, 'POST');
}

if (import.meta.main) {
  const { Response, SidecarApp } = await import('sidecar_sdk');
  const env = process.env;
  const service = new ConversationService(env.ANTIGRAVITY_LS_ADDRESS, env.ANTIGRAVITY_CSRF_TOKEN);
  const projects = join(env.ANTIGRAVITY_GEMINI_DIR || join(homedir(), '.gemini'), 'config', 'projects');
  const app = new SidecarApp();
  registerRoutes(app, Response, new Catalog(appDataDir(), projects, service), {
    token: env.ANTIGRAVITY_SIDECAR_UI_TOKEN, hostId: app.config.conversationId,
  });
  await app.run();
}
