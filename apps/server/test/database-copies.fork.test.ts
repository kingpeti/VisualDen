import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  type BackupKind,
  CODEDEN_VERSION,
  type DatabaseBackup,
  dateText,
  sizeText,
} from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ageText,
  backupFolder,
  checkFile,
  copyDatabase,
  DamagedDatabase,
  DatabaseRefusal,
  isDamage,
  isDiskError,
  isHeld,
  listCopies,
  makeCopy,
  restoreCommand,
  showProgress,
  whenFree,
} from "../src/db/backup.fork";
import { findMigrationsDir, openDatabase } from "../src/db/client";
import { ensureHome, type HomePaths, homePaths, resolveHome } from "../src/paths";
import { removeTree } from "./support/remove-tree";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});
vi.mock("node:sqlite", async (importOriginal) => {
  const sqlite = await importOriginal<typeof import("node:sqlite")>();
  return { ...sqlite, backup: vi.fn(sqlite.backup) };
});

const MB = 1024 ** 2;
const LAST_MIGRATION = readdirSync(findMigrationsDir()).sort().at(-1) ?? "";

let root: string;
let empty: string;
let paths: HomePaths;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "database-copies-"));
  empty = join(root, "empty.db");
  openDatabase(empty).close();
});
beforeEach(() => {
  paths = ensureHome(mkdtempSync(join(root, "home-")));
  copyFileSync(empty, paths.db);
});
afterEach(() => {
  vi.mocked(backup).mockReset();
  vi.mocked(renameSync).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => removeTree(root));

const files = () => (existsSync(backupFolder(paths)) ? readdirSync(backupFolder(paths)) : []);
const copyFile = (copy: DatabaseBackup) => join(backupFolder(paths), copy.name);
/** An old copy by its name alone. */
function oldCopy(kind: BackupKind, day: number, migration = LAST_MIGRATION, version = "0.1.0") {
  mkdirSync(backupFolder(paths), { recursive: true });
  const name = `${kind}-202601${String(day).padStart(2, "0")}T120000Z-v${version}-${migration}.db`;
  writeFileSync(join(backupFolder(paths), name), "");
  return name;
}

/** More than the 1000 pages that one step copies. Every transaction adds 50 rows. */
function busyDatabase() {
  const connection = new DatabaseSync(paths.db);
  connection.exec("PRAGMA journal_mode = WAL; CREATE TABLE work (value BLOB)");
  const insert = connection.prepare("INSERT INTO work VALUES (randomblob(4000))");
  const write = () => {
    connection.exec("BEGIN");
    for (let i = 0; i < 50; i++) insert.run();
    connection.exec("COMMIT");
  };
  for (let i = 0; i < 100; i++) write();
  return { connection, write };
}

describe("making a copy", () => {
  it("copies whole transactions while the server goes on writing", async () => {
    const { connection, write } = busyDatabase();
    const steps: number[] = [];
    const onProgress = (percent: number) => {
      steps.push(percent);
      write();
    };
    try {
      // Without its own read transaction the copy starts over at every write and never ends.
      const signal = AbortSignal.timeout(15_000);
      const made = await makeCopy(paths, "daily", { signal, onProgress });
      expect(steps[0]).toBeLessThan(100);
      expect(files()).toEqual([made.name]);
      const copy = new DatabaseSync(copyFile(made), { readOnly: true });
      const rows = Number(copy.prepare("SELECT count(*) AS count FROM work").get()?.count);
      copy.close();
      expect(rows).toBe(5000);
      expect(files()).toEqual([made.name]);
    } finally {
      connection.close();
    }
  });

  it("names it after its kind, time, version and last migration, for the owner alone", async () => {
    const now = new Date("2026-12-31T17:05:09.700Z");
    const made = await makeCopy(paths, "manual", { now });
    expect(made).toEqual({
      name: `manual-20261231T170509Z-v${CODEDEN_VERSION}-${LAST_MIGRATION}.db`,
      kind: "manual",
      createdAt: "2026-12-31T17:05:09.000Z",
      version: CODEDEN_VERSION,
      lastMigration: LAST_MIGRATION,
      bytes: statSync(copyFile(made)).size,
    });
    expect(listCopies(paths)).toEqual([made]);
    if (process.platform !== "win32") {
      expect(statSync(copyFile(made)).mode & 0o777).toBe(0o600);
      expect(statSync(backupFolder(paths)).mode & 0o777).toBe(0o700);
    }
  });

  it("names it after the migration that the copy has, not the one from before", async () => {
    // The server upgrades the database while the command line gets ready to copy it.
    const freeBytes = async () => {
      const server = new DatabaseSync(paths.db);
      server.exec(
        "INSERT INTO __drizzle_migrations (hash, created_at, name) VALUES ('', 0, '29990101000000_new')",
      );
      server.close();
      return Number.POSITIVE_INFINITY;
    };
    const made = await makeCopy(paths, "manual", { freeBytes });
    expect(made.lastMigration).toBe("29990101000000_new");
    expect(await checkFile(copyFile(made))).toContain(made.lastMigration);
  });

  it("keeps the newest 3 from upgrades, 7 daily ones and 3 made by hand", async () => {
    const days = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const upgrades = days.map((day) => oldCopy("upgrade", day));
    const daily = days.map((day) => oldCopy("daily", day));
    const manual = days.map((day) => oldCopy("manual", day));
    const made: DatabaseBackup[] = [];
    for (const kind of ["upgrade", "daily", "manual"] as const)
      made.push(await makeCopy(paths, kind));
    expect(files().sort()).toEqual(
      [
        ...made.map((copy) => copy.name),
        ...upgrades.slice(-2),
        ...daily.slice(-6),
        ...manual.slice(-2),
      ].sort(),
    );
  });

  it("keeps the new copy when the clock went back and the old ones look newer", async () => {
    for (const day of [1, 2, 3, 4]) oldCopy("manual", day);
    const made = await makeCopy(paths, "manual", { now: new Date("2020-01-01T00:00:00Z") });
    expect(files()).toContain(made.name);
    expect(files()).toHaveLength(3);
  });

  it("takes one from the future for neither the newest nor today's, and deletes it first", async () => {
    const past = [1, 2, 3, 4, 5, 6].map((day) => oldCopy("daily", day));
    const future = `daily-29990101T120000Z-v0.1.0-${LAST_MIGRATION}.db`;
    writeFileSync(join(backupFolder(paths), future), "");
    expect(listCopies(paths).map((copy) => copy.name)).toEqual([...past.toReversed(), future]);

    const made = await makeCopy(paths, "daily");

    expect(listCopies(paths)[0]).toEqual(made);
    expect(files().sort()).toEqual([...past, made.name].sort());
  });

  it("takes one from a clock that was an hour ahead for the newest", () => {
    oldCopy("daily", 1);
    const at = new Date(Date.now() + 3_600_000).toISOString().replace(/[-:]|\.\d+/g, "");
    const ahead = `upgrade-${at}-v0.1.0-${LAST_MIGRATION}.db`;
    writeFileSync(join(backupFolder(paths), ahead), "");
    expect(listCopies(paths)[0]?.name).toBe(ahead);
  });

  it("leaves other files in the folder alone", async () => {
    oldCopy("daily", 1);
    const foreign = [
      "restored.json",
      "daily.db",
      `weekly-20260101T120000Z-v0.1.0-${LAST_MIGRATION}.db`,
      `daily-20269901T120000Z-v0.1.0-${LAST_MIGRATION}.db`,
    ];
    for (const name of foreign) writeFileSync(join(backupFolder(paths), name), "");
    expect(listCopies(paths)).toHaveLength(1);
    await makeCopy(paths, "daily");
    expect(listCopies(paths)).toHaveLength(2);
    expect(files()).toEqual(expect.arrayContaining(foreign));
  });

  it("knows no copies before the first one", () => {
    expect(listCopies(paths)).toEqual([]);
  });
});

describe("an upgrade that fails and starts again", () => {
  it("copies once, and anew only after the database has changed", async () => {
    const other = oldCopy("upgrade", 1, "20260101000000_older", CODEDEN_VERSION);
    const failing = join(root, "failing");
    cpSync(findMigrationsDir(), failing, { recursive: true });
    mkdirSync(join(failing, "29990101000000_extra"));
    writeFileSync(
      join(failing, "29990101000000_extra", "migration.sql"),
      "CREATE TABLE extra (id INTEGER);\n--> statement-breakpoint\nSELECT * FROM nothing_there;",
    );

    const first = await makeCopy(paths, "upgrade", { now: new Date("2026-02-01T10:00:00Z") });
    // In a process of its own, as a start is: after a failure openDatabase leaves the file open.
    const client = pathToFileURL(join(import.meta.dirname, "../src/db/client.ts")).href;
    const start = `const { openDatabase } = await import(${JSON.stringify(client)});
      openDatabase(${JSON.stringify(paths.db)}, ${JSON.stringify(failing)});`;
    const failed = spawnSync(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "--eval", start],
      { encoding: "utf8" },
    );
    expect(failed.stderr).toContain("nothing_there");
    const second = await makeCopy(paths, "upgrade", { now: new Date("2026-02-01T10:00:10Z") });
    expect(second).toEqual(first);
    expect(backup).toHaveBeenCalledTimes(1);

    // The version from before goes on for a while; its newest row is only in the -wal.
    const older = new DatabaseSync(paths.db);
    older.exec("CREATE TABLE later (id INTEGER)");
    const third = await makeCopy(paths, "upgrade", { now: new Date("2026-02-01T11:00:00Z") });
    older.close();
    expect(third.createdAt).toBe("2026-02-01T11:00:00.000Z");
    // The first may be the only one with its state: the owner can have gone back in between.
    expect(files().sort()).toEqual([other, first.name, third.name].sort());
    const copy = new DatabaseSync(copyFile(third), { readOnly: true });
    expect(copy.prepare("SELECT * FROM later").all()).toEqual([]);
    copy.close();
  });

  it("copies again when the copy of the earlier try is damaged", async () => {
    const first = await makeCopy(paths, "upgrade", { now: new Date("2026-02-01T10:00:00Z") });
    const { mtime } = statSync(copyFile(first));
    writeFileSync(copyFile(first), "no database, though its time is right");
    utimesSync(copyFile(first), mtime, mtime);
    const second = await makeCopy(paths, "upgrade", { now: new Date("2026-02-01T10:00:10Z") });
    expect(second.name).not.toBe(first.name);
    expect(await checkFile(copyFile(second))).toContain(LAST_MIGRATION);
  });

  it("makes a new one each time the owner asks, also twice in a second", async () => {
    const now = new Date("2026-02-01T10:00:00.100Z");
    const first = await makeCopy(paths, "manual", { now });
    const second = await makeCopy(paths, "manual", { now });
    expect(listCopies(paths)).toEqual([second, first]);
  });
});

describe("a copy that can't be made", () => {
  const sqliteError = (errcode: number, message: string) =>
    Object.assign(new Error(message), { code: "ERR_SQLITE_ERROR", errcode });

  it("is refused when the database is damaged, and the older copies stay", async () => {
    const good = await makeCopy(paths, "daily", { now: new Date("2026-02-01T10:00:00Z") });
    const database = new DatabaseSync(paths.db);
    const table = database.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'projects'");
    const page = Number(table.get()?.rootpage);
    database.close();
    // One page: the database opens and tells its migrations, only the check finds it.
    const bytes = readFileSync(paths.db);
    writeFileSync(paths.db, bytes.fill(7, (page - 1) * 4096, page * 4096));
    await expect(makeCopy(paths, "daily")).rejects.toThrow(DamagedDatabase);
    writeFileSync(paths.db, bytes.fill(7));
    await expect(makeCopy(paths, "daily")).rejects.toThrow(DamagedDatabase);
    expect(files()).toEqual([good.name]);
  });

  it("is refused when it was cut off, though SQLite's check passes", async () => {
    vi.mocked(backup).mockResolvedValueOnce(0);
    await expect(makeCopy(paths, "daily")).rejects.toThrow(DamagedDatabase);
    expect(files()).toEqual([]);
  });

  it("says how much space it needs", async () => {
    const connection = new DatabaseSync(paths.db);
    connection.exec("PRAGMA journal_mode = WAL; CREATE TABLE work (value BLOB)");
    connection.exec("INSERT INTO work VALUES (randomblob(3000000))");
    const pages = connection.prepare("PRAGMA page_count").get()?.page_count;
    // Most of it is still in the -wal, which the file's own size doesn't show.
    const bytes = Number(pages) * 4096;
    expect(statSync(paths.db).size).toBeLessThan(bytes);
    const needed = 2 * bytes + 64 * MB;
    try {
      await expect(
        makeCopy(paths, "upgrade", { freeBytes: async () => needed - 10 * MB }),
      ).rejects.toThrow(
        `It needs ${Math.ceil(needed / MB)} MB of free space on the disk of ${paths.home}, and ${Math.floor(needed / MB) - 10} MB are free. Free at least 10 MB, then try again.`,
      );
      expect(files()).toEqual([]);
      await makeCopy(paths, "upgrade", { freeBytes: async () => needed });
    } finally {
      connection.close();
    }
  });

  it("goes on when the disk doesn't say what is free, and leaves nothing if it is full", async () => {
    const freeBytes = () => Promise.reject(new Error("not supported"));
    vi.mocked(backup).mockImplementationOnce(async (_source, target) => {
      writeFileSync(String(target), "half a copy");
      writeFileSync(`${target}-journal`, "its journal");
      throw sqliteError(13, "database or disk is full");
    });
    const refused = makeCopy(paths, "manual", { freeBytes });
    await expect(refused).rejects.toThrow(DatabaseRefusal);
    await expect(refused).rejects.toThrow(`The disk of ${backupFolder(paths)} is full, or`);
    expect(files()).toEqual([]);
    await makeCopy(paths, "manual", { freeBytes });
    expect(files()).toHaveLength(1);
  });

  it("stops in the middle and leaves nothing", async () => {
    busyDatabase().connection.close();
    const stop = new AbortController();
    const seen: number[] = [];
    const onProgress = (percent: number) => {
      seen.push(percent);
      stop.abort(new Error("the server stops"));
    };
    await expect(makeCopy(paths, "daily", { onProgress, signal: stop.signal })).rejects.toThrow(
      "the server stops",
    );
    expect(seen).toHaveLength(1);
    expect(files()).toEqual([]);

    await expect(checkFile(paths.db, stop.signal)).rejects.toThrow("the server stops");
    const later = new AbortController();
    const check = checkFile(paths.db, later.signal);
    later.abort();
    await expect(check).rejects.toThrow("aborted");
  });

  it("deletes what a dead process left, and nothing of a live one", async () => {
    const { pid: dead } = spawnSync(process.execPath, ["-e", ""]);
    oldCopy("daily", 1);
    const left = [`copy.${dead}.tmp`, `copy.${dead}.tmp-journal`, `copy.${process.pid}.tmp`];
    const live = `copy.${process.ppid}.tmp`;
    for (const name of [...left, live]) writeFileSync(join(backupFolder(paths), name), "");
    await makeCopy(paths, "daily");
    expect(files().filter((name) => name.startsWith("copy."))).toEqual([live]);
  });

  it("tries again while another program holds the database, then names the file", async () => {
    const holder = new DatabaseSync(paths.db);
    holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN IMMEDIATE; CREATE TABLE held (id INTEGER)");
    holder.exec("COMMIT");
    try {
      const refusal = await makeCopy(paths, "daily").catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(DatabaseRefusal);
      expect([isDamage(refusal), isDiskError(refusal), isHeld(refusal)]).toEqual([
        false,
        false,
        true,
      ]);
      expect(refusal).toMatchObject({
        status: 409,
        message: `${paths.db} can't be opened (database is locked). Another program may hold it, such as a virus scanner or a backup, or your user has no rights to it. Wait or close that program, then try again.`,
        cause: { errcode: 5 },
      });
      const later = makeCopy(paths, "daily");
      setTimeout(() => holder.close(), 300);
      await later;
      expect(files()).toHaveLength(1);
    } finally {
      if (holder.isOpen) holder.close();
    }
  });

  it("tries again when the new file is held for a moment", async () => {
    vi.mocked(backup).mockRejectedValueOnce(sqliteError(0, "not an error"));
    await makeCopy(paths, "daily");
    expect(files()).toHaveLength(1);
  });

  it("tries again when the finished copy is held for a moment", async () => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    });
    const made = await makeCopy(paths, "daily");
    expect(files()).toEqual([made.name]);
  });

  it("names the database, not the new file, when the disk can't read it", async () => {
    vi.mocked(backup).mockRejectedValue(sqliteError(266, "disk I/O error"));
    const refusal = await makeCopy(paths, "daily").catch((error: unknown) => error);
    expect(String(refusal)).toContain(`${paths.db} can't be opened (disk I/O error).`);
    expect([isDamage(refusal), isDiskError(refusal), isHeld(refusal)]).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("doesn't repeat other errors", async () => {
    const run = vi.fn(() => {
      throw new Error("something else");
    });
    await expect(whenFree(run, paths.db)).rejects.toThrow("something else");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("copyDatabase", () => {
  it("sets the mark in the copy only", async () => {
    const target = join(paths.home, "marked.db");
    const { names } = await copyDatabase({ from: paths.db, to: target, mark: 1 });
    expect(names).toEqual(await checkFile(paths.db));
    const marks = [paths.db, target].map((file) => {
      const database = new DatabaseSync(file, { readOnly: true });
      const mark = database.prepare("PRAGMA user_version").get()?.user_version;
      database.close();
      return mark;
    });
    expect(marks).toEqual([0, 1]);
  });

  it("never writes over a file that is there", async () => {
    const target = join(paths.home, "taken.db");
    writeFileSync(target, "the owner's");
    await expect(copyDatabase({ from: paths.db, to: target })).rejects.toThrow("EEXIST");
    expect(readFileSync(target, "utf8")).toBe("the owner's");
  });

  it("finds damage under drizzle's own error", () => {
    const cause = Object.assign(new Error("malformed"), { errcode: 267 });
    expect(isDamage(new Error("Failed query", { cause }))).toBe(true);
    expect(isDamage(new Error("Failed query"))).toBe(false);
  });
});

describe("texts", () => {
  it.each([
    ["2026-12-31T11:59:50Z", "1 minute old"],
    ["2026-12-31T11:48:00Z", "12 minutes old"],
    ["2026-12-31T10:30:00Z", "1 hour old"],
    ["2026-12-29T12:00:01Z", "47 hours old"],
    ["2026-12-29T12:00:00Z", "2 days old"],
    ["2027-01-02T12:00:00Z", "dated later than this computer's clock"],
  ])("says how old %s is: %s", (from, text) => {
    expect(ageText(from, new Date("2026-12-31T12:00:00Z"))).toBe(text);
  });

  it("shows local time", () => {
    expect(dateText(new Date(2026, 11, 31, 8, 5, 59).toISOString())).toBe("2026-12-31 08:05");
  });

  it.each([
    [1000, "1 MB"],
    [308 * MB, "308 MB"],
    [1023.9 * MB, "1.0 GB"],
    [1229 * MB, "1.2 GB"],
  ])("writes %d bytes as %s", (bytes, text) => {
    expect(sizeText(bytes)).toBe(text);
  });

  it("prints every further 10% of a big copy", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const small = showProgress(99 * MB);
    const big = showProgress(100 * MB);
    for (const percent of [3, 10, 11, 35, 39]) {
      small(percent);
      big(percent);
    }
    expect(log.mock.calls).toEqual([["Copying the database: 10%"], ["Copying the database: 30%"]]);
  });

  it("leaves the home out of the command only when no variable can change it", () => {
    const inHome = (home: string) => `visualden backup restore a.db --home "${home}"`;
    vi.stubEnv("CODEDEN_HOME", "");
    const usual = homePaths(resolveHome());
    expect(restoreCommand(usual, "a.db")).toBe("visualden backup restore a.db");
    expect(restoreCommand(paths, "a.db")).toBe(inHome(paths.home));
    // The terminal may not have the variable of the server.
    vi.stubEnv("CODEDEN_HOME", paths.home);
    expect(restoreCommand(paths, "a.db")).toBe(inHome(paths.home));
    expect(restoreCommand(usual, "a.db")).toBe(inHome(usual.home));
  });

  it.skipIf(process.platform === "win32")("writes the home so that a shell reads it back", () => {
    const home = '/tmp/$HOME `id` "a" \\ b';
    const command = restoreCommand({ ...paths, home }, "a.db");
    const shell = spawnSync("sh", ["-c", `set -- ${command}; printf %s "$6"`], {
      encoding: "utf8",
    });
    expect(shell.stdout).toBe(home);
  });
});
