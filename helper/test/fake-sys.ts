import type { RunOptions, RunResult, Sys } from '../src/sys.ts';
import { ActionError } from '../src/sys.ts';

type Handler = (args: readonly string[], options: RunOptions) => Partial<RunResult> | undefined;

/** A pretend machine: records every command and answers from registered handlers. */
export class FakeSys implements Sys {
  readonly calls: { file: string; args: string[]; input?: string }[] = [];
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>();
  private readonly handlers = new Map<string, Handler>();

  on(file: string, handler: Handler): this {
    this.handlers.set(file, handler);
    return this;
  }

  async run(file: string, args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    this.calls.push({ file, args: [...args], ...(options.input ? { input: options.input } : {}) });
    const partial = this.handlers.get(file)?.(args, options) ?? {};
    const result = { stdout: '', stderr: '', code: 0, ...partial };
    if (result.code !== 0 && !options.allowFail) {
      // Same message as the real Sys: the last lines of what the command printed.
      const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ');
      throw new ActionError('command_failed', `${file.split('/').pop()} failed: ${detail || `exit ${result.code}`}`);
    }
    return result;
  }

  async readFile(file: string): Promise<string> {
    const data = this.files.get(file);
    if (data === undefined) throw new Error(`ENOENT ${file}`);
    return data;
  }

  async writeFile(file: string, data: string): Promise<void> {
    this.files.set(file, data);
  }

  async mkdir(dir: string): Promise<void> {
    this.dirs.add(dir);
  }

  async exists(file: string): Promise<boolean> {
    return this.files.has(file) || this.dirs.has(file);
  }

  async removeFile(file: string): Promise<void> {
    this.files.delete(file);
  }

  async removeDir(dir: string): Promise<void> {
    if ([...this.files.keys()].some((f) => f.startsWith(`${dir}/`))) throw new Error(`ENOTEMPTY ${dir}`);
    this.dirs.delete(dir);
  }

  /** Commands run, as "file arg arg" strings, for readable assertions. */
  commands(): string[] {
    return this.calls.map((c) => [c.file.split('/').pop(), ...c.args].join(' '));
  }
}

export function disk(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    path: `/dev/${name}`,
    type: 'disk',
    size: 21474836480,
    model: 'VBOX HARDDISK',
    serial: null,
    rota: true,
    tran: 'sata',
    fstype: null,
    label: null,
    uuid: null,
    mountpoints: [null],
    ...extra,
  };
}

/** Typical VM: sda is the system disk (LVM), sdb and sdc are empty. */
export function vmDisks(overrides: Record<string, Record<string, unknown>> = {}) {
  return {
    blockdevices: [
      disk('sda', {
        children: [
          disk('sda1', { type: 'part', fstype: 'vfat', mountpoints: ['/boot/efi'] }),
          disk('sda2', {
            type: 'part',
            fstype: 'LVM2_member',
            children: [disk('ubuntu--vg-ubuntu--lv', { type: 'lvm', fstype: 'ext4', mountpoints: ['/'] })],
          }),
        ],
        ...overrides.sda,
      }),
      disk('sdb', overrides.sdb),
      disk('sdc', overrides.sdc),
    ],
  };
}
