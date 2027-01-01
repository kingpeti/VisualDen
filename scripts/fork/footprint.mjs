#!/usr/bin/env node
// Measures how much of upstream's own files the fork changes, and fails when that grows without a
// reason in footprint.json. Every changed line there can conflict at the next sync.
//
//   node scripts/fork/footprint.mjs [--against <ref>]   check; busy files against the ledger of
//                                                       <ref> too (default origin/main)
//   node scripts/fork/footprint.mjs --write             put today's figures into the ledger
//   node scripts/fork/footprint.mjs --next v<version>   files that upstream release conflicts in
//
// Upstream's files are those of the release the fork is based on (SOURCE_VERSION). Only built-in
// modules and no Node 24 features: CI runs it without an install.

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** @typedef {{ added: number, removed: number, binary?: boolean }} Figure */
/** @typedef {Record<string, Figure & { reason: string }>} Ledger */

const root = fileURLToPath(new URL("../..", import.meta.url));
const LEDGER = "scripts/fork/footprint.json";
const MIGRATIONS = "apps/server/drizzle/";
const UPSTREAM = "https://github.com/leonvanzyl/codeden.git";

/** Files that upstream changes often and that most features want to hook into. */
export const BUSY = new Set([
  "apps/cli/src/commands.ts",
  "apps/server/src/index.ts",
  "apps/server/src/routes/api.ts",
  "apps/server/src/server.ts",
  "apps/server/src/services/container.ts",
  "apps/server/src/services/factory/agent-choice.ts",
  "apps/server/src/services/factory/checks.ts",
  "apps/server/src/services/factory/prompts.ts",
  "apps/server/src/services/sessions/launcher.ts",
  "apps/server/src/services/sessions/session-service.ts",
  "apps/web/src/components/factory/meta.ts",
  "apps/web/src/components/project/project-header.tsx",
  "apps/web/src/components/shell/sidebar/sidebar-rail.tsx",
  "apps/web/src/components/shell/sidebar/sidebar.tsx",
  "apps/web/src/lib/api/client.ts",
  "apps/web/src/lib/api/http-client.ts",
  "apps/web/src/lib/api/mock/index.ts",
  "apps/web/src/router.tsx",
  "apps/web/src/routes/settings.tsx",
  "packages/contracts/src/api.ts",
  "packages/contracts/src/factory-api.ts",
  "packages/contracts/src/index.ts",
  "packages/contracts/src/settings.ts",
  "packages/providers/src/policy/risk.ts",
]);

const show = (/** @type {Figure} */ { added, removed }) => `+${added}/-${removed}`;
/** Also true when a number is missing, so that a broken entry allows nothing. */
const exceeds = (/** @type {Figure} */ one, /** @type {Figure} */ other) =>
  !(one.added <= other.added && one.removed <= other.removed);

/** A higher figure than before, under the reason that was there before. */
const grewSilently = (
  /** @type {Ledger[string]} */ allowed,
  /** @type {Ledger[string] | undefined} */ old,
) => old !== undefined && exceeds(allowed, old) && allowed.reason === old.reason;

/** What is wrong with one changed file, if anything. */
function problemOf(
  /** @type {string} */ file,
  /** @type {Figure} */ figure,
  /** @type {Ledger[string] | undefined} */ allowed,
  /** @type {Ledger[string] | undefined} */ old,
) {
  if (!allowed) return `${show(figure)}, and the ledger doesn't have it`;
  if (figure.binary && show(allowed) !== show(figure))
    return `git sees it as binary now, so its lines can't be counted; the ledger has ${show(allowed)}`;
  if (exceeds(figure, allowed)) return `${show(figure)}, the ledger allows ${show(allowed)}`;
  if (!allowed.reason?.trim()) return `${show(figure)} without a reason`;
  if (BUSY.has(file) && grewSilently(allowed, old))
    return `${show(allowed)} after ${show(old)} with the old reason. Many features want this file: say why a file of the fork's own can't do it`;
}

/** What is wrong with today's figures, and what the ledger could give back. */
export function check(
  /** @type {Record<string, Figure>} */ today,
  /** @type {Ledger} */ ledger,
  /** @type {Ledger} */ before,
) {
  const problems = [];
  const hints = [];
  for (const [file, figure] of Object.entries(today)) {
    const allowed = ledger[file];
    const problem = problemOf(file, figure, allowed, before[file]);
    if (problem) problems.push(`${file}: ${problem}`);
    else if (exceeds(allowed, figure))
      hints.push(`${file}: only ${show(figure)}, the ledger allows ${show(allowed)}`);
  }
  for (const file of Object.keys(ledger))
    if (!today[file]) hints.push(`${file}: in the ledger, but not a changed file of upstream`);
  return { problems, hints };
}

/**
 * The ledger with today's figures. Reasons stay; a file that is new to it gets `reason`. A binary
 * file keeps its entry, so that a text file which git suddenly takes for binary stays a problem.
 */
export function update(
  /** @type {Record<string, Figure>} */ today,
  /** @type {Ledger} */ ledger,
  reason = "",
) {
  /** @type {Ledger} */
  const updated = {};
  for (const file of Object.keys(today).sort()) {
    const { added, removed, binary } = today[file];
    const entry = ledger[file];
    updated[file] = binary && entry ? entry : { added, removed, reason: entry?.reason ?? reason };
  }
  return updated;
}

/** One line per file, so that two pull requests seldom change the same one. */
export function format(/** @type {Ledger} */ ledger) {
  const lines = Object.entries(ledger).map(
    ([file, { added, removed, reason }]) =>
      `  ${JSON.stringify(file)}: { "added": ${added}, "removed": ${removed}, "reason": ${JSON.stringify(reason)} }`,
  );
  return `{\n${lines.join(",\n")}\n}\n`;
}

function git(/** @type {string[]} */ ...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

const parts = (/** @type {string} */ output) => output.split("\0").filter(Boolean);

function has(/** @type {string} */ ref) {
  try {
    git("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
    return true;
  } catch {
    return false;
  }
}

const isShallow = () => git("rev-parse", "--is-shallow-repository").trim() === "true";

/** An upstream release, fetched when it isn't here. Not as a tag: VisualDen has tags of its own. */
function release(/** @type {string} */ version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is not a version`);
  const ref = `refs/fork/upstream/v${version}`;
  if (!has(ref)) {
    // Only where the history is cut already, as in CI: in a full clone it would cut the history.
    const depth = isShallow() ? ["--depth=1"] : [];
    git("fetch", "--no-tags", ...depth, UPSTREAM, `+refs/tags/v${version}:${ref}`);
  }
  return ref;
}

function baseVersion() {
  const source = readFileSync(join(root, "packages/contracts/src/version.ts"), "utf8");
  const version = source.match(/SOURCE_VERSION = "([^"]+)"/)?.[1];
  if (!version) throw new Error("packages/contracts/src/version.ts has no SOURCE_VERSION");
  return version;
}

/** The changed files of upstream with their added and removed lines. */
function measure(/** @type {string} */ base, /** @type {Set<string>} */ upstream) {
  const options = ["--no-ext-diff", "--no-renames", "--diff-algorithm=myers", "--numstat", "-z"];
  /** @type {Record<string, Figure>} */
  const today = {};
  for (const line of parts(git("diff", ...options, base))) {
    const [added, removed, file] = line.split("\t");
    if (!upstream.has(file)) continue;
    // git counts no lines in a binary file and prints "-".
    const binary = added === "-";
    today[file] = binary
      ? { added: 0, removed: 0, binary }
      : { added: Number(added), removed: Number(removed) };
  }
  return today;
}

/** @returns {Ledger | undefined} */
function readLedger() {
  try {
    return JSON.parse(readFileSync(join(root, LEDGER), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** The ledger where this branch left `ref`. @returns {Ledger} */
function ledgerBefore(/** @type {string} */ ref) {
  const start = git("merge-base", "HEAD", ref).trim();
  const found = git("ls-tree", "--name-only", "--full-tree", start, LEDGER);
  return found ? JSON.parse(git("show", `${start}:${LEDGER}`)) : {};
}

/** Busy files that upstream moved away, and migrations that upstream doesn't have. */
function strays(/** @type {Set<string>} */ upstream, /** @type {string} */ version) {
  const gone = [...BUSY].filter((file) => !upstream.has(file));
  const migrations = parts(git("ls-files", "-z", "-c", "-o", "--exclude-standard", MIGRATIONS))
    .filter((file) => !upstream.has(file))
    .map((file) => MIGRATIONS + file.slice(MIGRATIONS.length).split("/")[0]);
  return [
    ...gone.map((file) => `${file}: in the list BUSY, but upstream v${version} has no such file`),
    ...[...new Set(migrations)].map(
      (name) => `${name}: upstream v${version} has no such migration, and the fork adds none`,
    ),
  ];
}

function printNext(/** @type {string} */ version) {
  if (isShallow()) throw new Error('--next needs the whole history: run "git fetch --unshallow"');
  const options = ["--write-tree", "--name-only", "--no-messages", "-z"];
  const ref = release(version);
  let output;
  try {
    output = git("merge-tree", ...options, "HEAD", ref);
  } catch (error) {
    // 1 means conflicts.
    if (error.status !== 1) throw error;
    output = error.stdout;
  }
  // The first part is the id of the merged tree.
  const files = parts(output).slice(1);
  if (!files.length) console.log(`v${version} merges without a conflict.`);
  else console.log(`v${version} conflicts in ${files.length} files:\n${files.join("\n")}`);
}

/** Prints the result and returns the exit code. */
function report(
  /** @type {string} */ version,
  /** @type {Record<string, Figure>} */ today,
  /** @type {string[]} */ problems,
  /** @type {string[]} */ hints,
) {
  const total = { added: 0, removed: 0 };
  for (const { added, removed } of Object.values(today)) {
    total.added += added;
    total.removed += removed;
  }
  const count = Object.keys(today).length;
  console.log(`${count} files of upstream v${version} changed, ${show(total)} lines.`);
  for (const hint of hints) console.log(`hint: ${hint}`);
  if (!problems.length) return 0;
  console.error(
    `${problems.join("\n")}\n\nKeep the change in a file of the fork's own, or run "node scripts/fork/footprint.mjs --write" and\ngive the reason in ${LEDGER}. See FORK.md, "Footprint ledger and import test".`,
  );
  return 1;
}

function main() {
  const { values } = parseArgs({
    options: {
      against: { type: "string" },
      write: { type: "boolean" },
      next: { type: "string" },
    },
  });
  if (values.next !== undefined) {
    printNext(values.next.replace(/^v/, ""));
    return 0;
  }

  const version = baseVersion();
  const base = release(version);
  const upstream = new Set(parts(git("ls-tree", "-r", "--name-only", "-z", base)));
  const today = measure(base, upstream);
  const ledger = readLedger();
  if (values.write) {
    const updated = update(today, ledger ?? {}, ledger ? "" : "from ta1kun");
    writeFileSync(join(root, LEDGER), format(updated));
    console.log(`Wrote ${LEDGER}. Now check its reasons.`);
    return 0;
  }

  const against = values.against ?? "origin/main";
  const compare = values.against !== undefined || has(against);
  if (!compare) console.log(`${against} is not here: the reasons of busy files were not compared.`);
  const { problems, hints } = check(today, ledger ?? {}, compare ? ledgerBefore(against) : {});
  problems.push(...strays(upstream, version));

  return report(version, today, problems, hints);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 1;
  }
}
