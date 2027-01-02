// Fork (#6): a migration that was merged never changes, because it has run on people's data.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { OWNED_ROWS, STORE_MIGRATIONS } from "../src/fork-store/migrations";
import hashes from "../src/fork-store/migrations.json" with { type: "json" };

it("has the hash of every migration, and its number", () => {
  const now = STORE_MIGRATIONS.map(({ name, sql }) => [
    name,
    createHash("sha256").update(sql).digest("hex"),
  ]);
  // New: copy its line into migrations.json. Changed: put the old text back and add a new one.
  expect(Object.fromEntries(now)).toEqual(hashes);
  for (const [index, { name }] of STORE_MIGRATIONS.entries())
    expect(name).toMatch(new RegExp(`^${String(index + 1).padStart(4, "0")}_[a-z_]+$`));
});

it("runs in one transaction, and has every table that rows are removed from", () => {
  const database = new DatabaseSync(":memory:");
  database.exec("BEGIN");
  for (const { sql } of STORE_MIGRATIONS) {
    database.exec(sql);
    expect(database.isTransaction).toBe(true);
  }
  for (const { table, column } of OWNED_ROWS)
    database.prepare(`SELECT ${column} FROM ${table}`).all();
  database.close();
});
