// Fork (Shared hook points): how the key `fork` is loaded, changed and saved.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultSettings, ForkSettings, Settings } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { deepMerge, SettingsStore } from "../src/settings-store";

let folder: string;
let file: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "codeden-fork-settings-"));
  file = join(folder, "settings.json");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("loads a settings file from before the key existed and leaves it alone", () => {
  const { fork: _fork, ...old } = Settings.parse({ appearance: { theme: "light" } });
  writeFileSync(file, JSON.stringify(old));
  const store = new SettingsStore(file);
  expect(store.reset).toBeNull();
  expect(store.get()).toEqual({ ...old, fork: defaultSettings().fork });
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(old);
});

it("changes one value of a part and leaves its others alone; null resets the part", () => {
  const WithSample = Settings.extend({
    fork: ForkSettings.extend({
      sample: z
        .object({ enabled: z.boolean().default(false), limit: z.int().default(3) })
        .prefault({}),
    }).prefault({}),
  });
  const before = WithSample.parse({ fork: { sample: { enabled: true } } });
  const change = (sample: unknown) =>
    WithSample.parse(deepMerge(before, { fork: { sample } })).fork;
  expect(change({ limit: 5 })).toMatchObject({ sample: { enabled: true, limit: 5 } });
  expect(change(null)).toMatchObject({ sample: { enabled: false, limit: 3 } });
});
