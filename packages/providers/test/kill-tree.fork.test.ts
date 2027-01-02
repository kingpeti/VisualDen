import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { killTree, spawnResolved } from "../src/util/exec";

/**
 * Runs until it is ended, and starts the next program in its arguments. Writes down what it started,
 * that it runs and that it was told to end. "stays" does nothing else about that, as a program that
 * ignores `SIGTERM`, and starts the next one again when it ends.
 */
const PROGRAM = `
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
const [node, script, log, answer, ...next] = process.argv;
process.on("SIGTERM", () => {
  appendFileSync(log, "told " + process.pid + "\\n");
  if (answer === "ends") process.exit();
});
const start = () => {
  const started = spawn(node, [script, log, ...next], { stdio: "ignore" });
  appendFileSync(log, "starts " + started.pid + "\\n");
  if (answer === "stays") started.on("exit", start);
};
if (next.length > 0) start();
appendFileSync(log, "runs " + process.pid + "\\n");
setInterval(() => {}, 1_000);
`;

/** What a provider's program and the one it started do, and how many the first one starts. */
const TREES = [
  { answers: ["stays", "stays"], starts: 1 },
  { answers: ["stays", "ends"], starts: 2 },
  { answers: ["ends", "stays"], starts: 1 },
];

/** Also when nobody has collected it yet, as in a container without an init. */
const hasEnded = (pid: number) => {
  try {
    process.kill(pid, 0);
    return (
      process.platform === "linux" && readFileSync(`/proc/${pid}/stat`, "utf8").includes(") Z ")
    );
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
};

// Windows has no signal to ignore: there `taskkill` ends the whole tree at once.
it.skipIf(process.platform === "win32")(
  "ends a provider's program that ignores SIGTERM, and what it started",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "visualden-kill-tree-"));
    const script = join(dir, "program.mjs");
    writeFileSync(script, PROGRAM);
    const trees = TREES.map(({ answers, starts }, index) => {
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
      return { child, pids, starts };
    });
    const everyPid = () => trees.flatMap(({ pids }) => [...pids("runs"), ...pids("starts")]);
    onTestFinished(() => {
      for (const pid of everyPid()) {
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

    const told = trees.map(({ pids }) => pids("runs"));
    for (const { child } of trees) killTree(child);

    await vi.waitFor(() => {
      expect(everyPid().filter((pid) => !hasEnded(pid))).toEqual([]);
    }, 10_000);
    // Each could end by itself first.
    expect(trees.map(({ pids }) => pids("told"))).toEqual(told);
    for (const { pids, starts } of trees) expect(pids("starts")).toHaveLength(starts);
  },
  30_000,
);
