import { FORK_COMMANDS } from "./commands.fork";

/** A terminal command of the fork, with its lines in the help. */
export interface ForkCommand {
  name: string;
  help: readonly string[];
  run(args: string[], home: string): Promise<number>;
}

/** Runs the fork's command that `positionals` names; without one, prints `unknown` and gives 2. */
export async function forkCommand(
  positionals: string[],
  home: string,
  unknown: string,
): Promise<number> {
  const [name, ...args] = positionals;
  const command = FORK_COMMANDS.find((entry) => entry.name === name);
  if (command) return command.run(args, home);
  console.error(unknown);
  return 2;
}

/** The help with the fork's commands as the last ones, before the options. */
export const withForkHelp = (help: string): string =>
  help.replace(
    "\n\nOptions:",
    `\n${FORK_COMMANDS.flatMap((command) => command.help).join("\n")}\n\nOptions:`,
  );
