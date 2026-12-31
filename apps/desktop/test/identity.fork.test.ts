import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs file without type declarations
import config, { ownCheckoutOnly, repositoryOf } from "../electron-builder.fork.mjs";
import { parseLaunchArgs } from "../src/main/args";
import { bootPage } from "../src/main/boot-page";
import { browserUserAgent } from "../src/main/browser/policy";
import { appMenuTemplate, type MenuActions } from "../src/main/menu";
import { ownText } from "../src/main/own-text.fork";

/** Every text in a value, with the path that leads to it. */
function texts(value: unknown, path = ""): [string, string][] {
  if (typeof value === "string") return [[path, value]];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => texts(inner, `${path}.${key}`));
}

describe("the installer", () => {
  it("has no name of the official app left, so that neither replaces the other", () => {
    const upstream = texts(config).filter(([, text]) => /codeden|leon/i.test(text));
    // The copyright of the code stays its author's.
    expect(upstream.map(([path]) => path)).toEqual([".copyright"]);
  });

  it("carries VisualDen's names where Windows, macOS and Linux tell two apps apart", () => {
    expect(config).toMatchObject({
      appId: "com.kingpeti.visualden",
      productName: "VisualDen",
      extraMetadata: { name: "visualden" },
      protocols: [{ schemes: ["visualden"] }],
      publish: [{ owner: "kingpeti", repo: "VisualDen" }],
      win: { executableName: "VisualDen" },
      nsis: { shortcutName: "VisualDen" },
      linux: { executableName: "visualden" },
    });
  });

  it("is only made in VisualDen's own checkout", () => {
    const own = "git@github.com:kingpeti/VisualDen.git\n";
    const other = "https://github.com/somebody/VisualDen.git\n";
    expect(repositoryOf(own)).toBe("kingpeti/VisualDen");
    for (const address of [
      "https://github.com/kingpeti/VisualDen",
      "git@github.com-work:kingpeti/VisualDen.git",
      "ssh://git@ssh.github.com:443/kingpeti/VisualDen.git",
    ])
      expect(repositoryOf(address)).toBe("kingpeti/VisualDen");
    expect(() => ownCheckoutOnly([{ name: "nsis" }], own)).not.toThrow();
    for (const origin of [other, ""])
      expect(() => ownCheckoutOnly([{ name: "nsis" }], origin)).toThrow("kingpeti/VisualDen");
    expect(() => ownCheckoutOnly([{ name: "dir" }], other)).not.toThrow();
  });
});

describe("the app", () => {
  it("opens its own folder and answers its own links", () => {
    expect(parseLaunchArgs([], {}).home).toBe(join(homedir(), ".visualden"));
    expect(parseLaunchArgs(["visualden://inbox"], {}).deepLink).toBe("visualden://inbox");
    expect(parseLaunchArgs(["codeden://inbox"], {}).deepLink).toBeNull();
  });

  it.each(["darwin", "win32"] as const)("says VisualDen in its menus on %s", (platform) => {
    const labels = texts(appMenuTemplate(platform, {} as MenuActions)).map(([, text]) => text);
    expect(labels).toContain("Retry Loading VisualDen");
    expect(labels.join()).not.toContain("CodeDen");
  });

  it("says VisualDen while it starts", () => {
    const page = ownText(bootPage(true));
    expect(page).toContain("Starting VisualDen");
    expect(page).not.toContain("CodeDen");
  });

  it("doesn't tell websites its name", () => {
    const agent = "Mozilla/5.0 AppleWebKit/537.36 VisualDen/0.18.0 Chrome/156.0.0.0 Safari/537.36";
    expect(browserUserAgent(agent)).not.toContain("VisualDen");
  });
});
