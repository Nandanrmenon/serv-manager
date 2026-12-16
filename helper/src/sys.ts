import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

export interface RunOptions {
  /** Written to the program's stdin (e.g. a password). Never logged. */
  input?: string;
  timeoutMs?: number;
  /** Return a non-zero exit instead of throwing. */
  allowFail?: boolean;
  /** Extra environment variables (on top of a fixed, minimal environment). */
  env?: Record<string, string>;
}

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}

/**
 * Everything an action may do to the machine. The real implementation is
 * below; tests pass a fake that records commands and returns canned output.
 */
export interface Sys {
  run(file: string, args: readonly string[], options?: RunOptions): Promise<RunResult>;
  readFile(file: string): Promise<string>;
  /** Replaces a file atomically (temp file + rename), keeping it readable. */
  writeFile(file: string, data: string, mode?: number): Promise<void>;
  mkdir(dir: string, mode: number): Promise<void>;
  exists(file: string): Promise<boolean>;
  /** Deletes one file (never a directory, never recursively). Missing files are ignored. */
  removeFile(file: string): Promise<void>;
  /** Deletes an empty directory. Missing directories are ignored. */
  removeDir(dir: string): Promise<void>;
}

/** An error whose code and message are safe to send back to the API. */
export class ActionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
  }
}

const ENV = { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };

/**
 * Runs a program directly (never through a shell), so arguments can never be
 * interpreted as shell syntax. Programs are given by absolute path.
 */
function run(file: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const { input, timeoutMs = 60_000, allowFail = false, env } = options;
  return new Promise((resolve, reject) => {
    // stdin is only a pipe when there is something to send; otherwise /dev/null.
    const child = spawn(file, args, { env: { ...ENV, ...env }, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout!.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new ActionError('command_failed', `${path.basename(file)} could not start: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new ActionError('timeout', `${path.basename(file)} took too long`));
        return;
      }
      const result = { stdout, stderr, code: code ?? -1 };
      if (result.code !== 0 && !allowFail) {
        const detail = (stderr.trim() || stdout.trim()).split('\n').slice(-3).join(' ');
        reject(new ActionError('command_failed', `${path.basename(file)} failed: ${detail || `exit ${result.code}`}`));
        return;
      }
      resolve(result);
    });
    if (child.stdin) {
      // A program may exit before reading its input (EPIPE). Without a listener
      // that error would crash the helper; the exit code above reports the outcome.
      child.stdin.on('error', () => undefined);
      child.stdin.end(input);
    }
  });
}

export const realSys: Sys = {
  run,
  readFile: (file) => fs.readFile(file, 'utf8'),
  async writeFile(file, data, mode = 0o644) {
    const tmp = `${file}.hornbillos-tmp`;
    await fs.writeFile(tmp, data, { mode });
    await fs.rename(tmp, file);
  },
  async mkdir(dir, mode) {
    await fs.mkdir(dir, { recursive: true, mode });
  },
  async exists(file) {
    try {
      await fs.lstat(file);
      return true;
    } catch {
      return false;
    }
  },
  async removeFile(file) {
    await fs.rm(file, { force: true, recursive: false });
  },
  async removeDir(dir) {
    try {
      await fs.rmdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  },
};
