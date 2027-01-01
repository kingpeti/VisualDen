/**
 * The daily copy of the database (#5) and the one made by hand. A daily copy that fails becomes an
 * inbox item, which the next good copy closes. One without VisualDen's own data (#6) becomes another.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type BackupKind,
  type DatabaseBackup,
  type DatabaseBackups,
  dateText,
} from "@codeden/contracts";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import {
  backupFolder,
  DamagedDatabase,
  DatabaseRefusal,
  isDamage,
  isDiskError,
  listCopies,
  makeCopy,
  restoreCommand,
  storeNameOf,
} from "../db/backup.fork";
import { forgetStart } from "../db/safe-start.fork";
import type { AppServices } from "./container";
import { errorMessage, ServiceError } from "./errors";
import type { ForkServiceEntry } from "./fork-services.fork";
import { ownNotice } from "./own-notice.fork";

const FIRST_MS = 10 * 60_000;
const EVERY_MS = 60 * 60_000;
const NOTICE = "inbox:database-backup";
const STORE_NOTICE = "inbox:fork-store-backup";

const localDay = (at: string) => dateText(at).slice(0, 10);

/** The routes show the text of a ServiceError only, and the owner needs the reason. */
const named = (error: unknown) =>
  error instanceof ServiceError ? error : new DatabaseRefusal(errorMessage(error));

export class DatabaseBackupService {
  private readonly stopping = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<DatabaseBackup> | undefined;
  private triedOn: string | undefined;
  /** The copies there were before the last try. */
  private known: string[] | undefined;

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
    // The database is open and upgraded: the next start needs no full check on account of this one.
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
    this.running ??= this.copyNow(kind).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async copyNow(kind: BackupKind): Promise<DatabaseBackup> {
    const { paths } = this.services;
    const { signal } = this.stopping;
    let leftOut: unknown;
    const onStoreLeftOut = (error: unknown) => {
      leftOut = error;
    };
    try {
      const before = this.known && listCopies(paths).map(({ name }) => name);
      const made = await this.copy(paths, kind, { signal, onStoreLeftOut });
      // For `closeIfCopied`: none of these is later than what an item says from now on.
      if (before) this.known = [...before, made.name];
      this.closeNotices([made]);
      if (leftOut) this.raiseStoreNotice(leftOut);
      return made;
    } catch (error) {
      throw named(error);
    }
  }

  private async runDaily(): Promise<void> {
    const today = localDay(new Date().toISOString());
    if (this.running) return;
    if (this.triedOn === today) return this.closeIfCopied();
    this.triedOn = today;
    this.known = undefined;
    try {
      // Inside the try: a folder that can't be listed is a failed copy too.
      const copies = listCopies(this.services.paths);
      this.known = copies.map(({ name }) => name);
      const isMade = copies.some(
        ({ kind, createdAt }) => kind === "daily" && localDay(createdAt) === today,
      );
      if (!isMade) await this.backUp("daily");
      // One from the command line, made while no server ran, can have what today's missed.
      else this.closeNotices(copies.slice(0, 1));
    } catch (error) {
      if (this.stopping.signal.aborted) return;
      console.warn(`The daily copy of the database failed: ${errorMessage(error)}`);
      this.raiseNotice(error);
    }
  }

  /** The command line makes copies too, and this service doesn't hear of them. */
  private closeIfCopied(): void {
    const { known } = this;
    const copies = listCopies(this.services.paths);
    // At the last try the folder couldn't be listed. Now it can, so today's copy is still to come.
    if (!known) this.triedOn = undefined;
    // By name: the time of a copy may be from a clock that was ahead.
    else this.closeNotices(copies.filter(({ name }) => !known.includes(name)));
  }

  /** Each only for a copy that has what the item misses. */
  private closeNotices(made: DatabaseBackup[]): void {
    const folder = backupFolder(this.services.paths);
    const hasStore = ({ name }: DatabaseBackup) => existsSync(join(folder, storeNameOf(name)));
    if (made.length > 0) this.closeNotice(NOTICE);
    if (made.some(hasStore)) this.closeNotice(STORE_NOTICE);
  }

  private closeNotice(id: string): void {
    const item = this.services.inbox.find(id);
    if (item) this.services.inbox.close(item, "resolved", { note: "A later copy was made" });
  }

  private raiseNotice(error: unknown): void {
    const damaged = error instanceof DamagedDatabase;
    const title = damaged
      ? "Today's copy failed: the database is probably damaged"
      : "Today's copy of the database failed";
    const body = damaged
      ? this.damagedBody(error.message)
      : `${errorMessage(error)} ${PRODUCT_NAME} tries again tomorrow.`;
    this.services.inbox.put(ownNotice({ id: NOTICE, title, body }));
  }

  /** `codeden.db` was copied. */
  private raiseStoreNotice(error: unknown): void {
    const title = `The last copy has none of ${PRODUCT_NAME}'s own data`;
    const reason = errorMessage(error).replace(/\.$/, "");
    const isBroken = isDamage(error) || isDiskError(error);
    const wayOut = `Start ${PRODUCT_NAME} again: it checks the file and says what to do.`;
    const body = `The reason: ${reason}. The newest copy that has it stays.${isBroken ? ` ${wayOut}` : ""}`;
    this.services.inbox.put(ownNotice({ id: STORE_NOTICE, title, body }));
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
