import { dataFolder } from "@codeden/contracts/data-folder";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import { dialog } from "electron";
import { type LaunchArgs, parseLaunchArgs } from "./args";

/**
 * What the app was started with. With a data folder that can't be one, the app says why and ends:
 * without this, Electron would show a stack trace and keep running without a window. On Linux the
 * reason goes to the terminal, because Electron has no window there this early.
 *
 * Only for the app's own start. A second start's arguments reach the running app reordered by
 * Chromium, so a check of them there could fail on a folder that is fine, and would end the wrong app.
 * `parseLaunchArgs` therefore gives the folder as it was written.
 */
export function launchArgs(argv: readonly string[]): LaunchArgs {
  try {
    const args = parseLaunchArgs(argv);
    return { ...args, home: dataFolder(args.home) };
  } catch (error) {
    dialog.showErrorBox(PRODUCT_NAME, error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
