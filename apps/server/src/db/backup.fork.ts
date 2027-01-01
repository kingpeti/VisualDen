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
import { SLUG } from "@codeden/contracts/identity";
import { type HomePaths, resolveHome } from "../paths";
import { isProcessAlive } from "../runner/lock";
import { errorMessage, ServiceError } from "../services/errors";
import { free } from "../services/sessions/storage-meter";

const MB = 1024 ** 2;
const RESERVE = 64 * MB;
/** By number, not by age: a computer that was off for a month keeps its copies. */
const KEEP: Record<BackupKind, number> = { upgrade: 3, daily: 7, manual: 3 };
const NAME =
  /^(?<kind>[a-z]+)-(?<at>\d{8}T\d{6}Z)-v(?<version>[\w.+-]+?)-(?<lastMigration>\d{14}_[\w-]+)\.db$/;

/** What SQLite keeps beside a database, and the database itself: they are only ever moved together. */
export const DATABASE_FILES = ["", "-wal", "-shm", "-journal"] as const;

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
function contents(database: DatabaseSync): Contents {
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
 * The copies, newest first. One from the future, made while the clock was wrong, comes last. Up to
 * a day ahead it keeps its place: a clock that was a little off made the newest copy all the same.
 * Anything else in the folder is left out.
 */
export function listCopies(paths: HomePaths): DatabaseBackup[] {
  const folder = backupFolder(paths);
  if (!statSync(folder, { throwIfNoEntry: false })) return [];
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  return readdirSync(folder)
    .flatMap((name) => {
      const parts = NAME.exec(name)?.groups;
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

/** When a database last changed. An empty `-wal` holds nothing: every look at the file makes one. */
export function changedAt(file: string): Date {
  const times = [file, `${file}-wal`].map((part) => {
    const stat = statSync(part, { throwIfNoEntry: false });
    return stat?.size ? stat.mtime.getTime() : 0;
  });
  return new Date(Math.max(...times));
}

/** Deletes the unfinished copies of dead processes, and what an earlier try of this one left. */
function discardUnfinished(paths: HomePaths): void {
  const folder = backupFolder(paths);
  for (const name of readdirSync(folder)) {
    const pid = Number(/^copy\.(\d+)\.tmp/.exec(name)?.[1]);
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

/** Deletes the copies too many and gives the one just made. */
function keepNewest(paths: HomePaths, name: string): DatabaseBackup {
  const folder = backupFolder(paths);
  const copies = listCopies(paths);
  const made = copies.find((copy) => copy.name === name);
  if (!made)
    throw new DatabaseRefusal(`The copy ${join(folder, name)} was made and is gone again.`);
  // It stays also when the clock went back and the others look newer.
  const others = copies.filter((copy) => copy.kind === made.kind && copy !== made);
  for (const copy of others.slice(KEEP[made.kind] - 1)) discard(join(folder, copy.name));
  return made;
}

const endingOf = ({ names }: Contents) => `-v${CODEDEN_VERSION}-${names.at(-1)}.db`;

/** Names have whole seconds. A second copy in the same one gets the next that is free. */
function freeName(paths: HomePaths, kind: BackupKind, now: Date, copied: Contents): string {
  for (let time = now.getTime(); ; time += 1000) {
    const createdAt = new Date(time).toISOString().replace(/[-:]|\.\d+/g, "");
    const name = `${kind}-${createdAt}${endingOf(copied)}`;
    if (!existsSync(join(backupFolder(paths), name))) return name;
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
  // Whatever is wrong with it, a new one takes its place.
  const found = await checkFile(file, signal).catch(() => []);
  return found.join() === current.names.join() ? earlier : undefined;
}

/** Copies the home's database into the folder of the copies and deletes the ones too many. */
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
  if (earlier) return earlier;

  // Twice, because a migration can write as much again into its -wal.
  await roomFor(paths, 2 * current.bytes, options.freeBytes);
  const temp = join(folder, `copy.${process.pid}.tmp`);
  const job = { ...options, from: paths.db, to: temp };
  const copied = await whenFree(() => copyDatabase(job), paths.db);
  // Says which state of the database it holds, for the next upgrade.
  utimesSync(temp, changed, changed);
  const name = freeName(paths, kind, now, copied);
  await whenFree(() => renameSync(temp, join(folder, name)), temp);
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
