// Prints the next Hugo version to ship, or nothing if there isn't one.
// Goes one version at a time, oldest first, so that none is skipped when Hugo releases often.
// Fails if the release is missing a file we download or a checksum doesn't match.
import path from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import semver from 'semver';
import hugoBin from '../lib/index.js';
import pkg from '../package.json' with { type: 'json' };

const RELEASES_URL = 'https://api.github.com/repos/gohugoio/hugo/releases?per_page=100';
const NPM_URL = `https://registry.npmjs.org/${pkg.name}/latest`;
const ATTEMPTS = 4;

/* eslint-disable no-await-in-loop -- each retry waits on the last one */
async function get(url, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    let problem;
    let canRetry = true;

    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) });
      // read the body here so that a dropped connection is retried too
      const body = await response.text();
      if (response.ok) {
        return body;
      }

      problem = `returned ${response.status}`;
      canRetry = response.status >= 500 || response.status === 429;
    } catch(error) {
      problem = `failed: ${error.cause?.message ?? error.message}`;
    }

    if (!canRetry || attempt === ATTEMPTS) {
      throw new Error(`${url} ${problem}`);
    }

    console.error(`${url} ${problem}, retrying`);
    await delay((2 ** attempt) * 1000);
  }
}
/* eslint-enable no-await-in-loop */

async function getPublishedHugoVersion() {
  return JSON.parse(await get(NPM_URL)).hugoVersion;
}

async function getNextRelease() {
  // the unauthenticated rate limit is per IP, CI runners share theirs
  const { GITHUB_TOKEN, SKIP_BRANCHES } = process.env;
  const headers = GITHUB_TOKEN ? { authorization: `Bearer ${GITHUB_TOKEN}` } : {};
  const releases = JSON.parse(await get(RELEASES_URL, headers));
  const skipped = new Set(SKIP_BRANCHES?.split('\n'));

  return releases
    .filter(release => !release.prerelease)
    .map(release => ({ version: semver.valid(release.tag_name), assets: release.assets }))
    .filter(({ version }) => version && !semver.prerelease(version))
    .filter(({ version }) => semver.gt(version, pkg.hugoVersion) && !skipped.has(`hugo/v${version}`))
    .toSorted((a, b) => semver.compare(a.version, b.version))
    .at(0);
}

async function getExpectedFiles(version) {
  const files = new Set();
  process.env.HUGO_BIN_HUGO_VERSION = version;

  for (const buildTags of ['', 'withdeploy']) {
    process.env.HUGO_BIN_BUILD_TAGS = buildTags;
    // eslint-disable-next-line no-await-in-loop -- the options come from process.env
    const bin = await hugoBin(process.cwd());
    for (const { url } of bin.src()) {
      files.add(path.posix.basename(new URL(url).pathname));
    }
  }

  return files;
}

async function getChecksums(assets, version) {
  const name = `hugo_${version}_checksums.txt`;
  const asset = assets.get(name);
  if (!asset) {
    throw new Error(`${name} is missing from the release`);
  }

  const body = await get(asset.browser_download_url);
  return new Map(body.trim().split('\n').map(line => {
    const [digest, file] = line.trim().split(/\s+/, 2);
    return [file, digest];
  }));
}

async function verifyRelease({ version, assets: releaseAssets }) {
  const assets = new Map(releaseAssets.map(asset => [asset.name, asset]));
  const checksums = await getChecksums(assets, version);
  const problems = [];

  for (const file of await getExpectedFiles(version)) {
    if (!assets.has(file)) {
      problems.push(`${file} is missing from the release`);
    } else if (!checksums.has(file)) {
      problems.push(`${file} is missing from the checksums file`);
    } else if (assets.get(file).digest !== `sha256:${checksums.get(file)}`) {
      problems.push(`${file} doesn't match its checksum`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`Hugo v${version} has problems:\n${problems.join('\n')}`);
  }
}

try {
  const published = await getPublishedHugoVersion();
  if (published === pkg.hugoVersion) {
    const release = await getNextRelease();
    if (release) {
      await verifyRelease(release);
      console.log(release.version);
    }
  } else {
    // bumping again now would mean this version never gets released
    console.error(`Hugo v${pkg.hugoVersion} isn't on npm yet (latest has v${published}), not looking for a newer one`);
  }
} catch(error) {
  console.error(error.message);
  process.exitCode = 1;
}
