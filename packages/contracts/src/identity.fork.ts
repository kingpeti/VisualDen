/**
 * VisualDen's identity: what keeps it apart from the official CodeDen on the same computer.
 *
 * Constants only, without imports: the command line's launcher reads them before the rest of the
 * program loads, and Node runs this file as it is for the packaging scripts (no `enum`, no
 * `namespace`). Nothing changes a value at run time. `apps/web/index.html`, the web app's manifest
 * and `favicon.svg` can't import it: `scripts/fork/identity.test.mjs` compares them with it.
 *
 * The idea and the set of values are harperaa's (`harden-channel.ts` in harperaa/codeharden).
 */

export const PRODUCT_NAME = "VisualDen";
/** The command, the link scheme, the keychain service, and the start of file and container names. */
export const SLUG = "visualden";
/** Windows' app user model id and installer id, macOS' bundle id. */
export const APP_ID = "com.kingpeti.visualden";
export const REPOSITORY = "kingpeti/VisualDen";
export const BRANCH = "main";
/**
 * The name in the package that `scripts/fork/pack-cli.mjs` makes. It isn't registered on npm, so
 * nothing may ask npm for it or tell anybody to run it with `npx`: a stranger could take the name.
 */
export const NPM_PACKAGE = SLUG;
export const DEFAULT_PORT = 4417;
/** In the user's home folder. */
export const DATA_FOLDER = `.${SLUG}`;
/** In the user's home folder. */
export const CLONE_FOLDER = `${SLUG}-projects`;

/** The official app's data folder, for the first-start hint and the agents' guard. */
export const UPSTREAM_DATA_FOLDER = ".codeden";

/** Shown where upstream's updater would offer CodeDen's releases. Goes away with #8. */
export const NO_RELEASES = `${PRODUCT_NAME} has no releases yet: a newer version comes only with a new build from its source`;

/**
 * A registry on this computer, as upstream's tests set it in `CODEDEN_UPDATE_REGISTRY`. Only with one
 * its updater may run: with a real registry it would install the official CodeDen.
 */
export const TEST_REGISTRY = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/|$)/;

/** The mark in a box of 32 units: a V that holds a dot, an eye that looks out of the den. */
export const MARK_PATH =
  "M4.2 7L9.8 7L16 19.4L22.2 7L27.8 7L18.6 25.4L13.4 25.4ZM13.4 9.3A2.6 2.6 0 1 1 18.6 9.3A2.6 2.6 0 1 1 13.4 9.3Z";
export const MARK_COLOR = "#8b5cf6";
