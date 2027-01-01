import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { homeFromArgs } from "../../cli/src/launcher";
import { ensureHome, resolveHome } from "../src/paths";

/** Every way the data folder's setting comes in checks it (`dataFolder` in the contracts). */
describe("a data folder that can't be one", () => {
  let root = "";
  /** As a shell passes `--home=~/den` on. */
  let unfilled = "";

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fork-data-folder-"));
    unfilled = join(root, "~", "den");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  it("is refused by the server, before it makes anything", () => {
    expect(() => resolveHome(homedir())).toThrow("The data folder can't be");
    expect(() => resolveHome(unfilled)).toThrow("nothing replaced ~");
    vi.stubEnv("CODEDEN_HOME", unfilled);
    expect(() => resolveHome()).toThrow("nothing replaced ~");
    expect(() => ensureHome(unfilled)).toThrow("nothing replaced ~");
    expect(() => ensureHome("")).toThrow("path is empty");
    expect(readdirSync(root)).toEqual([]);
  });

  it("is refused by the command line", () => {
    for (const args of [["--home", unfilled], [`--home=${unfilled}`]])
      expect(() => homeFromArgs(args, {})).toThrow("nothing replaced ~");
    expect(() => homeFromArgs([], { CODEDEN_HOME: unfilled })).toThrow("nothing replaced ~");
    // `--home "$UNSET"` must not go on with the usual folder, nor with the current one.
    for (const args of [["--home", ""], ["--home="]])
      expect(() => homeFromArgs(args, {})).toThrow("path is empty");
  });

  it("is refused by a runner, which names the reason and ends", () => {
    const main = fileURLToPath(new URL("../../runner/src/main.ts", import.meta.url));
    const runner = spawnSync(
      process.execPath,
      ["--import", "tsx", main, "--home", unfilled, "--no-builtin"],
      { encoding: "utf8", timeout: 60_000 },
    );
    expect(runner.stdout).toContain("failed to start: The data folder can't be");
    expect(runner.status).toBe(1);
    expect(readdirSync(root)).toEqual([]);
  });
});
