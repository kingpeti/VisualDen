import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as identity from "../src/identity.fork";
import { deepLinkUrl, parseDeepLink, passwordProblem } from "../src/index";

describe("VisualDen's identity", () => {
  it("has the values the owner decided: an installed app and its data hang on them", () => {
    expect({ ...identity }).toMatchObject({
      PRODUCT_NAME: "VisualDen",
      SLUG: "visualden",
      APP_ID: "com.kingpeti.visualden",
      REPOSITORY: "kingpeti/VisualDen",
      DATA_FOLDER: ".visualden",
      CLONE_FOLDER: "visualden-projects",
      DEFAULT_PORT: 4417,
    });
  });

  it("has values that file systems, installers and links accept", () => {
    expect(identity.PRODUCT_NAME).toMatch(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/);
    expect(identity.SLUG).toMatch(/^[a-z][a-z0-9]{0,39}$/);
    expect(identity.APP_ID).toMatch(/^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/);
    expect(identity.REPOSITORY).toMatch(/^[\w.-]+\/[\w.-]+$/);
    expect(Number.isInteger(identity.DEFAULT_PORT)).toBe(true);
    expect(identity.DEFAULT_PORT).toBeGreaterThanOrEqual(1024);
    expect(identity.DEFAULT_PORT).toBeLessThanOrEqual(65_535);
    expect([4317, 5317]).not.toContain(identity.DEFAULT_PORT);
  });

  it("needs no import and no build", () => {
    const source = readFileSync(new URL("../src/identity.fork.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*(?:import|export \* from|export (?:const )?enum|namespace)\b/m);
    for (const line of source.split("\n").filter((text) => text.startsWith("export")))
      expect(line).toMatch(/^export const [A-Z_]+ =/);
  });

  it("answers its own links and never CodeDen's", () => {
    expect(deepLinkUrl({ kind: "inbox" })).toBe("visualden://inbox");
    expect(parseDeepLink("visualden://inbox")).toEqual({ kind: "inbox" });
    expect(parseDeepLink("codeden://inbox")).toBeNull();
  });

  it("refuses its own name as a network password", () => {
    expect(passwordProblem("visualden 2026 07 31")).toContain("very common password");
  });
});
