import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { NPM_PACKAGE, PRODUCT_NAME } from "@codeden/contracts/identity";
import { isSourceCheckout, type LaunchDecision, type LaunchInfo, managedEntry } from "./launcher";

/** `name` in the package.json of the copy whose `dist/cli.js` is `entry`. */
function packageName(entry: string): unknown {
  try {
    return JSON.parse(readFileSync(join(dirname(dirname(entry)), "package.json"), "utf8")).name;
  } catch {
    return undefined;
  }
}

/**
 * The decision to run this copy although the data folder has a newer version at `entry`, or null
 * when that one may start. The official CodeDen updates itself into its data folder, and `--home`
 * can name that folder: without this, VisualDen would load the official code from there. That newer
 * CodeDen may have changed the database already, hence the warning. A source checkout never switches,
 * and its package.json has upstream's name. Only Node built-ins and constants here, as in the
 * launcher.
 */
export function staysHere(
  entry: string,
  selfEntry: string,
  pinned: string,
  selfVersion: string,
): LaunchDecision | null {
  const source = isSourceCheckout(selfEntry);
  const own = source ? NPM_PACKAGE : packageName(selfEntry);
  // `entry` is `<home>/app/<version>/node_modules/<package>/dist/cli.js`.
  if (basename(dirname(dirname(entry))) === own)
    return source ? { kind: "self", warning: null } : null;
  return {
    kind: "self",
    warning: `this data folder was last set up by CodeDen ${pinned}, which is newer than ${PRODUCT_NAME} ${selfVersion} and may have changed the database. ${PRODUCT_NAME} doesn't start CodeDen from it. To be safe, use a folder of its own.`,
  };
}

/** `pointer`, or null when the launcher won't start the version that it names. */
export const startsNext = <Pointer extends { version: string }>(
  home: string,
  pointer: Pointer | null,
  launch: LaunchInfo | undefined,
): Pointer | null =>
  pointer &&
  launch &&
  staysHere(
    managedEntry(home, pointer.version),
    launch.binEntry,
    pointer.version,
    launch.binVersion,
  )
    ? null
    : pointer;

/** A command that runs `entry`, to type into a terminal. */
export const nodeCommand = (entry: string): string =>
  `node ${/\s/.test(entry) ? `"${entry}"` : entry}`;
