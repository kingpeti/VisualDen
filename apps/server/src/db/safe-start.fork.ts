/**
 * The start with a look at the database first (#5). Upstream's `openDatabase` makes an empty one
 * where the file is missing and upgrades whatever it finds. Here the start changes nothing and
 * refuses when the file is damaged, missing, held or from a newer version, goes back to a copy only
 * after the owner's yes, and copies the database before an upgrade.
 */
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type DatabaseBackup,
  dateText,
  RESTORE_OFFER,
  RESTORE_VARIABLE,
  sizeText,
} from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import type { HomePaths } from "../paths";
import { errorMessage } from "../services/errors";
import {
  ageText,
  backupFolder,
  type CopyOptions,
  changedAt,
  checkFile,
  DATABASE_FILES,
  DamagedDatabase,
  DatabaseRefusal,
  discard,
  isDamage,
  isDiskError,
  isHeld,
  listCopies,
  makeCopy,
  restoreCommand,
  showProgress,
  whenFree,
} from "./backup.fork";
import { type Database, findMigrationsDir } from "./client";
import {
  ALL_OFF,
  asideFile,
  discardRestoring,
  forgetRestored,
  RESTORED,
  reasonOf,
  restoreCopy,
  sqliteCode,
  unfinishedRestore,
} from "./restore.fork";
import { settleRestored } from "./restored-cleanup.fork";

type Open = (file: string, migrationsDir?: string) => Database;
interface Ready {
  kind: "ready";
  applied: string[];
  restored: boolean;
  /** Made because this version changes the database. */
  copy?: DatabaseBackup;
}
type Unusable = { kind: "missing" } | { kind: "damaged"; reason: string; hint?: string };
type State = Unusable | Ready;

interface Start {
  paths: HomePaths;
  /** The migrations of this version. */
  known: string[];
  /** The copy that the owner said yes to. */
  wanted: string | undefined;
  options: CopyOptions;
}

/** From this size on a check takes long enough to say so. */
const SLOW_CHECK = 100 * 1024 ** 2;
/** SQLite's READONLY_ROLLBACK: a write was cut off, and only a writable connection can undo it. */
const HOT_JOURNAL = 776;
/** "-wal, -shm and -journal" */
const SIDE_FILES = new Intl.ListFormat("en-GB").format(DATABASE_FILES.filter(Boolean));

/** There from just before the database is opened until the server runs: a start that failed. */
export function startMark(paths: HomePaths): string {
  return `${paths.db}.starting`;
}
export function forgetStart(paths: HomePaths): void {
  discard(startMark(paths));
}

/** An empty file counts as none. Not existsSync, which is false for a file only out of reach. */
const hasContent = (file: string) => Boolean(statSync(file, { throwIfNoEntry: false })?.size);

function migrationsIn(database: DatabaseSync): string[] {
  const table = "SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'";
  if (!database.prepare(table).get()) return [];
  const rows = database.prepare("SELECT name FROM __drizzle_migrations ORDER BY name").all();
  return rows.map((row) => String(row.name));
}

/** What SQLite says about a file, through a connection that can't change it. */
function read(file: string): State {
  const database = new DatabaseSync(file, { readOnly: true });
  try {
    const applied = migrationsIn(database);
    // Without a migration it is what a first start left that was cut off.
    if (applied.length === 0) return { kind: "missing" };
    const mark = database.prepare("PRAGMA user_version").get()?.user_version;
    return { kind: "ready", applied, restored: mark === RESTORED };
  } catch (error) {
    if (isDamage(error)) return { kind: "damaged", reason: errorMessage(error) };
    throw error;
  } finally {
    database.close();
  }
}

/** The first look through a writable connection undoes the write that was cut off. */
function rollBack(file: string): void {
  const database = new DatabaseSync(file);
  try {
    database.prepare("SELECT 1 FROM sqlite_master").get();
  } finally {
    database.close();
  }
}

/**
 * The state of the database file. Only at the start: on Linux and macOS, closing a file handle
 * takes away the locks that SQLite holds in the same process.
 */
function look(file: string): State {
  // An empty file is not opened, because SQLite would delete the -wal beside it.
  if (!hasContent(file)) return { kind: "missing" };
  closeSync(openSync(file, "r+"));
  try {
    return read(file);
  } catch (error) {
    if (sqliteCode(error) !== HOT_JOURNAL) throw error;
    rollBack(file);
    return read(file);
  }
}

/** `whenFree` for the home's database, which has another way out when the disk is broken. */
async function whenReadable<Result>(
  paths: HomePaths,
  run: () => Result | Promise<Result>,
): Promise<Result> {
  try {
    return await whenFree(run, paths.db);
  } catch (error) {
    const [newest] = listCopies(paths);
    if (!newest || !isDiskError(error)) throw error;
    throw new DatabaseRefusal(
      `${errorMessage(error)} If the disk has errors, go back to a copy: ${restoreCommand(paths, newest.name)}`,
    );
  }
}

function check(file: string, what: string): Promise<string[]> {
  const { size } = statSync(file);
  if (size > SLOW_CHECK) console.log(`Checking ${what} (${sizeText(size)}).`);
  return checkFile(file);
}

async function copyBeforeUpgrade(paths: HomePaths, options: CopyOptions): Promise<DatabaseBackup> {
  const { size } = statSync(paths.db);
  console.log(
    `This version changes the database, so ${PRODUCT_NAME} copies it first (${sizeText(size)}).`,
  );
  try {
    const copy = await makeCopy(paths, "upgrade", { onProgress: showProgress(size), ...options });
    // It can be the one that an earlier try made.
    console.log(`The copy from before the upgrade: ${join(backupFolder(paths), copy.name)}`);
    return copy;
  } catch (error) {
    // Mostly the copy has the damage from the database, which is then the thing to report.
    if (isDamage(error) || isDiskError(error))
      await whenReadable(paths, () => check(paths.db, "the database"));
    const reason = isDamage(error)
      ? `It failed SQLite's check (${errorMessage(error)}).`
      : errorMessage(error);
    throw new DatabaseRefusal(
      `The database was not upgraded and not changed, because the copy before it could not be made. ${reason}`,
    );
  }
}

/** Throws when a copy fails the check or this version can't open it. */
async function checkCopy({ paths, known }: Start, copy: DatabaseBackup): Promise<void> {
  const file = join(backupFolder(paths), copy.name);
  const names = await whenFree(() => check(file, `the copy ${copy.name}`), file);
  if (names.length === 0) throw new Error("it is empty");
  if (!names.every((name) => known.includes(name)))
    throw new Error("it has a change that this version doesn't know");
}

/** The newest copy that passes the check and that this version can open; `first` goes before it. */
async function usableCopy(
  start: Start,
  first: string | undefined,
): Promise<DatabaseBackup | undefined> {
  const { paths, known } = start;
  const copies = listCopies(paths).filter((copy) => known.includes(copy.lastMigration));
  copies.sort((one, other) => Number(other.name === first) - Number(one.name === first));
  for (const copy of copies) {
    try {
      await checkCopy(start, copy);
      return copy;
    } catch (error) {
      // It is probably good, and an older one would be offered as the newest.
      if (isHeld(error)) throw error;
      console.warn(`[${SLUG}] The copy ${copy.name} can't be used: ${errorMessage(error)}`);
    }
  }
  return undefined;
}

function problemOf(paths: HomePaths, state: Unusable): string {
  if (state.kind === "damaged") return `The database is damaged (${state.reason})`;
  const unfinished = unfinishedRestore(paths);
  const cutOff = unfinished
    ? `The last restore did not finish. The database from before is ${unfinished.aside}. ${ALL_OFF} `
    : "";
  return `${cutOff}The database is missing (${paths.db})`;
}

function withoutCopy(paths: HomePaths, state: Unusable): DatabaseRefusal {
  const problem = problemOf(paths, state);
  const folder = backupFolder(paths);
  if (state.kind === "missing")
    return new DatabaseRefusal(
      `${problem}, and none of the copies in ${folder} can be used. To start empty, move that folder somewhere else.`,
    );
  const hasCopies = listCopies(paths).length > 0;
  return new DatabaseRefusal(
    `${problem}, and there is no copy that can be used. Nothing has been changed. To start empty, move ${paths.db} and the files beside it ending in ${SIDE_FILES} somewhere else.${hasCopies ? ` Move the folder ${folder} too.` : ""}${state.hint ?? ""}`,
  );
}

function offerOf(start: Start, state: Unusable, copy: DatabaseBackup): DatabaseRefusal {
  const { paths, known, options } = start;
  const unfinished = unfinishedRestore(paths);
  const which =
    copy.name === unfinished?.copy ? "The copy of that restore" : "The newest good copy";
  const hasNewer = listCopies(paths).some(
    (other) => other.createdAt > copy.createdAt && !known.includes(other.lastMigration),
  );
  const offer = `${problemOf(paths, state)}. ${which} is ${ageText(copy.createdAt, options.now)} (${dateText(copy.createdAt)}). What happened after it is not in it.${unfinished ? "" : " Nothing has been changed."}${hasNewer ? " Newer copies exist, made by a newer version." : ""}`;
  // The app's window shows what stands before the empty line.
  const text = [offer, "", ...stepsOf(paths, state, copy)].join("\n");
  return new DatabaseRefusal(text, RESTORE_OFFER + copy.name);
}

function stepsOf(paths: HomePaths, state: Unusable, copy: DatabaseBackup): string[] {
  const folder = backupFolder(paths);
  const command = `  ${restoreCommand(paths, copy.name)}`;
  if (state.kind === "missing")
    return [
      `To start from the copy, run this and then start ${PRODUCT_NAME} again:`,
      command,
      `To start empty instead, move the folder ${folder} somewhere else.`,
    ];
  return [
    `To start from the copy, run this and then start ${PRODUCT_NAME} again. The damaged file is kept:`,
    command,
    `To start empty instead, move ${paths.db}, the files beside it ending in ${SIDE_FILES}, and the folder ${folder} somewhere else.`,
  ];
}

/** Goes back to a copy when the owner said yes to it, else refuses and offers it. */
async function goBack(start: Start, state: Unusable): Promise<void> {
  const { paths, wanted, options } = start;
  const copy = await usableCopy(start, unfinishedRestore(paths)?.copy);
  if (!copy) throw withoutCopy(paths, state);
  if (copy.name !== wanted) throw offerOf(start, state, copy);
  await restoreCopy(paths, copy.name, { onProgress: showProgress(copy.bytes), ...options });
}

function refuseNewer({ paths, known, options }: Start, { applied }: Ready): void {
  const change = applied.find((name) => !known.includes(name));
  if (!change) return;
  // Its name is enough here: a restore checks the copy.
  const copy = listCopies(paths).find(({ lastMigration }) => known.includes(lastMigration));
  const back = copy
    ? ` Or go back to the copy from ${dateText(copy.createdAt)} (${ageText(copy.createdAt, options.now)}): ${restoreCommand(paths, copy.name)}`
    : "";
  throw new DatabaseRefusal(
    `The database was last used by a newer version of ${PRODUCT_NAME}: it has the change ${change}, which this version doesn't know. Nothing has been changed. Start the newer version again.${back}`,
  );
}

/** The last run or the last start left its file behind. */
const endedBadly = (paths: HomePaths) =>
  existsSync(paths.serverLock) || existsSync(startMark(paths));

/** Checks a database after an unclean end, and copies it before an upgrade. */
async function prepare(start: Start, state: Ready): Promise<State> {
  const { paths, known, options } = start;
  refuseNewer(start, state);
  const isUpgrade = known.some((name) => !state.applied.includes(name));
  try {
    if (endedBadly(paths)) await whenReadable(paths, () => check(paths.db, "the database"));
    return isUpgrade ? { ...state, copy: await copyBeforeUpgrade(paths, options) } : state;
  } catch (error) {
    if (!(error instanceof DamagedDatabase)) throw error;
    const hint = ` It may still open. To try, copy the file somewhere safe, delete ${paths.serverLock} and ${startMark(paths)} (those that are there), and start ${isUpgrade ? "the version you used before" : `${PRODUCT_NAME} again`}.`;
    return { kind: "damaged", reason: error.message, hint };
  }
}

function isFirstStart(paths: HomePaths, state: State): boolean {
  if (state.kind !== "missing" || unfinishedRestore(paths)) return false;
  return listCopies(paths).length === 0;
}

/**
 * SQLite deletes what lies beside an empty database. It can have the newest rows of a database that
 * somebody moved, or that an unfinished restore set aside. With a size it is a first start that was
 * cut off, and the files are its own.
 */
async function keepSideFiles(paths: HomePaths, now = new Date()): Promise<void> {
  if (hasContent(paths.db)) return;
  for (const suffix of DATABASE_FILES.slice(1)) {
    const file = paths.db + suffix;
    if (hasContent(file))
      await whenFree(() => renameSync(file, asideFile(paths, now) + suffix), file);
  }
}

/**
 * What was rolled back has still changed the times. With the same time, `makeCopy` takes this copy
 * again at the next try: a service manager starts anew every few seconds.
 */
function keepForNextTry(paths: HomePaths, file: string): void {
  const changed = changedAt(paths.db);
  try {
    utimesSync(file, changed, changed);
  } catch (error) {
    console.warn(`[${SLUG}] The next try makes a new copy: ${errorMessage(error)}`);
  }
}

/** The migrations roll back together, so mostly the older version still opens the database. */
async function failedUpgrade(
  paths: HomePaths,
  { applied }: Ready,
  copy: DatabaseBackup,
  error: unknown,
): Promise<DatabaseRefusal> {
  // Not `look`, which would take away the locks of the connection that `open` left behind. If the
  // file can't be read now, the text says what is right in both cases.
  const after = await whenFree(() => read(paths.db), paths.db).catch(() => undefined);
  const isUnchanged = after?.kind === "ready" && after.applied.join() === applied.join();
  const file = join(backupFolder(paths), copy.name);
  if (isUnchanged) keepForNextTry(paths, file);
  return new DatabaseRefusal(
    [
      `The database could not be upgraded: ${reasonOf(error)}.${isUnchanged ? " Nothing in it was changed: the version you used before still opens it." : ""}`,
      `The copy from before is ${file}.`,
      isUnchanged
        ? "Only if that version can't open it, run this and then start it:"
        : "To go back, run this and then start the version you used before:",
      `  ${restoreCommand(paths, copy.name)}`,
    ].join("\n"),
  );
}

/** `open`, with a sign beside the file until the server runs, and a failed upgrade explained. */
async function openMarked(open: () => Database, paths: HomePaths, state: State): Promise<Database> {
  await whenFree(() => writeFileSync(startMark(paths), ""), startMark(paths));
  try {
    return open();
  } catch (error) {
    if (state.kind !== "ready" || !state.copy) throw error;
    throw await failedUpgrade(paths, state, state.copy, error);
  }
}

async function cleanUp(database: Database, paths: HomePaths): Promise<void> {
  try {
    await settleRestored(database, paths);
  } catch (error) {
    database.close();
    if (error instanceof DatabaseRefusal) throw error;
    throw Object.assign(
      new DatabaseRefusal(
        `The clean-up after the restore did not finish: ${reasonOf(error)}. Start ${PRODUCT_NAME} again to repeat it.`,
      ),
      { cause: error },
    );
  }
}

function migrationsOfThisVersion(migrationsDir: string | undefined): string[] {
  const folder = findMigrationsDir(migrationsDir);
  return readdirSync(folder).filter((name) => existsSync(join(folder, name, "migration.sql")));
}

/** Takes the place of `openDatabase` in `startServer`, which holds the home's lock. */
export async function openSafely(
  open: Open,
  paths: HomePaths,
  migrationsDir: string | undefined,
  options: CopyOptions = {},
): Promise<Database> {
  const wanted = process.env[RESTORE_VARIABLE];
  // The runner would inherit it.
  delete process.env[RESTORE_VARIABLE];
  discardRestoring(paths);
  const start = { paths, known: migrationsOfThisVersion(migrationsDir), wanted, options };

  const found = await whenReadable(paths, () => look(paths.db));
  const state = found.kind === "ready" ? await prepare(start, found) : found;
  if (isFirstStart(paths, state)) await keepSideFiles(paths, options.now);
  else if (state.kind !== "ready") {
    await goBack(start, state);
    // The restored file takes the same way as any other, without a second yes.
    return openSafely(open, paths, migrationsDir, options);
  }

  const database = await openMarked(() => open(paths.db, migrationsDir), paths, state);
  if (state.kind === "ready" && state.restored) await cleanUp(database, paths);
  else forgetRestored(paths);
  return database;
}
