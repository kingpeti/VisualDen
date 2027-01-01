import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureHome, resolveHome } from "../src/paths";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fork-data-folder-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("refuses a data folder that can't be one before it makes anything", () => {
  const unfilled = join(root, "~", "den");
  expect(() => resolveHome(homedir())).toThrow("The data folder can't be");
  expect(() => resolveHome(unfilled)).toThrow("nothing replaced ~");
  vi.stubEnv("CODEDEN_HOME", unfilled);
  expect(() => resolveHome()).toThrow("nothing replaced ~");
  expect(() => ensureHome(unfilled)).toThrow("nothing replaced ~");
  expect(() => ensureHome("")).toThrow("path is empty");
  expect(readdirSync(root)).toEqual([]);
});
