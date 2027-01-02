// Fork: a command with a line break never passes on its first line alone (whole-command.fork.ts).
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { ProcessSupervisor } from "../src/process/supervisor";

it("never counts a command as passed when a later line of it fails", async () => {
  const supervisor = new ProcessSupervisor();
  const run = async (command: string) => {
    let output = "";
    const onOutput = (chunk: string) => {
      output += chunk;
    };
    const { exitCode } = await supervisor.runShell(command, { cwd: tmpdir(), onOutput });
    return { exitCode, output };
  };
  const isWindows = process.platform === "win32";
  for (const lineBreak of ["\n", "\r\n"]) {
    expect(await run(`echo ran${lineBreak}exit 1`)).toEqual({
      exitCode: 1,
      output: isWindows ? expect.stringContaining("has a line break") : expect.any(String),
    });
  }
  // One at the end alone is no second line.
  expect(await run("echo ran\n")).toEqual({
    exitCode: 0,
    output: expect.stringMatching(/^ran\r?\n$/),
  });
});
