#!/usr/bin/env node
// Runs `pnpm test` for the fork's CI. On Windows it accepts the failures listed, each with its
// reason, in windows-known-failures.json; every other failure fails the run.
//
//   node scripts/fork/run-tests.mjs
//
// It is also the Vitest reporter that records the run. Vitest's own JSON report leaves out errors
// thrown outside a test, and such an error must not pass as a known failure.

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
/** Where the reporter leaves the run's result; git ignores the folder. */
const REPORT = new URL("../../node_modules/.fork-tests.json", import.meta.url);

/** @typedef {{ file: string, name: string }} TestId */
/** @typedef {{ reason: string, errors: string[], failed: TestId[], passed: TestId[] }} Report */

/** What makes a finished run fail, and which listed tests pass again. */
export function judge(
  /** @type {Report} */ report,
  /** @type {(TestId & { reason: string })[]} */ known,
) {
  const same = (/** @type {TestId} */ a) => (/** @type {TestId} */ b) =>
    a.file === b.file && a.name === b.name;
  const problems = report.errors.map((error) => `error outside a test: ${error}`);
  if (report.reason === "interrupted") problems.push("the run broke off");
  for (const test of report.failed)
    if (!known.some(same(test))) problems.push(`failed: ${test.file} > ${test.name}`);
  return {
    problems,
    passAgain: known.filter(
      (test) => report.passed.some(same(test)) && !report.failed.some(same(test)),
    ),
  };
}

/** The Vitest reporter: writes the run's outcome to REPORT. */
export default class ForkReporter {
  onTestRunEnd(testModules, unhandledErrors, reason) {
    /** @type {Report} */
    const report = {
      reason,
      errors: unhandledErrors.map((error) => error.message),
      failed: [],
      passed: [],
    };
    for (const testModule of testModules) {
      const file = relative(root, testModule.moduleId).replaceAll("\\", "/");
      for (const suite of [testModule, ...testModule.children.allSuites()])
        report.errors.push(...suite.errors().map((error) => `${file}: ${error.message}`));
      for (const test of testModule.children.allTests()) {
        const { state } = test.result();
        if (state === "failed" || state === "passed")
          report[state].push({ file, name: test.fullName });
      }
    }
    writeFileSync(REPORT, JSON.stringify(report));
  }
}

function main() {
  const known =
    process.platform === "win32"
      ? JSON.parse(readFileSync(new URL("./windows-known-failures.json", import.meta.url), "utf8"))
      : [];
  rmSync(REPORT, { force: true });
  try {
    const args = [
      "--reporter=default",
      "--reporter=./scripts/fork/run-tests.mjs",
      // The suites' own limits (5 s, 40 s) are made for Linux. Starting git and other programs
      // takes several times longer on Windows, so all get the limit of the heaviest suites.
      "--testTimeout=120000",
      "--hookTimeout=120000",
    ];
    // pnpm is a .cmd file on Windows, which only a shell can start.
    const run = spawnSync(["pnpm test", ...args].join(" "), {
      cwd: root,
      shell: true,
      stdio: "inherit",
    });
    /** @type {Report} */
    let report;
    try {
      report = JSON.parse(readFileSync(REPORT, "utf8"));
    } catch {
      console.error(`\nThe test run ended without a report (exit code ${run.status}).`);
      return 1;
    }
    const { problems, passAgain } = judge(report, known);
    // Errors while Vitest shuts down show only in its exit code, which a listed failure sets too.
    // They need a global setup to come from, which this repository doesn't have.
    if (!report.passed.length && !report.failed.length) problems.push("no test ran");
    if (run.status !== 0 && !problems.length && !report.failed.length)
      problems.push(`pnpm test ended with exit code ${run.status} although no test failed`);
    if (process.platform === "win32") console.log(`\nKnown failures on Windows: ${known.length}`);
    for (const test of passAgain)
      console.log(`Passes again, take it off the list: ${test.file} > ${test.name}`);
    for (const problem of problems) console.error(problem);
    return problems.length ? 1 : 0;
  } finally {
    rmSync(REPORT, { force: true });
  }
}

if (import.meta.main) process.exitCode = main();
