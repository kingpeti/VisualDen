// Fork (Shared hook points): the key `fork` of the settings.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defaultSettings, ForkSettings, Settings } from "../src/index";

/** The settings with a part of the test's own, added the way a feature adds one. */
const WithSample = Settings.extend({
  fork: ForkSettings.extend({
    sample: z
      .object({ enabled: z.boolean().default(false), limit: z.int().default(3) })
      .prefault({}),
  }).prefault({}),
});

describe("the fork's settings", () => {
  it("keeps a file from before the key existed", () => {
    const { fork: _fork, ...old } = Settings.parse({ appearance: { theme: "light" } });
    expect(Settings.parse(old)).toEqual({ ...old, fork: defaultSettings().fork });
    expect(WithSample.parse(old).fork).toMatchObject({ sample: { enabled: false, limit: 3 } });
  });

  it("fills a part up from its defaults, and drops the part of a feature that is gone", () => {
    const saved = WithSample.parse({ fork: { sample: { limit: 5 } } });
    expect(saved.fork).toMatchObject({ sample: { enabled: false, limit: 5 } });
    expect(Settings.parse(saved).fork).not.toHaveProperty("sample");
  });

  it("refuses a wrong value", () => {
    expect(WithSample.safeParse({ fork: { sample: { limit: "many" } } }).success).toBe(false);
    expect(Settings.safeParse({ fork: "on" }).success).toBe(false);
  });
});
