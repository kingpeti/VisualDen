import { SLUG } from "@codeden/contracts/identity";
import type { ForkCommand } from "./fork-commands.fork";

/** The fork's terminal commands. */
export const FORK_COMMANDS: readonly ForkCommand[] = [
  {
    name: "backup",
    help: [
      `  ${SLUG} backup list    Show the copies of the database`,
      `  ${SLUG} backup now     Copy the database now`,
      `  ${SLUG} backup restore <name>`,
      "                           Go back to a copy; the database from before is kept",
    ],
    // Loaded only when it runs: args.ts is loaded for runner-link, which must never load the server.
    run: async (args, home) => (await import("./backup-command.fork")).backupCommand(args, home),
  },
];
