/**
 * The daily copy of the database (#5) and the one made by hand. A daily copy that fails becomes an
 * inbox item, which the next good copy closes.
 */
import {
  type BackupKind,
  type DatabaseBackup,
  type DatabaseBackups,
  dateText,
  type InboxItem,
} from "@codeden/contracts";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import {
  backupFolder,
  DamagedDatabase,
  DatabaseRefusal,
  listCopies,
  makeCopy,
  restoreCommand,
} from "../db/backup.fork";
import { forgetStart } from "../db/safe-start.fork";
import type { AppServices } from "./container";
import { errorMessage, ServiceError } from "./errors";
import type { ForkServiceEntry } from "./fork-services.fork";

const FIRST_MS = 10 * 60_000;
const EVERY_MS = 60 * 60_000;
const NOTICE = "inbox:database-backup";

const localDay = (at: string) => dateText(at).slice(0, 10);

/** The routes show the text of a ServiceError only, and the owner needs the reason. */
const named = (error: unknown) =>
  error instanceof ServiceError ? error : new DatabaseRefusal(errorMessage(error));

export class DatabaseBackupService {
  private readonly stopping = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<DatabaseBackup> | undefined;
  private triedOn: string | undefined;

  constructor(
    private readonly services: Pick<AppServices, "paths" | "inbox">,
    private readonly copy: typeof makeCopy = makeCopy,
  ) {}

  /** Hourly, because a 24 h timer starts over at each restart and stands still in sleep. */
  start(): void {
    const run = () =>
      void this.runDaily().catch((error: unknown) =>
        console.warn(`The daily copy of the database: ${errorMessage(error)}`),
      );
    this.timer = setTimeout(() => {
      run();
      this.timer = setInterval(run, EVERY_MS).unref();
    }, FIRST_MS).unref();
    // The server is up, so the next start needs no full check on account of this one.
    forgetStart(this.services.paths);
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    clearTimeout(this.timer);
    // Whoever asked for the copy reports its failure; here only its end matters.
    await this.running?.catch(() => {});
  }

  list(): DatabaseBackups {
    const { paths } = this.services;
    try {
      return { folder: backupFolder(paths), backups: listCopies(paths) };
    } catch (error) {
      throw named(error);
    }
  }

  /** A second call while a copy runs gets that copy. */
  backUp(kind: BackupKind): Promise<DatabaseBackup> {
    this.running ??= this.copy(this.services.paths, kind, { signal: this.stopping.signal })
      .then((made) => {
        this.closeNotice();
        return made;
      })
      .catch((error: unknown) => {
        throw named(error);
      })
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async runDaily(): Promise<void> {
    const today = localDay(new Date().toISOString());
    if (this.running || this.triedOn === today) return;
    this.triedOn = today;
    try {
      // Inside the try: a folder that can't be listed is a failed copy too.
      const isMade = listCopies(this.services.paths).some(
        ({ kind, createdAt }) => kind === "daily" && localDay(createdAt) === today,
      );
      if (!isMade) await this.backUp("daily");
    } catch (error) {
      if (this.stopping.signal.aborted) return;
      console.warn(`The daily copy of the database failed: ${errorMessage(error)}`);
      this.raiseNotice(error);
    }
  }

  private closeNotice(): void {
    const item = this.services.inbox.find(NOTICE);
    if (item) this.services.inbox.close(item, "resolved", { note: "A later copy was made" });
  }

  private raiseNotice(error: unknown): void {
    const damaged = error instanceof DamagedDatabase;
    const at = new Date().toISOString();
    const item: InboxItem = {
      id: NOTICE,
      kind: "message",
      status: "open",
      priority: "high",
      notify: "failure",
      title: damaged
        ? "Today's copy failed: the database is probably damaged"
        : "Today's copy of the database failed",
      body: damaged
        ? this.damagedBody(error.message)
        : `${errorMessage(error)} ${PRODUCT_NAME} tries again tomorrow.`,
      projectId: null,
      sessionId: null,
      threadId: null,
      itemId: null,
      requestId: null,
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
      resolution: null,
    };
    this.services.inbox.put(item);
  }

  private damagedBody(reason: string): string {
    const { paths } = this.services;
    const body = `The reason: ${reason}. No copy was kept.`;
    const [newest] = listCopies(paths);
    if (!newest) return body;
    return `${body} The older copies stay; the newest is from ${dateText(newest.createdAt)}. To go back to it, stop ${PRODUCT_NAME} and run: ${restoreCommand(paths, newest.name)}`;
  }
}

export const DATABASE_BACKUPS: ForkServiceEntry<DatabaseBackupService> = {
  name: "Database backups",
  create: (services) => new DatabaseBackupService(services),
};
