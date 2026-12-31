import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DATA_FOLDER, PRODUCT_NAME, UPSTREAM_DATA_FOLDER } from "@codeden/contracts/identity";
import { homeFromArgs } from "./launcher";

/**
 * One line about the data folder, for the terminal and `doctor`, or null: before the first start on
 * a computer that has a CodeDen folder, and when the folder comes from `CODEDEN_HOME`, which the
 * official CodeDen reads too. Nothing is moved or copied. After harperaa's `harden-home.ts`.
 */
export function homeHint(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const home = homeFromArgs(args, env);
  if (env.CODEDEN_HOME && !args.some((arg) => /^--home(?:=.|$)/.test(arg))) {
    return `${PRODUCT_NAME} uses the folder in CODEDEN_HOME, ${home}. CodeDen reads this variable too, and the two must not share a folder: give one of them --home.`;
  }
  const old = join(homedir(), UPSTREAM_DATA_FOLDER);
  if (home !== join(homedir(), DATA_FOLDER) || exists(home)) return null;
  if (!exists(old)) return null;
  return `${PRODUCT_NAME} keeps its data in ${home}. To go on with CodeDen's data instead, quit CodeDen, run "stop" and then start, both with --home "${old}", and don't open that folder with CodeDen afterwards.`;
}

/** Prints the line, if any. On stderr, so that a command's own output stays as it is. */
export function showHomeHint(args: string[]): void {
  const hint = homeHint(args);
  if (hint) console.error(hint);
}
