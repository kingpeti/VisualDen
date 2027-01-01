// Fork (#6): the store of the fork's own features, in a real server. The migrations are the test's own.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FactoryLimits, Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type RunningServer, startServer } from "../src";
import { backupFolder, listCopies, makeCopy, storeCopies } from "../src/db/backup.fork";
import { restoreCopy, restoreStore } from "../src/db/restore.fork";
import { FORK_STORE } from "../src/fork-store";
import type { OwnedRows, StoreMigration } from "../src/fork-store/migrations";
import type { Run } from "../src/fork-store/store";
import { ensureHome, type HomePaths } from "../src/paths";
import { storeFile } from "../src/paths.fork";
import { WsHub } from "../src/realtime/hub";
import { FORK_SERVICES } from "../src/services/container.fork";
import { removeTree } from "./support/remove-tree";

const lists = vi.hoisted((): { migrations: StoreMigration[]; rows: OwnedRows[] } => ({
  migrations: [],
  rows: [],
}));
vi.mock("../src/fork-store/migrations", () => ({
  STORE_MIGRATIONS: lists.migrations,
  OWNED_ROWS: lists.rows,
}));
const { STORE_MIGRATIONS } = await vi.importActual<typeof import("../src/fork-store/migrations")>(
  "../src/fork-store/migrations",
);

const RECIPE: StoreMigration = {
  name: "0002_recipe",
  sql: "CREATE TABLE recipe_state (automation_id TEXT, step TEXT NOT NULL) STRICT",
};
const BROKEN: StoreMigration = {
  name: "0002_broken",
  sql: "CREATE TABLE broken_one (id TEXT); INSERT INTO nothing_there VALUES (1)",
};

let paths: HomePaths;
let server: RunningServer | undefined;

beforeEach(() => {
  paths = ensureHome(mkdtempSync(join(tmpdir(), "fork-store-")));
  lists.migrations.splice(0, Number.POSITIVE_INFINITY, ...STORE_MIGRATIONS);
  lists.rows.length = 0;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  await stop();
  vi.restoreAllMocks();
  await removeTree(paths.home);
});

async function start() {
  server = await startServer({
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
  return server;
}
async function stop() {
  await server?.close();
  server = undefined;
}
const get = async (path: string) => {
  const response = await fetch(`${server?.url}/api${path}`, {
    headers: { authorization: `Bearer ${"t".repeat(64)}` },
  });
  return { status: response.status, json: (await response.json()) as unknown };
};
const store = () => {
  if (!server) throw new Error("no server");
  return server.services.fork.get(FORK_STORE);
};
const names = (file = storeFile(paths)) => {
  const database = new DatabaseSync(file, { readOnly: true });
  const rows = database.prepare("SELECT name FROM __drizzle_migrations ORDER BY name").all();
  database.close();
  return rows.map((row) => row.name);
};
const notice = () => server?.services.inbox.find("inbox:fork-store");
const Step = z.object({ step: z.string() });
const steps = () =>
  store()
    .all(Step, "SELECT step FROM recipe_state ORDER BY rowid")
    .map(({ step }) => step);
const addStep = (automationId: string | null, step: string) =>
  store().write("recipe", (run) =>
    run("INSERT INTO recipe_state VALUES (?, ?)", automationId, step),
  );
const project = (id: string, archivedAt: string | null = null) => ({
  type: archivedAt ? ("project.updated" as const) : ("project.created" as const),
  sessionId: null,
  payload: {
    project: Project.parse({
      id,
      name: id,
      slug: id,
      path: join(paths.home, id),
      kind: "local",
      isGitRepo: false,
      defaultBranch: null,
      defaultProvider: null,
      autonomy: null,
      autonomyMode: "dark_factory",
      visionPath: ".codeden/VISION.md",
      factoryLimits: FactoryLimits.parse({}),
      killSwitch: false,
      timezone: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      archivedAt,
    }),
  },
});

describe("the store", () => {
  it("is made with the database, and a second start changes nothing", async () => {
    await start();
    expect((await get("/fork/store")).json).toEqual({ available: true, reason: null });
    await stop();
    expect(existsSync(paths.db)).toBe(true);
    expect(names()).toEqual(["0001_record"]);
    const before = readFileSync(storeFile(paths));
    await start();
    await stop();
    expect(readFileSync(storeFile(paths)).equals(before)).toBe(true);
    expect(listCopies(paths)).toEqual([]);
  });

  it("is upgraded once, after a copy of both files", async () => {
    await start();
    await stop();
    lists.migrations.push(RECIPE);
    await start();
    expect(steps()).toEqual([]);
    await stop();
    await start();
    await stop();
    expect(names()).toEqual(["0001_record", "0002_recipe"]);
    const copies = storeCopies(paths);
    expect(copies).toHaveLength(1);
    expect(names(join(backupFolder(paths), copies[0]?.name ?? ""))).toEqual(["0001_record"]);
    expect(readdirSync(backupFolder(paths))).toHaveLength(2);
  });

  const unusable: [string, string, () => void][] = [
    [
      "random bytes",
      "visualden.db is damaged (file is not a database).",
      () => writeFileSync(storeFile(paths), randomBytes(20_000)),
    ],
    [
      "one bad page",
      "visualden.db is damaged (Tree ",
      () => {
        const database = new DatabaseSync(storeFile(paths));
        database.exec("CREATE TABLE filler (value BLOB)");
        const insert = database.prepare("INSERT INTO filler VALUES (randomblob(3000))");
        for (let i = 0; i < 40; i++) insert.run();
        database.close();
        const file = openSync(storeFile(paths), "r+");
        writeSync(file, randomBytes(4096), 0, 4096, 20 * 4096);
        closeSync(file);
      },
    ],
    [
      "a newer build's",
      "was last used by a newer version of VisualDen: it has the change 0099_later",
      () => {
        const database = new DatabaseSync(storeFile(paths));
        database.exec("INSERT INTO __drizzle_migrations VALUES ('0099_later', '')");
        database.close();
      },
    ],
    [
      "a change without a name",
      "was last used by a newer version of VisualDen",
      () => {
        const database = new DatabaseSync(storeFile(paths));
        database.exec("INSERT INTO __drizzle_migrations VALUES ('', '')");
        database.close();
      },
    ],
    [
      "another program's",
      "is from another program",
      () => {
        rmSync(storeFile(paths));
        const database = new DatabaseSync(storeFile(paths));
        database.exec("CREATE TABLE theirs (id)");
        database.close();
      },
    ],
  ];
  it.each(unusable)(
    "is left as it is when it holds %s, and the server runs",
    async (_what, reason, harm) => {
      await start();
      await stop();
      harm();
      const before = readFileSync(storeFile(paths));
      await start();
      const { json } = await get("/fork/store");
      expect(json).toMatchObject({ available: false });
      expect(notice()?.status).toBe("open");
      expect(notice()?.body).toContain(reason);
      expect(notice()?.body).toContain("There is no copy of it that this version can use");
      expect(() => steps()).toThrow("VisualDen's own data is not available.");
      expect(() => addStep(null, "x")).toThrow("is not available");
      expect((await get("/projects")).status).toBe(200);
      await stop();
      expect(readFileSync(storeFile(paths)).equals(before)).toBe(true);
    },
  );

  it("keeps what somebody left beside a store that is made new", async () => {
    writeFileSync(`${storeFile(paths)}-wal`, "the newest rows");
    await start();
    await stop();
    const kept = readdirSync(paths.home).filter((name) =>
      /^visualden\.db\.damaged-\w+-wal$/.test(name),
    );
    expect(kept).toHaveLength(1);
  });

  it("is not made new when a copy of it exists, and comes back from that copy", async () => {
    await start();
    await stop();
    await makeCopy(paths, "daily");
    rmSync(storeFile(paths));
    await start();
    const [copy] = storeCopies(paths);
    expect(notice()?.body).toContain("is missing or empty, and there are copies of it.");
    expect(notice()?.body).toContain(`backup restore ${copy?.name}`);
    await stop();
    expect(existsSync(storeFile(paths))).toBe(false);

    await restoreStore(paths, copy?.name ?? "");
    await start();
    expect(store().status().available).toBe(true);
    expect(notice()?.status).toBe("resolved");
  });

  it("names the newest copy that can be used, and says when they can't be listed", async () => {
    await start();
    await stop();
    await makeCopy(paths, "manual", { now: new Date("2026-12-01T00:00:00Z") });
    await makeCopy(paths, "manual", { now: new Date("2026-12-02T00:00:00Z") });
    const [newest, older] = storeCopies(paths);
    writeFileSync(join(backupFolder(paths), newest?.name ?? ""), randomBytes(9000));
    writeFileSync(storeFile(paths), randomBytes(9000));
    await start();
    expect(notice()?.body).toContain(`backup restore ${older?.name}`);
    await stop();

    renameSync(paths.backups, `${paths.backups}-moved`);
    mkdirSync(paths.backups);
    writeFileSync(backupFolder(paths), "a file in the folder's place");
    await start();
    expect(notice()?.body).toContain("is damaged");
    expect(notice()?.body).toMatch(/The copies in \S+ can't be listed \(ENOTDIR/);
  });

  it("is off when nobody may write to it", async () => {
    await start();
    await stop();
    chmodSync(storeFile(paths), 0o444);
    await start();
    // An administrator may all the same, on Linux and macOS.
    if (process.getuid?.() !== 0) expect(notice()?.body).toContain("your user has no rights to it");
    await stop();
    chmodSync(storeFile(paths), 0o644);
  });

  it("is made before the fork's other services, and closed after them", () => {
    expect(FORK_SERVICES[0]).toBe(FORK_STORE);
  });

  it("stays at its version when an upgrade fails, with one copy for all tries", async () => {
    await start();
    await stop();
    lists.migrations.push(RECIPE, { ...BROKEN, name: "0003_broken" });
    for (let i = 0; i < 4; i++) {
      await start();
      expect(store().status().reason).toContain("no such table: nothing_there");
      await stop();
    }
    expect(names()).toEqual(["0001_record"]);
    const database = new DatabaseSync(storeFile(paths), { readOnly: true });
    expect(database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([
      { name: "__drizzle_migrations" },
    ]);
    database.close();
    expect(listCopies(paths)).toHaveLength(1);
  });

  it("stays at its version when the process dies in an upgrade", async () => {
    await start();
    await stop();
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const database = new DatabaseSync(process.argv[1]);
      database.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE half (value)");
      const insert = database.prepare("INSERT INTO half VALUES (randomblob(3000))");
      for (let i = 0; i < 400; i++) insert.run();
      process.kill(process.pid, "SIGKILL");`;
    const died = spawnSync(process.execPath, ["-e", script, storeFile(paths)], {
      encoding: "utf8",
    });
    expect(died.stderr).toBe("");
    expect(died.status).not.toBe(0);
    lists.migrations.push(RECIPE);
    expect(names()).toEqual(["0001_record"]);
    await start();
    expect(steps()).toEqual([]);
    const tables = "SELECT name FROM sqlite_master WHERE name = 'half'";
    expect(store().all(z.unknown(), tables)).toEqual([]);
  });

  it("says why when it could not be copied before its change", async () => {
    await start();
    await stop();
    lists.migrations.push(RECIPE);
    writeFileSync(paths.backups, "no folder");
    await start();
    expect(store().status().reason).toContain("could not be copied first. ");
    expect(notice()?.body).toMatch(
      /\. ENOTDIR.+database'\. The features that .+ at the next start\.$/,
    );
    await stop();
    expect(names()).toEqual(["0001_record"]);
  });

  it("is off when it turns out damaged while the server runs", async () => {
    lists.migrations.push(RECIPE);
    await start();
    for (let i = 0; i < 200; i++) addStep(null, "x".repeat(4000));
    await stop();
    await start();
    // Past the pages that the look at the start has in its own cache: this connection reads anew.
    const bytes = readFileSync(storeFile(paths));
    const file = openSync(storeFile(paths), "r+");
    writeSync(file, randomBytes(bytes.length - 8192), 0, bytes.length - 8192, 8192);
    closeSync(file);
    expect(() => steps()).toThrow("is not available");
    expect(() => addStep(null, "y")).toThrow("is not available");
    expect(store().status().available).toBe(false);
    await vi.waitFor(() => expect(notice()?.status).toBe("open"));
    expect((await get("/projects")).status).toBe(200);
  });

  it("changes all or nothing, and tells the windows only of a change", async () => {
    lists.migrations.push(RECIPE);
    const sent = vi.spyOn(WsHub.prototype, "broadcastFork");
    await start();
    const INSERT = "INSERT INTO recipe_state VALUES (NULL, ?)";
    const returning = () => store().all(Step, `${INSERT} RETURNING step`, "two");
    expect(returning).toThrow("readonly database");
    addStep(null, "one");
    expect(sent.mock.calls).toEqual([["recipe"]]);
    store().write("recipe", (run) => run("DELETE FROM recipe_state WHERE step = 'none'"));
    const failing = () =>
      store().write("recipe", (run) => {
        run(INSERT, "two");
        throw new Error("no");
      });
    expect(failing).toThrow("no");
    const nested = () =>
      store().write("recipe", (run) => {
        run(INSERT, "outer");
        addStep(null, "inner");
      });
    expect(nested).toThrow("within a transaction");
    for (const after of [(run: Run) => run(INSERT, "after"), returning]) {
      const caught = () =>
        store().write("recipe", (run) => {
          run(INSERT, "before");
          try {
            run("INSERT OR ROLLBACK INTO recipe_state VALUES (NULL, NULL)");
          } catch {
            // SQLite has ended the transaction.
          }
          after(run);
        });
      expect(caught).toThrow("The transaction is over.");
    }
    // @ts-expect-error A transaction can't wait.
    const late = () => store().write("recipe", async () => {});
    expect(late).toBeTypeOf("function");
    expect(steps()).toEqual(["one"]);
    expect(sent).toHaveBeenCalledOnce();
    expect(store().write("recipe", returning)).toEqual([{ step: "two" }]);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(() =>
      store().all(z.object({ step: z.number() }), "SELECT step FROM recipe_state"),
    ).toThrow();
    const kept = store().write("recipe", (run) => run);
    for (const outside of [returning, () => kept(INSERT, "late")])
      expect(outside).toThrow("readonly database");
    expect(steps()).toEqual(["one", "two"]);
    expect(sent).toHaveBeenCalledTimes(2);
    const last = store();
    await stop();
    expect(() => last.all(Step, "SELECT step FROM recipe_state")).toThrow("is stopping");
    expect(existsSync(`${storeFile(paths)}-wal`)).toBe(false);
  });
});

describe("rows of the fork's", () => {
  beforeEach(() => {
    lists.migrations.push(RECIPE);
    lists.rows.push({
      feature: "recipe",
      parent: "automation",
      table: "recipe_state",
      column: "automation_id",
    });
  });
  const automation = (id: string) => ({
    name: id,
    trigger: { type: "manual" as const },
    action: { type: "message_pm" as const, message: "hello" },
    enabled: false,
  });

  it("go with their automation, and stay when a project is archived or upstream's database is lost", async () => {
    const { services } = await start();
    server?.store.append([project("one") as never]);
    const kept = services.automations.definitions.create(automation("kept") as never);
    const gone = services.automations.definitions.create(automation("gone") as never);
    addStep(kept.id, "kept");
    addStep(gone.id, "gone");
    addStep("project:one:nightly", "from a file");
    addStep(null, "of nobody");
    services.automations.definitions.remove(gone.id);
    expect(steps()).toEqual(["kept", "from a file", "of nobody"]);
    server?.store.append([project("one", "2026-12-31T00:00:00.000Z") as never]);
    // Upstream sends this for the automations in a project's files when it is archived.
    server?.store.append([
      {
        type: "automation.deleted",
        sessionId: null,
        payload: { automationId: "project:one:nightly" },
      },
    ]);
    expect(steps()).toEqual(["kept", "from a file", "of nobody"]);
    addStep("made after the copy", "unknown here");
    // Written by a feature that heard of the deletion too late.
    addStep(gone.id, "left over");
    await stop();

    await start();
    const all = ["kept", "from a file", "of nobody", "unknown here"];
    expect(steps()).toEqual(all);
    await stop();

    for (const suffix of ["", "-wal", "-shm"]) rmSync(paths.db + suffix, { force: true });
    await start();
    expect(steps()).toEqual(all);
  });

  it("stay with a starter automation that was deleted and made again", async () => {
    const { services } = await start();
    const starter = { id: "starter:one:nightly" };
    const { definitions } = services.automations;
    definitions.create(automation("first") as never, starter);
    addStep(starter.id, "of the first");
    definitions.remove(starter.id);
    expect(steps()).toEqual([]);
    definitions.create(automation("second") as never, starter);
    addStep(starter.id, "of the second");
    await stop();
    await start();
    expect(steps()).toEqual(["of the second"]);
  });

  it("go with a runner that is deleted, and stay with one that is only away", async () => {
    lists.rows.splice(0, 1, {
      feature: "recipe",
      parent: "runner",
      table: "recipe_state",
      column: "automation_id",
    });
    await start();
    const runner = (id: string) => ({
      type: "runner.registered" as const,
      sessionId: null,
      payload: {
        runner: {
          id,
          runnerId: null,
          backend: "docker",
          sandboxRef: null,
          sessionId: null,
          state: "starting",
          version: null,
          imageVersion: null,
          createdAt: "2026-12-31T00:00:00.000Z",
          lastSeenAt: null,
          lastError: null,
        },
      },
    });
    server?.store.append([runner("gone"), runner("away")] as never);
    addStep("gone", "gone");
    addStep("away", "away");
    server?.store.append([{ type: "runner.deleted", sessionId: null, payload: { id: "gone" } }]);
    expect(steps()).toEqual(["away"]);
  });

  it("a table that can't be tidied stops neither upstream nor the next table", async () => {
    lists.rows.unshift({
      feature: "other",
      parent: "automation",
      table: "not_there",
      column: "id",
    });
    const { services } = await start();
    const { id } = services.automations.definitions.create(automation("gone") as never);
    addStep(id, "gone");
    services.automations.definitions.remove(id);
    expect(steps()).toEqual([]);
    expect(services.automations.definitions.find(id)).toBeUndefined();
  });
});

describe("the copies", () => {
  it("name both files from before when a restore was cut off", async () => {
    await start();
    await stop();
    const { name, createdAt } = await makeCopy(paths, "manual");
    const [aside, storeAside] = [paths.db, storeFile(paths)].map((file) => {
      renameSync(file, `${file}.damaged-1`);
      return `${file}.damaged-1`;
    });
    const restored = { copy: name, copiedAt: createdAt, restoredAt: createdAt, aside, storeAside };
    writeFileSync(join(backupFolder(paths), "restored.json"), JSON.stringify(restored));
    await expect(start()).rejects.toThrow(
      `The database from before is ${aside}. VisualDen's own data from before is ${storeAside}.`,
    );
  });

  it("bring both files back together", async () => {
    lists.migrations.push(RECIPE);
    await start();
    addStep(null, "in the copy");
    await stop();
    const made = await makeCopy(paths, "manual");
    await start();
    addStep(null, "after it");
    await stop();
    await restoreCopy(paths, made.name);
    await start();
    expect(steps()).toEqual(["in the copy"]);
    const messages = server?.services.inbox.list().map(({ body }) => body) ?? [];
    expect(messages.join()).toMatch(
      /VisualDen's own data went back too; that from before is kept at \S+\./,
    );
    expect(
      readdirSync(paths.home).filter((name) => /^visualden\.db\.damaged-\w+$/.test(name)),
    ).toHaveLength(1);
  });
});
