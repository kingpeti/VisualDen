import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { dataFolder } from "../src/data-folder.fork";

const user = resolve("/people/ada");

describe("the data folder", () => {
  it("is the full path of the chosen folder", () => {
    for (const chosen of [
      join(user, ".visualden"),
      join(user, "..", "ada-data"),
      join(user, "..", "bob"),
      resolve("/srv/den"),
    ])
      expect(dataFolder(chosen, user)).toBe(chosen);
    expect(dataFolder(join(user, "a", "..", "den"), user)).toBe(join(user, "den"));
    expect(dataFolder("den", user)).toBe(resolve("den"));
  });

  it("isn't a path that still has a variable in it", () => {
    for (const chosen of [
      "~/den",
      "~ada/den",
      "$HOME/den",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a variable as a shell writes it
      "${HOME}/den",
      "$env:USERPROFILE/den",
      "%USERPROFILE%/den",
      "/srv/%NAME%",
      "/srv/den-%NAME%",
      "%HOMEDRIVE%%HOMEPATH%/den",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a variable as PowerShell writes it
      "${env:USERPROFILE}/den",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a variable as a shell writes it
      "${XDG_DATA_HOME:-$HOME/.local/share}/den",
      // `..` would take the variable out of the full path.
      "~/../den",
      "$HOME/../den",
    ])
      expect(() => dataFolder(chosen, user)).toThrow(/nothing replaced (?:~|\$|%).*full path/);
  });

  it("isn't empty, as from a variable that isn't set", () => {
    for (const chosen of ["", " "]) expect(() => dataFolder(chosen, user)).toThrow("path is empty");
  });

  it("has no quotation marks, as after set in cmd", () => {
    expect(() => dataFolder(`"${join(user, "den")}"`, user)).toThrow("quotation mark");
  });

  it("may have these characters inside a name", () => {
    for (const name of ["den~1", "~den", "$", "100%", "a$b", "%", "..den", "o'brien"])
      expect(dataFolder(join(user, name), user)).toBe(join(user, name));
  });

  it("isn't the user's home folder, one above it or a whole drive", () => {
    const example = join(user, ".visualden");
    for (const chosen of [user, join(user, "den", ".."), dirname(user), parse(user).root])
      expect(() => dataFolder(chosen, user)).toThrow(`for example ${example}.`);
    expect(() => dataFolder(user, join(user, "..ada"))).toThrow("agents");
    // The root of another drive doesn't hold the home folder.
    if (process.platform === "win32") {
      const other = parse(user).root.startsWith("X") ? "Y:\\" : "X:\\";
      expect(() => dataFolder(other, user)).toThrow(other);
      expect(dataFolder(`${other}den`, user)).toBe(`${other}den`);
      expect(() => dataFolder(user.toUpperCase(), user)).toThrow("agents");
    }
  });

  it("isn't a link to the user's home folder", () => {
    const root = mkdtempSync(join(tmpdir(), "fork-data-folder-"));
    onTestFinished(() => rmSync(root, { recursive: true }));
    const home = join(root, "ada");
    mkdirSync(home);
    for (const [link, target] of [
      ["to-home", home],
      ["to-other", mkdtempSync(join(root, "other-"))],
    ] as const)
      symlinkSync(target, join(root, link), "junction");
    expect(() => dataFolder(join(root, "to-home"), home)).toThrow("agents");
    expect(dataFolder(join(root, "to-other"), home)).toBe(join(root, "to-other"));
  });

  it("knows the home folder of whoever runs it", () => {
    expect(() => dataFolder(homedir())).toThrow(join(homedir(), ".visualden"));
  });
});
