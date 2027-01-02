import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { forkCodexThread } from "../src/codex/fork";
import { archiveThreadOnce, hideCodexHistory, listCodexHistory } from "../src/codex/history";
import type { ResolvedCommand } from "../src/util/exec";

/**
 * Stands in for `codex app-server`: writes its process id at the first request it leaves
 * unanswered, which is `initialize` or, with `greets`, the one after the handshake.
 */
const silentCodex = (pidFile: string, greets: boolean) => `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
let greets = ${greets};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id } = JSON.parse(line);
  if (id === undefined) return;
  if (greets) console.log(JSON.stringify({ id, result: {} }));
  else writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  greets = false;
});
`;

const message = (error: Error) => error.message;

/**
 * What waits for Codex, what it gets, and how long the server waits for it (for archiving: for the
 * message that waits until it is done). Shortest first.
 */
const CALLS: {
  serverWaitsMs: number;
  run: (exe: ResolvedCommand, cwd: string) => Promise<unknown>;
  answer: unknown;
}[] = [
  {
    serverWaitsMs: 30_000,
    run: (exe, cwd) => archiveThreadOnce(exe, "thread", { cwd }),
    answer: false,
  },
  {
    serverWaitsMs: 60_000,
    run: (exe, cwd) => forkCodexThread(exe, "thread", { cwd }).catch(message),
    answer: expect.stringContaining("Codex did not answer within 45 seconds"),
  },
  {
    serverWaitsMs: 60_000,
    run: (exe) => listCodexHistory(exe, ["thread"]).catch(message),
    answer: "Codex did not answer within 45 seconds",
  },
  {
    serverWaitsMs: 120_000,
    // The second one is asked for when Codex is stopped already.
    run: (exe) =>
      hideCodexHistory(exe, ["thread", "next"]).then(({ failed }) => failed[1]?.message, message),
    answer: "Codex did not answer within 110 seconds",
  },
];

it("fails in time and leaves no process behind when Codex goes silent", async () => {
  const dir = mkdtempSync(join(tmpdir(), "visualden-codex-silent-"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });
  const cases = CALLS.flatMap((call) => [
    { ...call, greets: false },
    { ...call, greets: true },
  ]);
  const calls = cases.map(({ serverWaitsMs, run, answer, greets }, index) => {
    const pidFile = join(dir, `${index}.pid`);
    const script = join(dir, `${index}.mjs`);
    writeFileSync(script, silentCodex(pidFile, greets));
    const answered = vi.fn();
    void run({ kind: "node-script", path: process.execPath, script }, dir).then(answered);
    return { pidFile, serverWaitsMs, answer, answered };
  });
  const pids = await vi.waitFor(() => {
    const written = calls.map(({ pidFile }) => Number(readFileSync(pidFile, "utf8")));
    for (const pid of written) expect(pid).toBeGreaterThan(0);
    return written;
  }, 20_000);

  let now = 0;
  for (const { serverWaitsMs, answer, answered } of calls) {
    // `waitFor` moves the fake time on too, by 10 seconds at most.
    const until = serverWaitsMs - 10_000;
    await vi.advanceTimersByTimeAsync(until - now);
    now = until;
    await vi.waitFor(() => expect(answered).toHaveBeenCalledWith(answer), 10_000);
  }
  await vi.waitFor(() => {
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  }, 10_000);
}, 60_000);
