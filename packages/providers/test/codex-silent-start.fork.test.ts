import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { CodexSession } from "../src/codex/session";
import { AgentProcesses } from "../src/util/agent-process";

/**
 * Stands in for `codex app-server`: writes down each request with its process id, answers as many
 * as the file `answers` says when it starts, and is silent after that. It ignores `SIGTERM`, so it
 * runs until it is killed by force, for two minutes at most.
 */
const CODEX = `
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
let answers = Number(readFileSync("answers", "utf8"));
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (id === undefined) return;
  appendFileSync("asked", process.pid + " " + method + "\\n");
  if (answers-- <= 0) return;
  console.log(JSON.stringify({ id, result: { thread: { id: "thread" }, turn: { id: "turn" } } }));
});
process.on("SIGTERM", () => {});
setTimeout(() => process.exit(), 120_000);
`;

/** Waits in real time. `vi.waitFor` would move the fake clock too, past limits still to be checked. */
const { setTimeout: realTimeout } = globalThis;
async function eventually(isSo: () => boolean) {
  while (!isSo()) await new Promise((resolve) => realTimeout(resolve, 20));
}

/** A session with a stand-in of its own, in a folder of its own. */
function open(root: string, answers: number) {
  const cwd = mkdtempSync(join(root, "session-"));
  const script = join(cwd, "codex.mjs");
  writeFileSync(script, CODEX);
  const willAnswer = (count: number) => writeFileSync(join(cwd, "answers"), String(count));
  willAnswer(answers);
  const processes = new AgentProcesses();
  const session = new CodexSession(
    {
      sessionId: "session",
      role: "agent",
      cwd,
      autonomy: "auto",
      mcpServers: [],
      additionalDirectories: [],
      planMode: false,
    },
    { executable: { kind: "node-script", path: process.execPath, script }, processes },
  );
  const log = join(cwd, "asked");
  const asked = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  const pids = () => asked().map((line) => Number.parseInt(line, 10));
  /** Waits until Codex was asked this, by so many processes. */
  const until = (method: string, count = 1) =>
    eventually(() => asked().filter((line) => line.endsWith(method)).length === count);
  return { session, pids, running: () => processes.running().length, until, willAnswer };
}

/** What the call fails with, and after how long. */
function failureOf(call: Promise<void>) {
  const began = Date.now();
  return call.then(
    () => ({ error: null, tookMs: 0 }),
    (error: Error) => ({ error: error.message, tookMs: Date.now() - began }),
  );
}

it("gives up on a silent Codex in time, and stops it when the session is closed", async () => {
  const root = mkdtempSync(join(tmpdir(), "visualden-codex-start-"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const closed = open(root, 0);
  const crashed = open(root, 99);
  const silent = open(root, 0);
  const halfSilent = open(root, 1);
  onTestFinished(() => {
    vi.useRealTimers();
    const pids = [closed, crashed, silent, halfSilent].flatMap((opened) => opened.pids());
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It has ended.
      }
    }
    // Windows holds the folder a process ran in for a moment after its end.
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  const closedStart = failureOf(closed.session.start());
  await closed.until("initialize");
  await closed.session.close();
  expect((await closedStart).error).toBe("Session is closed");

  // It crashed between two turns and stays silent when the next message starts it again. What
  // starts in between archives the conversation.
  await crashed.session.start();
  process.kill(crashed.pids()[0] as number, "SIGKILL");
  await crashed.until("thread/archive");
  crashed.willAnswer(0);
  const hello = { text: "hello", attachments: [] };
  const message = failureOf(crashed.session.send(hello));
  await crashed.until("initialize", 3);
  // No further than the limit: the silent one is killed 1.5 seconds later.
  await vi.advanceTimersByTimeAsync(25_000);
  // The server waits 30 seconds for a message and 60 for a start.
  const unanswered = await message;
  expect(unanswered.error).toBe("Codex did not answer within 25 seconds");
  expect(unanswered.tookMs).toBeLessThan(30_000);

  // The silent one ends only when the next one already runs a turn, which goes on.
  crashed.willAnswer(99);
  await crashed.session.send(hello);
  const start = failureOf(silent.session.start());
  await silent.until("initialize");
  const threadStart = failureOf(halfSilent.session.start()).then((failure) => ({
    ...failure,
    running: halfSilent.running(),
  }));
  await halfSilent.until("thread/start");
  // With time to kill it by force, but not to go on without its end.
  await vi.advanceTimersByTimeAsync(5 * 60_000 + 4_000);
  const unstarted = await start;
  expect(unstarted.error).toBe("Codex did not answer within 45 seconds");
  expect(unstarted.tookMs).toBeLessThan(60_000);

  // Codex may wait for MCP servers there, so this takes longer. The process has ended by then,
  // because only one at a time may have the conversation open.
  const unopened = await threadStart;
  expect(unopened.error).toBe("Codex did not open the conversation within 5 minutes");
  expect(unopened.running).toBe(0);

  await eventually(() => closed.running() + silent.running() === 0 && crashed.running() === 1);
  await expect(crashed.session.send(hello)).rejects.toThrow("A turn is already running");
}, 60_000);
