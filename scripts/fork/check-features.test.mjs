import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkFeatures, FEATURES } from "./check-features.mjs";
import { BUSY } from "./footprint.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("./check-features.mjs", import.meta.url));

describe("fork feature check", () => {
  it("finds every fork feature in this checkout (an upstream sync dropped one if this fails)", () => {
    expect(checkFeatures(root).filter((f) => f.missing.length > 0)).toEqual([]);
  });

  it("has one FORK.md section per feature", () => {
    const manifest = readFileSync(join(root, "FORK.md"), "utf8");
    for (const { name } of FEATURES) expect(manifest).toContain(`### ${name}\n`);
  });

  it("names the list whose call is gone, and the ledger guards the call's file", () => {
    const copy = mkdtempSync(join(tmpdir(), "fork-check-"));
    try {
      const { anchors } = FEATURES.find(({ name }) => name === "Shared hook points");
      const calls = anchors.filter(([, , list]) => list);
      expect(calls.length).toBeGreaterThan(0);
      const withoutFiles = checkFeatures(copy).flatMap(({ missing }) => missing);
      for (const [file, , list] of calls)
        expect(withoutFiles).toContain(`${file}: file missing (the call of ${list})`);
      for (const [file, text, list] of calls) {
        const source = readFileSync(join(root, file), "utf8");
        mkdirSync(dirname(join(copy, file)), { recursive: true });
        writeFileSync(join(copy, file), source.replace(text, ""));
        expect(checkFeatures(copy).flatMap(({ missing }) => missing)).toContain(
          `${file}: no ${JSON.stringify(text)} (the call of ${list})`,
        );
        expect(BUSY).toContain(file);
      }
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("exits 1 and names the missing anchors", () => {
    const empty = mkdtempSync(join(tmpdir(), "fork-check-"));
    try {
      const run = spawnSync(process.execPath, [script, empty], { encoding: "utf8" });
      expect(run.status).toBe(1);
      expect(run.stdout).toContain("MISSING Run in terminal");
      expect(run.stdout).toContain("apps/web/src/lib/terminal-run.ts: file missing");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
