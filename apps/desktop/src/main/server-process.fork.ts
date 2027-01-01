/**
 * The app's server, VisualDen's way: it asks before the server starts from a copy of the
 * database, and gives a big database longer to start.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { RESTORE_OFFER, RESTORE_VARIABLE } from "@codeden/contracts";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import {
  type ServerProcessOptions,
  type ServerReady,
  ServerStartError,
  ServerProcess as UpstreamServerProcess,
} from "./server-process";

export { type ServerExit, type ServerReady, ServerStartError } from "./server-process";

type Ask = (message: string) => Promise<boolean>;

/** How long a refused server gets to exit before the next one may start. */
const EXIT_WAIT_MS = 10_000;

/** 3 minutes, and 1 more for every started 100 MB to check and copy. */
export function startLimit(bytes: number): number {
  return (3 + Math.ceil(bytes / (100 * 1024 * 1024))) * 60_000;
}

/** The database with its logs, and the largest copy. The app can't import the server's paths. */
function databaseBytes(home: string, log: (message: string) => void): number {
  const size = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  try {
    const folder = join(home, "backups", "database");
    const copies = existsSync(folder)
      ? readdirSync(folder).filter((name) => name.endsWith(".db"))
      : [];
    const largest = Math.max(0, ...copies.map((name) => size(join(folder, name))));
    const database = join(home, "codeden.db");
    return size(database) + size(`${database}-wal`) + size(`${database}-journal`) + largest;
  } catch (error) {
    // Only the time limit depends on this: the server itself says what is wrong with a file.
    log(`server: could not size the database: ${String(error)}`);
    return 0;
  }
}

const FROM_COPY = "Start from the copy";

async function askInWindow(message: string): Promise<boolean> {
  // Imported here so that tests can load this file without Electron.
  const { dialog } = await import("electron");
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: PRODUCT_NAME,
    message: "Start from a copy of the database?",
    detail: `${message} The old database file is kept, if there is one. Queued messages and scheduled wake-ups are dropped. Factories, automatic merging, automations and messages to sessions about their pull requests are off until you turn them on.`,
    buttons: [FROM_COPY, "Don't start"],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0;
}

interface Offer {
  question: string;
  copy: string;
  /** What to show after a no. */
  refusal: ServerStartError;
}

function offerOf(error: unknown): Offer | undefined {
  if (!(error instanceof ServerStartError) || !error.code?.startsWith(RESTORE_OFFER)) return;
  // The steps after the blank line are for a terminal, but the last one, how to start empty.
  const [question = error.message, steps = ""] = error.message.split("\n\n");
  const again = `To start from the copy, start ${PRODUCT_NAME} again and choose "${FROM_COPY}".`;
  const message = [question, "", again, steps.split("\n").at(-1)].join("\n");
  const copy = error.code.slice(RESTORE_OFFER.length);
  return { question, copy, refusal: new ServerStartError(message, error.code) };
}

export class ServerProcess extends UpstreamServerProcess {
  constructor(
    options: ServerProcessOptions,
    private readonly ask: Ask = askInWindow,
  ) {
    super({
      ...options,
      startupTimeoutMs:
        options.startupTimeoutMs ?? startLimit(databaseBytes(options.home, options.log)),
    });
  }

  override async start(): Promise<ServerReady> {
    try {
      return await super.start();
    } catch (error) {
      const offer = offerOf(error);
      if (!offer) throw error;
      if (!(await this.ask(offer.question)) || !(await this.exited())) throw offer.refusal;
      return this.startFrom(offer.copy);
    }
  }

  /** The refused server's late exit would make this object forget the new one. */
  private async exited(): Promise<boolean> {
    const deadline = Date.now() + EXIT_WAIT_MS;
    while (this.pid !== undefined) {
      if (Date.now() > deadline) return false;
      await sleep(50);
    }
    return true;
  }

  private async startFrom(copy: string): Promise<ServerReady> {
    process.env[RESTORE_VARIABLE] = copy;
    try {
      return await super.start();
    } catch (error) {
      throw offerOf(error)?.refusal ?? error;
    } finally {
      delete process.env[RESTORE_VARIABLE];
    }
  }
}
