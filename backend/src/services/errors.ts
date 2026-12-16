import { HelperError } from '../helper/client.ts';

/** An error meant for the user: an HTTP status, a stable code and a plain-language message. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (code: string, message: string) => new AppError(400, code, message);
export const forbidden = (message: string) => new AppError(403, 'forbidden', message);
export const notFound = (message: string) => new AppError(404, 'not_found', message);
export const conflict = (code: string, message: string) => new AppError(409, code, message);

/** HTTP status for an error reported by the root helper. */
export function helperErrorStatus(err: HelperError): number {
  switch (err.code) {
    case 'invalid_params':
    case 'has_data':
    case 'system_disk':
    case 'system_user':
      return 400;
    case 'owner':
    case 'not_owner':
      return 403;
    case 'not_found':
    case 'not_installed':
      return 404;
    case 'exists':
    case 'in_use':
    case 'storage_exists':
    case 'busy':
    case 'not_managed':
    case 'degraded':
    case 'invalid_state':
      return 409;
    case 'offline':
    case 'no_storage':
    case 'helper_unavailable':
      return 503;
    default:
      return 500;
  }
}
