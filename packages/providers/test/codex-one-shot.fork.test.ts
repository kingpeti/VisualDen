import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { CodexUtilityModel } from "../src/codex/one-shot";

/** Where the stand-in for `codex app-server` fails, how, and the error the caller gets. */
const CASES = [
  { step: "spawn", how: "exits", error: "exited (code 3)" },
  { step: "thread/start", how: "exits", error: "exited (code 3)" },
  { step: "initialize", how: "goes silent", error: "out of time" },
  { step: "thread/start", how: "goes silent", error: "out of time" },
  { step: "turn/start", how: "goes silent", error: "out of time" },
  { step: "thread/start", how: "refuses", error: "no thread" },
];

/** Answers every step before the failing one, where it writes its process id to `pidFile`. */
const fakeCodex = (step: string, how: string, pidFile: string) => `
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const how = ${JSON.stringify(how)};
const fails = (step) => {
  if (step !== ${JSON.stringify(step)}) return false;
  writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
  if (how === "exits") process.exit(3);
  return true;
};
fails("spawn");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  const failed = fails(method);
  if (id === undefined || (failed && how !== "refuses")) return;
  const answer = failed ? { error: { code: -32000, message: "no thread" } } : { result: { thread: { id: "t" } } };
  console.log(JSON.stringify({ id, ...answer }));
});
`;

it("fails and leaves no process behind when Codex exits, goes silent or refuses", async () => {
  const dir = mkdtempSync(join(tmpdir(), "visualden-one-shot-"));
  // The runner has no handler for these, so a single one ends it.
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  try {
    await Promise.all(
      CASES.map(async ({ step, how, error }, index) => {
        const pidFile = join(dir, `${index}.pid`);
        const script = join(dir, `${index}.mjs`);
        writeFileSync(script, fakeCodex(step, how, pidFile));
        const model = new CodexUtilityModel(() => ({
          kind: "node-script",
          path: process.execPath,
          script,
        }));
        // Ends the call the way its time limit does, but only once Codex is at the step.
        const limit = new AbortController();
        const failed = expect(
          model.runOneShot({ prompt: "hi", signal: limit.signal }),
        ).rejects.toThrow(error);
        const pid = await vi.waitFor(() => {
          const written = Number(readFileSync(pidFile, "utf8"));
          expect(written).toBeGreaterThan(0);
          return written;
        }, 20_000);
        if (how === "goes silent") limit.abort(new Error("out of time"));
        await failed;
        await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 10_000);
      }),
    );
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off("unhandledRejection", unhandled);
    rmSync(dir, { recursive: true, force: true });
  }
}, 40_000);
