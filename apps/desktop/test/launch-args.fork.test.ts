import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { launchArgs } from "../src/main/launch-args.fork";

const showErrorBox = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ dialog: { showErrorBox } }));

describe("starting the app", () => {
  afterEach(() => vi.restoreAllMocks());

  it("goes on with a folder of its own", () => {
    const home = join(tmpdir(), "den");
    expect(launchArgs(["--home", home]).home).toBe(home);
    expect(showErrorBox).not.toHaveBeenCalled();
  });

  it("says why it can't use a data folder, and ends", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    expect(() => launchArgs(["--home", homedir()])).toThrow("exit 1");
    expect(exit).toHaveBeenCalledOnce();
    expect(showErrorBox).toHaveBeenCalledWith(
      "VisualDen",
      expect.stringContaining(`The data folder can't be ${homedir()}`),
    );
  });
});
