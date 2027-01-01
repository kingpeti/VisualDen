/**
 * Copies of the database (#5): making, checking, naming and keeping them. The start, a restore, the
 * daily run and the terminal all copy through `copyDatabase`, so a file gets its final name only
 * after SQLite's check passed and it has the migrations of its source.
 */
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { type BackupKind, CODEDEN_VERSION, DatabaseBackup } from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { type HomePaths, resolveHome } from "../paths";
import { storeFile } from "../paths.fork";
import { isProcessAlive } from "../runner/lock";
import { errorMessage, ServiceError } from "../services/errors";
import { free } from "../services/sessions/storage-meter";

const MB = 1024 ** 2;
const RESERVE = 64 * MB;
/** By number, not by age: a computer that was off for a month keeps its copies. */
const KEEP: Record<BackupKind, number> = { upgrade: 3, daily: 7, manual: 3 };
const NAME =
  /^(?<kind>[a-z]+)-(?<at>\d{8}T\d{6}Z)-v(?<version>[\w.+-]+?)-(?<lastMigration>\d{14}_[\w-]+)\.db$/;

/** With the id of the process that makes the copy. */
const TEMPORARY = /^copy\.(\d+)\.tmp/;

/** What SQLite keeps beside a database, and the database itself: they are only ever moved together. */
export const DATABASE_FILES = ["", "-wal", "-shm", "-journal"] as const;
/** "-wal, -shm and -journal" */
export const SIDE_FILES = new Intl.ListFormat("en-GB").format(DATABASE_FILES.filter(Boolean));

/**
 * The end of a copy's second file, with VisualDen's own data (#6). The rest of the two names is the
 * same. An older version neither lists nor deletes it, and goes back to the first file as before.
 */
export const STORE_END = ".visualden.db";
export const storeNameOf = (name: string): string => name.replace(/\.db$/, STORE_END);

/** The start or a command stops with a text for the owner. A route answers 409 with it. */
export class DatabaseRefusal extends ServiceError {
  constructor(message: string, code = "database_refused") {
    super(409, code, message);
  }
}

/** SQLite found damage, or the copy isn't complete. The message is the reason alone. */
export class DamagedDatabase extends DatabaseRefusal {
  constructor(message: string) {
    super(message, "database_damaged");
  }
}

export interface CopyOptions {
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  /** Test seam for a full disk. */
  freeBytes?: (home: string) => Promise<number>;
  now?: Date;
  /** Is told why VisualDen's own data is not in the copy. */
  onStoreLeftOut?: (error: unknown) => void;
}

/** SQLite's primary code (`errcode` is the extended one), else the file system's code. */
function codeOf(error: unknown): unknown {
  if (!(error instanceof Error)) return undefined;
  if ("errcode" in error && typeof error.errcode === "number") return error.errcode & 0xff;
  // An aborted signal has a number there, which means nothing here.
  return "code" in error && typeof error.code === "string" ? error.code : undefined;
}

const DAMAGED = new Set<unknown>([11, 26]);
/** Held by another program, or out of reach. 0 is what Node makes of a busy file in `backup()`. */
const HELD = new Set<unknown>([0, 5, 6, 8, 10, 14, "EBUSY", "EPERM", "EACCES"]);
const FULL = 13;
const DISK_ERROR = 10;

export function isDamage(error: unknown): boolean {
  if (error instanceof DamagedDatabase || DAMAGED.has(codeOf(error))) return true;
  // drizzle wraps SQLite's error.
  return error instanceof Error && DAMAGED.has(codeOf(error.cause));
}
const withDamageNamed = (error: unknown) =>
  isDamage(error) && !(error instanceof DamagedDatabase)
    ? new DamagedDatabase(errorMessage(error))
    : error;

/** What `whenFree` gave up on. */
const causeCode = (error: unknown) =>
  error instanceof DatabaseRefusal ? codeOf(error.cause) : undefined;
/** The disk can't read the file, so waiting is not the way out. */
export const isDiskError = (error: unknown) => causeCode(error) === DISK_ERROR;
/** Another program has the file, or the rights are missing: what is in it may be fine. */
export const isHeld = (error: unknown) => !isDiskError(error) && HELD.has(causeCode(error));

/** Tries 5 times, 200 ms apart, while another program holds the file. `cause` has the last error. */
export async function whenFree<Result>(
  run: () => Result | Promise<Result>,
  file: string,
): Promise<Result> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!HELD.has(codeOf(error))) throw error;
      if (attempt === 5) {
        const refusal = new DatabaseRefusal(
          `${file} can't be opened (${errorMessage(error)}). Another program may hold it, such as a virus scanner or a backup, or your user has no rights to it. Wait or close that program, then try again.`,
        );
        refusal.cause = error;
        throw refusal;
      }
      await delay(200);
    }
  }
}

/** Deletes a file that is of no more use. One that stays is no reason to stop. */
export function discard(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch (error) {
    console.warn(
      `[${SLUG}] ${new Date().toISOString()} ${file} could not be deleted: ${errorMessage(error)}`,
    );
  }
}

/** Not existsSync, which is false for a file only out of reach. */
const sizeOf = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
/** An empty file counts as none. */
export const hasContent = (file: string): boolean => sizeOf(file) > 0;

/** Refuses when `bytes` more, and a reserve, don't fit on the home's disk. */
export async function roomFor(
  paths: HomePaths,
  bytes: number,
  freeBytes: CopyOptions["freeBytes"] = free,
): Promise<void> {
  // A disk that doesn't say how much is free may have room: if not, the copy itself fails.
  const there = await freeBytes(paths.home).catch(() => Number.POSITIVE_INFINITY);
  const needed = bytes + RESERVE;
  if (there >= needed) return;
  throw new DatabaseRefusal(
    `It needs ${Math.ceil(needed / MB)} MB of free space on the disk of ${paths.home}, and ${Math.floor(there / MB)} MB are free. Free at least ${Math.ceil((needed - there) / MB)} MB, then try again.`,
  );
}

interface Contents {
  /** Of the migrations, sorted. */
  names: string[];
  /** With what is still in the `-wal`. */
  bytes: number;
}
export function contents(database: DatabaseSync): Contents {
  const names = database.prepare("SELECT name FROM __drizzle_migrations ORDER BY name").all();
  const size = database
    .prepare("SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size")
    .get();
  return { names: names.map((row) => String(row.name)), bytes: Number(size?.bytes) };
}

/** Runs beside the server, because the check holds its thread for seconds. */
const CHECK = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
let answer;
try {
  const database = new DatabaseSync(workerData, { readOnly: true });
  const result = database.prepare("PRAGMA quick_check(1)").get().quick_check;
  const migrated = database.prepare("SELECT 1 FROM sqlite_master WHERE name = '__drizzle_migrations'").get();
  const rows = migrated ? database.prepare("SELECT name FROM __drizzle_migrations ORDER BY name").all() : [];
  answer = { result, names: rows.map((row) => row.name) };
} catch (error) {
  answer = { failure: error.message, errcode: error.errcode };
}
parentPort.postMessage(answer);
`;
type CheckAnswer = { result: string; names: string[] } | { failure: string; errcode?: number };

/**
 * The names of the migrations in a file that passes SQLite's quick check, else `DamagedDatabase`.
 * After a stop it still waits for SQLite's call to end, up to 10 ms per MB.
 */
export async function checkFile(file: string, signal?: AbortSignal): Promise<string[]> {
  signal?.throwIfAborted();
  const worker = new Worker(CHECK, { eval: true, execArgv: [], workerData: file });
  let answer: CheckAnswer;
  try {
    [answer] = await once(worker, "message", { signal });
  } finally {
    // Its end closes the file, which Windows wants before the file is moved or deleted.
    await worker.terminate();
  }
  if ("failure" in answer)
    throw withDamageNamed(Object.assign(new Error(answer.failure), { errcode: answer.errcode }));
  // The line before the last only names the database.
  if (answer.result !== "ok") throw new DamagedDatabase(answer.result.split("\n").at(-1) ?? "");
  return answer.names;
}

interface CopyJob extends Pick<CopyOptions, "onProgress" | "signal"> {
  from: string;
  to: string;
  /** `PRAGMA user_version` of the copy, else as in the source. */
  mark?: number;
}

function copyPages(source: DatabaseSync, { to, onProgress, signal }: CopyJob): Promise<number> {
  return backup(source, to, {
    rate: 1000,
    progress: ({ totalPages, remainingPages }) => {
      signal?.throwIfAborted();
      onProgress?.(Math.floor((100 * (totalPages - remainingPages)) / totalPages));
    },
  });
}

function finishCopy({ to, mark }: CopyJob): void {
  const copy = new DatabaseSync(to);
  try {
    // Else every look at the copy leaves a -wal and a -shm beside it.
    copy.exec("PRAGMA journal_mode = DELETE");
    if (mark !== undefined) copy.exec(`PRAGMA user_version = ${mark}`);
  } finally {
    copy.close();
  }
}

/** A copy that was cut off opens as an empty database, and SQLite's check alone calls that good. */
async function checkCopied({ to, signal }: CopyJob, { names }: Contents): Promise<void> {
  const found = await checkFile(to, signal);
  if (found.length === 0 || found.join() !== names.join())
    throw new DamagedDatabase("the copy is not complete");
}

/**
 * Copies a database that may be in use to a new file, checks the copy and says what is in it. On
 * any error nothing stays behind.
 */
export async function copyDatabase(job: CopyJob): Promise<Contents> {
  const { from, to, signal } = job;
  signal?.throwIfAborted();
  // Made first and empty: backup() alone gives it the rights of any other file, and overwrites.
  writeFileSync(to, "", { flag: "wx", mode: 0o600 });
  try {
    // A connection of its own: through the server's, backup() holds up everything else.
    const source = new DatabaseSync(from, { readOnly: true });
    let copied: Contents;
    try {
      // With an open read transaction, or each write of the server starts the copy over.
      source.exec("BEGIN");
      copied = contents(source);
      await copyPages(source, job);
    } finally {
      source.close();
    }
    finishCopy(job);
    await checkCopied(job, copied);
    return copied;
  } catch (error) {
    for (const suffix of DATABASE_FILES) discard(to + suffix);
    if (codeOf(error) === FULL)
      throw new DatabaseRefusal(
        `The disk of ${dirname(to)} is full, or your user may not write more to it. Free some space, then try again.`,
      );
    throw withDamageNamed(error);
  }
}

export function backupFolder(paths: HomePaths): string {
  return join(paths.backups, "database");
}

/**
 * The copies whose names end so, newest first. One from the future, made while the clock was wrong,
 * comes last. Up to a day ahead it keeps its place: a clock that was a little off made the newest
 * copy all the same. Anything else in the folder is left out.
 */
function copiesEnding(paths: HomePaths, ending: string): DatabaseBackup[] {
  const folder = backupFolder(paths);
  if (!statSync(folder, { throwIfNoEntry: false })) return [];
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  return readdirSync(folder)
    .filter((name) => name.endsWith(ending))
    .flatMap((name) => {
      const parts = NAME.exec(`${name.slice(0, -ending.length)}.db`)?.groups;
      const copy = DatabaseBackup.safeParse({
        ...parts,
        name,
        createdAt: parts?.at?.replace(/(....)(..)(..T..)(..)(..)/, "$1-$2-$3:$4:$5.000"),
        bytes: statSync(join(folder, name), { throwIfNoEntry: false })?.size,
      });
      return copy.success ? [copy.data] : [];
    })
    .sort(
      (one, other) =>
        Number(one.createdAt > tomorrow) - Number(other.createdAt > tomorrow) ||
        other.createdAt.localeCompare(one.createdAt),
    );
}

/**
 * The copies of VisualDen's own data by themselves. The newest outlives its copy of `codeden.db`, and
 * an older version deletes only that one.
 */
export const storeCopies = (paths: HomePaths): DatabaseBackup[] => copiesEnding(paths, STORE_END);

/** The copies, newest first, with the bytes of both files. */
export function listCopies(paths: HomePaths): DatabaseBackup[] {
  const folder = backupFolder(paths);
  return copiesEnding(paths, ".db").map((copy) => ({
    ...copy,
    bytes: copy.bytes + sizeOf(join(folder, storeNameOf(copy.name))),
  }));
}

/** When a database last changed. An empty `-wal` holds nothing: every look at the file makes one. */
export function changedAt(file: string): Date {
  const times = [file, `${file}-wal`].map((part) => {
    const stat = statSync(part, { throwIfNoEntry: false });
    return stat?.size ? stat.mtime.getTime() : 0;
  });
  return new Date(Math.max(...times));
}

/** A copy has the time of its source, which says what state it holds. */
const isStoreState = (paths: HomePaths, copy: string) =>
  changedAt(copy).getTime() === changedAt(storeFile(paths)).getTime();

const isGood = async (copy: string) => (await checkFile(copy).catch(() => [])).length > 0;

/** Whether this copy has VisualDen's own data as it is now, and is good. */
async function hasStoreNow(paths: HomePaths, name: string): Promise<boolean> {
  const copy = join(backupFolder(paths), name);
  return existsSync(copy) && isStoreState(paths, copy) && (await isGood(copy));
}

/** The same for any copy from before an upgrade. */
export async function isStoreCopied(paths: HomePaths): Promise<boolean> {
  for (const { kind, name } of storeCopies(paths))
    if (kind === "upgrade" && (await hasStoreNow(paths, name))) return true;
  return false;
}

/** Deletes the unfinished copies of dead processes, and what an earlier try of this one left. */
function discardUnfinished(paths: HomePaths): void {
  const folder = backupFolder(paths);
  for (const name of readdirSync(folder)) {
    const pid = Number(TEMPORARY.exec(name)?.[1]);
    if (!pid) continue;
    // The terminal and the server may copy at the same time, so a live process keeps its file.
    if (pid === process.pid || !isProcessAlive(pid)) discard(join(folder, name));
  }
}

function contentsNow(paths: HomePaths): Contents {
  const database = new DatabaseSync(paths.db, { readOnly: true });
  try {
    return contents(database);
  } catch (error) {
    throw withDamageNamed(error);
  } finally {
    database.close();
  }
}

/**
 * VisualDen's own data goes with its copy. The newest good one stays: while the file can't be copied,
 * that is its last good state.
 */
async function keepStores(paths: HomePaths): Promise<void> {
  const folder = backupFolder(paths);
  const stores = storeCopies(paths);
  // The terminal and the server may copy at the same time. While the other one still has a temporary
  // file, a second file without its first can be one that it has just named. In this order, because
  // it names the first one last.
  if (readdirSync(folder).some((name) => TEMPORARY.test(name))) return;
  let hasGood = false;
  for (const { name } of stores) {
    const isAlone = !existsSync(join(folder, name.replace(STORE_END, ".db")));
    if (isAlone && hasGood) discard(join(folder, name));
    hasGood ||= await isGood(join(folder, name));
  }
}

/** Deletes the copies too many and gives the one just made. */
async function keepNewest(paths: HomePaths, name: string): Promise<DatabaseBackup> {
  const folder = backupFolder(paths);
  const copies = listCopies(paths);
  const made = copies.find((copy) => copy.name === name);
  if (!made)
    throw new DatabaseRefusal(`The copy ${join(folder, name)} was made and is gone again.`);
  // It stays also when the clock went back and the others look newer.
  const others = copies.filter((copy) => copy.kind === made.kind && copy !== made);
  for (const copy of others.slice(KEEP[made.kind] - 1)) discard(join(folder, copy.name));
  await keepStores(paths);
  return made;
}

const endingOf = ({ names }: Contents) => `-v${CODEDEN_VERSION}-${names.at(-1)}.db`;

/** Names have whole seconds. A second copy in the same one gets the next that is free. */
function freeName(paths: HomePaths, kind: BackupKind, now: Date, copied: Contents): string {
  for (let time = now.getTime(); ; time += 1000) {
    const createdAt = new Date(time).toISOString().replace(/[-:]|\.\d+/g, "");
    const name = `${kind}-${createdAt}${endingOf(copied)}`;
    const isTaken = (file: string) => existsSync(join(backupFolder(paths), file));
    if (!isTaken(name) && !isTaken(storeNameOf(name))) return name;
  }
}

/**
 * The good copy that an earlier try of the same upgrade made, if the database is still the same. A
 * service manager starts a failing upgrade again every few seconds, without end.
 */
async function earlierCopy(
  paths: HomePaths,
  current: Contents,
  changed: Date,
  signal?: AbortSignal,
): Promise<DatabaseBackup | undefined> {
  const ending = endingOf(current);
  const isSame = ({ kind, name }: DatabaseBackup) => kind === "upgrade" && name.endsWith(ending);
  const earlier = listCopies(paths).find(isSame);
  if (!earlier) return undefined;
  const file = join(backupFolder(paths), earlier.name);
  if (changedAt(file).getTime() !== changed.getTime()) return undefined;
  const store = storeNameOf(file);
  if (existsSync(store) && !isStoreState(paths, store)) return undefined;
  // Whatever is wrong with it, a new one takes its place.
  const found = await checkFile(file, signal).catch(() => []);
  return found.join() === current.names.join() ? earlier : undefined;
}

/** Whatever is wrong with VisualDen's own data, `codeden.db` is still copied. */
function leaveOut({ signal, onStoreLeftOut }: CopyOptions, error: unknown): false {
  if (signal?.aborted) return false;
  console.warn(
    `[${SLUG}] The copy is made without ${PRODUCT_NAME}'s own data: ${errorMessage(error)}`,
  );
  onStoreLeftOut?.(error);
  return false;
}

/**
 * Whether the store has room beside the `bytes` that `codeden.db` still needs. Too little for both is
 * no reason to have no copy of that one.
 */
async function storeFits(
  paths: HomePaths,
  { bytes }: Pick<Contents, "bytes">,
  options: CopyOptions,
): Promise<boolean> {
  const store = storeFile(paths);
  try {
    const needed = 2 * (sizeOf(store) + sizeOf(`${store}-wal`));
    await roomFor(paths, bytes + needed, options.freeBytes);
    return true;
  } catch (error) {
    return leaveOut(options, error);
  }
}

/** Says whether it is there. Never throws. */
async function copyStore(paths: HomePaths, to: string, options: CopyOptions): Promise<boolean> {
  const from = storeFile(paths);
  try {
    if (!hasContent(from)) return false;
    const changed = changedAt(from);
    await whenFree(() => copyDatabase({ from, to, signal: options.signal }), from);
    utimesSync(to, changed, changed);
    return true;
  } catch (error) {
    return leaveOut(options, error);
  }
}

/** Copies both databases to temporary files. On any error nothing stays behind. */
async function copyBoth(
  paths: HomePaths,
  to: string,
  { withStore, ...options }: CopyOptions & { withStore: boolean },
): Promise<{ copied: Contents; hasStore: boolean }> {
  // Both begin in this step, without a wait in between: what this server writes is in both or in
  // neither. For a copy from the terminal the server goes on writing. With `store` first, an event can
  // be there without its row, but no row without its event.
  const store = withStore ? copyStore(paths, to + STORE_END, options) : false;
  const database = whenFree(() => copyDatabase({ ...options, from: paths.db, to }), paths.db);
  try {
    const copied = await database;
    const hasStore = await store;
    options.signal?.throwIfAborted();
    return { copied, hasStore };
  } catch (error) {
    // Its file is open until then.
    await store;
    for (const file of [to, to + STORE_END]) discard(file);
    throw error;
  }
}

/** Gives the second file of a copy its name. */
async function nameStore(
  paths: HomePaths,
  from: string,
  { name, options }: { name: string; options: CopyOptions },
): Promise<void> {
  const to = join(backupFolder(paths), storeNameOf(name));
  await whenFree(() => renameSync(from, to), from).catch((error: unknown) => {
    discard(from);
    leaveOut(options, error);
  });
}

/** An earlier copy can lack VisualDen's own data, because it was held then, or have it damaged. */
async function completeCopy(
  paths: HomePaths,
  temp: string,
  copy: { name: string; bytes: number; options: CopyOptions },
): Promise<void> {
  if (await hasStoreNow(paths, storeNameOf(copy.name))) return;
  // `codeden.db` is copied already, but its migration can write as much again.
  if (!(await storeFits(paths, copy, copy.options))) return;
  if (await copyStore(paths, temp, copy.options)) await nameStore(paths, temp, copy);
}

/** Copies the home's databases into the folder of the copies and deletes the copies too many. */
export async function makeCopy(
  paths: HomePaths,
  kind: BackupKind,
  options: CopyOptions = {},
): Promise<DatabaseBackup> {
  const folder = backupFolder(paths);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  discardUnfinished(paths);

  const now = options.now ?? new Date();
  const changed = changedAt(paths.db);
  const current = await whenFree(() => contentsNow(paths), paths.db);
  const earlier =
    kind === "upgrade" ? await earlierCopy(paths, current, changed, options.signal) : undefined;
  const temp = join(folder, `copy.${process.pid}.tmp`);
  if (earlier) {
    const { name } = earlier;
    await completeCopy(paths, temp + STORE_END, { name, bytes: current.bytes, options });
    return listCopies(paths).find((copy) => copy.name === name) ?? earlier;
  }

  // Twice, because a migration can write as much again into its -wal.
  await roomFor(paths, 2 * current.bytes, options.freeBytes);
  const withStore = await storeFits(paths, { bytes: 2 * current.bytes }, options);
  const { copied, hasStore } = await copyBoth(paths, temp, { ...options, withStore });
  // Says which state of the database it holds, for the next upgrade.
  utimesSync(temp, changed, changed);
  const name = freeName(paths, kind, now, copied);
  // `codeden.db` goes last: its name makes the two a copy.
  if (hasStore) await nameStore(paths, temp + STORE_END, { name, options });
  try {
    await whenFree(() => renameSync(temp, join(folder, name)), temp);
  } catch (error) {
    // Alone it would pass for a copy from before an upgrade, and the next copy would delete it.
    discard(join(folder, storeNameOf(name)));
    throw error;
  }
  return keepNewest(paths, name);
}

/** "12 minutes old", "5 hours old", from two days on "3 days old". */
export function ageText(from: string, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - Date.parse(from)) / 60_000);
  if (minutes < 0) return "dated later than this computer's clock";
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${Math.floor(hours / 24)} days old`;
  const [count, unit] = hours > 0 ? [hours, "hour"] : [Math.max(1, minutes), "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"} old`;
}

/** Prints every further 10% of a copy that takes a while. */
export function showProgress(bytes: number): (percent: number) => void {
  let shown = 0;
  return (percent) => {
    const step = Math.floor(percent / 10) * 10;
    if (bytes < 100 * MB || step <= shown) return;
    shown = step;
    console.log(`Copying the database: ${step}%`);
  };
}

/**
 * What to type in a terminal. Without `--home` it would act on the default data folder, or on the
 * one of a CODEDEN_HOME that this process and the terminal need not share.
 */
export function commandFor(paths: HomePaths, command: string): string {
  if (!process.env.CODEDEN_HOME && paths.home === resolveHome()) return `${SLUG} ${command}`;
  // No quoting suits both shells of Windows, where a path can't have a quote in it.
  const isWindows = process.platform === "win32";
  const home = isWindows ? paths.home : paths.home.replace(/[\\$`"]/g, "\\$&");
  return `${SLUG} ${command} --home "${home}"`;
}
export const restoreCommand = (paths: HomePaths, name: string): string =>
  commandFor(paths, `backup restore ${name}`);
