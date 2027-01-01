import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupFolder, ensureHome, type HomePaths, listCopies } from "@codeden/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findMigrationsDir, openDatabase } from "../../server/src/db/client";
import { openSafely } from "../../server/src/db/safe-start.fork";
import { HELP, parseCli } from "../src/args";
import { runCommand } from "../src/commands";

let root: string;
let paths: HomePaths;
let out: string[];
let errors: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "backup-command-"));
  paths = ensureHome(join(root, "home"));
  out = [];
  errors = [];
  vi.spyOn(console, "log").mockImplementation((line) => void out.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line) => void errors.push(String(line)));
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** `visualden <line> --home <the test's home>`, through the CLI's own dispatch. */
function run(...line: string[]) {
  const args = [...line, "--home", paths.home];
  return runCommand(args, parseCli(args));
}

/** Writes a note through a connection of its own; returns all notes. */
function notes(add?: string): unknown[] {
  const database = new DatabaseSync(paths.db);
  try {
    database.exec("CREATE TABLE IF NOT EXISTS notes (text TEXT)");
    if (add) database.prepare("INSERT INTO notes VALUES (?)").run(add);
    return database
      .prepare("SELECT text FROM notes ORDER BY rowid")
      .all()
      .map((row) => row.text);
  } finally {
    database.close();
  }
}

/** The migrations of the version before this one: all but the last. */
function olderMigrations(): string {
  const all = findMigrationsDir();
  const older = join(root, "older");
  for (const name of readdirSync(all).sort().slice(0, -1))
    cpSync(join(all, name), join(older, name), { recursive: true });
  return older;
}

function migrations(file: string): unknown[] {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database
      .prepare("SELECT name FROM __drizzle_migrations ORDER BY name")
      .all()
      .map((row) => row.name);
  } finally {
    database.close();
  }
}

describe("visualden backup", () => {
  it("is in the help, before the options", () => {
    const [commands, options] = HELP.split("\nOptions:");
    for (const line of ["backup list", "backup now", "backup restore <name>"])
      expect(commands).toContain(`visualden ${line}`);
    expect(options).toBeDefined();
  });

  it("leaves an unknown command unknown, with the help", async () => {
    expect(await run("nonsense")).toBe(2);
    expect(errors.join("\n")).toContain('Unknown command "nonsense".');
    expect(errors.join("\n")).toContain("visualden backup list");
  });

  it.each([
    ["backup"],
    ["backup", "nonsense"],
    ["backup", "restore"],
    ["backup", "list", "more"],
    ["backup", "restore", "one", "two"],
  ])("prints the usage for %s %s %s %s", async (...line) => {
    expect(await run(...line.filter(Boolean))).toBe(2);
    expect(errors).toEqual(["Usage: visualden backup list, now or restore <name>"]);
  });

  it("copies the database by hand and lists the copy", async () => {
    expect(await run("backup", "list")).toBe(0);
    expect(out).toEqual([`No copies in ${backupFolder(paths)} yet.`]);
    expect(await run("backup", "now")).toBe(1);
    expect(errors).toEqual([`There is no database in ${paths.home} yet.`]);
    openDatabase(paths.db).close();

    out.length = 0;
    expect(await run("backup", "now")).toBe(0);
    const [copy] = listCopies(paths);
    expect(copy?.kind).toBe("manual");
    expect(out).toEqual([
      expect.stringContaining(`Copy made: ${join(backupFolder(paths), copy?.name ?? "")} (`),
    ]);

    out.length = 0;
    expect(await run("backup", "list")).toBe(0);
    expect(out).toEqual([
      expect.stringMatching(/^1 copy in .+, \d+ MB:$/),
      expect.stringMatching(/^ {2}\d{4}-\d\d-\d\d \d\d:\d\d {2}\d+ MB {2}by hand {2}manual-/),
    ]);
  });

  it("says in a sentence that a damaged database can't be copied", async () => {
    writeFileSync(paths.db, "no database".repeat(1000));
    expect(await run("backup", "now")).toBe(1);
    expect(errors).toEqual(["The database could not be copied: file is not a database"]);
  });

  it("refuses a name that is no copy", async () => {
    expect(await run("backup", "restore", "../codeden.db")).toBe(1);
    expect(errors).toEqual([
      `There is no copy named ../codeden.db. visualden backup list --home "${paths.home}" shows them.`,
    ]);
  });

  it("takes an empty database for none, so that its -wal stays", async () => {
    writeFileSync(paths.db, "");
    writeFileSync(`${paths.db}-wal`, "the newest rows");
    expect(await run("backup", "now")).toBe(1);
    expect(errors).toEqual([`There is no database in ${paths.home} yet.`]);
    expect(readFileSync(`${paths.db}-wal`, "utf8")).toBe("the newest rows");
  });

  it("refuses to restore while a server holds the home", async () => {
    openDatabase(paths.db).close();
    notes("in the copy");
    await run("backup", "now");
    notes("after the copy");
    const owner = new DatabaseSync(`${paths.db}.owner`);
    owner.exec("BEGIN IMMEDIATE");
    try {
      await expect(run("backup", "restore", listCopies(paths)[0]?.name ?? "")).rejects.toThrow(
        "visualden stop",
      );
    } finally {
      owner.close();
    }
    expect(notes()).toEqual(["in the copy", "after the copy"]);
  });

  it("goes back over an upgrade: the version before starts with the old data", async () => {
    const older = olderMigrations();
    openDatabase(paths.db, older).close();
    notes("old");
    const before = migrations(paths.db);

    (await openSafely(openDatabase, paths, undefined)).close();
    expect(migrations(paths.db).length).toBe(before.length + 1);
    notes("new");
    const [copy] = listCopies(paths);
    expect(copy?.kind).toBe("upgrade");

    out.length = 0;
    expect(await run("backup", "restore", copy?.name ?? "")).toBe(0);
    expect(out).toEqual([
      expect.stringMatching(/^The database is the copy from .+ \(1 minute old\) again\.$/),
      expect.stringMatching(/^The database from before is kept at .+\.$/),
      expect.stringMatching(/^Start VisualDen to go on\. Factories, .+ until you turn them on\.$/),
    ]);
    const aside = out[1]?.slice("The database from before is kept at ".length, -1) ?? "";
    expect(migrations(aside).length).toBe(before.length + 1);

    openDatabase(paths.db, older).close();
    expect(migrations(paths.db)).toEqual(before);
    expect(notes()).toEqual(["old"]);
  });
});
