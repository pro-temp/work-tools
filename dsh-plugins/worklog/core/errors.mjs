export class WorklogError extends Error {
  constructor(code, message, exitCode = 2) {
    super(message);
    this.name = 'WorklogError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function fail(code, message, exitCode = 2) {
  throw new WorklogError(code, message, exitCode);
}

export function publicError(error) {
  if (error instanceof WorklogError) return error;
  if (error?.code === 'ERR_SQLITE_ERROR') {
    if ([5, 6].includes(error.errcode & 255)) {
      return new WorklogError('DATABASE_BUSY', 'Database is busy; retry the same operation_id later.', 5);
    }
    return new WorklogError('DATABASE_ERROR', `SQLite: ${error.message}`, 6);
  }
  return new WorklogError('IO_ERROR', error?.message ?? String(error), 6);
}
