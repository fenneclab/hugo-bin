import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { debuglog } from 'node:util';
import BinWrapper from '@xhmikosr/bin-wrapper';
import decompressPkg from '@xhmikosr/decompress-pkg';
import decompressTargz from '@xhmikosr/decompress-targz';
import decompressUnzip from '@xhmikosr/decompress-unzip';
import { packageConfig } from 'package-config';
import semver from 'semver';
import pkg from '../package.json' with { type: 'json' };
import { fetchChecksums } from './checksums.js';

const { hugoVersion: HUGO_VERSION } = pkg;

const debug = debuglog('hugo-bin');

export const destDir = fileURLToPath(new URL('../vendor', import.meta.url));
const binName = process.platform === 'win32' ? 'hugo.exe' : 'hugo';

/* eslint-disable @stylistic/object-curly-newline -- keep each target on a single line */
const targets = [
  // macOS
  { os: 'darwin', arch: 'arm64', suffix: '_darwin-universal.pkg' },
  { os: 'darwin', arch: 'x64', suffix: '_darwin-universal.pkg' },

  // Linux
  { os: 'linux', arch: 'x64', suffix: '_linux-amd64.tar.gz' },
  { os: 'linux', arch: 'arm64', suffix: '_linux-arm64.tar.gz' },

  // Windows
  { os: 'win32', arch: 'x64', suffix: '_windows-amd64.zip' },

  // Fallbacks
  { os: 'dragonflybsd', arch: 'x64', suffix: '_dragonfly-amd64.tar.gz', fallback: true },
  { os: 'freebsd', arch: 'x64', suffix: '_freebsd-amd64.tar.gz', fallback: true },
  { os: 'linux', arch: 'arm', suffix: '_linux-arm.tar.gz', fallback: true },
  { os: 'netbsd', arch: 'x64', suffix: '_netbsd-amd64.tar.gz', fallback: true },
  { os: 'openbsd', arch: 'x64', suffix: '_openbsd-amd64.tar.gz', fallback: true },
  { os: 'solaris', arch: 'x64', suffix: '_solaris-amd64.tar.gz', fallback: true },
  { os: 'win32', arch: 'arm64', suffix: '_windows-arm64.zip', fallback: true }
];
/* eslint-enable @stylistic/object-curly-newline */

/**
 Mask `user:pass@` credentials in any URL in the given text.

 @param {string} text Text that may contain URLs, e.g. an error message.
 @returns {string} The text with URL credentials replaced by `***`.
 */
export function redactCredentials(text) {
  return String(text).replaceAll(/\/\/[^\s/@]+@/g, '//***@');
}

/**
 @typedef {object} BinOptions
 @property {boolean} [extended] Download the extended Hugo build (Hugo < 0.170.0 only).
 @property {boolean} [withDeploy] Download the build with deploy support.
 */

/**
 Whether the given Hugo version still ships the extended edition (dropped in 0.170.0).

 @param {string} hugoVersion Hugo version, without a leading `v`.
 @returns {boolean} `true` for versions before 0.170.0.
 */
function hasExtendedEdition(hugoVersion) {
  const [major, minor] = hugoVersion.split('.').map(Number);
  return major === 0 && minor < 170;
}

/**
 Pick the archive base name for the requested build variant.

 @param {string} hugoVersion Hugo version, without a leading `v`.
 @param {BinOptions} options Variant options controlling the extended/deploy build.
 @returns {string} Archive base name, e.g. `hugo_withdeploy_0.170.0`.
 */
function getBaseName(hugoVersion, { extended = false, withDeploy = false } = {}) {
  if (!hasExtendedEdition(hugoVersion)) {
    return withDeploy ? `hugo_withdeploy_${hugoVersion}` : `hugo_${hugoVersion}`;
  }

  if (!extended) {
    return `hugo_${hugoVersion}`;
  }

  return withDeploy ? `hugo_extended_withdeploy_${hugoVersion}` : `hugo_extended_${hugoVersion}`;
}

/**
 Build a configured BinWrapper for the requested Hugo release.

 @param {string} baseUrl Base URL the release archives are downloaded from.
 @param {string} hugoVersion Hugo version to download, without a leading `v`.
 @param {Map<string, string>} [checksums] File name to sha256 digest. When given, the source(s) matching this OS/arch must have a matching entry.
 @param {BinOptions} options Variant options controlling the extended/deploy build.
 @returns {BinWrapper} Wrapper pointing at the platform-specific Hugo binary.
 */
function createBin(baseUrl, hugoVersion, checksums, options) {
  const baseName = `hugo_${hugoVersion}`;
  const chosenBase = getBaseName(hugoVersion, options);

  let bin = new BinWrapper({
    decompress: {
      plugins: [
        decompressPkg(),
        decompressTargz(),
        decompressUnzip()
      ]
    }
  });

  for (const { os, arch, suffix, fallback } of targets) {
    const name = fallback ? baseName : chosenBase;
    const fileName = `${name}${suffix}`;
    const digest = checksums?.get(fileName);
    bin = bin.src(`${baseUrl}${fileName}`, os, arch, digest && `sha256:${digest}`);
  }

  if (checksums) {
    // only the source(s) matching this OS/arch are ever downloaded, so that's
    // all that needs a checksum - other platforms' entries may be missing
    const resolvedUrls = new Set(bin.resolvedUrls());
    const unverified = bin.src().filter(source => resolvedUrls.has(source.url) && !source.hash);
    if (unverified.length > 0) {
      throw new Error(`No checksum found for ${unverified.map(source => source.url).join(', ')}`);
    }
  }

  debug('[createBin] resolvedUrls: %o', bin.resolvedUrls().map(url => redactCredentials(url)));

  return bin.dest(destDir).version(hugoVersion).use(binName);
}

/**
 Resolve Hugo download options from env vars and package config.

 @param {import('package-config').Config} config Resolved `hugo-bin` package config.
 @returns {{hugoVersion: string, downloadRepo: string, extended: boolean, withDeploy: boolean}} Normalized download options.
 */
function getOptions(config) {
  const hugoVersionRaw = [
    process.env.HUGO_BIN_HUGO_VERSION,
    process.env.npm_config_hugo_bin_hugo_version,
    config.version
  ].find(Boolean) ?? HUGO_VERSION;

  const downloadRepo = [
    process.env.HUGO_BIN_DOWNLOAD_REPO,
    process.env.npm_config_hugo_bin_download_repo,
    config.downloadRepo
  ].find(Boolean) ?? 'https://github.com';

  const buildTags = new Set([
    process.env.HUGO_BIN_BUILD_TAGS,
    process.env.npm_config_hugo_bin_build_tags,
    config.buildTags
  ]
    .filter(Boolean)
    .join(',')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean));

  const extended = buildTags.has('extended');
  const withDeploy = buildTags.has('withdeploy');

  // This also strips any leading `v`, otherwise we'd end up with duplicate `v`s
  const hugoVersion = semver.valid(hugoVersionRaw);
  if (!hugoVersion) {
    throw new Error(`Invalid Hugo version: ${hugoVersionRaw}`);
  }

  debug('[getOptions] %o', {
    hugoVersion,
    downloadRepo: redactCredentials(downloadRepo),
    extended,
    withDeploy
  });

  return {
    hugoVersion,
    downloadRepo,
    extended,
    withDeploy
  };
}

/**
 Resolve options and build the Hugo BinWrapper for the given working directory.

 @param {string} cwd Directory to read `hugo-bin` config from.
 @param {object} [options] Download options.
 @param {boolean} [options.verify] Fetch Hugo's published checksums and verify downloads against them.
 @returns {Promise<BinWrapper>} Wrapper that downloads and exposes the Hugo binary.
 */
export default async function main(cwd, { verify = false } = {}) {
  debug('[global] HUGO_VERSION: %s', HUGO_VERSION);
  debug('[global] destDir: %s', destDir);
  debug('[global] binName: %s', binName);

  const config = await packageConfig('hugo-bin', { cwd });
  const { hugoVersion, downloadRepo, extended, withDeploy } = getOptions(config);
  const baseUrl = `${downloadRepo}/gohugoio/hugo/releases/download/v${hugoVersion}/`;

  debug('[main] baseUrl: %s', redactCredentials(baseUrl));

  const checksums = verify ? await fetchChecksums(baseUrl, hugoVersion) : undefined;
  return createBin(baseUrl, hugoVersion, checksums, { extended, withDeploy });
}
