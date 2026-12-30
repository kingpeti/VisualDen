import { describe, expect, it } from "vitest";
import { check, format, update } from "./footprint.mjs";

const plain = "apps/server/src/services/exec.ts";
const busy = "apps/server/src/services/container.ts";
const entry = (added, removed, reason = "from ta1kun") => ({ added, removed, reason });
const problems = (today, ledger, before = ledger) => check(today, ledger, before).problems;

describe("fork footprint", () => {
  it("fails on more lines than the ledger allows, and names the file and the figures", () => {
    const ledger = { [plain]: entry(5, 3) };
    expect(problems({ [plain]: { added: 5, removed: 3 } }, ledger)).toEqual([]);
    expect(problems({ [plain]: { added: 4, removed: 4 } }, ledger)).toEqual([
      `${plain}: +4/-4, the ledger allows +5/-3`,
    ]);
    expect(problems({ [plain]: { added: 1, removed: 0 } }, {})).toHaveLength(1);
    expect(
      problems({ [plain]: { added: 1, removed: 0 } }, { [plain]: { reason: "no figures" } }),
    ).toHaveLength(1);
    expect(
      problems({ [plain]: { added: 5, removed: 3 } }, { [plain]: entry(5, 3, " ") }),
    ).toHaveLength(1);
  });

  it("wants a new reason when a busy file's figure goes up, and no other's", () => {
    const today = { [plain]: { added: 6, removed: 0 }, [busy]: { added: 6, removed: 0 } };
    const before = { [plain]: entry(5, 0), [busy]: entry(5, 0) };
    const raised = { [plain]: entry(6, 0), [busy]: entry(6, 0) };
    expect(problems(today, raised, before)).toEqual([expect.stringContaining(busy)]);
    raised[busy].reason = "the only place that knows every service";
    expect(problems(today, raised, before)).toEqual([]);
  });

  it("doesn't let a text file that git takes for binary lose its count, not even by --write", () => {
    const today = { [plain]: { added: 0, removed: 0, binary: true } };
    const ledger = { [plain]: entry(5, 3) };
    expect(problems(today, ledger)).toEqual([expect.stringContaining("binary")]);
    expect(update(today, ledger)).toEqual(ledger);
    expect(problems(today, update(today, {}, "a new picture"))).toEqual([]);
  });

  it("only hints at fewer lines", () => {
    const ledger = { [plain]: entry(5, 3), "docs/github.md": entry(1, 0) };
    const result = check({ [plain]: { added: 1, removed: 3 } }, ledger, ledger);
    expect(result.problems).toEqual([]);
    expect(result.hints).toHaveLength(2);
  });

  it("writes today's figures, one line per file by path, and keeps the reasons", () => {
    const today = { [plain]: { added: 2, removed: 1 }, [busy]: { added: 9, removed: 0 } };
    const text = format(update(today, { [plain]: entry(1, 1, "why"), "gone.ts": entry(1, 1) }));
    expect(text.split("\n")).toHaveLength(5);
    expect(Object.entries(JSON.parse(text))).toEqual([
      [busy, entry(9, 0, "")],
      [plain, entry(2, 1, "why")],
    ]);
  });
});
