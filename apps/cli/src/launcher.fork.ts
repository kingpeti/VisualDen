import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { NPM_PACKAGE, PRODUCT_NAME } from "@codeden/contracts/identity";
import { isSourceCheckout, type LaunchDecision, type LaunchInfo } from "./launcher";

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
  const name = packageName(entry);
  if (name === undefined || name === own) return source ? { kind: "self", warning: null } : null;
  return {
    kind: "self",
    warning: `this data folder was last set up by CodeDen ${pinned}, which is newer than ${PRODUCT_NAME} ${selfVersion} and may have changed the database. ${PRODUCT_NAME} doesn't start CodeDen from it. To be safe, use a folder of its own.`,
  };
}

/** `pointer` to the version that starts next time, or null when the launcher won't start it. */
export const startsNext = <Pointer>(
  pointer: Pointer | null,
  launch: LaunchInfo | undefined,
): Pointer | null => (launch?.warning ? null : pointer);
