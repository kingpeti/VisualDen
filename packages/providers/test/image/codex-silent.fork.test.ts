import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderStatus } from "@codeden/contracts";
import { expect, it, onTestFinished, vi } from "vitest";
import { CodexImageEngine } from "../../src/image/codex";
import { tempDir } from "./helpers";

/** Stands in for `codex app-server`: writes its process id at `initialize` and never answers. */
const silentCodex = (pidFile: string) => `
import { writeFileSync } from "node:fs";
process.stdin.on("data", () => writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)));
`;

/** What waits for Codex, and what its caller gets at the time limit. Shortest limit first. */
const CALLS = [
  {
    run: async (engine: CodexImageEngine) => (await engine.detect()).reason,
    limit: 20_000,
    answer: "Could not check Codex image generation: timed out",
  },
  {
    run: (engine: CodexImageEngine, outputDir: string) =>
      engine.generate({ prompt: "a red circle", outputDir }).catch((error: Error) => error.message),
    limit: 300_000,
    answer: "Image generation timed out after 300s",
  },
];

it("gives up at the time limit and leaves no process behind when Codex never answers", async () => {
  const dir = tempDir();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });
  const calls = CALLS.map(({ run, limit, answer }, index) => {
    const pidFile = join(dir, `${index}.pid`);
    const script = join(dir, `${index}.mjs`);
    writeFileSync(script, silentCodex(pidFile));
    const status = { installed: true, supported: true, loggedIn: true } as ProviderStatus;
    const engine = new CodexImageEngine({
      executable: { kind: "node-script", path: process.execPath, script },
      detectStatus: async () => status,
    });
    return { pidFile, limit, answer, answered: run(engine, dir) };
  });
  const pids = await vi.waitFor(() => {
    const written = calls.map(({ pidFile }) => Number(readFileSync(pidFile, "utf8")));
    for (const pid of written) expect(pid).toBeGreaterThan(0);
    return written;
  }, 20_000);

  let passed = 0;
  for (const { limit, answer, answered } of calls) {
    await vi.advanceTimersByTimeAsync(limit - passed);
    passed = limit;
    expect(await answered).toBe(answer);
  }
  await vi.waitFor(() => {
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  }, 10_000);
}, 40_000);
