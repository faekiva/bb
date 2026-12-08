const DESKTOP_RELEASE_CHANNEL_ENV_NAME = "BB_DESKTOP_RELEASE_CHANNEL";

export function resolveDesktopReleaseChannel(env) {
  const rawChannel = env[DESKTOP_RELEASE_CHANNEL_ENV_NAME]?.trim();
  if (rawChannel === undefined || rawChannel.length === 0) {
    return "latest";
  }
  if (rawChannel === "latest" || rawChannel === "nightly") {
    return rawChannel;
  }

  throw new Error(
    `${DESKTOP_RELEASE_CHANNEL_ENV_NAME} must be latest or nightly, got ${rawChannel}.`,
  );
}

export function resolveDesktopBuildPlatform(nodePlatform) {
  if (nodePlatform === "darwin") {
    return "macos";
  }
  if (nodePlatform === "linux") {
    return "linux";
  }
  if (nodePlatform === "win32") {
    return "windows";
  }

  throw new Error(
    `Desktop builds support darwin, linux, and win32 only, got ${nodePlatform}.`,
  );
}

export function createDesktopReleaseConfig(channel) {
  if (channel === "nightly") {
    return {
      appId: "dev.bb.desktop.nightly",
      applicationName: "bb Nightly",
      artifactName: "bb-nightly-${version}-${arch}.${ext}",
      iconFileName: "icon-nightly.png",
      // The Linux binary name must differ from stable so both channels can be
      // installed at once without one shadowing the other on PATH.
      linuxExecutableName: "bb-nightly",
      macIconPath: "assets/icon-nightly.icns",
      releaseTag: "desktop-nightly",
      windowsInstallName: "bb-nightly",
      updateMetadataFileNames: {
        linux: "nightly-linux.yml",
        macos: "nightly-mac.yml",
        windows: "nightly.yml",
      },
    };
  }

  return {
    appId: "dev.bb.desktop",
    applicationName: "bb",
    artifactName: "${productName}-${version}-${arch}.${ext}",
    iconFileName: "icon.png",
    linuxExecutableName: "bb",
    macIconPath: "assets/icon.icns",
    releaseTag: "desktop-latest",
    windowsInstallName: "bb",
    updateMetadataFileNames: {
      linux: "latest-linux.yml",
      macos: "latest-mac.yml",
      windows: "latest.yml",
    },
  };
}

const DESKTOP_UPDATE_REPOSITORY_ENV_NAME = "BB_DESKTOP_UPDATE_REPOSITORY";
const DESKTOP_UPDATE_REPOSITORY_NONE = "none";
// Fork default: this fork publishes no desktop releases, and pointing a fork
// build at get-bb/bb would let the updater replace it with upstream.
const DEFAULT_DESKTOP_UPDATE_REPOSITORY = DESKTOP_UPDATE_REPOSITORY_NONE;
const GITHUB_REPOSITORY_PATTERN = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/u;

/**
 * The GitHub repository whose `desktop-latest` / `desktop-nightly` releases
 * feed desktop updates, or null when update checks and installs are off.
 */
export function resolveDesktopUpdateRepository(env) {
  const raw = env[DESKTOP_UPDATE_REPOSITORY_ENV_NAME]?.trim();
  const value =
    raw === undefined || raw.length === 0
      ? DEFAULT_DESKTOP_UPDATE_REPOSITORY
      : raw;
  if (value === DESKTOP_UPDATE_REPOSITORY_NONE) {
    return null;
  }
  if (GITHUB_REPOSITORY_PATTERN.test(value)) {
    return value;
  }

  throw new Error(
    `${DESKTOP_UPDATE_REPOSITORY_ENV_NAME} must be <owner>/<repo> or ${DESKTOP_UPDATE_REPOSITORY_NONE}, got ${value}.`,
  );
}

export function createDesktopUpdateReleaseBaseUrl(repository, releaseTag) {
  if (repository === null) {
    return null;
  }
  return `https://github.com/${repository}/releases/download/${releaseTag}/`;
}
