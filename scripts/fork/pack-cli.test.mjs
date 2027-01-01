import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownPackageJson, ownReadme } from "./pack-cli.mjs";

const upstream = JSON.parse(
  readFileSync(new URL("../../apps/cli/package.json", import.meta.url), "utf8"),
);

describe("the packed command line program", () => {
  it("has VisualDen's name, command and addresses, and upstream's version and dependencies", () => {
    const { version, dependencies, files } = upstream;
    const own = ownPackageJson(upstream);
    expect(own).toMatchObject({ name: "visualden", version, dependencies, files });
    expect(own.bin).toEqual({ visualden: "./dist/cli.js" });
    expect(own.repository.url).toBe("git+https://github.com/kingpeti/VisualDen.git");
    expect(own.homepage).toBe("https://github.com/kingpeti/VisualDen");
    expect(own.bugs.url).toBe("https://github.com/kingpeti/VisualDen/issues");
    expect(JSON.stringify(own)).not.toMatch(/codeden/i);
  });

  it("has nothing that only works in the checkout", () => {
    expect(JSON.stringify(ownPackageJson(upstream))).not.toContain("workspace:");
    expect(ownPackageJson(upstream)).not.toHaveProperty("scripts");
  });

  it("links to files in VisualDen's repository, and to CodeDen where the text means CodeDen", () => {
    const readme = ownReadme(
      "[FORK](https://github.com/leonvanzyl/codeden/blob/main/FORK.md) of [CodeDen](https://github.com/leonvanzyl/codeden)",
    );
    expect(readme).toBe(
      "[FORK](https://github.com/kingpeti/VisualDen/blob/main/FORK.md) of [CodeDen](https://github.com/leonvanzyl/codeden)",
    );
    expect(ownReadme("![](https://raw.githubusercontent.com/leonvanzyl/codeden/main/a.png)")).toBe(
      "![](https://raw.githubusercontent.com/kingpeti/VisualDen/main/a.png)",
    );
  });
});
