import { describe, expect, it } from "vitest";
import { judge } from "./run-tests.mjs";

const test = { file: "apps/server/test/a.test.ts", name: "suite > test" };
const other = { ...test, name: "suite > other" };
const known = [{ ...test, reason: "only on Linux" }];
const report = { reason: "failed", errors: [], failed: [], passed: [] };

describe("judging a test run against the known failures", () => {
  it("accepts a listed failure, and nothing else", () => {
    expect(judge({ ...report, failed: [test] }, known).problems).toEqual([]);
    for (const bad of [
      { ...report, failed: [test, other] },
      { ...report, failed: [{ ...test, file: "apps/web/test/a.test.ts" }] },
      { ...report, failed: [test], errors: ["thrown outside a test"] },
      { ...report, failed: [test], reason: "interrupted" },
    ])
      expect(judge(bad, known).problems).toHaveLength(1);
  });

  it("names a listed test that passes again", () => {
    expect(judge({ ...report, reason: "passed", passed: [test] }, known)).toEqual({
      problems: [],
      passAgain: known,
    });
  });
});
