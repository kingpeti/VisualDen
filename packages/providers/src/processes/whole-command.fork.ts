/** For cmd.exe, which prints `^&` as a plain `&`. */
const REFUSAL =
  "echo Not run: this command has a line break, and Windows would run only its first line." +
  " Write it on one line, with ^&^& between the commands, or put it in a script file.& exit 1";

/**
 * Fork: what the shell gets for a command of the project (a check, a setup step, the dev server).
 * `cmd.exe /c` stops reading at a line break and reports only the first line's result, so on
 * Windows a command with more lines is replaced by one that says so and fails. Running the lines
 * from a batch file would be no better: a line that starts a `.cmd` file, such as `pnpm test`,
 * never comes back to the next one.
 */
export function wholeCommand(command: string): string {
  const isCut = process.platform === "win32" && /[\r\n]/.test(command.trimEnd());
  return isCut ? REFUSAL : command;
}
