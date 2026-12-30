import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  new URL("../../.github/workflows/macos-retry.yml", import.meta.url),
  "utf8",
);
// The workflow checks nothing out, so its script stands in the file, as the last step.
const script = workflow.split(/^ {8}run: \|\r?\n/m)[1].replace(/^ {10}/gm, "");

const STAND_IN = `
sleep() { :; }
gh() {
  case "$*" in
    "run view 1 --json jobs"*) echo "$JOB" ;;
    *annotations*) [ -n "$NOTE" ] && echo "$NOTE" ;;
    "run list "*"--event push"*) echo "$NEWEST" ;;
    "run rerun --job 77") echo ASKED ;;
    *) return 9 ;;
  esac
}
`;
const LOST = "The job was not acquired by Runner of type hosted even after multiple attempts";

/** Runs the script for run 1 as GitHub does, with a stand-in for gh. */
function retry({ job = "77", note = LOST, newest = "1" }) {
  const { status, stdout } = spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", STAND_IN + script],
    {
      encoding: "utf8",
      env: { ...process.env, RUN: "1", GH_REPO: "o/r", JOB: job, NOTE: note, NEWEST: newest },
    },
  );
  return { status, asked: stdout.includes("ASKED") };
}

// On Windows `bash` can be the one of a Linux subsystem.
describe.skipIf(process.platform === "win32")("asking for a macOS machine again", () => {
  it("asks when GitHub dropped the job for want of a machine, and only then", () => {
    expect(retry({})).toEqual({ status: 0, asked: true });
    expect(retry({ job: "" })).toEqual({ status: 0, asked: false });
    expect(retry({ note: "The run was canceled by @someone." })).toEqual({
      status: 0,
      asked: false,
    });
    expect(retry({ newest: "2" })).toEqual({ status: 0, asked: false });
  });

  it("fails when GitHub doesn't answer, instead of giving up in silence", () => {
    expect(retry({ note: "" })).toEqual({ status: 1, asked: false });
  });
});
