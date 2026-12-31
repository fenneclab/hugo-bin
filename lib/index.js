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
import pinnedChecksums from './checksums.json' with { type: 'json' };
import { getArtifacts } from './release.js';

const { hugoVersion: HUGO_VERSION } = pkg;

const debug = debuglog('hugo-bin');

export const destDir = fileURLToPath(new URL('../vendor', import.meta.url));
const binName = process.platform === 'win32' ? 'hugo.exe' : 'hugo';

/**
 Mask `user:pass@` credentials in any URL in the given text.

 @param {string} text Text that may contain URLs, e.g. an error message.
 @returns {string} The text with URL credentials replaced by `***`.
 */
export function redactCredentials(text) {
  return String(text).replaceAll(/\/\/[^\s/@]+@/g, '//***@');
}

/**
 Build a configured BinWrapper for the requested Hugo release.

 @param {string} baseUrl Base URL the release archives are downloaded from.
 @param {string} hugoVersion Hugo version to download, without a leading `v`.
 @param {Map<string, string>} [checksums] File name to sha256 digest. When given, the source(s) matching this OS/arch must have a matching entry.
 @param {import('./release.js').BinOptions} options Variant options controlling the extended/deploy build.
 @returns {BinWrapper} Wrapper pointing at the platform-specific Hugo binary.
 */
function createBin(baseUrl, hugoVersion, checksums, options) {
  let bin = new BinWrapper({
    decompress: {
      plugins: [
        decompressPkg(),
        decompressTargz(),
        decompressUnzip()
      ]
    }
  });

  for (const { os, arch, fileName } of getArtifacts(hugoVersion, options)) {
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
 Get the checksums to verify a release against.

 The default version always uses the ones shipped with this package, so the
 download repo doesn't have to be trusted. For any other version we can only ask
 the download repo itself.

 @param {string} baseUrl Base URL the release archives are downloaded from.
 @param {string} hugoVersion Hugo version, without a leading `v`.
 @returns {Promise<Map<string, string>>} Map of file name to sha256 digest.
 */
async function getChecksums(baseUrl, hugoVersion) {
  return hugoVersion === HUGO_VERSION ?
    new Map(Object.entries(pinnedChecksums)) :
    fetchChecksums(baseUrl, hugoVersion);
}

/**
 Resolve options and build the Hugo BinWrapper for the given working directory.

 @param {string} cwd Directory to read `hugo-bin` config from.
 @param {object} [options] Download options.
 @param {boolean} [options.verify] Verify downloads against Hugo's checksums.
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

  const checksums = verify ? await getChecksums(baseUrl, hugoVersion) : undefined;
  return createBin(baseUrl, hugoVersion, checksums, { extended, withDeploy });
}
