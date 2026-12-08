import {
  createBbDesktopVersionFeedFileName,
  type BbDesktopVersionFeedPlatform,
} from "@bb/desktop-contract";

type DesktopReleaseChannel = "latest" | "nightly";

/**
 * The repository build.mjs baked in, already validated there. Unbaked runs
 * (tests, `pnpm dev`) get the fork default: no update feed.
 */
function resolveBuiltDesktopUpdateRepository(
  rawRepository: string | undefined,
): string | null {
  const repository = rawRepository?.trim() ?? "";
  return repository.length === 0 || repository === "none" ? null : repository;
}

export const DESKTOP_UPDATE_REPOSITORY = resolveBuiltDesktopUpdateRepository(
  process.env.BB_DESKTOP_UPDATE_REPOSITORY,
);

interface DesktopReleaseInfo {
  appId: "dev.bb.desktop" | "dev.bb.desktop.nightly";
  applicationName: "bb" | "bb Nightly";
  channel: DesktopReleaseChannel;
  iconFileName: "icon.png" | "icon-nightly.png";
  releaseTag: "desktop-latest" | "desktop-nightly";
  /** null when the build has no update feed (BB_DESKTOP_UPDATE_REPOSITORY=none). */
  updateReleaseBaseUrl: string | null;
}

export function createDesktopReleaseInfo(
  channel: DesktopReleaseChannel,
  updateRepository: string | null = DESKTOP_UPDATE_REPOSITORY,
): DesktopReleaseInfo {
  const nightly = channel === "nightly";
  const releaseTag = nightly ? "desktop-nightly" : "desktop-latest";

  return {
    appId: nightly ? "dev.bb.desktop.nightly" : "dev.bb.desktop",
    applicationName: nightly ? "bb Nightly" : "bb",
    channel,
    iconFileName: nightly ? "icon-nightly.png" : "icon.png",
    releaseTag,
    updateReleaseBaseUrl:
      updateRepository === null
        ? null
        : `https://github.com/${updateRepository}/releases/download/${releaseTag}/`,
  };
}

function resolveBuiltDesktopReleaseChannel(
  rawChannel: string | undefined,
): DesktopReleaseChannel {
  if (rawChannel === undefined || rawChannel.length === 0) {
    return "latest";
  }
  if (rawChannel === "latest" || rawChannel === "nightly") {
    return rawChannel;
  }

  throw new Error(
    `Built desktop release channel must be latest or nightly, got ${String(rawChannel)}.`,
  );
}

export const DESKTOP_RELEASE_CHANNEL = resolveBuiltDesktopReleaseChannel(
  process.env.BB_DESKTOP_RELEASE_CHANNEL,
);
export const DESKTOP_RELEASE_INFO = createDesktopReleaseInfo(
  DESKTOP_RELEASE_CHANNEL,
);
const DESKTOP_UPDATE_RELEASE_BASE_URL =
  DESKTOP_RELEASE_INFO.updateReleaseBaseUrl;

export function createDesktopUpdateFeedUrl(
  platform: BbDesktopVersionFeedPlatform,
): string | null {
  if (DESKTOP_UPDATE_RELEASE_BASE_URL === null) {
    return null;
  }
  return `${DESKTOP_UPDATE_RELEASE_BASE_URL}${createBbDesktopVersionFeedFileName(platform)}`;
}

export interface DesktopAutoUpdateFeedConfig {
  channel: DesktopReleaseChannel;
  provider: "generic";
  url: string;
}

export const DESKTOP_AUTO_UPDATE_FEED_CONFIG: DesktopAutoUpdateFeedConfig | null =
  DESKTOP_UPDATE_RELEASE_BASE_URL === null
    ? null
    : {
        channel: DESKTOP_RELEASE_CHANNEL,
        provider: "generic",
        url: DESKTOP_UPDATE_RELEASE_BASE_URL,
      };

interface DesktopUpdateSupport {
  autoUpdate: boolean;
  versionCheck: boolean;
}

interface ResolveDesktopUpdateSupportArgs {
  canReplaceAppImage: (appImagePath: string) => boolean;
  env: NodeJS.ProcessEnv;
  platform: BbDesktopVersionFeedPlatform;
  updateRepository: string | null;
}

export function resolveDesktopUpdateSupport(
  args: ResolveDesktopUpdateSupportArgs,
): DesktopUpdateSupport {
  if (args.updateRepository === null) {
    return { autoUpdate: false, versionCheck: false };
  }
  if (args.platform === "macos" || args.platform === "windows") {
    return { autoUpdate: true, versionCheck: true };
  }

  const appImagePath = args.env.APPIMAGE?.trim() ?? "";
  if (appImagePath.length === 0) {
    return { autoUpdate: false, versionCheck: true };
  }

  return {
    autoUpdate: args.canReplaceAppImage(appImagePath),
    versionCheck: true,
  };
}
