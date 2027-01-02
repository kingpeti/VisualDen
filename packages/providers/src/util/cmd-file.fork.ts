import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { win32 } from "node:path";

/**
 * Starting a `.cmd` or `.bat` file. Node can start one only through `cmd.exe`, which reads the
 * arguments as part of a command. A file that hands them on with `%*` gets them as they are, or
 * doesn't start. One that reads them again itself (`call`, delayed expansion, `"%1"`) can change them.
 */

/** A full path to a `cmd.exe`, with every character that Windows allows in a folder's name. */
const CMD_EXE = /^[a-z]:\\(?:[\w\u0080-\uffff !#$%&'()+,.;=@[\]^`{}~-]+\\)*cmd\.exe$/i;

/**
 * What `%ComSpec%` names when that is a `cmd.exe`, else the one in Windows' own folder: the quoting
 * below is right for no other shell. A full path, so that none in the working folder is taken.
 */
function cmdExe(): string {
  for (const named of [process.env.ComSpec, `${process.env.SystemRoot}\\System32\\cmd.exe`]) {
    const shell = win32.normalize(named ?? "");
    if (CMD_EXE.test(shell)) return shell;
  }
  return "C:\\Windows\\System32\\cmd.exe";
}

/**
 * One argument, quoted for `cmd.exe /e:on /v:off /s /c "..."`. Between quotation marks `cmd.exe`
 * reads only `%` and the closing mark, and `^` escapes neither. So what could end the quoted part is
 * refused, and `%cd:~,%`, which is always empty, keeps a `%` from starting a variable's name.
 */
function quoted(arg: string): string {
  if (/^[\w.:@+-]+$/.test(arg)) return arg;
  // Allowed are the space, `!` and everything from `#` on: no quotation mark, no line break, no tab.
  if (/[^ !#-\uffff]/.test(arg)) {
    throw new Error("A .cmd file can't be given a quotation mark, a line break or a tab");
  }
  // The program behind it reads `\"` as a quotation mark, so a `\` at the end is doubled.
  return `"${arg.replace(/(?<!\\)\\+$/, "$&$&").replaceAll("%", "%%cd:~,%")}"`;
}

/** The `[command, args]` that start a `.cmd` file, for `spawn` with `windowsVerbatimArguments`. */
export function cmdFileArgs(file: string, args: readonly string[]): [string, string[]] {
  const line = [file, ...args].map(quoted).join(" ");
  return [cmdExe(), ["/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`]];
}

export function spawnCmdFile(
  file: string,
  args: readonly string[],
  options: SpawnOptions,
): ChildProcess {
  const [shell, argv] = cmdFileArgs(file, args);
  return spawn(shell, argv, { windowsHide: true, ...options, windowsVerbatimArguments: true });
}
