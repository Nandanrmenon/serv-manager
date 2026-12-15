import net from 'node:net';
import { randomUUID } from 'node:crypto';

/** Anything that can run helper actions: the real socket client, or the mock. */
export interface Helper {
  call<T>(action: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

/**
 * Talks to hornbillos-helper, the small root process that performs the
 * privileged actions. Protocol: one JSON object per line in each direction.
 *   request:  { id, action, params }
 *   response: { id, ok: true, result } | { id, ok: false, error }
 * The helper only accepts actions on its allowlist; see helper/src/actions.
 */
export class HelperClient implements Helper {
  private readonly socketPath: string;

  constructor(socketPath: string) {
    this.socketPath = socketPath;
  }

  call<T>(action: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let buffer = '';
      let settled = false;

      const finish = (err: Error | null, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (err) reject(err);
        else resolve(value as T);
      };

      const timer = setTimeout(
        () => finish(new HelperError(`Helper action "${action}" timed out`, 'timeout')),
        timeoutMs,
      );

      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write(JSON.stringify({ id, action, params }) + '\n'));
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline === -1) return;
        try {
          const reply = JSON.parse(buffer.slice(0, newline)) as
            | { id: string; ok: true; result: T }
            | { id: string; ok: false; error: { code: string; message: string } };
          if (reply.id !== id) return finish(new HelperError('Helper replied to a different request', 'protocol'));
          if (reply.ok) finish(null, reply.result);
          else finish(new HelperError(reply.error.message, reply.error.code));
        } catch (err) {
          finish(new HelperError(`Invalid reply from helper: ${(err as Error).message}`, 'protocol'));
        }
      });
      socket.on('error', (err: NodeJS.ErrnoException) => {
        const unavailable = err.code === 'ENOENT' || err.code === 'ECONNREFUSED';
        finish(
          new HelperError(
            unavailable ? 'The HornbillOS helper service is not running' : err.message,
            unavailable ? 'helper_unavailable' : 'io',
          ),
        );
      });
      socket.on('close', () => finish(new HelperError('Helper closed the connection', 'protocol')));
    });
  }
}

export class HelperError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'HelperError';
    this.code = code;
  }
}
