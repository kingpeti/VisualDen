// Fork (#6): going back to a copy of VisualDen's own data alone.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dateText } from "@codeden/contracts";
import { backupFolder, listCopies, storeCopies } from "@codeden/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { homePaths } from "../../server/src/paths";
import { backupCommand } from "../src/backup-command.fork";

let home: string;
let lines: string[];
const store = () => join(home, "visualden.db");

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "store-command-"));
  lines = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((line) => void lines.push(String(line)));
  for (const [file, name] of [
    [join(home, "codeden.db"), "20261107084614_init"],
    [store(), "0001_record"],
  ] as const) {
    const database = new DatabaseSync(file);
    database.exec("CREATE TABLE __drizzle_migrations (name TEXT PRIMARY KEY)");
    database.prepare("INSERT INTO __drizzle_migrations VALUES (?)").run(name);
    database.close();
  }
  expect(await backupCommand(["now"], home)).toBe(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

it("puts only VisualDen's own data back, and says what to do next", async () => {
  const paths = homePaths(home);
  const [copy] = storeCopies(paths);
  const copied = readFileSync(join(backupFolder(paths), copy?.name ?? ""));
  const main = readFileSync(join(home, "codeden.db"));
  writeFileSync(store(), "damaged");
  lines = [];

  expect(await backupCommand(["restore", copy?.name ?? ""], home)).toBe(0);

  const aside = lines[1]?.match(/kept at (.+)\.$/)?.[1] ?? "";
  expect(lines).toEqual([
    `VisualDen's own data is the copy from ${dateText(copy?.createdAt ?? "")} (1 minute old) again.`,
    `The file from before is kept at ${aside}.`,
    "Start VisualDen to go on. What was held or approved after the copy is gone, so factories, automations and messages to sessions about their pull requests are off until you turn them on.",
  ]);
  expect(readFileSync(aside, "utf8")).toBe("damaged");
  expect(readFileSync(join(home, "codeden.db")).equals(main)).toBe(true);
  expect(readFileSync(store()).equals(copied)).toBe(true);
});

it("refuses while a server has the data folder", async () => {
  const [copy] = storeCopies(homePaths(home));
  const server = new DatabaseSync(join(home, "codeden.db.owner"));
  server.exec("BEGIN IMMEDIATE");
  const before = readFileSync(store());
  try {
    await expect(backupCommand(["restore", copy?.name ?? ""], home)).rejects.toThrow(
      "VisualDen is running on this data folder.",
    );
  } finally {
    server.close();
  }
  expect(readFileSync(store()).equals(before)).toBe(true);
});

it("names both files from before after a restore of both", async () => {
  lines = [];
  expect(await backupCommand(["restore", listCopies(homePaths(home))[0]?.name ?? ""], home)).toBe(
    0,
  );
  expect(lines.filter((line) => line.includes("from before is kept at"))).toHaveLength(2);
});
