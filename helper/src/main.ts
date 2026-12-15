import fs from 'node:fs';
import net from 'node:net';
import { actions, SECRET_ACTIONS } from './actions/index.ts';
import { BIN } from './constants.ts';
import { ActionError, realSys } from './sys.ts';
import type { Params } from './validate.ts';

/**
 * hornbillos-helper: the only HornbillOS process that runs as root.
 *
 * It listens on a Unix socket that only root and the `hornbillos` group can
 * open, and runs actions from a fixed allowlist. One JSON request per line,
 * one JSON reply per line.
 */

const SOCKET = process.env.HORNBILL_HELPER_SOCKET ?? '/run/hornbillos/helper.sock';
const GROUP = process.env.HORNBILL_HELPER_GROUP ?? 'hornbillos';
const MAX_REQUEST_BYTES = 64 * 1024;

function log(level: 'info' | 'warn' | 'error', message: string, extra: Record<string, unknown> = {}): void {
  // systemd journal picks up stdout; one JSON object per line.
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), level, message, ...extra }) + '\n');
}

function groupId(name: string): number {
  const line = fs
    .readFileSync('/etc/group', 'utf8')
    .split('\n')
    .find((l) => l.startsWith(`${name}:`));
  const gid = Number(line?.split(':')[2]);
  if (!Number.isInteger(gid)) throw new Error(`Group "${name}" does not exist`);
  return gid;
}

/** Mutating actions run strictly one after another (no two disk formats at once). */
let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task);
  queue = result.catch(() => undefined);
  return result;
}

async function handle(line: string): Promise<string> {
  let id: unknown = null;
  let name = '?';
  try {
    const request = JSON.parse(line) as { id?: unknown; action?: unknown; params?: unknown };
    id = request.id;
    if (typeof request.id !== 'string' || typeof request.action !== 'string') {
      throw new ActionError('invalid_request', 'Request needs a string id and action');
    }
    name = request.action;
    const raw = request.params ?? {};
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new ActionError('invalid_request', 'params must be an object');
    }
    const action = actions.get(name);
    if (!action) throw new ActionError('unknown_action', `Action "${name}" is not allowed`);

    const params = action.validate(raw as Params);
    const started = Date.now();
    const result = action.mutating
      ? await serialized(() => action.run(params, realSys))
      : await action.run(params, realSys);
    log('info', 'action done', {
      action: name,
      ms: Date.now() - started,
      ...(action.mutating && !SECRET_ACTIONS.has(name) ? { params } : {}),
    });
    return JSON.stringify({ id, ok: true, result });
  } catch (err) {
    const safe =
      err instanceof ActionError
        ? { code: err.code, message: err.message }
        : err instanceof SyntaxError
          ? { code: 'invalid_request', message: 'Request is not valid JSON' }
          : { code: 'internal', message: 'The helper hit an unexpected error' };
    log(safe.code === 'internal' ? 'error' : 'warn', 'action failed', {
      id,
      action: name,
      code: safe.code,
      error: err instanceof Error ? err.message : String(err),
    });
    return JSON.stringify({ id, ok: false, error: safe });
  }
}

function checkPrograms(): void {
  const missing = Object.values(BIN).filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    log('warn', 'some programs are missing; related actions will fail', { missing });
  }
}

function serve(): void {
  if (process.getuid?.() !== 0) {
    log('error', 'hornbillos-helper must run as root');
    process.exit(1);
  }
  checkPrograms();

  if (fs.existsSync(SOCKET)) fs.unlinkSync(SOCKET);
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      let newline: number;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (line.trim()) void handle(line).then((reply) => socket.writable && socket.write(reply + '\n'));
      }
    });
    socket.on('error', () => socket.destroy());
  });

  // Create the socket with no access, then open it to root + the hornbillos group only.
  const oldMask = process.umask(0o777);
  server.listen(SOCKET, () => {
    process.umask(oldMask);
    fs.chownSync(SOCKET, 0, groupId(GROUP));
    fs.chmodSync(SOCKET, 0o660);
    log('info', 'helper listening', { socket: SOCKET, actions: [...actions.keys()] });
  });

  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

serve();
