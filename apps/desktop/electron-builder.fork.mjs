// VisualDen's values on top of upstream's electron-builder configuration, which stays as it is.
// scripts/package.mjs reads this file instead. Every name that two installed apps could share is
// set here: with only some of them changed, one installer replaces or ends the other app.
import { spawnSync } from "node:child_process";
import { APP_ID, PRODUCT_NAME, REPOSITORY, SLUG } from "@codeden/contracts/identity";
import upstream, { keyringBinary } from "./electron-builder.config.mjs";

export { keyringBinary };

const [owner, repo] = REPOSITORY.split("/");
const artifactName = `${PRODUCT_NAME}-\${version}-\${arch}.\${ext}`;

/** `owner/repository` at the end of a remote's address, whatever the host: it can be an SSH alias. */
export const repositoryOf = (address) =>
  /[/:]([^/:\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(address.trim())?.[1] ?? null;

/** The address of the checkout's `origin`; empty without one. */
const originOf = (folder) =>
  spawnSync("git", ["remote", "get-url", "origin"], { cwd: folder, encoding: "utf8" }).stdout ?? "";

/**
 * An installer carries VisualDen's name and looks for updates in its repository, so another fork's
 * checkout must not make one. An unpacked app (`--dir`), for development and tests, only warns.
 */
export function ownCheckoutOnly(targets, origin = originOf(import.meta.dirname)) {
  const found = repositoryOf(origin);
  if (found?.toLowerCase() === REPOSITORY.toLowerCase()) return;
  const problem = `${PRODUCT_NAME} is packed from ${REPOSITORY}, but this checkout's origin is ${found ?? "unknown"}`;
  if (targets.some((target) => target.name !== "dir")) throw new Error(problem);
  console.warn(`warning: ${problem}`);
}

/** @type {import("electron-builder").Configuration} */
export default {
  ...upstream,
  appId: APP_ID,
  productName: PRODUCT_NAME,
  // Wins over the staged package.json. The install folder on Windows, the update cache and the .deb
  // package are named by `name`, so it is the slug and never a scoped npm name.
  extraMetadata: {
    name: SLUG,
    productName: PRODUCT_NAME,
    author: { name: owner },
    homepage: `https://github.com/${REPOSITORY}`,
  },
  beforePack: ({ targets }) => ownCheckoutOnly(targets),
  protocols: [{ name: PRODUCT_NAME, schemes: [SLUG] }],
  // Never upstream's: the packed app looks for updates here. Without a release it finds none.
  publish: [{ provider: "github", owner, repo, releaseType: "release" }],
  win: { ...upstream.win, executableName: PRODUCT_NAME },
  nsis: {
    ...upstream.nsis,
    shortcutName: PRODUCT_NAME,
    artifactName: `${PRODUCT_NAME}-Setup-\${version}.\${ext}`,
  },
  mac: {
    ...upstream.mac,
    extendInfo: {
      ...upstream.mac.extendInfo,
      NSMicrophoneUsageDescription: `${PRODUCT_NAME} uses the microphone for dictation.`,
    },
    artifactName,
  },
  dmg: { ...upstream.dmg, artifactName },
  linux: { ...upstream.linux, executableName: SLUG, maintainer: owner, artifactName },
  deb: { ...upstream.deb, artifactName: `${SLUG}_\${version}_\${arch}.\${ext}` },
};
