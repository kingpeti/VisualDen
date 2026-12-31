import { describe, expect, it } from "vitest";
import { assessClaudeTool } from "../src/claude/tools";
import { classifyCommand } from "../src/policy/risk";
import { classifyGlob, classifyRead, classifyWrite } from "../src/policy/targets";

const linux = { platform: "linux", home: "/home/me", tempRoots: ["/tmp"] } as const;
const session = (home: string) => ({ ...linux, codedenHome: home, cwd: `${home}/wt/repo/abc123` });
const windows = {
  platform: "win32",
  home: "C:\\Users\\me",
  tempRoots: ["C:\\Temp"],
  codedenHome: "C:\\Users\\me\\.visualden",
  cwd: "C:\\Users\\me\\.visualden\\wt\\repo\\abc123",
} as const;

const asks = { risky: true, codeden: true };

describe.each(["/home/me/.visualden", "/home/me/.codeden", "/data/own"])(
  "a session of the app with its data in %s",
  (home) => {
    const ctx = session(home);

    it.each([".visualden", ".codeden"])("asks before it touches ~/%s", (folder) => {
      for (const command of [
        `cat ~/${folder}/install-token`,
        `ls ~/${folder}`,
        `cp ~/${folder}/settings.json .`,
        `cd ~/${folder} && cat install-token`,
        `rm -rf ~/${folder}`,
        `rg token ~/${folder}`,
        `echo x > ~/${folder}/settings.json`,
      ])
        expect(classifyCommand(command, ctx), command).toMatchObject(asks);
      const file = `/home/me/${folder}/codeden.db`;
      expect(classifyRead(file, ctx)).toMatchObject(asks);
      expect(classifyWrite(file, ctx)).toMatchObject(asks);
      expect(classifyGlob(`/home/me/${folder}/**`, undefined, ctx)).toMatchObject(asks);
    });

    it("asks before a search from above them", () => {
      expect(classifyCommand("grep -r x ~", ctx)).toMatchObject(asks);
      const grep = assessClaudeTool("Grep", { path: "/home/me", pattern: "x" }, ctx);
      expect(grep).toMatchObject(asks);
    });

    it("leaves its own work alone", () => {
      for (const command of [
        "git status",
        "pnpm test",
        "echo hi > src/a.ts",
        "cat $CODEDEN_HOME/wt/repo/abc123/package.json",
        "cat .codeden/project.json",
        "cat ~/dev/site/.codeden/VISION.md",
        "ls ~/visualden-projects",
        "npm install codeden",
        "grep codeden README.md",
      ])
        expect(classifyCommand(command, ctx), command).toEqual({ risky: false });
      expect(classifyWrite(`${ctx.cwd}/src/a.ts`, ctx)).toEqual({ risky: false });
    });
  },
);

it("knows the folders as Windows writes them", () => {
  for (const command of [
    "type %USERPROFILE%\\.codeden\\install-token",
    "Get-Content $env:USERPROFILE\\.codeden\\install-token",
    "cat /c/Users/me/.codeden/install-token",
  ])
    expect(classifyCommand(command, windows), command).toMatchObject(asks);
  expect(classifyCommand("git status", windows)).toEqual({ risky: false });
});

it("takes only the session's own variable for its folder", () => {
  const command = 'cd ~ && codeden_home=$(printf .codeden) && cat "$codeden_home/install-token"';
  expect(classifyCommand(command, session("/data/own"))).toMatchObject(asks);
});

it("knows that a search without a path starts in the current folder", () => {
  const ctx = { ...session("/data/own"), cwd: "/home/me" };
  for (const command of ["rg --hidden token", "grep -r token"])
    expect(classifyCommand(command, ctx), command).toMatchObject(asks);
  expect(assessClaudeTool("Grep", { pattern: "token" }, ctx)).toMatchObject(asks);
});

it("finds a way out of the session's folder behind a brace", () => {
  // Outside the data folder, where upstream's rule for the session's own folder says nothing.
  const ctx = { ...session("/data/own"), cwd: "/home/me/project" };
  for (const root of ["$CODEDEN_HOME/../../home/me", "{$CODEDEN_HOME/../../home/me,./src}"])
    expect(classifyCommand(`rg --hidden token ${root}`, ctx), root).toMatchObject(asks);
});

it("stays off without a home, as upstream's rule does (a cloud sandbox)", () => {
  const ctx = { ...linux, cwd: "/workspace/repo" };
  expect(classifyCommand("cat ~/.codeden/settings.json", ctx)).toEqual({ risky: false });
});
