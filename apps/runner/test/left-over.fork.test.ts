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
const STARTED = Date.parse(lock.startedAt);
const HOUR = 3_600_000;
const row = (over: Partial<ProcessRow>): ProcessRow => ({
  pid: lock.pid,
  ppid: 1,
  exe: null,
  commandLine: `node runner.js --home ${HOME}`,
  cwd: null,
  startedAt: STARTED,
  ...over,
});
const other = row({ commandLine: "notepad", startedAt: STARTED + HOUR });
const sibling = { ...other, commandLine: `node runner.js --home ${HOME}-dev` };

it.each([
  ["is there, though it doesn't answer", async () => [row({})], true],
  ["got its home from the environment", async () => [row({ commandLine: "node main.js" })], true],
  [
    "started later by a clock that was changed",
    async () => [row({ startedAt: STARTED + HOUR })],
    true,
  ],
  ["doesn't say when it started", async () => [{ ...other, startedAt: null }], true],
  ["is not in the list", async () => [{ ...other, pid: lock.pid + 1 }], true],
  ["can't be listed", () => Promise.reject(new Error("timed out")), true],
  ["is another program, which started later", async () => [other], false],
  ["is the later runner of another home", async () => [sibling], false],
])("a process that %s", async (_what, round: () => Promise<ProcessRow[]>, isLeft) => {
  expect(await isRunnerLeft(LOCK_FILE, lock, round)).toBe(isLeft);
});

it("is gone when its process is", async () => {
  const gone = { ...lock, pid: 2 ** 30 };
  expect(await isRunnerLeft(LOCK_FILE, gone, async () => [row({})])).toBe(false);
});
