// Keeps upstream's identity out of VisualDen's code. A merge brings an old value back without a
// conflict when upstream moves a line or adds a file. After harperaa's `upstream-drift.test.mjs`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MARK_COLOR, MARK_PATH, PRODUCT_NAME } from "../../packages/contracts/src/identity.fork.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");

/** Upstream's values as they stand in code. */
const UPSTREAM = {
  port: /(?<![\w.])4317(?!\w)/,
  "app id": /dev\.codeden\b/,
  "data folder":
    /(?:homedir\(\)|\b\w*[hH]ome)(?:, "|\}[\\/]+)\.codeden(?![\w-])|~[\\/]\.codeden(?![\w-])/,
  "clone folder": /codeden-projects/,
  "link scheme":
    /\bcodeden:\/\/(?!work\/)|SCHEME = "codeden"|schemes: \["codeden"\]|ProtocolClient\("codeden"/,
  "Docker name": /`codeden-(?:runner:|\$\{recordId\})/,
  "keychain service": /service = "codeden"/,
  repository: /leonvanzyl\/codeden/,
  "npm package": /\bcodeden@(?!localhost)/,
  command: /npx codeden|\bcodeden (?:doctor|network|password|serve|status|stop|update|--port)\b/,
};

/** Where a value may stand, in how many lines, and why. Any other number of lines fails too. */
const ALLOWED = {
  "apps/cli/scripts/copy-readme.mjs": {
    values: { repository: 2 },
    why: "pack-cli.mjs swaps the addresses in its copy",
  },
  "apps/cli/src/args.ts": {
    values: { "data folder": 1, command: 8 },
    why: "upstream's help text; ownHelp swaps the names",
  },
  "apps/cli/src/doctor.ts": {
    values: { command: 1 },
    why: "only for a broken official version in CodeDen's own folder",
  },
  "apps/cli/src/launcher.ts": {
    values: { command: 1 },
    why: "only for a broken official version in CodeDen's own folder",
  },
  "apps/cli/src/update-command.ts": {
    values: { command: 1 },
    why: "not reached before VisualDen has releases (#8)",
  },
  "apps/desktop/electron-builder.config.mjs": {
    values: { "app id": 1, "link scheme": 1 },
    why: "electron-builder.fork.mjs wins; the desktop app's test checks the result",
  },
  "apps/server/scripts/tutorial-rehearsal/main.ts": {
    values: { "clone folder": 1 },
    why: "a folder in the script's own temp folder",
  },
  "apps/server/src/execution/upstash.ts": {
    values: { "npm package": 2 },
    why: "a cloud box installs the official runner (#8)",
  },
  "apps/server/src/services/updates/desktop.ts": {
    values: { repository: 1 },
    why: "not shown before VisualDen has releases (#8)",
  },
  "apps/server/src/services/updates/registry.ts": {
    values: { repository: 3 },
    why: "ownUpdates asks it for nothing but the notes of CodeDen's version (#8)",
  },
  "apps/server/src/services/updates/service.ts": {
    values: { "npm package": 1 },
    why: "ownUpdates replaces the command (#8)",
  },
  "apps/web/src/components/settings/phone-notifications.tsx": {
    values: { port: 1 },
    why: "an example in upstream's pull request 782, which stays identical",
  },
  "apps/web/src/lib/api/network-api.ts": {
    values: { port: 4 },
    why: "made-up data of the demo mode",
  },
  "apps/web/src/lib/api/updates-api.ts": {
    values: { repository: 1 },
    why: "made-up data of the demo mode",
  },
  "apps/web/src/lib/factory-guide.ts": {
    values: { repository: 1 },
    why: "the guide is upstream's document, and so are the ones it links to",
  },
};

/** Files that show the product's name: `CodeDen` may only stand in their comments. */
const NAMED = [
  "apps/cli/src/commands.ts",
  "apps/cli/src/doctor.ts",
  "apps/cli/src/main.ts",
  "apps/cli/src/network-command.ts",
  "apps/cli/src/stop.ts",
  "apps/desktop/src/main/diagnostics-menu.ts",
  "apps/desktop/src/main/main.ts",
  "apps/web/index.html",
  "apps/web/public/favicon.svg",
  "apps/web/public/manifest.webmanifest",
  "apps/web/src/components/common/app-error-boundary.tsx",
  "apps/web/src/components/den/use-den-attention.ts",
  "apps/web/src/components/den/welcome/app-miniature.tsx",
  "apps/web/src/components/shell/attention-toast.tsx",
  "apps/web/src/components/shell/live-effects.tsx",
  "apps/web/src/components/shell/logo.tsx",
  "apps/web/src/components/shell/sidebar/sidebar.tsx",
  "apps/web/src/components/shell/sign-in.tsx",
  "apps/web/src/components/shell/unauthorized.tsx",
  "apps/web/src/lib/api/network-api.ts",
  "apps/web/src/lib/attention/title.ts",
  "apps/web/src/routes/settings.tsx",
  "apps/web/src/routes/setup.tsx",
];

const COMMENT = /^\s*(?:\/\/|\/?\*|<!--)/;
const codeOf = (text) => text.split("\n").filter((line) => !COMMENT.test(line));

/** Upstream's values in the code of `text`, each with the number of lines it stands in. */
const upstreamValues = (text) => {
  const found = Object.entries(UPSTREAM).map(([value, pattern]) => [
    value,
    codeOf(text).filter((line) => pattern.test(line)).length,
  ]);
  return Object.fromEntries(found.filter(([, lines]) => lines > 0));
};

/** The code that ships: no tests, no made-up data of the web app's demo mode. */
const SHIPPED =
  /^(?:(?:apps|packages)\/[^/]+\/(?:src|scripts)\/|apps\/desktop\/electron-builder|apps\/web\/(?:index|public\/)).*\.(?:tsx?|mjs|js|html|svg|webmanifest)$/;
const shipped = () =>
  execFileSync("git", ["ls-files", "-z", "--", "apps", "packages"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((file) => SHIPPED.test(file) && !file.includes("/lib/api/mock/"));

describe("VisualDen's identity in the code", () => {
  it("has none of upstream's values, except where the list says why", () => {
    const found = shipped()
      .map((file) => [file, upstreamValues(read(file))])
      .filter(([, values]) => Object.keys(values).length > 0);
    const allowed = Object.entries(ALLOWED).map(([file, { values }]) => [file, values]);
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries(allowed));
  });

  it("shows no CodeDen where people see the app's name", () => {
    for (const file of NAMED)
      expect(
        codeOf(read(file)).filter((line) => /\bCodeDen\b/.test(line)),
        file,
      ).toEqual([]);
  });

  it("would notice an old value that comes back", () => {
    const back = {
      port: "export const DEFAULT_PORT = 4317;",
      "app id": 'app.setAppUserModelId("dev.codeden.app");',
      "data folder": '  return join(homedir(), ".codeden");',
      "clone folder": 'const projectsDir = join(userHome, "codeden-projects");',
      "link scheme": 'export const DEEP_LINK_SCHEME = "codeden";',
      "Docker name": "  return `codeden-runner:1`;",
      "keychain service": '    private readonly service = "codeden",',
      repository: 'const REPO = "https://github.com/leonvanzyl/codeden";',
      "npm package": '    command: "npm i -g codeden@latest",',
      command: 'console.error("Run: codeden password");',
    };
    expect(Object.keys(back)).toEqual(Object.keys(UPSTREAM));
    for (const [value, line] of Object.entries(back))
      expect(upstreamValues(line)).toEqual({ [value]: 1 });
    // What stays as upstream has it.
    for (const line of [
      'join(projectPath, ".codeden", "project.json")',
      "return `codeden://work/1`;",
      'const branch = "codeden/evidence";',
      "// The default was 4317.",
    ])
      expect(upstreamValues(line)).toEqual({});
  });
});

describe("the files that can't import the module", () => {
  it("name the web app VisualDen", () => {
    const page = read("apps/web/index.html");
    expect(page).toContain(`<title>${PRODUCT_NAME}</title>`);
    expect(page).toContain(`name="apple-mobile-web-app-title" content="${PRODUCT_NAME}"`);
    const manifest = JSON.parse(read("apps/web/public/manifest.webmanifest"));
    expect([manifest.name, manifest.short_name]).toEqual([PRODUCT_NAME, PRODUCT_NAME]);
    expect(read(".github/workflows/ci.yml")).toContain(`grep -q "<title>${PRODUCT_NAME}"`);
  });

  it("draw the same mark", () => {
    for (const file of ["apps/web/index.html", "apps/web/public/favicon.svg"]) {
      expect(read(file)).toContain(`d="${MARK_PATH}"`);
      expect(read(file)).toContain(`fill="${MARK_COLOR}"`);
    }
  });
});
