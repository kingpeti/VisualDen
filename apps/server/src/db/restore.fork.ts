/**
 * Going back to a copy of the database (#5). The caller holds the home's lock. The database from
 * before is set aside, never deleted, and the copy carries a mark until the clean-up after it is
 * done, so a stop at any point leaves either the old database or a start that knows what to do.
 */
import { renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type DatabaseBackup, Timestamp } from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { z } from "zod";
import { readJsonFile, writeJsonFile } from "../json-file";
import type { HomePaths } from "../paths";
import { readLiveRunnerLock } from "../runner/lock";
import { errorMessage } from "../services/errors";
import { FILE_RESET_NOTICES, fileResetMessage } from "../services/file-reset-notice";
import { SettingsStore } from "../settings-store";
import type { FileReset } from "../user-json-file";
import {
  backupFolder,
  type CopyOptions,
  commandFor,
  copyDatabase,
  DATABASE_FILES,
  DamagedDatabase,
  DatabaseRefusal,
  discard,
  listCopies,
  roomFor,
  whenFree,
} from "./backup.fork";

export const ALL_OFF =
  "Factories, automations and messages to sessions about their pull requests are off now.";

/** The mark of a restored database, `PRAGMA user_version`, until the clean-up is done. */
export const RESTORED = 1;

const Restored = z.object({
  copy: z.string(),
  copiedAt: Timestamp,
  restoredAt: Timestamp,
  /** Where the database from before is. */
  aside: z.string().nullable(),
  /** The settings were broken and had to be reset: the clean-up tells the owner. */
  settingsReset: z.object({ file: z.string(), copy: z.string(), reason: z.string() }).optional(),
});
export type Restored = z.infer<typeof Restored>;

const restoredFile = (paths: HomePaths) => join(backupFolder(paths), "restored.json");
const restoringFile = (paths: HomePaths) => `${paths.db}.restoring`;

/** What the last restore did. It counts only with the mark, or while the database is missing. */
export function readRestored(paths: HomePaths): Restored | null {
  const restored = Restored.safeParse(readJsonFile(restoredFile(paths)));
  return restored.success ? restored.data : null;
}

export function forgetRestored(paths: HomePaths): void {
  discard(restoredFile(paths));
}

/** Deletes what a restore that was cut off had copied so far. */
export function discardRestoring(paths: HomePaths): void {
  for (const suffix of DATABASE_FILES) discard(restoringFile(paths) + suffix);
}

/** `existsSync` calls a file missing that it only can't look at. */
const isThere = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

/** The database is gone and `aside` is there: a restore was cut off between its renames. */
export function unfinishedRestore(paths: HomePaths): { copy: string; aside: string } | undefined {
  if (statSync(paths.db, { throwIfNoEntry: false })?.size) return undefined;
  const { copy, aside } = readRestored(paths) ?? {};
  return copy && aside && isThere(aside) ? { copy, aside } : undefined;
}

/** What SQLite or the file system said, without the text that drizzle or a refusal puts around it. */
export function reasonOf(error: unknown): string {
  return errorMessage((error instanceof Error && error.cause) || error);
}

/** SQLite's extended code. */
export function sqliteCode(error: unknown): number | undefined {
  return error instanceof Error && "errcode" in error && typeof error.errcode === "number"
    ? error.errcode
    : undefined;
}

/** Stops the home's runner and its agents. */
export async function endRunner(paths: HomePaths): Promise<void> {
  const lock = readLiveRunnerLock(paths.runnerLock);
  if (!lock) return;
  console.log("Stopping the runner and its agents.");
  // Only here: the package is no dependency of the server, the apps bundle the two.
  const { isRunnerLeft, stopRunner } = await import("@codeden/runner");
  // Twice, because a busy computer may not show it in time.
  for (let attempt = 0; attempt < 2; attempt++) {
    await stopRunner(paths.runnerLock, { lock });
    if (!(await isRunnerLeft(paths.runnerLock, lock))) return;
  }
  throw new DatabaseRefusal(
    `The runner (pid ${lock.pid}) did not stop. End it, then try again. If that is another program, delete ${paths.runnerLock} instead.`,
  );
}

/**
 * Turns off what starts work by itself, and says whether any of it was on. `settings.json` is not
 * in the copies, and a version that doesn't know the mark obeys it too.
 */
export function stopEverything(settings: SettingsStore): boolean {
  const { factory, automations, sessions } = settings.get();
  const wereOn = [!factory.killSwitch, automations.enabled, sessions.prFeedback].includes(true);
  if (wereOn)
    settings.update({
      factory: { killSwitch: true },
      automations: { enabled: false },
      sessions: { prFeedback: false },
    });
  return wereOn;
}

/** Runs with the lock that a server holds from the beginning of its start (`startServer`). */
export async function withHomeLock<Result>(
  paths: HomePaths,
  run: () => Promise<Result>,
): Promise<Result> {
  const owner = new DatabaseSync(`${paths.db}.owner`);
  try {
    owner.exec("BEGIN IMMEDIATE");
    return await run();
  } catch (error) {
    // With the lock taken it is an error of `run`'s own.
    if (owner.isTransaction || sqliteCode(error) !== 5) throw error;
    throw new DatabaseRefusal(
      `${PRODUCT_NAME} is running on this data folder. Stop it first: ${commandFor(paths, "stop")}\nIf that finds nothing running, it is still starting or another restore is under way: wait a moment and try again.`,
    );
  } finally {
    owner.close();
  }
}

/** Puts a copy in the place of the database. A bad copy is refused before anything changes. */
export async function restoreCopy(
  paths: HomePaths,
  name: string,
  options: CopyOptions = {},
): Promise<Restored> {
  // Looked up, because a name from the terminal could lead out of the folder.
  const copy = listCopies(paths).find((entry) => entry.name === name);
  if (!copy)
    throw new DatabaseRefusal(
      `There is no copy named ${name}. ${commandFor(paths, "backup list")} shows them.`,
    );
  await roomFor(paths, copy.bytes, options.freeBytes);
  discardRestoring(paths);
  await copyToRestoring(paths, name, options);

  const before = readRestored(paths);
  let wereOn = false;
  try {
    await endRunner(paths);
    // Made only once: a second one would find the defaults that the first wrote over broken settings.
    const settings = await whenFree(() => new SettingsStore(paths.settings), paths.settings);
    const { reset } = settings;
    // Also here: a version that doesn't know the mark never comes to the clean-up.
    if (reset) console.warn(`[${SLUG}] ${fileResetMessage(reset, FILE_RESET_NOTICES.settings)}`);
    wereOn = await whenFree(() => stopEverything(settings), paths.settings);
    return await exchange(paths, copy, reset, options.now ?? new Date());
  } catch (error) {
    discardRestoring(paths);
    await rememberAgain(paths, before);
    if (!wereOn) throw error;
    throw new DatabaseRefusal(`${errorMessage(error)} ${ALL_OFF}`);
  }
}

/** The copy with the mark, checked and beside the database. */
async function copyToRestoring(
  paths: HomePaths,
  name: string,
  options: CopyOptions,
): Promise<void> {
  const from = join(backupFolder(paths), name);
  const job = { ...options, from, to: restoringFile(paths), mark: RESTORED };
  try {
    await whenFree(() => copyDatabase(job), from);
  } catch (error) {
    if (!(error instanceof DamagedDatabase)) throw error;
    throw new DatabaseRefusal(
      `The copy ${name} can't be used (${error.message}). Nothing has been changed.`,
    );
  }
}

/** Where the files of the home's database go when another one takes its place. */
export function asideFile(paths: HomePaths, now: Date): string {
  return `${paths.db}.damaged-${now.toISOString().replace(/[-:.]/g, "")}`;
}

/** Sets the database aside and gives its name to the finished copy. */
async function exchange(
  paths: HomePaths,
  copy: DatabaseBackup,
  reset: FileReset | null,
  now: Date,
): Promise<Restored> {
  const unfinished = unfinishedRestore(paths);
  const aside = asideFile(paths, now);
  const restored: Restored = {
    copy: copy.name,
    copiedAt: copy.createdAt,
    restoredAt: now.toISOString(),
    aside: unfinished?.aside ?? (isThere(paths.db) ? aside : null),
    settingsReset: reset ?? undefined,
  };
  const info = restoredFile(paths);
  await whenFree(() => writeJsonFile(info, restored, 0o600), info);

  // The main file goes first: without its -wal it would open and miss the newest rows.
  const moves = DATABASE_FILES.filter((suffix) => isThere(paths.db + suffix)).map((suffix) => {
    // What an unfinished restore left behind belongs to the file that it set aside.
    const isRest = unfinished && !isThere(unfinished.aside + suffix);
    return { from: paths.db + suffix, to: (isRest ? unfinished.aside : aside) + suffix };
  });
  await moveAll([...moves, { from: restoringFile(paths), to: paths.db }], restored);
  return restored;
}

/** The restore before a refused one counts again, unless the database is still set aside. */
async function rememberAgain(paths: HomePaths, before: Restored | null): Promise<void> {
  if (!before) return;
  const info = restoredFile(paths);
  try {
    if (!unfinishedRestore(paths)) await whenFree(() => writeJsonFile(info, before, 0o600), info);
  } catch (error) {
    // The refusal itself matters more.
    console.warn(`[${SLUG}] ${errorMessage(error)}`);
  }
}

interface Move {
  from: string;
  to: string;
}

/** Renames all or none. */
async function moveAll(moves: Move[], restored: Restored): Promise<void> {
  const done: Move[] = [];
  try {
    for (const move of moves) {
      if (isThere(move.to))
        throw new DatabaseRefusal(`${move.to} is there already and is not overwritten.`);
      await whenFree(() => renameSync(move.from, move.to), move.from);
      done.push(move);
    }
  } catch (error) {
    await moveBack(done, error, restored);
    throw error;
  }
}

async function moveBack(done: Move[], error: unknown, { aside }: Restored): Promise<void> {
  try {
    for (const { from, to } of done.reverse()) await whenFree(() => renameSync(to, from), to);
  } catch (again) {
    throw new DatabaseRefusal(
      `The restore did not finish (${reasonOf(error)}; ${reasonOf(again)}).${aside ? ` The database from before is ${aside}.` : ""} Start ${PRODUCT_NAME} again: it offers the copy once more.`,
    );
  }
}
