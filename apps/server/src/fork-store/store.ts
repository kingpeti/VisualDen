/**
 * VisualDen's own data while the server runs (#6). When it can't be used, every call throws a 503 with
 * the reason: a feature that asks before it lets something go on is held, never free.
 */
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { type DatabaseBackup, dateText } from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { eq } from "drizzle-orm";
import type { z } from "zod";
import {
  backupFolder,
  isDamage,
  restoreCommand,
  SIDE_FILES,
  STORE_END,
  storeCopies,
} from "../db/backup.fork";
import type { Db } from "../db/client";
import { automations, events, runners } from "../db/schema";
import { storeFile } from "../paths.fork";
import type { WsHub } from "../realtime/hub";
import type { AppServices } from "../services/container";
import { errorMessage, ServiceError } from "../services/errors";
import type { ForkServiceEntry } from "../services/fork-services.fork";
import { ownNotice } from "../services/own-notice.fork";
import { OWNED_ROWS, type OwnedRows, STORE_MIGRATIONS } from "./migrations";
import { inTransaction, missingIn } from "./open";
import { offBecause, openStore, type StoreOff } from "./start";

const NOTICE = "inbox:fork-store";

/** Runs a statement and gives the number of rows it changed. */
export type Run = (sql: string, ...values: SQLInputValue[]) => number;
/** A transaction can't wait, so the types refuse an async function. */
type Sync<Result> = Result extends PromiseLike<unknown> ? never : Result;

/**
 * Automations from files. Upstream reports them as deleted also when their project is archived, the
 * folder is out of reach or the file has a mistake, and brings them back with the same id.
 */
const isFromFile = (id: string) => /^(?:project|global):/.test(id);

/**
 * What upstream says it deleted. Never what is only not there: `codeden.db` can be empty, or a copy
 * from before the parent was made. A starter automation can come back with the same id.
 */
const GONE: Record<OwnedRows["parent"], (db: Db) => string[]> = {
  automation: (db) => {
    const living = new Set(
      db
        .select({ id: automations.id })
        .from(automations)
        .all()
        .map(({ id }) => id),
    );
    const isDeletion = eq(events.type, "automation.deleted");
    const deleted = db.select({ payload: events.payload }).from(events).where(isDeletion).all();
    return deleted
      .map(({ payload }) => (payload as { automationId: string }).automationId)
      .filter((id) => !living.has(id) && !isFromFile(id));
  },
  runner: (db) =>
    db
      .select({ id: runners.id })
      .from(runners)
      .where(eq(runners.state, "deleted"))
      .all()
      .map(({ id }) => id),
};
const DELETIONS = new Set(["automation.deleted", "runner.deleted"]);

/** All rows that a connection has changed so far, also through `RETURNING`. */
const changesOf = (database: DatabaseSync) =>
  Number(database.prepare("SELECT total_changes() AS total").get()?.total);

export class ForkStore {
  private database: DatabaseSync | undefined;
  private off: StoreOff | undefined;
  private hub: WsHub | undefined;
  private isWriting = false;
  private unsubscribe: (() => void) | undefined;

  /** Never throws: without the service its features would be off without a reason. */
  constructor(private readonly services: Pick<AppServices, "db" | "store" | "inbox" | "paths">) {
    const opened = openStore(services.paths);
    if (opened instanceof DatabaseSync) this.database = opened;
    else this.turnOff(opened);
  }

  /** Every row, checked. One that doesn't fit fails the whole read. */
  all<Row>(row: z.ZodType<Row>, sql: string, ...values: SQLInputValue[]): Row[] {
    const rows = this.use((database) => database.prepare(sql).all(...values));
    return rows.map((found) => row.parse(found));
  }

  /**
   * The only way to change something: all of it, or nothing when `change` throws. Afterwards every
   * open window asks the feature's routes again, unless no row changed. Not to be nested.
   */
  write<Result>(feature: string, change: (run: Run) => Sync<Result>): Result {
    const run: Run = (sql, ...values) =>
      this.use((database) => Number(database.prepare(sql).run(...values).changes));
    const { result, hasChanged } = this.use((database) => {
      const before = changesOf(database);
      database.exec("PRAGMA query_only = OFF");
      try {
        const result = inTransaction(database, () => {
          this.isWriting = true;
          try {
            return change(run);
          } finally {
            this.isWriting = false;
          }
        });
        return { result, hasChanged: changesOf(database) > before };
      } finally {
        // A nested call was refused, and the outer one goes on.
        if (database.isOpen && !database.isTransaction) database.exec("PRAGMA query_only = ON");
      }
    });
    if (hasChanged) this.hub?.broadcastFork(feature);
    return result;
  }

  status(): { available: boolean; reason: string | null } {
    return { available: this.database !== undefined, reason: this.off?.reason ?? null };
  }

  start(hub: WsHub): void {
    this.hub = hub;
    this.unsubscribe = this.services.store.subscribe((stored) => {
      if (stored.some(({ type }) => DELETIONS.has(type))) this.tidy();
    });
    this.tidy();
    this.tellOwner();
  }

  stop(): void {
    this.unsubscribe?.();
    this.off ??= { reason: `${PRODUCT_NAME} is stopping.`, needsCopy: false };
    this.close();
  }

  private close(): void {
    this.database?.close();
    this.database = undefined;
  }

  private turnOff(off: StoreOff): void {
    this.off = off;
    console.warn(`[${SLUG}] ${this.refusal().message}`);
  }

  private refusal(): ServiceError {
    return new ServiceError(
      503,
      "fork_store_off",
      `${PRODUCT_NAME}'s own data is not available. ${this.off?.reason}`,
    );
  }

  private connection(): DatabaseSync {
    if (!this.database) throw this.refusal();
    // Some errors make SQLite end it. When `change` catches one, what follows would be saved alone.
    if (this.isWriting && !this.database.isTransaction) throw new Error("The transaction is over.");
    return this.database;
  }

  private use<Result>(run: (database: DatabaseSync) => Result): Result {
    const database = this.connection();
    try {
      return run(database);
    } catch (error) {
      throw isDamage(error) ? this.offAfter(error) : error;
    }
  }

  /** Writing on would make the damage worse. */
  private offAfter(damage: unknown): ServiceError {
    this.close();
    this.turnOff(offBecause(this.services.paths, damage));
    // Later: this can be inside upstream's `append`, which the inbox would call again.
    setImmediate(() => this.tellOwner());
    return this.refusal();
  }

  /** Also called inside upstream's `append`, which an error here would fail. */
  private tidy(): void {
    if (!this.database) return;
    for (const { feature, parent, table, column } of OWNED_ROWS)
      try {
        const gone = JSON.stringify(GONE[parent](this.services.db));
        const sql = `DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`;
        this.write(feature, (run) => run(sql, gone));
      } catch (error) {
        console.warn(`[${SLUG}] ${table} was not tidied: ${errorMessage(error)}`);
      }
  }

  private tellOwner(): void {
    const { inbox } = this.services;
    try {
      const item = inbox.find(NOTICE);
      const title = `${PRODUCT_NAME}'s own data can't be used`;
      if (this.off) inbox.put(ownNotice({ id: NOTICE, title, body: this.noticeBody(this.off) }));
      else if (item) inbox.close(item, "resolved", { note: "The data can be used again" });
    } catch (error) {
      console.warn(`[${SLUG}] The inbox could not be told: ${errorMessage(error)}`);
    }
  }

  private noticeBody({ reason, needsCopy }: StoreOff): string {
    const wayOut = needsCopy
      ? this.wayOut()
      : `The data itself may be fine: ${PRODUCT_NAME} tries again at the next start.`;
    return `${reason} The features that keep their data there are off until this is solved, and what they hold stays held. Everything else works. ${wayOut}`;
  }

  private wayOut(): string {
    const { paths } = this.services;
    const file = storeFile(paths);
    const empty = `To start empty, stop ${PRODUCT_NAME} and move ${file}, the files beside it ending in ${SIDE_FILES}, and the files ending in ${STORE_END} in ${backupFolder(paths)} somewhere else.`;
    let copies: DatabaseBackup[];
    try {
      copies = storeCopies(paths);
    } catch (error) {
      return `The copies in ${backupFolder(paths)} can't be listed (${errorMessage(error)}). ${empty}`;
    }
    const copy = copies.find(({ name }) => isUsable(join(backupFolder(paths), name)));
    if (!copy) return `There is no copy of it that this version can use. ${empty}`;
    return `The newest good copy is from ${dateText(copy.createdAt)}; what was saved after it is not in it. ${empty} To go back to the copy, stop ${PRODUCT_NAME} and run: ${restoreCommand(paths, copy.name)}`;
  }
}

function isUsable(copy: string): boolean {
  try {
    return missingIn(copy, STORE_MIGRATIONS).length < STORE_MIGRATIONS.length;
  } catch {
    return false;
  }
}

/** First in `FORK_SERVICES`, so it closes last. */
export const FORK_STORE: ForkServiceEntry<ForkStore> = {
  name: `${PRODUCT_NAME}'s own data`,
  create: (services) => new ForkStore(services),
};
