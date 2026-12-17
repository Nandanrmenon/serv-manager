import nodemailer from 'nodemailer';
import { badRequest } from './errors.ts';

export interface EmailSettings {
  host: string;
  port: number;
  /** tls: encrypted from the start (usually port 465); starttls: upgraded (587); none: plain (local relays only). */
  security: 'tls' | 'starttls' | 'none';
  username: string;
  password: string;
  /** Sender address; the username when empty. */
  from: string;
  /** Where alerts go. */
  to: string;
}

export interface NtfySettings {
  /** https://ntfy.sh or a self-hosted ntfy. */
  server: string;
  topic: string;
  /** Access token for a protected topic; empty when the topic is open. */
  token: string;
}

export interface OutgoingAlert {
  level: 'critical' | 'warning' | 'info';
  title: string;
  message: string;
  /** The server's page, when known. */
  link: string | null;
}

const TIMEOUT_MS = 20_000;

/** Turns a library's error into a sentence for the person setting it up. */
function explain(err: unknown, what: string): Error {
  // fetch puts the network error in .cause; a timeout is a TimeoutError.
  const e = err as { code?: string; name?: string; cause?: { code?: string } };
  const code = e.name === 'TimeoutError' ? 'ETIMEDOUT' : (e.code ?? e.cause?.code);
  const reason =
    code === 'EAUTH'
      ? 'the username or password was not accepted'
      : code === 'ECONNECTION' || code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EDNS'
        ? 'the server could not be reached; check its name and port'
        : code === 'ETIMEDOUT' || code === 'ETIMEOUT'
          ? 'the server did not answer'
          : code === 'ESOCKET' || code === 'ETLS' || code?.startsWith('ERR_TLS') || code?.includes('CERT')
            ? 'the secure connection failed; check the security setting and port'
            : err instanceof Error
              ? err.message
              : String(err);
  return badRequest('send_failed', `Could not send the ${what}: ${reason}.`);
}

export async function sendEmail(settings: EmailSettings, alert: OutgoingAlert): Promise<void> {
  const transport = nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.security === 'tls',
    requireTLS: settings.security === 'starttls',
    ignoreTLS: settings.security === 'none',
    auth: settings.username ? { user: settings.username, pass: settings.password } : undefined,
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
    // Alerts are plain text written here; never fetch files or URLs into a message.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const prefix = alert.level === 'critical' ? '[Action needed] ' : '';
  const text = [alert.message, '', alert.link ? `Open HornbillOS: ${alert.link}` : '', '— Your HornbillOS server']
    .filter((line, i, all) => line !== '' || all[i - 1] !== '')
    .join('\n');
  try {
    await transport.sendMail({
      from: settings.from || settings.username,
      to: settings.to,
      subject: `${prefix}${alert.title}`,
      text,
    });
  } catch (err) {
    throw explain(err, 'email');
  } finally {
    transport.close();
  }
}

const NTFY_PRIORITY = { critical: 5, warning: 4, info: 3 } as const;
const NTFY_TAGS = { critical: ['rotating_light'], warning: ['warning'], info: ['information_source'] } as const;

/** Publishes with ntfy's JSON API, so titles and messages may hold any characters. */
export async function sendNtfy(settings: NtfySettings, alert: OutgoingAlert): Promise<void> {
  const server = settings.server.replace(/\/+$/, '');
  let response: Response;
  try {
    response = await fetch(`${server}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(settings.token ? { authorization: `Bearer ${settings.token}` } : {}),
      },
      body: JSON.stringify({
        topic: settings.topic,
        title: alert.title,
        message: alert.message,
        priority: NTFY_PRIORITY[alert.level],
        tags: NTFY_TAGS[alert.level],
        ...(alert.link ? { click: alert.link } : {}),
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw explain(err, 'notification');
  }
  if (!response.ok) {
    const reason =
      response.status === 401 || response.status === 403
        ? 'the topic needs an access token, or the token was not accepted'
        : `ntfy answered ${response.status}`;
    throw badRequest('send_failed', `Could not send the notification: ${reason}.`);
  }
}
