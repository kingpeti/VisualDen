import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NO_RELEASES } from "@codeden/contracts/identity";
import { writePointer } from "@codeden/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HELP } from "../src/args";
import { decideLaunch, type LaunchInfo } from "../src/launcher";
import { homeHint } from "../src/old-home.fork";
import { updateCommand } from "../src/update-command";

describe("the launcher", () => {
  /** An installed copy at `<folder>/dist/cli.js`; returns that file. */
  function copy(folder: string, name: string, version: string): string {
    mkdirSync(join(folder, "dist"), { recursive: true });
    writeFileSync(join(folder, "package.json"), JSON.stringify({ name, version }));
    writeFileSync(join(folder, "dist", "cli.js"), "");
    return join(folder, "dist", "cli.js");
  }

  it("never starts the official CodeDen from a folder given with --home", () => {
    const base = mkdtempSync(join(tmpdir(), "fork-launcher-"));
    const home = join(base, "home");
    copy(join(home, "app", "0.19.0", "node_modules", "codeden"), "codeden", "0.19.0");
    writePointer(home, "0.19.0", "0.18.0");
    const launch = (name: string) =>
      decideLaunch({
        selfEntry: copy(join(base, name), name, "0.18.0"),
        selfVersion: "0.18.0",
        home,
        env: {},
      });
    expect(launch("visualden")).toEqual({
      kind: "self",
      warning: expect.stringContaining("CodeDen 0.19.0, which is newer than VisualDen 0.18.0"),
    });
    // A source checkout never switches, but the database may be too new for it as well.
    const checkout = join(base, "repo", "apps", "cli");
    mkdirSync(join(checkout, "src"), { recursive: true });
    writeFileSync(join(checkout, "src", "cli.ts"), "");
    const source = decideLaunch({
      selfEntry: copy(checkout, "codeden", "0.18.0"),
      selfVersion: "0.18.0",
      home,
      env: {},
    });
    expect(source).toEqual(launch("visualden"));
    // Upstream's own copy still switches, so its update tests hold.
    expect(launch("codeden").kind).toBe("switch");
  });

  it("loads nothing big before it has decided", () => {
    const sources = ["cli.ts", "launcher.ts", "launcher.fork.ts"].map((file) =>
      readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8"),
    );
    const imported = sources.flatMap((source) =>
      [...source.matchAll(/^import [^;]*from "([^"]+)";$/gm)].map(([, from]) => from),
    );
    expect(imported).toContain("./launcher");
    for (const from of imported)
      expect(from).toMatch(/^(?:node:.*|@codeden\/contracts\/identity|\.\/launcher(?:\.fork)?)$/);
  });
});

describe("visualden update", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([false, true])(
    "asks npm for nothing while there are no releases (rollback: %s)",
    async (rollback) => {
      vi.stubEnv("CODEDEN_UPDATE_REGISTRY", undefined);
      const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network here"));
      const said = vi.spyOn(console, "error").mockImplementation(() => {});
      const home = join(mkdtempSync(join(tmpdir(), "fork-update-")), "home");
      const launch: LaunchInfo = {
        binEntry: "cli.js",
        binVersion: "0.18.0",
        kind: "npm",
        source: "packaged",
        restartCommand: "visualden",
        home,
        warning: null,
      };
      expect(await updateCommand(home, { rollback, launch })).toBe(1);
      expect(said).toHaveBeenCalledExactlyOnceWith(NO_RELEASES);
      expect(fetched).not.toHaveBeenCalled();
      expect(existsSync(home)).toBe(false);
    },
  );
});

describe("the terminal's texts", () => {
  it("name VisualDen, its command, folder and port in the help", () => {
    expect(HELP).toContain("visualden doctor");
    expect(HELP).toContain("(default 4417)");
    expect(HELP).toContain("~/.visualden, or CODEDEN_HOME");
    expect(HELP).not.toMatch(/codeden/);
    expect(HELP).not.toMatch(/CodeDen/);
  });

  it("say once where the data is, when only CodeDen's folder exists", () => {
    const own = join(homedir(), ".visualden");
    const old = join(homedir(), ".codeden");
    const only =
      (...folders: string[]) =>
      (path: string) =>
        folders.includes(path);
    const hint = homeHint([], {}, only(old));
    expect(hint).toContain(own);
    expect(hint).toContain(`--home "${old}"`);
    expect(hint).not.toContain("\n");
    expect(homeHint([], {}, only(old, own))).toBeNull();
    expect(homeHint([], {}, only())).toBeNull();
    expect(homeHint(["--home", old], {}, only(old))).toBeNull();
  });

  it("say that the folder comes from the variable both apps read", () => {
    const env = { CODEDEN_HOME: join(tmpdir(), "shared") };
    expect(homeHint([], env, () => true)).toContain("CODEDEN_HOME");
    expect(homeHint(["--home", "mine"], env, () => true)).toBeNull();
  });
});
