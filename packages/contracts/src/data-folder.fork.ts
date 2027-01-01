import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { DATA_FOLDER, PRODUCT_NAME } from "./identity.fork";

/**
 * A `~` or a variable that nothing replaced with its value. `~` and `$NAME` only count as a whole
 * folder name, because names such as `den~1` and `a$b` are fine.
 */
const UNFILLED = /(?<=^|[\\/])(?:~|\$\w+)(?=[\\/]|$)|\$\{[^}]*\}?|\$env:\w+|%\w+%/i;

const SETTING = "--home or CODEDEN_HOME";

/** Whether `folder` is `inner` or one of the folders above it. */
function holds(folder: string, inner: string): boolean {
  const below = relative(folder, inner);
  return below !== ".." && !below.startsWith(`..${sep}`) && !isAbsolute(below);
}

/**
 * The data folder the owner chose, as a full path. Throws an error for the owner when it can't be one:
 *
 * - It is empty, or a variable or `~` is still in it. `--home=~/den`, or `CODEDEN_HOME` from a file
 *   that no shell reads, would make a folder named `~` wherever the app happens to start, and an
 *   empty app.
 * - It is a whole drive, the user's home folder or a folder above that. The app's files would lie
 *   among the user's, and agents, who have to ask before they touch anything in the data folder but
 *   their own project, would have to ask about all of them.
 *
 * A relative path stays allowed, as in upstream.
 *
 * `.github/codeql/extensions` tells CodeQL that this function checks a path, so it reports no file
 * operation only because its path starts at a folder that came from here. Call it, and the functions
 * that pass its result on, with the owner's own setting only, never with a path that came in through
 * the API, an agent or a file: `scripts/fork/data-folder.test.mjs` lists the callers.
 */
export function dataFolder(chosen: string, userHome = homedir()): string {
  if (!chosen.trim()) {
    throw new Error(`The data folder's path is empty. Write the full path in ${SETTING}.`);
  }
  const [unfilled] = UNFILLED.exec(chosen) ?? [];
  if (unfilled) {
    throw new Error(
      `The data folder can't be ${chosen}: nothing replaced ${unfilled} with its value. Write the full path in ${SETTING}.`,
    );
  }
  const folder = resolve(chosen);
  if (dirname(folder) === folder || holds(folder, userHome)) {
    throw new Error(
      `The data folder can't be ${folder}: ${PRODUCT_NAME}'s files would lie among yours, and agents would have to ask about everything in it. Give ${PRODUCT_NAME} a folder of its own in ${SETTING}, for example ${join(userHome, DATA_FOLDER)}.`,
    );
  }
  return folder;
}
