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
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/** @typedef {{ added: number, removed: number }} Figure */
/** @typedef {Record<string, Figure & { reason: string }>} Ledger */

const root = fileURLToPath(new URL("../..", import.meta.url));
const LEDGER = "scripts/fork/footprint.json";
const MIGRATIONS = "apps/server/drizzle/";
const UPSTREAM = "https://github.com/leonvanzyl/codeden.git";

/** Files that upstream changes often and that most features want to hook into. */
export const BUSY = new Set([
  "apps/cli/src/commands.ts",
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
    const old = before[file];
    if (!allowed) problems.push(`${file}: ${show(figure)}, and the ledger doesn't have it`);
    else if (exceeds(figure, allowed))
      problems.push(`${file}: ${show(figure)}, the ledger allows ${show(allowed)}`);
    else if (!allowed.reason.trim()) problems.push(`${file}: ${show(figure)} without a reason`);
    else if (BUSY.has(file) && old && exceeds(allowed, old) && allowed.reason === old.reason)
      problems.push(
        `${file}: ${show(allowed)} after ${show(old)} with the old reason. Many features want this file: say why a file of the fork's own can't do it`,
      );
    else if (exceeds(allowed, figure))
      hints.push(`${file}: only ${show(figure)}, the ledger allows ${show(allowed)}`);
  }
  for (const file of Object.keys(ledger))
    if (!today[file]) hints.push(`${file}: in the ledger, but not a changed file of upstream`);
  return { problems, hints };
}

/** The ledger with today's figures. Reasons stay; a file that is new to it gets `reason`. */
export function update(
  /** @type {Record<string, Figure>} */ today,
  /** @type {Ledger} */ ledger,
  reason = "",
) {
  return Object.fromEntries(
    Object.keys(today)
      .sort()
      .map((file) => [file, { ...today[file], reason: ledger[file]?.reason ?? reason }]),
  );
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

const list = (/** @type {string[]} */ ...args) =>
  git(...args)
    .split("\0")
    .filter(Boolean);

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

function printNext(/** @type {string} */ version) {
  if (isShallow()) throw new Error('--next needs the whole history: run "git fetch --unshallow"');
  let output;
  try {
    output = list(
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      "HEAD",
      release(version),
    );
  } catch (error) {
    // 1 means conflicts; the files follow the tree's id.
    if (error.status !== 1) throw error;
    output = error.stdout.split("\0").filter(Boolean);
  }
  const files = output.slice(1);
  if (!files.length) console.log(`v${version} merges without a conflict.`);
  else console.log(`v${version} conflicts in ${files.length} files:\n${files.join("\n")}`);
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
  const upstream = new Set(list("ls-tree", "-r", "--name-only", "-z", base));
  /** @type {Record<string, Figure>} */
  const today = {};
  const binary = new Set();
  for (const line of list(
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--diff-algorithm=myers",
    "--numstat",
    "-z",
    base,
  )) {
    const [added, removed, file] = line.split("\t");
    // git counts no lines in a binary file and prints "-".
    if (added === "-") binary.add(file);
    if (upstream.has(file))
      today[file] = { added: Number(added) || 0, removed: Number(removed) || 0 };
  }

  const path = join(root, LEDGER);
  /** @type {Ledger | undefined} */
  const ledger = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  if (values.write) {
    writeFileSync(path, format(update(today, ledger ?? {}, ledger ? "" : "from ta1kun")));
    console.log(`Wrote ${LEDGER}. Now check its reasons.`);
    return 0;
  }

  let against = values.against ?? "origin/main";
  /** @type {Ledger} */
  let before = {};
  if (values.against || has(against)) {
    against = git("merge-base", "HEAD", against).trim();
    if (list("ls-tree", "--name-only", "-z", "--full-tree", against, LEDGER).length)
      before = JSON.parse(git("show", `${against}:${LEDGER}`));
  } else console.log(`${against} is not here: the reasons of busy files were not compared.`);

  const { problems, hints } = check(today, ledger ?? {}, before);
  for (const [file, { added, removed }] of Object.entries(ledger ?? {}))
    if (binary.has(file) && (added || removed))
      problems.push(`${file}: git sees it as binary now, so its lines can't be counted`);
  for (const file of BUSY)
    if (!upstream.has(file))
      problems.push(`${file}: in the list BUSY, but upstream v${version} has no such file`);
  const migrations = list("ls-files", "-z", "-c", "-o", "--exclude-standard", MIGRATIONS)
    .filter((file) => !upstream.has(file))
    .map((file) => MIGRATIONS + file.slice(MIGRATIONS.length).split("/")[0]);
  for (const migration of new Set(migrations))
    problems.push(
      `${migration}: upstream v${version} has no such migration, and the fork adds none`,
    );

  const sum = (/** @type {"added" | "removed"} */ side) =>
    Object.values(today).reduce((total, figure) => total + figure[side], 0);
  const total = show({ added: sum("added"), removed: sum("removed") });
  console.log(
    `${Object.keys(today).length} files of upstream v${version} changed, ${total} lines.`,
  );
  for (const hint of hints) console.log(`hint: ${hint}`);
  for (const problem of problems) console.error(problem);
  if (problems.length)
    console.error(
      `\nKeep the change in a file of the fork's own, or run "node scripts/fork/footprint.mjs --write" and\ngive the reason in ${LEDGER}. See FORK.md, "Footprint ledger and import test".`,
    );
  return problems.length ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.stderr?.trim() || error.message);
    process.exitCode = 1;
  }
}
