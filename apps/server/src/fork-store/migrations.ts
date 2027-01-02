/**
 * The tables of VisualDen's own features (#6). Only entries stand here. A feature adds its tables,
 * with its own word in front of their names (`group_members`, `verify_runs`).
 */

/** Once merged it is never edited, and its number never used again: `migrations.json` has its hash. */
export interface StoreMigration {
  /** Number and name in one, `0002_group_members`. The file records both as this. */
  name: string;
  /** One statement or several. They run in the transaction of the upgrade. */
  sql: string;
}

export const STORE_MIGRATIONS: readonly StoreMigration[] = [
  {
    // The record of the migrations. It is called like upstream's, because the check and the copies
    // of `db/backup.fork.ts` look for that name; drizzle has nothing to do with this file.
    name: "0001_record",
    sql: "CREATE TABLE __drizzle_migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL) STRICT",
  },
];

/** Rows that go when upstream deletes what they hang on. Without an entry they stay for good. */
export interface OwnedRows {
  /** The feature's name in the live message. */
  feature: string;
  /** Upstream archives projects and sessions and never deletes them, so they are not here. */
  parent: "automation" | "runner";
  table: string;
  /** Holds `automations.id` or `runners.id` (not `runner_id`). A row without one (NULL) stays. */
  column: string;
}

export const OWNED_ROWS: readonly OwnedRows[] = [];
