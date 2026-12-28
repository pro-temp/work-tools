import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import Schema from '@deepseek-ai/schemastery';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { object, text } from './core/contract.mjs';
import { fail, publicError } from './core/errors.mjs';
import { migrate } from './core/storage.mjs';
import { prepareDirectory } from './files.mjs';
import { createWorklogService } from './service.mjs';
import { syntheticDirectory } from './synthetic.mjs';

export const inject = ['connection'];

export const Config = Schema.object({
  mode: Schema.union(['local', 'synthetic']).default('local').description('Local user interface; synthetic is reserved for isolated verification.'),
  dataDir: Schema.string().default('').description('Selected local Worklog directory. Empty opens setup without creating a database.'),
  timezone: Schema.string().default('Asia/Taipei').description('IANA timezone for calendar days and reports.'),
});
const initializers = [];

const requireHost = createRequire(import.meta.url);

// DSH 0.3+ issues a Peer per login. Check the Host provider that owns the scope,
// never a caller-supplied label. Token API owners have no browser login binding.
function isWindowPeer(ctx, peer) {
  if (peer.signal.aborted) return false;
  // 0.4 uses a colon, 0.3 a dot. Only 0.2 uses the shared browser Peer.
  if (ctx.get('connection:authentication') === undefined && ctx.get('connection.authentication') === undefined) {
    return peer.id === ctx.connection.browserPeer.id;
  }
  const issuer = peer.ctx.fiber.parent.fiber.runtime;
  if (issuer === null) return false;
  if (issuer.name === 'host-authentication-desktop') {
    return issuer.callback === requireHost('@deepseek-ai/dsh-host-authentication-desktop').apply;
  }
  if (issuer.name !== 'host-authentication-token') return false;
  const devices = ctx.get('deviceHub');
  return devices !== undefined && devices.lookup(peer) !== undefined
    && issuer.callback === requireHost('@deepseek-ai/dsh-host-authentication-token').apply;
}

class WorklogHost extends TypertRemoteService {
  constructor(ctx, config) {
    super(ctx, 'worklog');
    this.ownerCtx = ctx;
    this.config = config;
    this.binding = randomUUID();
    this.ledger = null;
    this.openError = null;
    this.closed = false;
    this.migrationTask = null;
    if (config.dataDir !== '') {
      try { this.ledger = createWorklogService(config.dataDir, code => ctx.logger.warn(`Worklog: ${code}`), { syntheticOnly: config.mode === 'synthetic' }); }
      catch (error) {
        const failure = publicError(error);
        this.openError = { code: failure.code, message: failure.message };
      }
    }
    for (const initialize of initializers) initialize.call(this);
    ctx.effect(() => async () => {
      this.closed = true;
      if (this.migrationTask !== null) await this.migrationTask;
      if (this.ledger !== null) await this.ledger.close();
    }, 'worklog: drain and close ledger');
  }

  authorize(binding) {
    const invocation = this.ctx.invocation;
    if (invocation === undefined || invocation.peer.principal.kind !== 'owner') throw new RemoteError('SOURCE_FORBIDDEN', 'Worklog is available only through the local user interface.', {});
    const connection = this.ownerCtx.get('connection');
    if (connection === undefined || !isWindowPeer(this.ownerCtx, invocation.peer) || connection.allowsRemoteAuthorities) throw new RemoteError('LOCAL_UI_REQUIRED', 'Use the local authenticated DSH window. API and remote-host peers cannot access Worklog.', {});
    if (this.closed) throw new RemoteError('SERVICE_CLOSED', 'Worklog is closing. Reconnect before reading.', {});
    if (binding !== undefined && binding !== this.binding) throw new RemoteError('BINDING_CHANGED', 'The ledger binding changed. Refresh before creating a new request; do not retarget an unconfirmed request.', {});
  }

  async connect() {
    this.authorize();
    return {
      version: '0.2.2', binding: this.binding, mode: this.config.mode, timezone: this.config.timezone,
      data_dir: this.config.dataDir, ready: this.ledger !== null, error: this.openError,
      info: this.ledger === null ? null : await this.ledger.info(),
      canPickDirectory: this.ownerCtx.get('directoryPicker') !== undefined,
      configurable: this.ownerCtx.get('configEditor') !== undefined,
    };
  }

  async request(binding, method, params) {
    this.authorize(binding);
    if (this.ledger === null) throw new RemoteError('NOT_CONNECTED', 'Choose a local Worklog directory first.', {});
    try { return await this.ledger.call(method, params); }
    catch (error) {
      const failure = publicError(error);
      throw new RemoteError(failure.code, failure.message, {});
    }
  }

  async revision(binding) {
    this.authorize(binding);
    return this.ledger === null ? 0 : this.ledger.changes();
  }

  async pickDirectory(binding) {
    this.authorize(binding);
    const picker = this.ownerCtx.get('directoryPicker');
    if (picker === undefined) throw new RemoteError('PICKER_UNAVAILABLE', 'Enter the absolute directory path instead.', {});
    const capability = picker.capability();
    if (capability.kind !== 'native') throw new RemoteError('PICKER_UNAVAILABLE', 'Enter the absolute directory path on this host.', {});
    return capability.pick(this.ctx.invocation.signal);
  }

  async configure(binding, input) {
    this.authorize(binding);
    try {
      object(input, ['dataDir', 'initialize', 'timezone']);
      const timezone = validateTimezone(input.timezone);
      const editor = this.ownerCtx.get('configEditor');
      if (editor === undefined) throw new RemoteError('CONFIG_UNAVAILABLE', 'This host cannot save plugin configuration.', {});
      const entry = editor.entries().find(row => row.fiber === this.ownerCtx.fiber);
      if (entry === undefined) throw new RemoteError('CONFIG_UNAVAILABLE', 'The Worklog plugin row is not configurable.', {});
      if (this.config.mode === 'synthetic') syntheticDirectory(input.dataDir);
      const directory = prepareDirectory({ dataDir: input.dataDir, ...(Object.hasOwn(input, 'initialize') ? { initialize: input.initialize } : {}) });
      await editor.edit(entry, current => ({ ...current, dataDir: directory.data_dir, timezone }));
      return { saved: true };
    } catch (error) { throw remoteFailure(error); }
  }

  async migrate(binding, input) {
    this.authorize(binding);
    if (this.migrationTask !== null) throw new RemoteError('MAINTENANCE_BUSY', 'A database upgrade is already running.', {});
    try { object(input, ['writersStopped']); }
    catch (error) { throw remoteFailure(error); }
    if (input.writersStopped !== true) throw new RemoteError('WRITERS_RUNNING', 'Close all other Worklog CLI and desktop writers before migration.', {});
    if (this.ledger === null) throw new RemoteError('NOT_CONNECTED', 'Open the existing ledger before migration.', {});
    const directory = this.config.dataDir;
    const closing = this.ledger.close();
    this.ledger = null;
    this.binding = randomUUID();
    this.openError = { code: 'MIGRATING', message: 'The database is being upgraded. Wait before reopening it.' };
    const operation = (async () => {
      await closing;
      try { return await migrate(directory); }
      finally {
        if (!this.closed) {
          try { this.ledger = createWorklogService(directory, code => this.ownerCtx.logger.warn(`Worklog: ${code}`), { syntheticOnly: this.config.mode === 'synthetic' }); this.openError = null; }
          catch (error) { const failure = publicError(error); this.openError = { code: failure.code, message: failure.message }; }
        }
      }
    })();
    // The caller receives the operation error; disposal waits for settlement without duplicating it.
    this.migrationTask = operation.then(() => undefined, () => undefined);
    try { return await operation; }
    catch (error) { throw remoteFailure(error); }
    finally { this.migrationTask = null; }
  }
}

for (const name of ['connect', 'request', 'revision', 'pickDirectory', 'configure', 'migrate']) {
  Remote(WorklogHost.prototype[name], {
    kind: 'method', name, static: false, private: false,
    addInitializer(initialize) { initializers.push(initialize); },
  });
}

export function apply(ctx, config) {
  validateTimezone(config.timezone);
  new WorklogHost(ctx, config);
}

function validateTimezone(value) {
  const timezone = text(value, 'timezone', { max: 100 });
  if (/^[+-]/.test(timezone)) fail('INVALID_INPUT', 'timezone must be an IANA name.');
  try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); }
  catch { fail('INVALID_INPUT', 'timezone must be a valid IANA name.'); }
  return timezone;
}

function remoteFailure(error) {
  if (error instanceof RemoteError) return error;
  const failure = publicError(error);
  return new RemoteError(failure.code, failure.message, {});
}
