// no dependencies here, scripts/update-hugo.js has to run without node_modules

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
 List the release archive used for each supported OS/arch.

 @param {string} hugoVersion Hugo version, without a leading `v`.
 @param {BinOptions} [options] Variant options controlling the extended/deploy build.
 @returns {Array<{os: string, arch: string, fileName: string}>} One entry per OS/arch.
 */
export function getArtifacts(hugoVersion, options) {
  const chosenBase = getBaseName(hugoVersion, options);

  return targets.map(({ os, arch, suffix, fallback }) => ({
    os,
    arch,
    fileName: `${fallback ? `hugo_${hugoVersion}` : chosenBase}${suffix}`
  }));
}

/**
 Parse a Hugo `checksums.txt` body.

 @param {string} body Raw contents of the checksums file.
 @returns {Map<string, string>} Map of file name to sha256 digest.
 */
export function parseChecksums(body) {
  const checksums = new Map();
  for (const line of body.split('\n')) {
    const [digest, file] = line.trim().split(/\s+/, 2);
    if (digest && file) {
      checksums.set(file, digest);
    }
  }

  return checksums;
}
