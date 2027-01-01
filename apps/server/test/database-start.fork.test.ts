import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import {
  CODEDEN_VERSION,
  type DatabaseBackup,
  dateText,
  defaultSettings,
  FactoryLimits,
  Project,
  RESTORE_OFFER,
  RESTORE_VARIABLE,
  type RunnerLock,
  sizeText,
} from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { stopRunner } from "@codeden/runner";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { startServer } from "../src";
import {
  backupFolder,
  DatabaseRefusal,
  listCopies,
  makeCopy,
  restoreCommand,
} from "../src/db/backup.fork";
import { findMigrationsDir, openDatabase } from "../src/db/client";
import {
  endRunner,
  readRestored,
  restoreCopy,
  stopEverything,
  withHomeLock,
} from "../src/db/restore.fork";
import { settleRestored } from "../src/db/restored-cleanup.fork";
import { forgetStart, openSafely, startMark } from "../src/db/safe-start.fork";
import { EventStore } from "../src/events/store";
import { ensureHome, type HomePaths } from "../src/paths";
import { isProcessAlive } from "../src/runner/lock";
import { InboxService } from "../src/services/inbox-service";
import { SettingsStore } from "../src/settings-store";
import { removeTree } from "./support/remove-tree";

/** The disk as these tests need it, and every connection, because a failed upgrade leaves its own. */
const machine = vi.hoisted(() => ({
  /** With none left the power is out: nothing is renamed or deleted any more. */
  renamesLeft: Number.POSITIVE_INFINITY,
  needPower() {
    if (this.renamesLeft <= 0) throw new Error("power cut");
  },
  /** Whether another program is in the way of a rename. */
  isHeld: (_from: unknown, _to: unknown): boolean => false,
  failStat: undefined as string | undefined,
  sizes: new Map<unknown, number>(),
  connections: [] as { isOpen: boolean; close(): void }[],
}));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    renameSync: vi.fn<typeof fs.renameSync>((from, to) => {
      machine.needPower();
      if (machine.isHeld(from, to))
        throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
      machine.renamesLeft--;
      fs.renameSync(from, to);
    }),
    rmSync: vi.fn<typeof fs.rmSync>((file, options) => {
      machine.needPower();
      fs.rmSync(file, options);
    }),
    statSync: (file: string, options: object) => {
      if (file === machine.failStat)
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      const stat = fs.statSync(file, options);
      const size = machine.sizes.get(file);
      return size === undefined ? stat : Object.assign(stat, { size });
    },
  };
});
vi.mock("node:sqlite", async (importOriginal) => {
  const sqlite = await importOriginal<typeof import("node:sqlite")>();
  class TrackedDatabase extends sqlite.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof sqlite.DatabaseSync>) {
      super(...args);
      machine.connections.push(this);
    }
  }
  return { ...sqlite, backup: vi.fn(sqlite.backup), DatabaseSync: TrackedDatabase };
});
vi.mock("@codeden/runner", async (importOriginal) => {
  const runner = await importOriginal<typeof import("@codeden/runner")>();
  return { ...runner, stopRunner: vi.fn(runner.stopRunner) };
});
vi.mock("../src/db/restored-cleanup.fork", async (importOriginal) => {
  const cleanup = await importOriginal<typeof import("../src/db/restored-cleanup.fork")>();
  return { settleRestored: vi.fn(cleanup.settleRestored) };
});

const MB = 1024 ** 2;
const EARLIER = new Date("2026-12-30T08:00:00.000Z");
const LATER = new Date("2026-12-30T20:00:00.000Z");
const NOW = new Date("2026-12-31T08:00:00.000Z");
const EXTRA = "29990101000000_extra";
/** What every refusal says when another program may hold a file. */
const HELD =
  "Another program may hold it, such as a virus scanner or a backup, or your user has no rights to it. Wait or close that program, then try again.";
const ALL_OFF =
  "Factories, automations and messages to sessions about their pull requests are off now.";

let root: string;
let template: string;
/** Migration folders: the newer program, and two whose upgrade fails. */
let newer: string;
let broken: string;
let brokenAndBig: string;
let paths: HomePaths;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "database-start-"));
  template = join(root, "template.db");
  openDatabase(template).close();
  const programWith = (statements: string[]) => {
    const folder = mkdtempSync(join(root, "program-"));
    cpSync(findMigrationsDir(), folder, { recursive: true });
    mkdirSync(join(folder, EXTRA));
    const sql = statements.join("\n--> statement-breakpoint\n");
    writeFileSync(join(folder, EXTRA, "migration.sql"), sql);
    return folder;
  };
  const create = "CREATE TABLE extra (id INTEGER, value BLOB);";
  const fail = "INSERT INTO nothing_there VALUES (1);";
  const fill =
    "WITH RECURSIVE counter(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM counter WHERE id < 2000) INSERT INTO extra SELECT id, randomblob(4000) FROM counter;";
  newer = programWith([create]);
  broken = programWith([create, fail]);
  brokenAndBig = programWith([create, fill, fail]);
});
beforeEach(() => {
  paths = ensureHome(mkdtempSync(join(root, "home-")));
  copyFileSync(template, paths.db);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  machine.renamesLeft = Number.POSITIVE_INFINITY;
  machine.isHeld = () => false;
  machine.failStat = undefined;
  machine.sizes.clear();
  for (const connection of machine.connections.splice(0)) if (connection.isOpen) connection.close();
  vi.mocked(renameSync).mockReset();
  vi.mocked(backup).mockReset();
  vi.mocked(settleRestored).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
afterAll(() => removeTree(root));

/** Rows that say which state of the database it is. */
function addRow(name: string, file = paths.db): void {
  const database = new DatabaseSync(file);
  const sql = "INSERT INTO runner_state (runner_id, last_acked_seq, updated_at) VALUES (?, 1, ?)";
  database.prepare(sql).run(name, NOW.toISOString());
  database.close();
}
function rowsOf(file = paths.db): unknown[] {
  const database = new DatabaseSync(file);
  const rows = database.prepare("SELECT runner_id FROM runner_state ORDER BY rowid").all();
  database.close();
  return rows.map((row) => row.runner_id);
}
function migrations(): unknown[] {
  const database = new DatabaseSync(paths.db, { readOnly: true });
  const rows = database.prepare("SELECT name FROM __drizzle_migrations ORDER BY name").all();
  database.close();
  return rows.map((row) => row.name);
}
function restoredMark(): unknown {
  const database = new DatabaseSync(paths.db, { readOnly: true });
  const mark = database.prepare("PRAGMA user_version").get()?.user_version;
  database.close();
  return mark;
}

const start = (program?: string) => openSafely(openDatabase, paths, program, { now: NOW });
/** A start that goes well, and the end of that server. */
async function startAndStop(program?: string): Promise<void> {
  const database = await start(program);
  forgetStart(paths);
  database.close();
}
const serve = () =>
  startServer({
    port: 0,
    dataDir: paths.home,
    token: "t".repeat(64),
    runner: false,
    builtinProviders: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: paths.home,
    github: { sync: false },
    factory: { autoTick: false },
  });
async function refusalOf(run: Promise<unknown>): Promise<DatabaseRefusal> {
  const error = await run.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof DatabaseRefusal)) throw new Error(`No refusal, but: ${String(error)}`);
  return error;
}
const sayYesTo = (copy: DatabaseBackup) => vi.stubEnv(RESTORE_VARIABLE, copy.name);
const copyFile = (copy: DatabaseBackup) => join(backupFolder(paths), copy.name);
const databaseFiles = () => readdirSync(paths.home).filter((name) => /^codeden\.db/.test(name));
/** The main files set aside. */
const asides = () =>
  databaseFiles()
    .filter((name) => /\.damaged-\w+$/.test(name))
    .map((name) => join(paths.home, name));
const logged = () => vi.mocked(console.log).mock.calls.flat().join("\n");
const warned = () => vi.mocked(console.warn).mock.calls.flat().join("\n");

/** Overwrites the first page of the projects, which only the check and their readers notice. */
function damageProjects(file = paths.db): void {
  const database = new DatabaseSync(file, { readOnly: true });
  const page = database.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'projects'").get();
  const size = Number(database.prepare("PRAGMA page_size").get()?.page_size);
  database.close();
  const bytes = readFileSync(file);
  bytes.fill(7, (Number(page?.rootpage) - 1) * size, Number(page?.rootpage) * size);
  writeFileSync(file, bytes);
}
/** Adds a row as a killed server leaves it: it is only in the `-wal`. */
function addRowUncleanly(name: string): void {
  const file = join(root, `unclean-${name}.db`);
  copyFileSync(paths.db, file);
  const database = new DatabaseSync(file);
  database.exec("PRAGMA journal_mode = WAL");
  addRow(name, file);
  copyFileSync(file, paths.db);
  copyFileSync(`${file}-wal`, `${paths.db}-wal`);
  writeFileSync(`${paths.db}-shm`, Buffer.alloc(32_768));
  database.close();
}
/** A process that dies in the middle of a write, while the file has no `-wal`. */
function killInWrite(): void {
  const script = `
    const { DatabaseSync } = require("node:sqlite");
    const database = new DatabaseSync(process.argv[1]);
    database.exec("PRAGMA journal_mode = DELETE; PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE junk (value)");
    const insert = database.prepare("INSERT INTO junk VALUES (randomblob(3000))");
    for (let i = 0; i < 400; i++) insert.run();
    database.exec("DELETE FROM runner_state");
    process.kill(process.pid, "SIGKILL");`;
  spawnSync(process.execPath, ["-e", script, paths.db]);
  expect(statSync(`${paths.db}-journal`).size).toBeGreaterThan(0);
}

describe("a start", () => {
  it("says and copies nothing the first time, and leaves a sign until the server runs", async () => {
    paths = ensureHome(join(root, "first"));
    vi.stubEnv(RESTORE_VARIABLE, "daily-anything");

    const database = await start();

    expect(migrations()).toEqual(readdirSync(findMigrationsDir()).sort());
    expect(existsSync(paths.backups)).toBe(false);
    expect(logged()).toBe("");
    // The runner would get it with the rest of the environment.
    expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
    expect(existsSync(startMark(paths))).toBe(true);
    forgetStart(paths);
    expect(existsSync(startMark(paths))).toBe(false);
    database.close();
  });

  it("opens a healthy database and leaves a yes for another one alone", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    addRow("newest");
    sayYesTo(copy);

    await startAndStop();

    expect(rowsOf()).toEqual(["newest"]);
    expect(asides()).toEqual([]);
    expect(settleRestored).not.toHaveBeenCalled();
  });

  it("forgets a restore that is done or never happened", async () => {
    mkdirSync(backupFolder(paths), { recursive: true });
    const restored = { copy: "one", copiedAt: NOW, restoredAt: NOW, aside: "somewhere" };
    writeFileSync(join(backupFolder(paths), "restored.json"), JSON.stringify(restored));
    expect(readRestored(paths)?.copy).toBe("one");

    await startAndStop();

    expect(readRestored(paths)).toBeNull();
  });
});

describe("a missing database", () => {
  const ways: [string, () => void][] = [
    ["there is no file", () => renameSync(paths.db, join(paths.home, "elsewhere.db"))],
    [
      "the file is empty",
      () => {
        writeFileSync(paths.db, "");
        // SQLite deletes it with the first look at the file.
        writeFileSync(`${paths.db}-wal`, "rows");
      },
    ],
    [
      "a first start was cut off",
      () => {
        writeFileSync(paths.db, "");
        const database = new DatabaseSync(paths.db);
        database.exec("CREATE TABLE __drizzle_migrations (id INTEGER, name TEXT)");
        database.close();
      },
    ],
  ];
  it.each(ways)("is asked about and only then taken from the copy: %s", async (_way, lose) => {
    addRow("copied");
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    lose();
    const before = databaseFiles();

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe(RESTORE_OFFER + copy.name);
    expect(refusal.message).toBe(
      [
        `The database is missing (${paths.db}). The newest good copy is 24 hours old (${dateText(copy.createdAt)}). What happened after it is not in it. Nothing has been changed.`,
        "",
        `To start from the copy, run this and then start ${PRODUCT_NAME} again:`,
        `  ${SLUG} backup restore ${copy.name} --home "${paths.home}"`,
        `To start empty instead, move the folder ${backupFolder(paths)} somewhere else.`,
      ].join("\n"),
    );
    expect(databaseFiles()).toEqual(before);

    sayYesTo(copy);
    await startAndStop();

    expect(rowsOf()).toEqual(["copied"]);
    expect(settleRestored).toHaveBeenCalledTimes(1);
    expect(restoredMark()).toBe(0);
    expect(readRestored(paths)).toBeNull();
    expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
  });

  it("is no first start while there are copies, even if none can be used", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    writeFileSync(copyFile(copy), "");
    writeFileSync(paths.db, "");

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe("database_refused");
    expect(refusal.message).toBe(
      `The database is missing (${paths.db}), and none of the copies in ${backupFolder(paths)} can be used. To start empty, move that folder somewhere else.`,
    );
    expect(statSync(paths.db).size).toBe(0);
    expect(warned()).toContain(`The copy ${copy.name} can't be used: it is empty`);
  });

  it("doesn't take the rows with it that are still beside it", async () => {
    addRowUncleanly("newest");
    const elsewhere = join(paths.home, "elsewhere.db");
    renameSync(paths.db, elsewhere);

    await startAndStop();

    expect(rowsOf()).toEqual([]);
    for (const suffix of ["-wal", "-shm"])
      renameSync(`${paths.db}.damaged-20261231T080000000Z${suffix}`, elsewhere + suffix);
    expect(rowsOf(elsewhere)).toEqual(["newest"]);
  });

  it("goes on with what a first start wrote that was cut off", async () => {
    const file = join(root, "cut-off.db");
    const database = new DatabaseSync(file);
    database.exec("PRAGMA journal_mode = WAL; CREATE TABLE begun (id INTEGER)");
    for (const suffix of ["", "-wal"]) copyFileSync(file + suffix, paths.db + suffix);

    await startAndStop();

    expect(databaseFiles()).toEqual(["codeden.db"]);
  });

  it("isn't replaced by an older copy while another program holds the newest", async () => {
    await makeCopy(paths, "daily", { now: EARLIER });
    const newest = await makeCopy(paths, "daily", { now: LATER });
    new DatabaseSync(copyFile(newest)).exec("BEGIN EXCLUSIVE");
    writeFileSync(paths.db, "");

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe("database_refused");
    expect(refusal.message).toBe(
      `${copyFile(newest)} can't be opened (database is locked). ${HELD}`,
    );
  });

  it("isn't what a file is that can't be looked at", async () => {
    await makeCopy(paths, "daily");
    machine.failStat = paths.db;

    const { message } = await refusalOf(start());

    expect(message).toContain(`${paths.db} can't be opened (EPERM: operation not permitted).`);
  });
});

describe("a damaged database", () => {
  it("is asked about, then set aside and replaced", async () => {
    addRow("copied");
    const older = await makeCopy(paths, "daily", { now: EARLIER });
    const copy = await makeCopy(paths, "daily", { now: LATER });
    const garbage = randomBytes(200_000);
    writeFileSync(paths.db, garbage);

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe(RESTORE_OFFER + copy.name);
    expect(refusal.message).toBe(
      [
        `The database is damaged (file is not a database). The newest good copy is 12 hours old (${dateText(copy.createdAt)}). What happened after it is not in it. Nothing has been changed.`,
        "",
        `To start from the copy, run this and then start ${PRODUCT_NAME} again. The damaged file is kept:`,
        `  ${restoreCommand(paths, copy.name)}`,
        `To start empty instead, move ${paths.db}, the files beside it ending in -wal, -shm and -journal, and the folder ${backupFolder(paths)} somewhere else.`,
      ].join("\n"),
    );
    // A yes to another copy is no yes to this one.
    sayYesTo(older);
    expect((await refusalOf(start())).code).toBe(RESTORE_OFFER + copy.name);
    expect(readFileSync(paths.db).equals(garbage)).toBe(true);

    sayYesTo(copy);
    await startAndStop();

    expect(rowsOf()).toEqual(["copied"]);
    expect(asides()).toEqual([`${paths.db}.damaged-20261231T080000000Z`]);
    expect(readFileSync(asides()[0] ?? "").equals(garbage)).toBe(true);
  });

  it("without a copy is refused with a way to start empty", async () => {
    writeFileSync(paths.db, "no database");
    const { message } = await refusalOf(start());
    expect(message).toBe(
      `The database is damaged (file is not a database), and there is no copy that can be used. Nothing has been changed. To start empty, move ${paths.db} and the files beside it ending in -wal, -shm and -journal somewhere else.`,
    );

    mkdirSync(backupFolder(paths), { recursive: true });
    const name = `daily-20261230T080000Z-v${CODEDEN_VERSION}-20260101000000_one.db`;
    writeFileSync(join(backupFolder(paths), name), "");
    const again = await refusalOf(start());
    expect(again.message).toBe(`${message} Move the folder ${backupFolder(paths)} too.`);
    expect(readFileSync(paths.db, "utf8")).toBe("no database");
  });

  it("goes back past copies that are damaged or from a newer version", async () => {
    addRow("copied");
    const good = await makeCopy(paths, "daily", { now: EARLIER });
    const damaged = await makeCopy(paths, "daily", { now: LATER });
    damageProjects(copyFile(damaged));
    openDatabase(paths.db, newer).close();
    const tooNew = await makeCopy(paths, "manual", { now: NOW });
    writeFileSync(paths.db, "no database");

    const refusal = await refusalOf(start());

    expect(tooNew.lastMigration).toBe(EXTRA);
    expect(refusal.code).toBe(RESTORE_OFFER + good.name);
    expect(refusal.message).toContain(
      "Nothing has been changed. Newer copies exist, made by a newer version.\n\n",
    );
    expect(warned()).toContain(`The copy ${damaged.name} can't be used: `);
  });

  it("is found by the full check only after an unclean end", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    damageProjects();
    await startAndStop();
    expect(logged()).toBe("");

    writeFileSync(paths.serverLock, "{}");
    machine.sizes.set(paths.db, 200 * MB);
    const refusal = await refusalOf(start());

    expect(refusal.code).toBe(RESTORE_OFFER + copy.name);
    expect(refusal.message).toMatch(/^The database is damaged \(.+\)\. The newest good copy/);
    expect(logged()).toBe("Checking the database (200 MB).");
  });

  it("that only the check finds may still open, which the text says without a copy", async () => {
    damageProjects();
    writeFileSync(paths.serverLock, "{}");
    const hint = (what: string) =>
      ` It may still open. To try, copy the file somewhere safe, delete ${paths.serverLock} and ${paths.db}.starting (those that are there), and start ${what}.`;

    const { message } = await refusalOf(start());
    expect(message.endsWith(hint(`${PRODUCT_NAME} again`))).toBe(true);
    // An upgrade copies the file first, and a copy with damage is never good.
    const { message: upgrading } = await refusalOf(start(newer));
    expect(upgrading.endsWith(hint("the version you used before"))).toBe(true);
  });

  it("that stops the server's start is offered a copy at the next one", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    damageProjects();
    // The server that fails here leaves a timer that would read the closed database.
    vi.spyOn(globalThis, "setInterval").mockImplementation(() => setTimeout(() => {}));
    await expect(serve()).rejects.toMatchObject({ cause: { errcode: 11 } });
    await expect(serve()).rejects.toMatchObject({ code: RESTORE_OFFER + copy.name });
  });
});

it("a server goes on from the copy with the merges off and tells the owner", async () => {
  const project = Project.parse({
    id: "one",
    kind: "local",
    name: "one",
    slug: "one",
    path: join(paths.home, "one"),
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    autonomyMode: "dark_factory",
    visionPath: ".codeden/VISION.md",
    factoryLimits: FactoryLimits.parse({ autoMerge: true }),
    killSwitch: false,
    timezone: null,
    createdAt: EARLIER.toISOString(),
    updatedAt: EARLIER.toISOString(),
    archivedAt: null,
  });
  const server = await serve();
  server.store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
  server.services.settings.update({ automations: { enabled: true } });
  const copy = await makeCopy(paths, "daily", { now: EARLIER });
  await server.close();
  expect(existsSync(startMark(paths))).toBe(false);
  const garbage = randomBytes(100_000);
  writeFileSync(paths.db, garbage);

  await expect(serve()).rejects.toMatchObject({ code: RESTORE_OFFER + copy.name });
  expect(readFileSync(paths.db).equals(garbage)).toBe(true);

  sayYesTo(copy);
  const restored = await serve();
  const { factory, automations, sessions } = restored.services.settings.get();
  expect([factory.killSwitch, automations.enabled, sessions.prFeedback]).toEqual([
    true,
    false,
    false,
  ]);
  expect(restored.services.projects.get("one").factoryLimits?.autoMerge).toBe(false);
  const open = restored.services.inbox.list().filter((item) => item.id.includes("restored"));
  expect(open).toHaveLength(1);
  expect(open[0]?.body).toContain(asides()[0]);
  expect(readFileSync(asides()[0] ?? "").equals(garbage)).toBe(true);
  expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
  await restored.close();
});

describe("a database that is held", () => {
  it("is refused, and never set aside", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    const holder = new DatabaseSync(paths.db);
    holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    sayYesTo(copy);

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe("database_refused");
    expect(refusal.message).toBe(`${paths.db} can't be opened (database is locked). ${HELD}`);
    expect(asides()).toEqual([]);
  });

  it("opens when it is free again soon", async () => {
    addRow("newest");
    const holder = new DatabaseSync(paths.db);
    holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    setTimeout(() => holder.close(), 300);

    await startAndStop();

    expect(rowsOf()).toEqual(["newest"]);
  });

  it("on a broken disk has a copy as the way out, but isn't called damaged", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(() => {
      throw Object.assign(new Error("disk I/O error"), { errcode: 266 });
    });

    const refusal = await refusalOf(start());

    expect(refusal.code).toBe("database_refused");
    expect(refusal.message).toMatch(/ can't be opened \(disk I\/O error\)\./);
    expect(refusal.message).toContain(
      ` If the disk has errors, go back to a copy: ${restoreCommand(paths, copy.name)}`,
    );
  });

  it("by a write that was cut off is rolled back", async () => {
    addRow("newest");
    killInWrite();

    await startAndStop();

    expect(rowsOf()).toEqual(["newest"]);
    expect(databaseFiles()).toEqual(["codeden.db"]);
  });
});

describe("another version's database", () => {
  it("is copied before the upgrade, and the older version goes back to the copy", async () => {
    addRow("before");
    const { size } = statSync(paths.db);
    await startAndStop(newer);
    addRow("after");
    expect(migrations()).toContain(EXTRA);
    const [copy, ...more] = listCopies(paths);
    if (!copy) throw new Error("No copy was made");
    expect(more).toEqual([]);
    expect(copy.kind).toBe("upgrade");
    expect(logged()).toBe(
      `This version changes the database, so ${PRODUCT_NAME} copies it first (${sizeText(size)}).\nThe copy from before the upgrade: ${copyFile(copy)}`,
    );

    const refusal = await refusalOf(start());
    expect(refusal.code).toBe("database_refused");
    expect(refusal.message).toBe(
      `The database was last used by a newer version of ${PRODUCT_NAME}: it has the change ${EXTRA}, which this version doesn't know. Nothing has been changed. Start the newer version again. Or go back to the copy from ${dateText(copy.createdAt)} (1 minute old): ${restoreCommand(paths, copy.name)}`,
    );

    await restoreCopy(paths, copy.name);
    await startAndStop();
    expect(rowsOf()).toEqual(["before"]);
    expect(asides().map(rowsOf)).toEqual([["before", "after"]]);
  });

  it("without a copy for this version is refused without a command", async () => {
    await startAndStop(newer);
    for (const copy of listCopies(paths)) renameSync(copyFile(copy), join(root, copy.name));
    await makeCopy(paths, "daily");

    const { message } = await refusalOf(start());

    expect(message.endsWith("Start the newer version again.")).toBe(true);
  });

  it("isn't upgraded when the disk has no room for the copy", async () => {
    addRow("before");
    const bytes = readFileSync(paths.db);
    const applied = migrations();

    const { message } = await refusalOf(
      openSafely(openDatabase, paths, newer, { freeBytes: async () => 0 }),
    );

    expect(message).toMatch(
      /^The database was not upgraded and not changed, because the copy before it could not be made\. It needs \d+ MB of free space/,
    );
    expect(migrations()).toEqual(applied);
    expect(readFileSync(paths.db).equals(bytes)).toBe(true);
  });

  it("isn't upgraded when it is damaged, and a copy from before is offered", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    damageProjects();

    const refusal = await refusalOf(start(newer));

    expect(refusal.code).toBe(RESTORE_OFFER + copy.name);
    expect(refusal.message).toMatch(/^The database is damaged \(/);
    sayYesTo(copy);
    await startAndStop(newer);
    expect(migrations()).toContain(EXTRA);
  });

  it("isn't upgraded when the disk can't read all of it, and a copy is offered too", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    damageProjects();
    const failure = Object.assign(new Error("disk I/O error"), { errcode: 266 });
    vi.mocked(backup).mockRejectedValue(failure);

    expect((await refusalOf(start(newer))).code).toBe(RESTORE_OFFER + copy.name);
  });

  it("isn't upgraded, but isn't damaged either, when only the copy fails its check", async () => {
    const { exec } = DatabaseSync.prototype;
    // As a disk that loses what was written to the copy.
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      exec.call(this, sql);
      if (sql === "PRAGMA journal_mode = DELETE")
        exec.call(this, "DELETE FROM __drizzle_migrations");
    });

    const { message } = await refusalOf(start(newer));

    expect(message).toBe(
      "The database was not upgraded and not changed, because the copy before it could not be made. It failed SQLite's check (the copy is not complete).",
    );
    expect(migrations()).not.toContain(EXTRA);
  });

  it("is copied before the upgrade also when it was just restored", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    await restoreCopy(paths, copy.name);

    await startAndStop(newer);

    expect(listCopies(paths).map(({ kind }) => kind)).toEqual(["upgrade", "daily"]);
    expect(restoredMark()).toBe(0);
  });
});

describe("an upgrade that fails", () => {
  it.each([
    ["small", () => broken],
    ["big enough to be written before it is undone", () => brokenAndBig],
  ])("leaves one copy however often it is tried: %s", async (_size, program) => {
    addRow("before");
    const applied = migrations();

    const { message } = await refusalOf(start(program()));

    const [copy] = listCopies(paths);
    if (!copy) throw new Error("No copy was made");
    expect(message).toBe(
      [
        "The database could not be upgraded: no such table: nothing_there. Nothing in it was changed: the version you used before still opens it.",
        `The copy from before is ${copyFile(copy)}.`,
        "Only if that version can't open it, run this and then start it:",
        `  ${restoreCommand(paths, copy.name)}`,
      ].join("\n"),
    );
    expect(migrations()).toEqual(applied);

    const later = new Date(NOW.getTime() + 60_000);
    await refusalOf(openSafely(openDatabase, paths, program(), { now: later }));
    expect(listCopies(paths)).toEqual([copy]);
  });

  it("after the changes were made is told with the way back", async () => {
    const openAndFail: typeof openDatabase = (file, program) => {
      openDatabase(file, program);
      throw new Error("no such column: steps");
    };

    const { message } = await refusalOf(openSafely(openAndFail, paths, newer));

    const [copy] = listCopies(paths);
    if (!copy) throw new Error("No copy was made");
    expect(message).toBe(
      [
        "The database could not be upgraded: no such column: steps.",
        `The copy from before is ${copyFile(copy)}.`,
        "To go back, run this and then start the version you used before:",
        `  ${restoreCommand(paths, copy.name)}`,
      ].join("\n"),
    );
  });

  it("isn't blamed for an error without an upgrade", async () => {
    const fail = () => {
      throw new Error("out of memory");
    };
    await expect(openSafely(fail, paths, undefined)).rejects.toThrow(/^out of memory$/);
  });
});

describe("the clean-up after a restore", () => {
  it("is repeated at the next start until it is done", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    await restoreCopy(paths, copy.name);
    vi.mocked(settleRestored).mockRejectedValueOnce(new Error("disk full"));

    const { message } = await refusalOf(start());

    expect(message).toBe(
      `The clean-up after the restore did not finish: disk full. Start ${PRODUCT_NAME} again to repeat it.`,
    );
    expect(machine.connections.filter((connection) => connection.isOpen)).toEqual([]);
    expect(readRestored(paths)?.copy).toBe(copy.name);
    await startAndStop();
    expect(settleRestored).toHaveBeenCalledTimes(2);
    expect(restoredMark()).toBe(0);
  });

  it("tells about a runner that doesn't stop in its own words", async () => {
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    await restoreCopy(paths, copy.name);
    vi.mocked(settleRestored).mockRejectedValueOnce(
      new DatabaseRefusal("The runner did not stop."),
    );

    expect((await refusalOf(start())).message).toBe("The runner did not stop.");
  });
});

describe("a restore", () => {
  /** An older copy that the owner chose, a newer one, and a database that is newer than both. */
  async function twoCopies(): Promise<{ chosen: DatabaseBackup; latest: DatabaseBackup }> {
    addRow("copied");
    const chosen = await makeCopy(paths, "manual", { now: EARLIER });
    addRow("between");
    const latest = await makeCopy(paths, "daily", { now: LATER });
    addRowUncleanly("newest");
    return { chosen, latest };
  }

  it("keeps everything when the power goes at any of its steps", async () => {
    const outcomes: string[] = [];
    for (let renames = 0; !outcomes.includes("done"); renames++) {
      paths = ensureHome(mkdtempSync(join(root, "cut-")));
      copyFileSync(template, paths.db);
      const { chosen } = await twoCopies();

      machine.renamesLeft = renames;
      const error = await restoreCopy(paths, chosen.name, { now: LATER }).then(
        () => undefined,
        (reason: unknown) => reason,
      );
      machine.renamesLeft = Number.POSITIVE_INFINITY;

      if (error && existsSync(paths.db)) {
        // Before the first of the database's files was moved: as if nobody had asked.
        await startAndStop();
        expect(rowsOf()).toEqual(["copied", "between", "newest"]);
        expect(databaseFiles().filter((name) => name.includes("restoring"))).toEqual([]);
        outcomes.push("as before");
        continue;
      }
      if (error) {
        const refusal = await refusalOf(start());
        // Not the newest copy, and not a word that the database is simply gone.
        expect(refusal.code).toBe(RESTORE_OFFER + chosen.name);
        expect(refusal.message).toContain(
          `The last restore did not finish. The database from before is ${paths.db}.damaged-20261230T200000000Z. ${ALL_OFF} The database is missing (${paths.db}). The copy of that restore is 24 hours old`,
        );
        expect(refusal.message).not.toContain("Nothing has been changed");
        sayYesTo(chosen);
      }
      await startAndStop();
      expect(rowsOf()).toEqual(["copied"]);
      // One file, together with what was only in its -wal.
      expect(asides().map(rowsOf)).toEqual([["copied", "between", "newest"]]);
      outcomes.push(error ? "asked again" : "done");
    }
    expect(new Set(outcomes)).toEqual(new Set(["as before", "asked again", "done"]));
  });

  it("that was cut off goes on with the file that it had set aside", async () => {
    const { chosen } = await twoCopies();
    machine.renamesLeft = 4;
    await expect(restoreCopy(paths, chosen.name, { now: LATER })).rejects.toThrow("power cut");
    machine.renamesLeft = Number.POSITIVE_INFINITY;

    const { aside } = await restoreCopy(paths, chosen.name, { now: NOW });

    expect(aside).toBe(`${paths.db}.damaged-20261230T200000000Z`);
    expect(asides()).toEqual([aside]);
  });

  it("that was cut off is no first start, even without a copy left", async () => {
    const { chosen, latest } = await twoCopies();
    machine.renamesLeft = 4;
    const { message: cutOff } = await refusalOf(restoreCopy(paths, chosen.name));
    expect(cutOff).toMatch(/^The restore did not finish/);
    expect(cutOff.endsWith(` ${ALL_OFF}`)).toBe(true);
    machine.renamesLeft = Number.POSITIVE_INFINITY;
    expect(existsSync(paths.db)).toBe(false);
    for (const copy of [chosen, latest]) renameSync(copyFile(copy), join(root, copy.name));

    const { message } = await refusalOf(start());

    expect(message).toMatch(/^The last restore did not finish\. The database from before is /);
  });

  it("moves everything back when another program holds one of the files", async () => {
    const { chosen } = await twoCopies();
    const before = databaseFiles();
    machine.isHeld = (from) => from === `${paths.db}-shm`;

    const { message } = await refusalOf(restoreCopy(paths, chosen.name));

    expect(message).toBe(
      `${paths.db}-shm can't be opened (EBUSY: resource busy). ${HELD} ${ALL_OFF}`,
    );
    expect(databaseFiles()).toEqual(before);
    expect(rowsOf()).toEqual(["copied", "between", "newest"]);
  });

  it("says what it turned off also when it fails before the first file is moved", async () => {
    const copy = await makeCopy(paths, "daily");
    const info = join(backupFolder(paths), "restored.json");
    machine.isHeld = (_from, to) => to === info;

    const { message } = await refusalOf(restoreCopy(paths, copy.name));

    expect(message).toBe(`${info} can't be opened (EBUSY: resource busy). ${HELD} ${ALL_OFF}`);
  });

  it("that is refused leaves the word to the one before it", async () => {
    const { chosen, latest } = await twoCopies();
    const first = await restoreCopy(paths, chosen.name, { now: LATER });
    machine.isHeld = (from) => from === paths.db;

    const { message } = await refusalOf(restoreCopy(paths, latest.name, { now: NOW }));

    // The first one had turned everything off already.
    expect(message).toBe(`${paths.db} can't be opened (EBUSY: resource busy). ${HELD}`);
    expect(readRestored(paths)).toEqual(first);
    expect(asides()).toEqual([first.aside]);
  });

  it("never overwrites a file that was set aside", async () => {
    const { chosen } = await twoCopies();
    await restoreCopy(paths, chosen.name, { now: NOW });
    const [aside = ""] = asides();
    const bytes = readFileSync(aside);

    const { message } = await refusalOf(restoreCopy(paths, chosen.name, { now: NOW }));

    expect(message).toBe(`${aside} is there already and is not overwritten.`);
    expect(readFileSync(aside).equals(bytes)).toBe(true);
    expect(rowsOf()).toEqual(["copied"]);
  });

  it("takes a write that was cut off out of the way of the copy", async () => {
    addRow("copied");
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    addRow("newest");
    killInWrite();

    await restoreCopy(paths, copy.name);

    expect(existsSync(`${paths.db}-journal`)).toBe(false);
    writeFileSync(paths.serverLock, "{}");
    await startAndStop();
    expect(rowsOf()).toEqual(["copied"]);
    expect(asides().map(rowsOf)).toEqual([["copied", "newest"]]);
  });

  it("needs room for the copy once", async () => {
    const copy = await makeCopy(paths, "daily");
    const enough = copy.bytes + 64 * MB;

    const tooFull = restoreCopy(paths, copy.name, { freeBytes: async () => enough - 1 });
    expect((await refusalOf(tooFull)).message).toMatch(/^It needs \d+ MB of free space/);
    await restoreCopy(paths, copy.name, { freeBytes: async () => enough });
    expect(restoredMark()).toBe(1);
  });

  it("takes only a name from the list", async () => {
    for (const name of ["nothing", join("..", "..", "codeden.db")]) {
      const { message } = await refusalOf(restoreCopy(paths, name));
      expect(message).toBe(
        `There is no copy named ${name}. ${SLUG} backup list --home "${paths.home}" shows them.`,
      );
    }
  });

  it("turns off what starts work by itself, also for a version that doesn't know the mark", async () => {
    new SettingsStore(paths.settings).update({ automations: { enabled: true } });
    const copy = await makeCopy(paths, "daily");

    await restoreCopy(paths, copy.name);

    const { factory, automations, sessions } = SettingsStore.read(paths.settings);
    expect(factory.killSwitch).toBe(true);
    expect(automations.enabled).toBe(false);
    expect(sessions.prFeedback).toBe(false);
    expect(stopEverything(new SettingsStore(paths.settings))).toBe(false);
  });

  it("tells about settings that it had to reset, and so does the inbox after the start", async () => {
    const copy = await makeCopy(paths, "daily");
    writeFileSync(paths.settings, "{ broken");
    // The defaults are written, and a scanner looks at them when the switches should follow.
    let writes = 0;
    machine.isHeld = (_from, to) => to === paths.settings && ++writes === 2;

    await restoreCopy(paths, copy.name);
    expect(warned()).toContain(`Settings were reset: ${paths.settings} could not be read`);
    expect(writes).toBe(3);
    expect(SettingsStore.read(paths.settings).factory.killSwitch).toBe(true);

    const { db } = await start();
    const items = new InboxService(db, new EventStore(db), () => async () => {}).list();
    expect(items.map((item) => item.title)).toContain(
      "Settings were reset: settings.json could not be read",
    );
  });
});

describe("the runner", () => {
  let runner: ChildProcess;
  beforeEach(async () => {
    // Answers as a runner does, but takes no command: `stopRunner` ends only what is its own.
    const script = `
      const server = require("node:http").createServer((request, response) => response.end("{}"));
      server.listen(0, "127.0.0.1", () => console.log(server.address().port));`;
    runner = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
    if (!runner.stdout || !runner.pid) throw new Error("The runner did not start");
    const [port] = await once(runner.stdout, "data");
    const lock: RunnerLock = {
      pid: runner.pid,
      port: Number(port),
      token: "r".repeat(32),
      version: CODEDEN_VERSION,
      protocolVersion: 1,
      runnerId: "one",
      startedAt: new Date().toISOString(),
      providers: [],
    };
    writeFileSync(paths.runnerLock, JSON.stringify(lock));
  });
  afterEach(async () => {
    const ended = once(runner, "exit");
    if (runner.exitCode === null && runner.signalCode === null) {
      runner.kill();
      await ended;
    }
  });

  it("works on when a restore is refused, and nothing else has changed", async () => {
    addRow("newest");
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    const full = restoreCopy(paths, copy.name, { freeBytes: async () => 0 });
    await expect(full).rejects.toThrow("of free space");
    damageProjects(copyFile(copy));
    const before = databaseFiles();

    const { message } = await refusalOf(restoreCopy(paths, copy.name));

    expect(message).toMatch(
      /^The copy daily-\S+ can't be used \(.+\)\. Nothing has been changed\.$/,
    );
    expect(isProcessAlive(Number(runner.pid))).toBe(true);
    expect(existsSync(paths.runnerLock)).toBe(true);
    expect(logged()).not.toContain("Stopping the runner");
    expect(SettingsStore.read(paths.settings)).toEqual(defaultSettings());
    expect(databaseFiles()).toEqual(before);
    expect(rowsOf()).toEqual(["newest"]);
  });

  it("that doesn't stop keeps the database as it is", async () => {
    addRow("newest");
    const copy = await makeCopy(paths, "daily", { now: EARLIER });
    const before = databaseFiles();

    const { message } = await refusalOf(restoreCopy(paths, copy.name));

    expect(message).toBe(
      `The runner (pid ${runner.pid}) did not stop. End it, then try again. If that is another program, delete ${paths.runnerLock} instead.`,
    );
    expect(logged()).toContain("Stopping the runner and its agents.");
    expect(databaseFiles()).toEqual(before);
    expect(rowsOf()).toEqual(["newest"]);
  });

  it("is ended by a second try when it was too busy for the first one", async () => {
    const idle = "setInterval(() => {}, 1000)";
    const busy = spawn(process.execPath, ["-e", idle, "--", "--home", paths.home]);
    onTestFinished(() => void busy.kill());
    const ended = once(busy, "exit");
    const lock: RunnerLock = JSON.parse(readFileSync(paths.runnerLock, "utf8"));
    const startedAt = new Date().toISOString();
    const shown = { ...lock, pid: busy.pid, port: 1, startedAt };
    writeFileSync(paths.runnerLock, JSON.stringify(shown));

    vi.mocked(stopRunner).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined);
    await expect(endRunner(paths)).rejects.toThrow("did not stop");
    expect(isProcessAlive(Number(busy.pid))).toBe(true);

    vi.mocked(stopRunner).mockResolvedValueOnce(undefined);
    await endRunner(paths);
    await ended;
  });

  it("isn't a program that got the pid of one that crashed", async () => {
    const lock: RunnerLock = JSON.parse(readFileSync(paths.runnerLock, "utf8"));
    const elsewhere = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    onTestFinished(() => void elsewhere.kill());
    const { pid } = elsewhere;
    const crashed = { ...lock, pid, port: 1, startedAt: "2026-01-01T00:00:00.000Z" };
    writeFileSync(paths.runnerLock, JSON.stringify(crashed));

    // What it answers when it can't end the process, without its wait of 5 seconds.
    vi.mocked(stopRunner).mockResolvedValueOnce(undefined);

    await endRunner(paths);

    expect(stopRunner).toHaveBeenCalledExactlyOnceWith(paths.runnerLock, { lock: crashed });
    expect(isProcessAlive(Number(pid))).toBe(true);
  });
});

describe("the home's lock", () => {
  it("refuses while a server has it, and is free again afterwards", async () => {
    const other = new DatabaseSync(`${paths.db}.owner`);
    other.exec("BEGIN IMMEDIATE");
    const run = vi.fn(async () => "done");

    const { message } = await refusalOf(withHomeLock(paths, run));
    expect(message).toBe(
      `${PRODUCT_NAME} is running on this data folder. Stop it first: ${SLUG} stop --home "${paths.home}"\nIf that finds nothing running, it is still starting or another restore is under way: wait a moment and try again.`,
    );
    expect(run).not.toHaveBeenCalled();
    other.close();

    const busy = Object.assign(new Error("database is locked"), { errcode: 5 });
    await expect(withHomeLock(paths, () => Promise.reject(busy))).rejects.toBe(busy);
    await expect(
      withHomeLock(paths, () => refusalOf(withHomeLock(paths, run))),
    ).resolves.toBeInstanceOf(DatabaseRefusal);
    await expect(withHomeLock(paths, run)).resolves.toBe("done");
  });
});
