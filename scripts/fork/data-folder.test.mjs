import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// CodeQL trusts every path that comes from dataFolder() (.github/codeql/extensions), also through the
// functions that pass its result on. That is right for the owner's own setting (`--home`,
// `CODEDEN_HOME`) only, so a file outside the tests that starts to call one of them has to be added
// here, where a review sees it.

const root = new URL("../../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");

const TRUSTED = /\b(?:dataFolder|resolveHome|ensureHome|startServer|homeFromArgs|launchArgs)\(/;

const CALLERS = [
  "apps/cli/src/cli.ts",
  "apps/cli/src/commands.ts",
  "apps/cli/src/launcher.ts",
  "apps/cli/src/main.ts",
  "apps/cli/src/network-command.ts",
  "apps/cli/src/old-home.fork.ts",
  "apps/desktop/src/main/launch-args.fork.ts",
  "apps/desktop/src/main/main.ts",
  "apps/desktop/src/server/serve.ts",
  "apps/runner/src/main.ts",
  "apps/server/scripts/docker-check.ts",
  "apps/server/scripts/tutorial-rehearsal/main.ts",
  "apps/server/src/db/backup.fork.ts",
  "apps/server/src/dev.ts",
  "apps/server/src/paths.ts",
  "apps/server/src/server.ts",
  "packages/contracts/src/data-folder.fork.ts",
];

const MODEL = ".github/codeql/extensions/visualden-javascript/models/data-folder.model.yml";

describe("the data folder's check", () => {
  it("is only called with the owner's setting", () => {
    const callers = globSync("{apps,packages}/*/{src,scripts}/**/*.{ts,tsx,mts,js,mjs,cjs}", {
      cwd: fileURLToPath(root),
      exclude: ["**/node_modules/**"],
    })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => TRUSTED.test(read(file)));
    expect(callers.sort()).toEqual(CALLERS);
  });

  it("has the name that CodeQL's model gives", () => {
    const [, name, member] =
      /\["@codeden\/contracts\/([\w-]+)", "Member\[(\w+)\]\.ReturnValue", "path-injection"\]/.exec(
        read(MODEL),
      ) ?? [];
    const { exports } = JSON.parse(read("packages/contracts/package.json"));
    const source = exports[`./${name}`];
    expect(read(`packages/contracts/${source}`)).toContain(`export function ${member}(`);
  });
});
