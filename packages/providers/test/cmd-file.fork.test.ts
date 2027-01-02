import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ResolvedCommand, runCommand } from "../src/util/exec";

/** Runs a `.cmd` file that hands its arguments on to a program, which prints them. */
async function printed(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "visualden-cmd-"));
  try {
    writeFileSync(join(dir, "print.js"), "console.log(JSON.stringify(process.argv.slice(2)))");
    const tool: ResolvedCommand = { kind: "shell-script", path: join(dir, "a,b.cmd") };
    writeFileSync(tool.path, `@"${process.execPath}" "%~dp0print.js" %*\r\n`);
    return await runCommand(tool, args, { cwd: dir, timeoutMs: 60_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("the arguments of a .cmd file", () => {
  it.skipIf(process.platform !== "win32")("arrive as they are", { timeout: 90_000 }, async () => {
    const args = [
      "",
      "C:\\a b\\",
      "C:\\R&D\\x|y<z>",
      "C:\\100%\\%PATH%\\%%",
      "C:\\a^b\\!PATH!\\(c)",
    ];
    const run = await printed(args);
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual(args);
  });

  it("are refused when they can't arrive as they are", async () => {
    for (const unsafe of ['a"b', "a\nb", "a\rb", "a\0b"]) {
      const run = await printed([unsafe]);
      expect(run.error?.message, JSON.stringify(unsafe)).toContain("can't be given");
      expect(run.stdout).toBe("");
    }
  });
});
