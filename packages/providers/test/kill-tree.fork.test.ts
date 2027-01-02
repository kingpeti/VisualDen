import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { killTree, spawnResolved } from "../src/util/exec";

/**
 * Runs until it is ended, and starts the next program in its arguments. Writes down that it runs and
 * that it was told to end; "stays" does nothing else about it, as a program that ignores `SIGTERM`.
 */
const PROGRAM = `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const [node, script, log, answer, ...next] = process.argv;
process.on("SIGTERM", () => {
  appendFileSync(log, "told " + process.pid + "\\n");
  if (answer === "ends") process.exit();
});
if (next.length > 0) spawn(node, [script, log, ...next], { stdio: "ignore" });
appendFileSync(log, "runs " + process.pid + "\\n");
setInterval(() => {}, 1_000);
`;

/** A provider's program, and the one it started. */
const TREES = [
  ["stays", "stays"],
  ["stays", "ends"],
  ["ends", "stays"],
];

// Windows has no signal to ignore: there `taskkill` ends the whole tree at once.
it.skipIf(process.platform === "win32")(
  "ends a provider's program that ignores SIGTERM, and what it started",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "visualden-kill-tree-"));
    const script = join(dir, "program.mjs");
    writeFileSync(script, PROGRAM);
    const trees = TREES.map((answers, index) => {
      const log = join(dir, `${index}.log`);
      writeFileSync(log, "");
      const child = spawnResolved(
        { kind: "node-script", path: process.execPath, script },
        [log, ...answers],
        { stdio: "ignore" },
      );
      const pids = (word: string) =>
        [...readFileSync(log, "utf8").matchAll(new RegExp(`${word} (\\d+)`, "g"))]
          .map(([, pid]) => Number(pid))
          .sort();
      return { child, pids };
    });
    onTestFinished(() => {
      for (const pid of trees.flatMap(({ pids }) => pids("runs"))) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // Gone, as it should be.
        }
      }
      rmSync(dir, { recursive: true, force: true });
    });
    await vi.waitFor(() => {
      for (const { pids } of trees) expect(pids("runs")).toHaveLength(2);
    }, 10_000);

    for (const { child } of trees) killTree(child);

    await vi.waitFor(() => {
      for (const pid of trees.flatMap(({ pids }) => pids("runs")))
        expect(() => process.kill(pid, 0)).toThrow("ESRCH");
    }, 10_000);
    // Each could end by itself first.
    for (const { pids } of trees) expect(pids("told")).toEqual(pids("runs"));
  },
  30_000,
);
