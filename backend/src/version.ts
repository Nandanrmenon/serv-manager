import fs from 'node:fs';

export const PRODUCT_NAME = 'HornbillOS';

/**
 * From backend/package.json (next to dist/ when installed). Updates are judged
 * by it: the new version must report its own number, or it is rolled back.
 * Change it with scripts/set-version.mjs, which keeps every package in step.
 */
export const PRODUCT_VERSION = (
  JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
).version;
