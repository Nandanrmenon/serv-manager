import type { SessionUser } from '../auth/sessions.ts';
import { getSetting, setSetting, type Db } from '../db/database.ts';
import type { Helper } from '../helper/client.ts';
import type { ActivityLog } from './activity.ts';
import { badRequest } from './errors.ts';

export interface ServerSettings {
  hostname: string;
  timezone: string;
}

/** Same rule as the helper: works as a Windows network name (15 characters). */
export const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,13}[a-z0-9])?$/;

export class SettingsService {
  private readonly db: Db;
  private readonly helper: Helper;
  private readonly activity: ActivityLog;
  private timezoneCache: string[] | null = null;

  constructor(db: Db, helper: Helper, activity: ActivityLog) {
    this.db = db;
    this.helper = helper;
    this.activity = activity;
  }

  /** The setup wizard has been finished (or skipped) by an administrator. */
  setupComplete(): boolean {
    return getSetting(this.db, 'setup.completed') === '1';
  }

  completeSetup(actor: SessionUser): void {
    if (this.setupComplete()) return;
    setSetting(this.db, 'setup.completed', '1');
    this.activity.record(actor, 'Finished setting up HornbillOS');
  }

  get(): Promise<ServerSettings> {
    return this.helper.call<ServerSettings>('system.settings');
  }

  async timezones(): Promise<string[]> {
    this.timezoneCache ??= (await this.helper.call<{ timezones: string[] }>('system.timezones')).timezones;
    return this.timezoneCache;
  }

  async update(changes: Partial<ServerSettings>, actor: SessionUser): Promise<ServerSettings> {
    const current = await this.get();
    if (changes.hostname !== undefined && changes.hostname !== current.hostname) {
      const hostname = changes.hostname.trim().toLowerCase();
      if (!HOSTNAME.test(hostname)) {
        throw badRequest(
          'invalid_hostname',
          'Server names use lowercase letters, numbers and hyphens, up to 15 characters, not starting or ending with a hyphen.',
        );
      }
      await this.helper.call('system.setHostname', { hostname });
      this.activity.record(actor, `Renamed the server to "${hostname}"`);
    }
    if (changes.timezone !== undefined && changes.timezone !== current.timezone) {
      if (!(await this.timezones()).includes(changes.timezone)) {
        throw badRequest('invalid_timezone', 'Choose a time zone from the list.');
      }
      await this.helper.call('system.setTimezone', { timezone: changes.timezone });
      this.activity.record(actor, `Changed the time zone to ${changes.timezone}`);
    }
    return this.get();
  }
}
