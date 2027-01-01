import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { RESTORE_VARIABLE } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetLoginShellPath } from "../src/main/login-shell-path";
import { ServerProcess, startLimit } from "../src/main/server-process.fork";

const MB = 1024 * 1024;
const DAMAGED = resolve(__dirname, "support/damaged-server.mjs");
const STUCK = resolve(__dirname, "support/stuck-server.mjs");
const dirs: string[] = [];
const servers: ServerProcess[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "visualden-server-process-"));
  dirs.push(home);
  return home;
}

function options(home: string, log: string[] = []) {
  return {
    entry: DAMAGED,
    home,
    port: 0,
    fake: true,
    logFile: join(home, "logs", "desktop-server.log"),
    onUpdateCommand: () => {},
    onUnexpectedExit: () => {},
    log: (line: string) => log.push(line),
  };
}

function makeServer(
  answer: boolean,
  { home = makeHome(), entry = DAMAGED, startupTimeoutMs = 20_000 } = {},
) {
  const log: string[] = [];
  const ask = vi.fn(async (_message: string) => answer);
  const server = new ServerProcess({ ...options(home, log), entry, startupTimeoutMs }, ask);
  servers.push(server);
  const starts = () => log.filter((line) => line.startsWith("server: started")).length;
  return { server, ask, starts };
}

beforeEach(() => {
  resetLoginShellPath();
  vi.stubEnv("SHELL", join(tmpdir(), "visualden-test-missing-shell"));
  vi.stubEnv(RESTORE_VARIABLE, undefined);
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop({ stopRunner: false, timeoutMs: 2_000 });
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  delete process.env.STUCK_SERVER_MODE;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

/** Without the command, which the app doesn't bring. */
const REFUSAL = {
  code: "restore_database:copy.db",
  message:
    'The database is damaged.\n\nTo start from the copy, start VisualDen again and choose "Start from the copy".\nTo start empty, move it.',
};

describe("a server that offers a copy of the database", { timeout: 30_000 }, () => {
  it("asks, and after a yes starts it from that copy once the refused one is gone", async () => {
    const { server, ask } = makeServer(true);
    await expect(server.start()).resolves.toMatchObject({ port: 1 });
    expect(ask.mock.calls).toEqual([["The database is damaged."]]);
    expect(server.pid).toBeDefined();
    expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
  });

  it("says after a no how to get asked again", async () => {
    const { server, ask, starts } = makeServer(false);
    await expect(server.start()).rejects.toMatchObject(REFUSAL);
    expect(ask).toHaveBeenCalledOnce();
    expect(starts()).toBe(1);
    expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
  });

  it("asks only once and takes the variable back when the copy does not help", async () => {
    const home = makeHome();
    writeFileSync(join(home, "still-broken"), "");
    const { server, ask, starts } = makeServer(true, { home });
    await expect(server.start()).rejects.toMatchObject(REFUSAL);
    expect(ask).toHaveBeenCalledOnce();
    expect(starts()).toBe(2);
    expect(process.env[RESTORE_VARIABLE]).toBeUndefined();
  });

  it("does not ask after any other failure", async () => {
    process.env.STUCK_SERVER_MODE = "no-ready";
    const { server, ask } = makeServer(true, { entry: STUCK, startupTimeoutMs: 100 });
    await expect(server.start()).rejects.toThrow("startup deadline");
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("how long the server may take to start", () => {
  it("is 3 minutes, and 1 more for every started 100 MB", () => {
    expect(startLimit(0)).toBe(3 * 60_000);
    expect(startLimit(1)).toBe(4 * 60_000);
    expect(startLimit(100 * MB)).toBe(4 * 60_000);
    expect(startLimit(308 * MB)).toBe(7 * 60_000);
  });

  it("counts the database, its logs and the largest copy", { timeout: 30_000 }, async () => {
    const home = makeHome();
    const copies = join(home, "backups", "database");
    mkdirSync(copies, { recursive: true });
    const file = (path: string, bytes: number) => {
      writeFileSync(path, "");
      truncateSync(path, bytes);
    };
    file(join(home, "codeden.db"), 60 * MB);
    file(join(home, "codeden.db-wal"), 25 * MB);
    file(join(home, "codeden.db-journal"), 25 * MB);
    file(join(copies, "daily.db"), 100 * MB);
    file(join(copies, "manual.db"), 95 * MB);
    process.env.STUCK_SERVER_MODE = "record-path";
    const timers = vi.spyOn(globalThis, "setTimeout");
    const server = new ServerProcess({ ...options(home), entry: STUCK });
    servers.push(server);
    await server.start();
    // 210 MB: three started hundreds of MB.
    expect(timers.mock.calls.map(([, delay]) => delay)).toContain(6 * 60_000);
  });
});
