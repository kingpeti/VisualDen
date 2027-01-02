// Fork (#6): VisualDen's own data in the copies of the database. Two small databases, without a server.
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DatabaseBackup } from "@codeden/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backupFolder,
  changedAt,
  isStoreCopied,
  listCopies,
  makeCopy,
  storeCopies,
} from "../src/db/backup.fork";
import { readRestored, restoreCopy, restoreStore } from "../src/db/restore.fork";
import { prepareStore } from "../src/fork-store";
import type { StoreMigration } from "../src/fork-store/migrations";
import { openStore } from "../src/fork-store/start";
import { ensureHome, type HomePaths } from "../src/paths";
import { storeFile } from "../src/paths.fork";
import { SettingsStore } from "../src/settings-store";
import { removeTree } from "./support/remove-tree";

/** `held` names a file that another program has open: it can't be read or renamed. */
const power = vi.hoisted(() => ({ renamesLeft: Number.POSITIVE_INFINITY, held: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const needPower = () => {
    if (power.renamesLeft <= 0) throw new Error("power cut");
  };
  const needFree = (file: unknown) => {
    if (power.held && String(file).endsWith(power.held))
      throw Object.assign(new Error("held"), { code: "EBUSY" });
  };
  return {
    ...fs,
    readFileSync: (...file: Parameters<typeof fs.readFileSync>) => {
      needFree(file[0]);
      return fs.readFileSync(...file);
    },
    renameSync: (...files: Parameters<typeof fs.renameSync>) => {
      needPower();
      needFree(files[0]);
      power.renamesLeft--;
      fs.renameSync(...files);
    },
    rmSync: (...file: Parameters<typeof fs.rmSync>) => {
      needPower();
      fs.rmSync(...file);
    },
  };
});

/** What SQLite says when it opens this file. */
const broken = vi.hoisted(() => ({ file: "", errcode: 0 }));
vi.mock("node:sqlite", async (importOriginal) => {
  const sqlite = await importOriginal<typeof import("node:sqlite")>();
  return {
    ...sqlite,
    DatabaseSync: class extends sqlite.DatabaseSync {
      constructor(...given: ConstructorParameters<typeof sqlite.DatabaseSync>) {
        if (broken.file && given[0] === broken.file)
          throw Object.assign(new Error("as the test says"), { errcode: broken.errcode });
        super(...given);
      }
    },
  };
});

const lists = vi.hoisted((): { migrations: StoreMigration[] } => ({ migrations: [] }));
vi.mock("../src/fork-store/migrations", () => ({
  STORE_MIGRATIONS: lists.migrations,
  OWNED_ROWS: [],
}));

const RECORD = "CREATE TABLE __drizzle_migrations (name TEXT PRIMARY KEY, at TEXT) STRICT";
const ROWS = "CREATE TABLE rows (value TEXT) STRICT";

let root: string;
let paths: HomePaths;
let connections: DatabaseSync[] = [];

const connect = (file: string) => {
  const database = new DatabaseSync(file);
  // OFF, or the disk decides how many writes fall into a copy.
  database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF");
  connections.push(database);
  return database;
};
function create(file: string, migration: string): DatabaseSync {
  const database = connect(file);
  database.exec(`${RECORD}; ${ROWS}`);
  database.prepare("INSERT INTO __drizzle_migrations VALUES (?, '')").run(migration);
  return database;
}
/** Both databases say which state they are of. The second write is only in the -wal. */
const addRow = (value: string, files = [paths.db, storeFile(paths)]) => {
  for (const file of files) {
    const database = new DatabaseSync(file);
    database.prepare("INSERT INTO rows VALUES (?)").run(value);
    database.close();
  }
};
const rowsOf = (file: string): unknown[] => {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    return database
      .prepare("SELECT value FROM rows ORDER BY rowid")
      .all()
      .map(({ value }) => value);
  } finally {
    database.close();
  }
};
const closeAll = () => {
  for (const database of connections) if (database.isOpen) database.close();
  connections = [];
};
const day = (number: number) => new Date(Date.UTC(2026, 10, number));
const asides = (database: "codeden" | "visualden") =>
  readdirSync(paths.home)
    .filter((name) => new RegExp(`^${database}\\.db\\.damaged-\\w+$`).test(name))
    .map((name) => join(paths.home, name));

function newHome(): void {
  paths = ensureHome(mkdtempSync(join(root, "home-")));
  create(paths.db, "20261107084614_init").close();
  create(storeFile(paths), "0001_record").close();
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fork-store-copies-"));
});
beforeEach(() => {
  lists.migrations.splice(0, Number.POSITIVE_INFINITY, { name: "0001_record", sql: RECORD });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  newHome();
});
afterEach(() => {
  power.renamesLeft = Number.POSITIVE_INFINITY;
  power.held = "";
  broken.file = "";
  closeAll();
  vi.restoreAllMocks();
});
afterAll(() => removeTree(root));

describe("a copy", () => {
  it("has both files, and its bytes are those of both", async () => {
    const copy = await makeCopy(paths, "manual");
    const [half] = storeCopies(paths);
    expect(readdirSync(backupFolder(paths)).sort()).toEqual([copy.name, half?.name].sort());
    expect(half?.name).toBe(copy.name.replace(/\.db$/, ".visualden.db"));
    const main = statSync(join(backupFolder(paths), copy.name)).size;
    expect(copy.bytes).toBe(main + (half?.bytes ?? 0));
  });

  it("holds the same moment of both while the server writes", async () => {
    // Big enough for some hundred writes during each copy.
    for (const file of [paths.db, storeFile(paths)]) {
      const database = connect(file);
      database.exec("CREATE TABLE ballast (value BLOB)");
      const insert = database.prepare("INSERT INTO ballast VALUES (randomblob(1000000))");
      for (let i = 0; i < 20; i++) insert.run();
      database.close();
    }
    const main = connect(paths.db);
    const store = connect(storeFile(paths));
    let written = 0;
    const write = () => {
      written++;
      main.prepare("INSERT INTO rows VALUES (?)").run(`row ${written}`);
      store.prepare("INSERT INTO rows VALUES (?)").run(`row ${written}`);
    };
    const timer = setInterval(write, 1);
    const moments: number[] = [];
    try {
      for (let round = 0; round < 4; round++) {
        const before = written;
        const { name } = await makeCopy(paths, "manual", { now: day(round + 1) });
        const of = (file: string) => rowsOf(join(backupFolder(paths), file));
        const copied = of(name);
        expect(of(name.replace(/\.db$/, ".visualden.db"))).toEqual(copied);
        moments.push(written - before);
        rmSync(join(backupFolder(paths), name));
      }
    } finally {
      clearInterval(timer);
    }
    expect(Math.min(...moments)).toBeGreaterThan(5);
  });

  it("is made without the store when that is damaged, and tells it", async () => {
    writeFileSync(storeFile(paths), randomBytes(20_000));
    const onStoreLeftOut = vi.fn();
    await makeCopy(paths, "daily", { onStoreLeftOut });
    expect(onStoreLeftOut).toHaveBeenCalledOnce();
    expect(storeCopies(paths)).toEqual([]);
    expect(readdirSync(backupFolder(paths))).toHaveLength(1);
  });

  it("is made without the store when only codeden.db has room", async () => {
    const needed = 64 * 1024 ** 2 + 2 * statSync(paths.db).size;
    addRow("x".repeat(100_000), [storeFile(paths)]);
    const onStoreLeftOut = vi.fn();
    const withFree = (bytes: number, number: number) =>
      makeCopy(paths, "daily", { now: day(number), freeBytes: async () => bytes, onStoreLeftOut });
    await expect(withFree(needed - 1, 1)).rejects.toThrow("Free at least 1 MB");
    expect(onStoreLeftOut).not.toHaveBeenCalled();
    await withFree(needed, 1);
    expect(storeCopies(paths)).toEqual([]);
    expect(String(onStoreLeftOut.mock.calls[0]?.[0])).toContain("Free at least 1 MB");
    await withFree(needed + 2 * statSync(storeFile(paths)).size, 2);
    expect(storeCopies(paths)).toHaveLength(1);
  });

  it("from an earlier try of an upgrade gets the store only when that has room now", async () => {
    addRow("x".repeat(100_000), [storeFile(paths)]);
    let free = 64 * 1024 ** 2 + 2 * statSync(paths.db).size;
    const freeBytes = async () => free;
    for (const number of [1, 2]) await makeCopy(paths, "upgrade", { now: day(number), freeBytes });
    expect(listCopies(paths)).toHaveLength(1);
    expect(storeCopies(paths)).toEqual([]);
    free *= 2;
    await makeCopy(paths, "upgrade", { now: day(3), freeBytes });
    expect(listCopies(paths)).toHaveLength(1);
    expect(storeCopies(paths)).toHaveLength(1);
  });

  it("is made without the store when that can't get its name, and leaves no rest", async () => {
    power.held = ".tmp.visualden.db";
    const { name } = await makeCopy(paths, "manual");
    expect(readdirSync(backupFolder(paths))).toEqual([name]);
  });

  it("that can't be made leaves nothing behind", async () => {
    writeFileSync(paths.db, randomBytes(20_000));
    await expect(makeCopy(paths, "daily")).rejects.toThrow();
    expect(readdirSync(backupFolder(paths))).toEqual([]);
  });

  it("stops with both files when the server stops", async () => {
    const stopping = new AbortController();
    const { signal } = stopping;
    const freeBytes = async () => {
      setImmediate(() => stopping.abort());
      return Number.POSITIVE_INFINITY;
    };
    await expect(makeCopy(paths, "daily", { signal, freeBytes })).rejects.toThrow("aborted");
    expect(readdirSync(backupFolder(paths))).toEqual([]);
  });

  it("leaves no file of the store alone when codeden.db's can't get its name", async () => {
    power.held = ".tmp";
    await expect(makeCopy(paths, "upgrade")).rejects.toThrow("can't be opened (held)");
    expect(storeCopies(paths)).toEqual([]);
  });

  it("keeps the last good state of the store, and only that one without its database", async () => {
    await makeCopy(paths, "daily", { now: day(1) });
    addRow("the last good state");
    await makeCopy(paths, "daily", { now: day(2) });
    writeFileSync(storeFile(paths), randomBytes(20_000));
    for (let number = 3; number < 14; number++)
      await makeCopy(paths, "daily", { now: day(number) });
    expect(listCopies(paths)).toHaveLength(7);
    const halves = storeCopies(paths);
    expect(halves).toHaveLength(1);
    const good = join(backupFolder(paths), halves[0]?.name ?? "");
    expect(rowsOf(good)).toEqual(["the last good state"]);

    // A newer one that went bad afterwards is none.
    writeFileSync(good.replace("20261102", "20261105"), randomBytes(9000));
    await makeCopy(paths, "daily", { now: day(14) });
    expect(existsSync(good)).toBe(true);
  });
});

it("a copy leaves alone what another process has just named", async () => {
  const halfOf = (name: string) =>
    join(backupFolder(paths), name.replace(/\.db$/, ".visualden.db"));
  const other = await makeCopy(paths, "manual", { now: day(1) });
  const main = join(backupFolder(paths), other.name);
  // The parent process is alive, and its first file doesn't have its name yet.
  const temporary = join(backupFolder(paths), `copy.${process.ppid}.tmp`);
  renameSync(main, temporary);
  await makeCopy(paths, "daily", { now: day(2) });
  expect(existsSync(halfOf(other.name))).toBe(true);
  rmSync(temporary);
  await makeCopy(paths, "daily", { now: day(3) });
  expect(existsSync(halfOf(other.name))).toBe(false);
});

describe("before this version changes the store", () => {
  const BROKEN = { name: "0002_broken", sql: "INSERT INTO nowhere VALUES (1)" };

  it("one copy serves all tries, whatever happens to codeden.db in between", async () => {
    lists.migrations.push(BROKEN);
    // As in a copy that was put back.
    connect(storeFile(paths)).exec("PRAGMA journal_mode = DELETE");
    closeAll();
    const before = readFileSync(storeFile(paths));
    for (let number = 1; number < 6; number++) {
      await prepareStore(paths, { now: day(number) });
      const opened = openStore(paths);
      expect(opened).toMatchObject({ needsCopy: false });
      expect("reason" in opened && opened.reason).toContain("no such table: nowhere");
      addRow(`start ${number}`, [paths.db]);
    }
    expect(listCopies(paths)).toHaveLength(1);
    expect(readFileSync(storeFile(paths)).equals(before)).toBe(true);
  });

  it("nothing changes it without a copy, and the reason says why there is none", async () => {
    lists.migrations.push({ name: "0002_more", sql: "CREATE TABLE more (id)" });
    await prepareStore(paths, { freeBytes: () => Promise.resolve(1000) });
    const opened = openStore(paths);
    expect(opened).toMatchObject({ needsCopy: false });
    expect("reason" in opened && opened.reason).toMatch(
      /could not be copied first\. It needs 65 MB/,
    );
    await prepareStore(paths);
    const database = openStore(paths);
    expect(database).toBeInstanceOf(DatabaseSync);
    connections.push(database as DatabaseSync);
    expect(await isStoreCopied(paths)).toBe(false);
  });

  it.each(["missing", "damaged"])(
    "the earlier copy gets the store when that is %s in it",
    async (harm) => {
      const { name } = await makeCopy(paths, "upgrade", { now: day(1) });
      const half = join(backupFolder(paths), storeCopies(paths)[0]?.name ?? "");
      const spoil = () => {
        rmSync(half);
        if (harm === "missing") return;
        const changed = changedAt(storeFile(paths));
        writeFileSync(half, randomBytes(9000));
        utimesSync(half, changed, changed);
      };
      spoil();
      const again = await makeCopy(paths, "upgrade", { now: day(2) });
      expect(listCopies(paths)).toEqual([again]);
      expect(rowsOf(half)).toEqual([]);

      spoil();
      expect(await isStoreCopied(paths)).toBe(false);

      lists.migrations.push({ name: "0002_more", sql: "CREATE TABLE more (id)" });
      await prepareStore(paths, { now: day(2) });
      const database = openStore(paths);
      expect(database).toBeInstanceOf(DatabaseSync);
      connections.push(database as DatabaseSync);
      expect(listCopies(paths).map((copy) => copy.name)).toEqual([name]);
      expect(rowsOf(half)).toEqual([]);
    },
  );

  it("names a copy when the disk can't read the store", async () => {
    Object.assign(broken, { file: storeFile(paths), errcode: 10 });
    await prepareStore(paths);
    expect(openStore(paths)).toMatchObject({ needsCopy: true });
  });

  it("a table that is made anew keeps the rows that hang on it", async () => {
    lists.migrations.push(
      {
        name: "0002_group",
        sql: `CREATE TABLE group_all (id TEXT PRIMARY KEY);
              CREATE TABLE group_members (group_id TEXT REFERENCES group_all (id) ON DELETE CASCADE);
              INSERT INTO group_all VALUES ('a'); INSERT INTO group_members VALUES ('a')`,
      },
      {
        name: "0003_group_name",
        sql: `CREATE TABLE new_group (id TEXT PRIMARY KEY, name TEXT);
              INSERT INTO new_group SELECT id, '' FROM group_all;
              DROP TABLE group_all; ALTER TABLE new_group RENAME TO group_all`,
      },
    );
    await prepareStore(paths);
    const database = openStore(paths) as DatabaseSync;
    connections.push(database);
    expect(database.prepare("SELECT * FROM group_members").all()).toHaveLength(1);
    expect(database.prepare("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
    expect(database.prepare("PRAGMA synchronous").get()?.synchronous).toBe(2);
  });
});

describe("a restore", () => {
  /** A copy, and newer databases whose last rows are only in their -wal, as after a crash. */
  async function copyAndCrash() {
    addRow("copied");
    const copy = await makeCopy(paths, "manual", { now: day(1) });
    for (const file of [paths.db, storeFile(paths)]) {
      addRow("newest", [file]);
      const database = connect(file);
      database.prepare("INSERT INTO rows VALUES ('in the -wal')").run();
      const wal = readFileSync(`${file}-wal`);
      const main = readFileSync(file);
      database.close();
      writeFileSync(file, main);
      writeFileSync(`${file}-wal`, wal);
    }
    return copy;
  }
  const attempt = (copy: DatabaseBackup, renames: number, at: Date) => {
    power.renamesLeft = renames;
    return restoreCopy(paths, copy.name, { now: at })
      .then(
        () => "done",
        () => "cut",
      )
      .finally(() => {
        power.renamesLeft = Number.POSITIVE_INFINITY;
      });
  };
  const NEWEST = ["copied", "newest", "in the -wal"];
  /** Making a home takes longer than the restore, so each cut gets a copy of one. */
  const useCopyOf = ({ home }: HomePaths) => {
    paths = ensureHome(mkdtempSync(join(root, "home-")));
    cpSync(home, paths.home, { recursive: true });
  };
  /** Both databases are those of the copy, and the ones from before are in one piece. */
  const expectRestored = (isMissing: boolean) => {
    expect([paths.db, storeFile(paths)].map(rowsOf)).toEqual([["copied"], ["copied"]]);
    // Each with what was only in its -wal, and known to the clean-up.
    const [before, ...extra] = asides("visualden").sort();
    expect(rowsOf(before ?? "")).toEqual(NEWEST);
    expect(readRestored(paths)?.storeAside).toBe(before);
    // The copy that the try before had already put there.
    for (const file of extra) expect(rowsOf(file)).toEqual(["copied"]);
    if (!isMissing) expect(asides("codeden").map(rowsOf)).toEqual([NEWEST]);
  };

  it.each([false, true])(
    "ends with two files of one moment wherever the power goes, twice (codeden.db missing: %s)",
    async (isMissing) => {
      const copy = await copyAndCrash();
      if (isMissing) for (const suffix of ["", "-wal"]) rmSync(paths.db + suffix, { force: true });
      const crashed = paths;
      let cuts = 0;
      for (let first = 1, outcome = "cut"; outcome === "cut"; first++) {
        for (let second = 1, again = "cut"; again === "cut"; second++) {
          useCopyOf(crashed);
          outcome = await attempt(copy, first, day(2));
          if (outcome === "done") break;
          // As long as nothing was moved, nobody has to repeat it.
          if (existsSync(paths.db)) {
            expect([paths.db, storeFile(paths)].map(rowsOf)).toEqual([NEWEST, NEWEST]);
            break;
          }
          again = await attempt(copy, second, day(3));
          if (again === "cut") expect(await attempt(copy, 99, day(4))).toBe("done");
          cuts++;
          expectRestored(isMissing);
        }
      }
      expect(cuts).toBeGreaterThan(10);
    },
    300_000,
  );

  it("of a copy without the store brings back what a cut-off restore had set aside", async () => {
    const older = await makeCopy(paths, "manual", { now: day(1) });
    rmSync(join(backupFolder(paths), storeCopies(paths)[0]?.name ?? ""));
    const copy = await copyAndCrash();
    const crashed = paths;
    let cuts = 0;
    for (let first = 1, outcome = "cut"; outcome === "cut"; first++) {
      for (let second = 1, again = "cut"; again === "cut"; second++) {
        useCopyOf(crashed);
        outcome = await attempt(copy, first, day(2));
        if (outcome === "done" || existsSync(paths.db)) break;
        again = await attempt(older, second, day(3));
        if (again === "cut") expect(await attempt(older, 99, day(4))).toBe("done");
        cuts++;
        expect([paths.db, storeFile(paths)].map(rowsOf)).toEqual([[], NEWEST]);
        expect(readRestored(paths)?.storeAside).toBeUndefined();
      }
    }
    expect(cuts).toBeGreaterThan(10);
  }, 300_000);

  const isMissing = "(codeden.db missing: %s)";
  it.each([false, true])(
    `of a copy without the store takes away the one that came with a cut-off restore ${isMissing}`,
    async (isMainMissing) => {
      const older = await makeCopy(paths, "manual", { now: day(1) });
      rmSync(join(backupFolder(paths), storeCopies(paths)[0]?.name ?? ""));
      const copy = await copyAndCrash();
      for (const file of isMainMissing ? [storeFile(paths), paths.db] : [storeFile(paths)])
        for (const suffix of ["", "-wal"]) rmSync(file + suffix, { force: true });
      const crashed = paths;
      let renames = 0;
      do {
        useCopyOf(crashed);
        await attempt(copy, ++renames, day(2));
      } while (!existsSync(storeFile(paths)));
      expect(existsSync(paths.db)).toBe(false);

      // Also when the same restore is tried again and cut off a second time.
      let second = 0;
      while ((await attempt(copy, second, day(3))) === "cut") {
        expect(await attempt(older, 99, day(4))).toBe("done");
        expect(rowsOf(paths.db)).toEqual([]);
        expect(existsSync(storeFile(paths))).toBe(false);
        useCopyOf(crashed);
        await attempt(copy, renames, day(2));
        second++;
      }
      expect(second).toBeGreaterThan(1);
    },
  );

  it("of the store alone is refused while one of both is cut off", async () => {
    const copy = await copyAndCrash();
    const name = storeCopies(paths)[0]?.name ?? "";
    for (let renames = 1; existsSync(paths.db); renames++) await attempt(copy, renames, day(2));
    const before = readdirSync(paths.home);
    await expect(restoreStore(paths, name)).rejects.toThrow("The last restore did not finish.");
    expect(readdirSync(paths.home)).toEqual(before);
    expect(await attempt(copy, 99, day(3))).toBe("done");
    await restoreStore(paths, name);
  });

  it("is refused while the note about the last one is held, and leaves nothing behind", async () => {
    const { name } = await makeCopy(paths, "manual");
    const note = join(backupFolder(paths), "restored.json");
    writeFileSync(note, "{}");
    power.held = "restored.json";
    await expect(restoreCopy(paths, name)).rejects.toThrow("Another program may hold it");
    expect(readdirSync(paths.home).filter((file) => file.includes("restoring"))).toEqual([]);
  });

  it("waits for a copy of the store that is held, but not for one that the disk can't read", async () => {
    addRow("copied");
    const { name } = await makeCopy(paths, "manual");
    addRow("newer");
    const file = join(backupFolder(paths), storeCopies(paths)[0]?.name ?? "");
    Object.assign(broken, { file, errcode: 5 });
    await expect(restoreCopy(paths, name)).rejects.toThrow("Another program may hold it");
    expect([paths.db, storeFile(paths)].map(rowsOf)).toEqual([
      ["copied", "newer"],
      ["copied", "newer"],
    ]);
    broken.errcode = 10;
    await restoreCopy(paths, name);
    expect([paths.db, storeFile(paths)].map(rowsOf)).toEqual([["copied"], ["copied", "newer"]]);
  });

  it("without the store in the copy, or with a damaged one, leaves the store alone", async () => {
    const write = (content: string | Buffer) => (file: string) => writeFileSync(file, content);
    for (const harm of [rmSync, write(randomBytes(9000)), write("")]) {
      newHome();
      const { name } = await makeCopy(paths, "manual");
      harm(join(backupFolder(paths), storeCopies(paths)[0]?.name ?? ""));
      addRow("newer");
      const before = readFileSync(storeFile(paths));
      const restored = await restoreCopy(paths, name);
      expect(restored.storeAside).toBeUndefined();
      expect(rowsOf(paths.db)).toEqual([]);
      expect(readFileSync(storeFile(paths)).equals(before)).toBe(true);
    }
  });

  it("of a copy without the store doesn't even look at the store", async () => {
    const { name } = await makeCopy(paths, "manual");
    rmSync(join(backupFolder(paths), storeCopies(paths)[0]?.name ?? ""));
    addRow("newer");
    const store = storeFile(paths);
    rmSync(store);
    // A link to itself: every look at it fails.
    symlinkSync(store, store, "junction");
    await restoreCopy(paths, name);
    expect(rowsOf(paths.db)).toEqual([]);
  });

  it("of the store alone says what to do when it can't be undone", async () => {
    await makeCopy(paths, "manual");
    const [copy] = storeCopies(paths);
    const files = { renamesLeft: 0, held: "" };
    const texts: string[] = [];
    for (let renames = 1; renames < 6; renames++) {
      Object.assign(power, files, { renamesLeft: renames });
      await restoreStore(paths, copy?.name ?? "").catch((error) => texts.push(String(error)));
    }
    expect(texts.at(-1)).toMatch(
      /The restore did not finish .+ The file from before is .+visualden\.db\.damaged-\w+\. Run the same command again\./,
    );
  });

  it("of the store alone leaves codeden.db as it is and turns the switches off", async () => {
    await makeCopy(paths, "manual");
    addRow("newer");
    const settings = () => new SettingsStore(paths.settings).get();
    new SettingsStore(paths.settings).update({ automations: { enabled: true } });
    const before = readFileSync(paths.db);
    const { aside } = await restoreStore(paths, storeCopies(paths)[0]?.name ?? "");
    expect(readFileSync(paths.db).equals(before)).toBe(true);
    expect(rowsOf(storeFile(paths))).toEqual([]);
    expect(rowsOf(aside ?? "")).toEqual(["newer"]);
    expect(settings().automations.enabled).toBe(false);
    expect(settings().factory.killSwitch).toBe(true);
    await expect(restoreStore(paths, "../codeden.db")).rejects.toThrow("There is no copy named");
  });

  it("of the store alone that was cut off is offered again at the start", async () => {
    await makeCopy(paths, "manual");
    addRow("newer");
    // The first ones are those of settings.json.
    for (let renames = 1; existsSync(storeFile(paths)); renames++) {
      power.renamesLeft = renames;
      await restoreStore(paths, storeCopies(paths)[0]?.name ?? "").catch(() => {});
      power.renamesLeft = Number.POSITIVE_INFINITY;
    }
    expect(existsSync(storeFile(paths))).toBe(false);
    await prepareStore(paths);
    expect(openStore(paths)).toMatchObject({ needsCopy: true });
    expect(existsSync(storeFile(paths))).toBe(false);
  });
});

it("an older copy put back before the same upgrade is copied anew", async () => {
  lists.migrations.push({ name: "0002_more", sql: "CREATE TABLE more (id)" });
  for (const number of [1, 2]) {
    await prepareStore(paths, { now: day(number) });
    const database = openStore(paths);
    expect(database).toBeInstanceOf(DatabaseSync);
    (database as DatabaseSync).close();
    // codeden.db stays the same all the time.
    if (number === 1) await restoreStore(paths, storeCopies(paths)[0]?.name ?? "");
  }
  expect(storeCopies(paths)).toHaveLength(2);
});
