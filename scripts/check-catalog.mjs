#!/usr/bin/env node
// Checks that every image in the App Store catalog is pinned to an exact
// version and content digest, and that the registry still serves it.
//
//   node scripts/check-catalog.mjs          check (exit 1 on any problem)
//   node scripts/check-catalog.mjs --pin    add the @sha256 digest to images that have none
//                                           (existing digests are never changed: they are what was tested)
//
// Pinning is what keeps updates from surprising people: an installed app only
// changes when a new catalog version is shipped and the admin chooses Update.

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CATALOG = path.join(ROOT, 'catalog');
const pin = process.argv.includes('--pin');

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

/** "ghcr.io/a/b:1.2@sha256:…" -> parts. Images must name their registry. */
function parse(ref) {
  const m = /^([a-z0-9.-]+\.[a-z]+)\/([a-z0-9._\/-]+):([A-Za-z0-9._-]+)(?:@(sha256:[0-9a-f]{64}))?$/.exec(ref);
  return m ? { registry: m[1], repo: m[2], tag: m[3], digest: m[4] ?? null } : null;
}

async function token(registry, repo) {
  const url =
    registry === 'docker.io'
      ? `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull`
      : `https://${registry}/token?scope=repository:${repo}:pull`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`token: HTTP ${res.status}`);
  return (await res.json()).token;
}

async function digestOf({ registry, repo, tag }) {
  const host = registry === 'docker.io' ? 'registry-1.docker.io' : registry;
  const res = await fetch(`https://${host}/v2/${repo}/manifests/${tag}`, {
    method: 'HEAD',
    headers: { Accept: ACCEPT, Authorization: `Bearer ${await token(registry, repo)}` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.headers.get('docker-content-digest');
}

const FLOATING = new Set(['latest', 'release', 'stable', 'edge', 'nightly', 'develop', 'beta', 'rc', 'next']);
let problems = 0;
const problem = (msg) => {
  problems++;
  console.error(`  ✖ ${msg}`);
};

for (const id of fs.readdirSync(CATALOG).sort()) {
  const file = path.join(CATALOG, id, 'compose.yml');
  if (!fs.existsSync(file)) continue;
  const manifest = JSON.parse(fs.readFileSync(path.join(CATALOG, id, 'app.json'), 'utf8'));
  console.log(`${id} ${manifest.version ?? '(no version!)'}`);
  if (!manifest.version) problem('app.json has no "version"');

  let text = fs.readFileSync(file, 'utf8');
  for (const [, ref] of text.matchAll(/^\s*image:\s*["']?([^\s"']+)["']?\s*$/gm)) {
    const image = parse(ref);
    if (!image) {
      problem(`${ref}: write images as registry/name:version (e.g. docker.io/jellyfin/jellyfin:10.10.7)`);
      continue;
    }
    if ((FLOATING.has(image.tag) || /^\d+$/.test(image.tag)) && !image.digest) {
      problem(`${ref}: "${image.tag}" changes over time; use an exact version`);
    }
    let current;
    try {
      current = await digestOf(image);
    } catch (err) {
      problem(`${ref}: registry lookup failed (${err.message})`);
      continue;
    }
    if (pin && !image.digest) {
      const pinned = `${image.registry}/${image.repo}:${image.tag}@${current}`;
      text = text.replace(ref, pinned);
      console.log(`  ✔ ${pinned}`);
    } else if (!image.digest) {
      problem(`${ref}: not pinned to a digest (run with --pin)`);
    } else if (image.digest !== current) {
      // The tag was re-pushed; the pinned digest still installs what we tested, if the registry keeps it.
      console.log(`  ! ${ref}: the tag now points to ${current}; the pinned image is unchanged`);
    } else {
      console.log(`  ✔ ${image.repo}:${image.tag}`);
    }
  }
  if (pin) fs.writeFileSync(file, text);
}

if (problems > 0) {
  console.error(`\n${problems} problem(s)`);
  process.exit(1);
}
