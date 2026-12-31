// Usage:
//   npm run update-hugo -- 0.175.0   bump hugoVersion and pin its checksums
//   npm run update-hugo -- --check   compare the pinned checksums with upstream
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import { getArtifacts, parseChecksums } from '../lib/release.js';

const FETCH_TIMEOUT = 30_000;

const pkgUrl = new URL('../package.json', import.meta.url);
const checksumsUrl = new URL('../lib/checksums.json', import.meta.url);

const readJson = async url => JSON.parse(await readFile(url, 'utf8'));
const writeJson = (url, data) => writeFile(url, `${JSON.stringify(data, null, 2)}\n`);

async function fetchOk(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }

  return response;
}

async function fetchRelease(version) {
  // optional, CI runners share the unauthenticated rate limit
  const token = process.env.GITHUB_TOKEN;
  const response = await fetchOk(
    `https://api.github.com/repos/gohugoio/hugo/releases/tags/v${version}`,
    token ? { authorization: `Bearer ${token}` } : {}
  );
  return response.json();
}

async function fetchPublishedChecksums(version) {
  const response = await fetchOk(`https://github.com/gohugoio/hugo/releases/download/v${version}/hugo_${version}_checksums.txt`);
  return parseChecksums(await response.text());
}

// checksums.txt comes from Hugo's build, the API digests are computed by GitHub
async function getVerifiedChecksums(version) {
  const [release, published] = await Promise.all([
    fetchRelease(version),
    fetchPublishedChecksums(version)
  ]);
  const digests = new Map(release.assets.map(asset => [asset.name, asset.digest]));

  const fileNames = new Set([false, true].flatMap(withDeploy =>
    getArtifacts(version, { withDeploy }).map(({ fileName }) => fileName)));
  const sorted = [...fileNames].toSorted((a, b) => a.localeCompare(b, 'en'));

  const checksums = {};
  for (const fileName of sorted) {
    const checksum = published.get(fileName);
    if (!/^[\da-f]{64}$/.test(checksum ?? '')) {
      throw new Error(`Missing or malformed checksum for ${fileName}: ${checksum}`);
    }

    const digest = digests.get(fileName);
    if (digest !== `sha256:${checksum}`) {
      throw new Error(`${fileName}: checksums.txt has ${checksum} but GitHub reports ${digest}`);
    }

    checksums[fileName] = checksum;
  }

  return { checksums, publishedAt: release.published_at };
}

async function check() {
  const { hugoVersion } = await readJson(pkgUrl);
  const [pinned, { checksums }] = await Promise.all([
    readJson(checksumsUrl),
    getVerifiedChecksums(hugoVersion)
  ]);

  if (!isDeepStrictEqual(pinned, checksums)) {
    throw new Error(`lib/checksums.json doesn't match the Hugo v${hugoVersion} release`);
  }

  console.log(`lib/checksums.json matches Hugo v${hugoVersion}`);
}

async function update(version) {
  const { checksums, publishedAt } = await getVerifiedChecksums(version);
  const pkg = await readJson(pkgUrl);

  await writeJson(checksumsUrl, checksums);
  await writeJson(pkgUrl, { ...pkg, hugoVersion: version });

  console.log(`Updated to Hugo v${version}, published at ${publishedAt}`);
}

const [arg = '', ...rest] = process.argv.slice(2);
const version = arg.replace(/^v/, '');

if (arg === '--check' && rest.length === 0) {
  await check();
} else if (rest.length === 0 && /^\d+\.\d+\.\d+$/.test(version)) {
  await update(version);
} else {
  console.error('Usage: update-hugo <version> | --check');
  process.exitCode = 1;
}
