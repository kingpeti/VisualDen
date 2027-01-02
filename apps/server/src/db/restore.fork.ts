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
import { storeFile } from "../paths.fork";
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
  hasContent,
  isDamage,
  isDiskError,
  listCopies,
  roomFor,
  storeCopies,
  storeNameOf,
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
  /** Where VisualDen's own data from before is (#6). Not there when that stayed as it was. */
  storeAside: z.string().nullable().optional(),
  /** The settings were broken and had to be reset: the clean-up tells the owner. */
  settingsReset: z.object({ file: z.string(), copy: z.string(), reason: z.string() }).optional(),
});
export type Restored = z.infer<typeof Restored>;

const restoredFile = (paths: HomePaths) => join(backupFolder(paths), "restored.json");
const restoringFile = (file: string) => `${file}.restoring`;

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
  for (const file of [paths.db, storeFile(paths)])
    for (const suffix of DATABASE_FILES) discard(restoringFile(file) + suffix);
}

/** `existsSync` calls a file missing that it only can't look at. */
const isThere = (file: string) => statSync(file, { throwIfNoEntry: false }) !== undefined;

/** The database is gone and a file was moved: a restore was cut off between its renames. */
export function unfinishedRestore(paths: HomePaths): Restored | undefined {
  if (hasContent(paths.db)) return undefined;
  const restored = readRestored(paths);
  if (!restored) return undefined;
  // `null`: there was none, so one that is there now came with the copy.
  const store = restored.storeAside === null ? storeFile(paths) : restored.storeAside;
  return [restored.aside, store].some((file) => file && isThere(file)) ? restored : undefined;
}

/** What SQLite or the file system said, without the text that drizzle or a refusal puts around it. */
export function reasonOf(error: unknown): string {
  return errorMessage((error instanceof Error && error.cause) || error);
}

/** SQLite's extended code. */
function sqliteCode(error: unknown): number | undefined {
  return error instanceof Error && "errcode" in error && typeof error.errcode === "number"
    ? error.errcode
    : undefined;
}

/** SQLite's READONLY_ROLLBACK: a write was cut off, and only a writable connection can undo it. */
const HOT_JOURNAL = 776;

/** Reads a database that `read` can't change, after a write that was cut off is undone. */
export function readUndone<Result>(file: string, read: (file: string) => Result): Result {
  try {
    return read(file);
  } catch (error) {
    if (sqliteCode(error) !== HOT_JOURNAL) throw error;
  }
  const database = new DatabaseSync(file);
  try {
    database.prepare("SELECT 1 FROM sqlite_master").get();
  } finally {
    database.close();
  }
  return read(file);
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

const noCopy = (paths: HomePaths, name: string) =>
  new DatabaseRefusal(
    `There is no copy named ${name}. ${commandFor(paths, "backup list")} shows them.`,
  );

/** Puts a copy in the place of the databases. A bad copy is refused before anything changes. */
export async function restoreCopy(
  paths: HomePaths,
  name: string,
  options: CopyOptions = {},
): Promise<Restored> {
  // Looked up, because a name from the terminal could lead out of the folder.
  const copy = listCopies(paths).find((entry) => entry.name === name);
  if (!copy) throw noCopy(paths, name);
  await roomFor(paths, copy.bytes, options.freeBytes);
  const before = await whenFree(() => readRestored(paths), restoredFile(paths));
  discardRestoring(paths);
  await copyToRestoring(paths, name, { ...options, to: paths.db, mark: RESTORED });

  try {
    const withStore = await storeToRestoring(paths, name, options);
    await endRunner(paths);
    return await withAllOff(paths, (reset) =>
      exchange(paths, { copy, withStore, reset, now: options.now ?? new Date() }),
    );
  } catch (error) {
    discardRestoring(paths);
    await rememberAgain(paths, before);
    throw error;
  }
}

/** Puts a copy of VisualDen's own data back and leaves `codeden.db` and the runner alone (#6). */
export async function restoreStore(
  paths: HomePaths,
  name: string,
  options: CopyOptions = {},
): Promise<Pick<Restored, "copiedAt" | "aside">> {
  const copy = storeCopies(paths).find((entry) => entry.name === name);
  if (!copy) throw noCopy(paths, name);
  // Its next try could take the file that is put back here for the one from the other copy.
  if (unfinishedRestore(paths))
    throw new DatabaseRefusal(
      `The last restore did not finish. Start ${PRODUCT_NAME} first: it says how to go on.`,
    );
  await roomFor(paths, copy.bytes, options.freeBytes);
  discardRestoring(paths);
  const store = storeFile(paths);
  await copyToRestoring(paths, name, { ...options, to: store });
  const now = options.now ?? new Date();
  const aside = asideOf(store, now);
  try {
    // A hold that is younger than the copy is gone after this, so nothing may go on by itself. It
    // needs no mark: after a stop in between, the file is missing while a copy of it is there.
    await withAllOff(paths, () =>
      moveAll([...movesAway(store, null, now), moveIn(store)], {
        aside,
        wayOut: "Run the same command again.",
      }),
    );
    return { copiedAt: copy.createdAt, aside };
  } catch (error) {
    discardRestoring(paths);
    throw error;
  }
}

/** Turns off what starts work by itself, then calls `run`. */
async function withAllOff<Result>(
  paths: HomePaths,
  run: (reset: FileReset | null) => Promise<Result>,
): Promise<Result> {
  let wereOn = false;
  try {
    // Made only once: a second one would find the defaults that the first wrote over broken settings.
    const settings = await whenFree(() => new SettingsStore(paths.settings), paths.settings);
    const { reset } = settings;
    // Also here: a version that doesn't know the mark never comes to the clean-up.
    if (reset) console.warn(`[${SLUG}] ${fileResetMessage(reset, FILE_RESET_NOTICES.settings)}`);
    wereOn = await whenFree(() => stopEverything(settings), paths.settings);
    return await run(reset);
  } catch (error) {
    if (!wereOn) throw error;
    throw new DatabaseRefusal(`${errorMessage(error)} ${ALL_OFF}`);
  }
}

/** The copy, checked and beside the database `to` whose place it takes. */
async function copyToRestoring(
  paths: HomePaths,
  name: string,
  options: CopyOptions & { to: string; mark?: number },
): Promise<void> {
  const from = join(backupFolder(paths), name);
  const job = { ...options, from, to: restoringFile(options.to) };
  try {
    await whenFree(() => copyDatabase(job), from);
  } catch (error) {
    if (!(error instanceof DamagedDatabase)) throw error;
    throw new DatabaseRefusal(
      `The copy ${name} can't be used (${error.message}). Nothing has been changed.`,
    );
  }
}

/**
 * The same with VisualDen's own data. Without a copy of it that is good and that the disk can read,
 * the one that is there stays: the database can't wait for it. One that is only held can be waited
 * for, so that refuses.
 */
async function storeToRestoring(
  paths: HomePaths,
  copy: string,
  { onProgress: _, ...options }: CopyOptions,
): Promise<boolean> {
  const name = storeNameOf(copy);
  const from = join(backupFolder(paths), name);
  if (!hasContent(from)) return false;
  const to = restoringFile(storeFile(paths));
  try {
    await whenFree(() => copyDatabase({ ...options, from, to }), from);
    return true;
  } catch (error) {
    if (!isDamage(error) && !isDiskError(error)) throw error;
    console.warn(
      `[${SLUG}] ${PRODUCT_NAME}'s own data stays as it is, because its copy ${name} can't be used (${errorMessage(error)}).`,
    );
    return false;
  }
}

/** Where the files of a database go when another one takes its place. */
function asideFile(file: string, now: Date): string {
  return `${file}.damaged-${now.toISOString().replace(/[-:.]/g, "")}`;
}

/** The same for a file that is there. */
const asideOf = (file: string, now: Date) => (isThere(file) ? asideFile(file, now) : null);

/**
 * SQLite deletes what lies beside an empty database. It can have the newest rows of a database that
 * somebody moved, or that an unfinished restore set aside. With a size it is a first start that was
 * cut off, and the files are its own.
 */
export async function keepSideFiles(file: string, now = new Date()): Promise<void> {
  if (hasContent(file)) return;
  for (const suffix of DATABASE_FILES.slice(1)) {
    const side = file + suffix;
    if (hasContent(side))
      await whenFree(() => renameSync(side, asideFile(file, now) + suffix), side);
  }
}

const moveIn = (file: string): Move => ({ from: restoringFile(file), to: file });

/** The main file goes first: without its -wal it would open and miss the newest rows. */
function movesAway(file: string, unfinished: string | null | undefined, now: Date): Move[] {
  return DATABASE_FILES.filter((suffix) => isThere(file + suffix)).map((suffix) => {
    // What an unfinished restore left behind belongs to the file that it set aside.
    const isRest = unfinished && !isThere(unfinished + suffix);
    return { from: file + suffix, to: (isRest ? unfinished : asideFile(file, now)) + suffix };
  });
}

/**
 * A copy without VisualDen's own data leaves that as it is. When a restore that was cut off had set
 * it aside, it comes back first, or its rows would be out of sight.
 */
async function bringStoreBack(
  paths: HomePaths,
  unfinished: Restored | undefined,
  now: Date,
): Promise<void> {
  if (!unfinished) return;
  const { storeAside: aside } = unfinished;
  const store = storeFile(paths);
  // There was none before that restore, so what is here came with its copy.
  if (aside === null) return moveAll(movesAway(store, null, now), unfinished);
  if (!aside || !isThere(aside)) return;
  await moveAll(movesAway(store, aside, now), unfinished);
  // The main file goes last: until then a repeat knows that the others belong to it.
  const back = DATABASE_FILES.filter((suffix) => isThere(aside + suffix)).reverse();
  await moveAll(
    back.map((suffix) => ({ from: aside + suffix, to: store + suffix })),
    unfinished,
  );
}

/** Where the store from before is, also when that was an earlier try of the same restore. */
function storeAsideOf(
  paths: HomePaths,
  unfinished: Restored | undefined,
  now: Date,
): string | null {
  const aside = unfinished?.storeAside;
  // `null` stays: there was none before, so what is here came with the restore that was cut off.
  return aside === undefined ? asideOf(storeFile(paths), now) : aside;
}

interface Exchange {
  copy: DatabaseBackup;
  /** The copy has VisualDen's own data too. */
  withStore: boolean;
  reset: FileReset | null;
  now: Date;
}

/**
 * Sets the databases aside and gives their names to the finished copies. `codeden.db` goes first and
 * comes back last: while it is missing, the next start knows that this has to be done again. In any
 * other order a stop in between leaves one file from now and one from the copy, and nobody notices.
 */
async function exchange(
  paths: HomePaths,
  { copy, withStore, reset, now }: Exchange,
): Promise<Restored> {
  const unfinished = unfinishedRestore(paths);
  const store = storeFile(paths);
  if (!withStore) await bringStoreBack(paths, unfinished, now);
  const restored: Restored = {
    copy: copy.name,
    copiedAt: copy.createdAt,
    restoredAt: now.toISOString(),
    aside: unfinished?.aside ?? asideOf(paths.db, now),
    storeAside: withStore ? storeAsideOf(paths, unfinished, now) : undefined,
    settingsReset: reset ?? undefined,
  };
  const info = restoredFile(paths);
  await whenFree(() => writeJsonFile(info, restored, 0o600), info);

  const storeMoves = withStore
    ? [...movesAway(store, unfinished?.storeAside, now), moveIn(store)]
    : [];
  await moveAll(
    [...movesAway(paths.db, unfinished?.aside, now), ...storeMoves, moveIn(paths.db)],
    restored,
  );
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

interface Before extends Pick<Restored, "aside"> {
  /** For the owner, when the files can't go back either. */
  wayOut?: string;
}

/** Renames all or none. */
async function moveAll(moves: Move[], before: Before): Promise<void> {
  const done: Move[] = [];
  try {
    for (const move of moves) {
      if (isThere(move.to))
        throw new DatabaseRefusal(`${move.to} is there already and is not overwritten.`);
      await whenFree(() => renameSync(move.from, move.to), move.from);
      done.push(move);
    }
  } catch (error) {
    await moveBack(done, error, before);
    throw error;
  }
}

async function moveBack(
  done: Move[],
  error: unknown,
  { aside, wayOut = `Start ${PRODUCT_NAME} again: it offers the copy once more.` }: Before,
): Promise<void> {
  try {
    for (const { from, to } of done.reverse()) await whenFree(() => renameSync(to, from), to);
  } catch (again) {
    throw new DatabaseRefusal(
      `The restore did not finish (${reasonOf(error)}; ${reasonOf(again)}).${aside ? ` The file from before is ${aside}.` : ""} ${wayOut}`,
    );
  }
}
