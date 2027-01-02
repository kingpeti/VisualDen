import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseBackups, dateText } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backupFolder,
  DamagedDatabase,
  DatabaseRefusal,
  type makeCopy,
  restoreCommand,
  storeNameOf,
} from "../src/db/backup.fork";
import { type Database, openDatabase } from "../src/db/client";
import { forgetStart } from "../src/db/safe-start.fork";
import { EventStore } from "../src/events/store";
import { ensureHome, type HomePaths } from "../src/paths";
import { type RunningServer, startServer } from "../src/server";
import { DATABASE_BACKUPS, DatabaseBackupService } from "../src/services/database-backups.fork";
import { InboxService } from "../src/services/inbox-service";
import { removeTree } from "./support/remove-tree";

// The start's own checks have their tests; here the server only has to come up.
vi.mock("../src/db/safe-start.fork", () => ({
  openSafely: async (open: typeof openDatabase, paths: HomePaths, migrations?: string) =>
    open(paths.db, migrations),
  forgetStart: vi.fn(),
}));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOTICE = "inbox:database-backup";
const STORE_NOTICE = "inbox:fork-store-backup";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-backups-"));
});

afterEach(async () => {
  await removeTree(home);
});

describe("the daily copy", () => {
  let database: Database;
  let paths: HomePaths;
  let inbox: InboxService;
  let service: DatabaseBackupService;
  const copy = vi.fn<typeof makeCopy>();

  /** A copy's file, so that the service finds it in the folder afterwards. */
  const put = (kind: "daily" | "manual", hasStore = false) => {
    const createdAt = new Date().toISOString();
    const at = createdAt.replace(/[-:]|\.\d+/g, "");
    const name = `${kind}-${at}-v1.0.0-20261226093731_shallow_moondragon.db`;
    mkdirSync(backupFolder(paths), { recursive: true });
    for (const file of hasStore ? [name, storeNameOf(name)] : [name])
      writeFileSync(join(backupFolder(paths), file), "copy");
    const made = { name, kind, createdAt, version: "1.0.0", lastMigration: "", bytes: 4 };
    return made;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2026, 11, 31, 8, 0) });
    paths = ensureHome(home);
    database = openDatabase(paths.db);
    const store = new EventStore(database.db);
    inbox = new InboxService(database.db, store, () => () => {
      throw new Error("no item here is answered");
    });
    copy
      .mockReset()
      .mockImplementation(async (_paths, kind) => put(kind === "daily" ? kind : "manual"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    service = new DatabaseBackupService({ paths, inbox }, copy);
  });

  afterEach(async () => {
    await service.stop();
    database.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("is made 10 minutes after the start, then once a day", async () => {
    service.start();
    expect(forgetStart).toHaveBeenCalledWith(paths);
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    expect(copy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(copy.mock.calls.map(([, kind]) => kind)).toEqual(["daily"]);
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(copy).toHaveBeenCalledTimes(2);
  });

  it("is not made again on a day that has one", async () => {
    put("daily");
    service.start();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(copy).not.toHaveBeenCalled();
  });

  it("is made today when the newest one is from tomorrow, by a clock that was ahead", async () => {
    const now = Date.now();
    vi.setSystemTime(now + 20 * HOUR);
    put("daily");
    vi.setSystemTime(now);
    service.start();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);

    await service.stop();
    service = new DatabaseBackupService({ paths, inbox }, copy);
    service.start();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("raises one item when it fails, waits a day and closes the item after a good one", async () => {
    copy.mockRejectedValueOnce(new DatabaseRefusal("No room."));
    service.start();
    await vi.advanceTimersByTimeAsync(5 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(inbox.find(NOTICE)).toMatchObject({
      status: "open",
      title: "Today's copy of the database failed",
      body: "No room. VisualDen tries again tomorrow.",
    });
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(copy).toHaveBeenCalledTimes(2);
    expect(inbox.find(NOTICE)?.status).toBe("resolved");
  });

  describe("without VisualDen's own data", () => {
    const status = () => inbox.find(STORE_NOTICE)?.status;
    /** What the next copy does before it is made without the data. */
    const missNext = (error: Error, meanwhile = () => {}) =>
      copy.mockImplementationOnce(async (_paths, kind, options) => {
        meanwhile();
        options?.onStoreLeftOut?.(error);
        return put(kind === "daily" ? kind : "manual");
      });
    beforeEach(async () => {
      missNext(new DatabaseRefusal("The disk is full."));
      service.start();
      await vi.advanceTimersByTimeAsync(3 * HOUR);
    });

    it("has an item of its own until a later copy has the data", async () => {
      expect(inbox.find(NOTICE)).toBeUndefined();
      expect(inbox.find(STORE_NOTICE)).toMatchObject({
        status: "open",
        title: "The last copy has none of VisualDen's own data",
        body: "The reason: The disk is full. The newest copy that has it stays.",
      });
      // Neither one from the command line nor the next daily one, as long as they miss it too.
      put("manual");
      await vi.advanceTimersByTimeAsync(24 * HOUR);
      expect(copy).toHaveBeenCalledTimes(2);
      expect(status()).toBe("open");
      put("manual", true);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(status()).toBe("resolved");
    });

    it("keeps the item when only an older copy has the data", async () => {
      put("manual", true);
      await vi.advanceTimersByTimeAsync(MINUTE);
      missNext(new DamagedDatabase("page 3 is never used"));
      await service.backUp("manual");
      await vi.advanceTimersByTimeAsync(3 * HOUR);
      expect(inbox.find(STORE_NOTICE)).toMatchObject({
        status: "open",
        body: "The reason: page 3 is never used. The newest copy that has it stays. Start VisualDen again: it checks the file and says what to do.",
      });
    });

    it("loses the item to one that the command line made at the same time", async () => {
      missNext(new DatabaseRefusal("The disk is full."), () => {
        put("manual", true);
        vi.setSystemTime(Date.now() + 1000);
      });
      await service.backUp("manual");
      expect(status()).toBe("open");
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(status()).toBe("resolved");
    });

    it("loses the item after a start when the newest copy has the data", async () => {
      await service.stop();
      expect(status()).toBe("open");
      put("manual", true);
      service = new DatabaseBackupService({ paths, inbox }, copy);
      service.start();
      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      expect(status()).toBe("resolved");
    });
  });

  it("closes the item within an hour of a good copy from the command line", async () => {
    // One that looks newer than the failure, by a clock that was ahead.
    const now = Date.now();
    vi.setSystemTime(now + 20 * HOUR);
    put("manual");
    vi.setSystemTime(now);
    copy.mockRejectedValueOnce(new DatabaseRefusal("No room."));
    service.start();
    await vi.advanceTimersByTimeAsync(3 * HOUR);
    expect(inbox.find(NOTICE)?.status).toBe("open");
    put("manual");
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(inbox.find(NOTICE)?.status).toBe("resolved");
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("raises the item when the folder of the copies can't be listed, and copies once it can", async () => {
    mkdirSync(join(backupFolder(paths), ".."), { recursive: true });
    writeFileSync(backupFolder(paths), "a file in the folder's place");
    service.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(inbox.find(NOTICE)).toMatchObject({
      status: "open",
      title: "Today's copy of the database failed",
      body: expect.stringContaining("ENOTDIR"),
    });

    rmSync(backupFolder(paths));
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(inbox.find(NOTICE)?.status).toBe("resolved");
  });

  it("names the newest copy and its restore command when the database is damaged", async () => {
    const older = put("manual");
    copy.mockRejectedValueOnce(new DamagedDatabase("page 3 is never used"));
    service.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(inbox.find(NOTICE)).toMatchObject({
      title: "Today's copy failed: the database is probably damaged",
      body: `The reason: page 3 is never used. No copy was kept. The older copies stay; the newest is from ${dateText(older.createdAt)}. To go back to it, stop VisualDen and run: ${restoreCommand(paths, older.name)}`,
    });
  });

  it("is aborted by stop, which waits for it and raises nothing", async () => {
    let ended = false;
    copy.mockImplementation(
      (_paths, _kind, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () =>
            setTimeout(() => {
              ended = true;
              reject(options.signal?.reason);
            }, 5),
          );
        }),
    );
    service.start();
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    const stopped = service.stop().then(() => ended);
    await vi.advanceTimersByTimeAsync(5);
    expect(await stopped).toBe(true);
    expect(inbox.find(NOTICE)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("gives a second caller the copy that is running", async () => {
    const both = [service.backUp("manual"), service.backUp("manual")];
    const [first, second] = await Promise.all(both);
    expect(second).toBe(first);
    expect(copy).toHaveBeenCalledTimes(1);
    await service.backUp("manual");
    expect(copy).toHaveBeenCalledTimes(2);
  });
});

describe("the server's addresses", () => {
  const TOKEN = "t".repeat(64);
  let server: RunningServer;

  beforeEach(async () => {
    server = await startServer({
      port: 0,
      dataDir: join(home, "data"),
      token: TOKEN,
      runner: false,
      secrets: "memory",
      checkSetupOnStart: false,
      userHome: join(home, "user"),
    });
  });

  afterEach(async () => {
    await server.close();
  });

  const send = async (method: "GET" | "POST") => {
    const response = await fetch(`${server.url}/api/database-backups`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const json: unknown = await response.json();
    return { status: response.status, json };
  };

  it("makes a copy by hand and lists it", async () => {
    expect((await send("POST")).status).toBe(200);
    const { backups } = DatabaseBackups.parse((await send("GET")).json);
    expect(backups.map((copy) => copy.kind)).toEqual(["manual"]);
  });

  it("answers a file in place of the folder with 409 and the reason", async () => {
    const folder = backupFolder(server.services.paths);
    mkdirSync(join(folder, ".."), { recursive: true });
    writeFileSync(folder, "a file in the folder's place");
    for (const [method, reason] of [
      ["GET", "ENOTDIR"],
      ["POST", "EEXIST"],
    ] as const) {
      const { status, json } = await send(method);
      expect(status).toBe(409);
      expect(JSON.stringify(json)).toContain(reason);
    }
  });

  it("answers a refusal with 409 and its text", async () => {
    const service = server.services.fork.get(DATABASE_BACKUPS);
    vi.spyOn(service, "backUp").mockRejectedValue(new DatabaseRefusal("It needs more room."));
    const { status, json } = await send("POST");
    expect(status).toBe(409);
    expect(JSON.stringify(json)).toContain("It needs more room.");
  });
});
