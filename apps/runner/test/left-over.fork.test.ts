// Fork: whether a runner is left after it was told to stop (#5, left-over.fork.ts).
import { join } from "node:path";
import { RUNNER_PROTOCOL_VERSION, type RunnerLock } from "@codeden/contracts";
import { expect, it } from "vitest";
import { isRunnerLeft } from "../src";
import type { ProcessRow } from "../src/process/inside";

const HOME = join("/home", "me", ".visualden");
const LOCK_FILE = join(HOME, "runner", "runner.json");
// This test's own process is alive, and nothing answers on its port.
const lock: RunnerLock = {
  pid: process.pid,
  port: 1,
  token: "n".repeat(64),
  version: "test",
  protocolVersion: RUNNER_PROTOCOL_VERSION,
  runnerId: "one",
  startedAt: new Date().toISOString(),
  providers: [],
};
const row = (commandLine: string, pid = lock.pid): ProcessRow => ({
  pid,
  ppid: 1,
  exe: null,
  commandLine,
  cwd: null,
  startedAt: Date.parse(lock.startedAt),
});
const mine = row(`node runner.js --home ${HOME}`);

it.each([
  ["is there, though it doesn't answer", async () => [mine], true],
  ["is another program", async () => [row("notepad")], false],
  ["has ended meanwhile", async () => [row("notepad", lock.pid + 1)], false],
  ["can't be seen", () => Promise.reject(new Error("timed out")), true],
  ["can't be seen in an empty list", async () => [], true],
])("the process %s", async (_what, round: () => Promise<ProcessRow[]>, isLeft) => {
  expect(await isRunnerLeft(LOCK_FILE, lock, round)).toBe(isLeft);
});

it("is gone when its process is", async () => {
  const gone = { ...lock, pid: 2 ** 30 };
  expect(await isRunnerLeft(LOCK_FILE, gone, async () => [mine])).toBe(false);
});
