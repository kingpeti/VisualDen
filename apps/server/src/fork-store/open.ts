/**
 * Looks at a database file of VisualDen's own and opens it (#6). The look changes nothing. What is
 * wrong with the file is an error with a text for the owner.
 */
import { DatabaseSync } from "node:sqlite";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import { contents, DamagedDatabase, DatabaseRefusal, hasContent } from "../db/backup.fork";
import { readUndone } from "../db/restore.fork";
import { errorMessage } from "../services/errors";
import type { StoreMigration } from "./migrations";

/** This version can't use what is in the file. Unlike a file that is only held, a copy helps. */
export class UnusableFile extends DatabaseRefusal {}

/** Everything that `run` writes, or nothing of it. */
export function inTransaction<Result>(database: DatabaseSync, run: () => Result): Result {
  // Outside the `try`: inside another transaction this fails, and that one must not be undone here.
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isOpen && database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}

/** The names of a good file's migrations, none for one without a table. */
function applied(file: string): string[] {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    // Holds the start for about 3.5 ms per MB. `checkFile` has a worker, for when that hurts.
    const result = database.prepare("PRAGMA quick_check(1)").get()?.quick_check;
    // The line before the last only names the database.
    if (result !== "ok") throw new DamagedDatabase(String(result).split("\n").at(-1) ?? "");
    const tables = database.prepare("SELECT name FROM sqlite_master").all();
    // What a first start left that was cut off, or a file whose -wal is gone.
    if (tables.length === 0) return [];
    if (tables.some(({ name }) => name === "__drizzle_migrations")) return contents(database).names;
    throw new UnusableFile(
      `${file} is from another program: it has no record of ${PRODUCT_NAME}'s changes.`,
    );
  } finally {
    database.close();
  }
}

/** The migrations that a file still needs: all of them when it is missing or empty. */
export function missingIn(
  file: string,
  migrations: readonly StoreMigration[],
): readonly StoreMigration[] {
  const names = hasContent(file) ? readUndone(file, applied) : [];
  const unknown = names.find((name) => !migrations.some((known) => known.name === name));
  if (unknown !== undefined)
    throw new UnusableFile(
      `${file} was last used by a newer version of ${PRODUCT_NAME}: it has the change ${unknown}, which this version doesn't know. Start the newer version again.`,
    );
  return migrations.filter(({ name }) => !names.includes(name));
}

function migrate(database: DatabaseSync, missing: readonly StoreMigration[]): void {
  for (const { name, sql } of missing) {
    database.exec(sql);
    database
      .prepare("INSERT INTO __drizzle_migrations VALUES (?, ?)")
      .run(name, new Date().toISOString());
  }
  if (database.prepare("PRAGMA foreign_key_check").get())
    throw new Error("a row would hang on one that is not there");
}

/** Opens a file for reading and writing and brings it up to this version: all steps, or none. */
export function openAndMigrate(file: string, missing: readonly StoreMigration[]): DatabaseSync {
  // Foreign keys come on after the migrations: with them, a table that is made anew takes the rows
  // of the tables that hang on it along (ON DELETE CASCADE).
  const database = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  try {
    // FULL, where upstream has NORMAL: that can lose the last writes when the power goes, and a hold
    // that the owner has set must not be undone by it. It costs about 2 ms for each write.
    database.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL");
    if (missing.length > 0) inTransaction(database, () => migrate(database, missing));
    // Not before the migrations: it changes the file, and the copy for the next try would be made anew.
    database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
    // Only `ForkStore.write` lifts it, so nothing changes without a message to the windows.
    database.exec("PRAGMA query_only = ON");
    return database;
  } catch (cause) {
    database.close();
    const refusal = new DatabaseRefusal(
      `${file} could not be opened or upgraded: ${errorMessage(cause)}. Nothing in it is lost.`,
    );
    throw Object.assign(refusal, { cause });
  }
}
