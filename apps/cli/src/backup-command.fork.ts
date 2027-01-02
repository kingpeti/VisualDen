import { statSync } from "node:fs";
import { join } from "node:path";
import { type BackupKind, dateText, sizeText } from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import {
  ageText,
  backupFolder,
  commandFor,
  type HomePaths,
  homePaths,
  listCopies,
  makeCopy,
  restoreCopy,
  restoreStore,
  showProgress,
  storeCopies,
  withHomeLock,
} from "@codeden/server";

const KINDS: Record<BackupKind, string> = {
  upgrade: "before an upgrade",
  daily: "daily",
  manual: "by hand",
};

function list(paths: HomePaths): number {
  const folder = backupFolder(paths);
  const copies = listCopies(paths);
  if (copies.length === 0) {
    console.log(`No copies in ${folder} yet.`);
    return 0;
  }
  const total = copies.reduce((bytes, copy) => bytes + copy.bytes, 0);
  const count = `${copies.length} ${copies.length === 1 ? "copy" : "copies"}`;
  console.log(`${count} in ${folder}, ${sizeText(total)}:`);
  for (const copy of copies)
    console.log(
      `  ${dateText(copy.createdAt)}  ${sizeText(copy.bytes)}  ${KINDS[copy.kind]}  ${copy.name}`,
    );
  return 0;
}

async function copyNow(paths: HomePaths): Promise<number> {
  const database = statSync(paths.db, { throwIfNoEntry: false });
  // An empty file is none: opening it would delete the -wal, which may hold the newest rows.
  if (!database?.size) {
    console.error(`There is no database in ${paths.home} yet.`);
    return 1;
  }
  try {
    const copy = await makeCopy(paths, "manual", { onProgress: showProgress(database.size) });
    console.log(`Copy made: ${join(backupFolder(paths), copy.name)} (${sizeText(copy.bytes)})`);
    return 0;
  } catch (error) {
    // For damage the message is what SQLite says, and no sentence.
    const reason = error instanceof Error ? error.message : String(error);
    console.error(`The database could not be copied: ${reason}`);
    return 1;
  }
}

async function restore(paths: HomePaths, name: string): Promise<number> {
  if (storeCopies(paths).some((half) => half.name === name)) return restoreOwnData(paths, name);
  const copy = listCopies(paths).find((entry) => entry.name === name);
  if (!copy) {
    console.error(
      `There is no copy named ${name}. ${commandFor(paths, "backup list")} shows them.`,
    );
    return 1;
  }
  // The lock refuses while a server runs or starts on this home.
  const { copiedAt, aside, storeAside } = await withHomeLock(paths, () =>
    restoreCopy(paths, name, { onProgress: showProgress(copy.bytes) }),
  );
  console.log(`The database is the copy from ${dateText(copiedAt)} (${ageText(copiedAt)}) again.`);
  if (aside) console.log(`The database from before is kept at ${aside}.`);
  if (storeAside) console.log(`${PRODUCT_NAME}'s own data from before is kept at ${storeAside}.`);
  console.log(
    `Start ${PRODUCT_NAME} to go on. Factories, automatic merging, automations and messages to sessions about their pull requests are off until you turn them on.`,
  );
  return 0;
}

/** Only VisualDen's own data (#6). The message in the inbox names the copy. */
async function restoreOwnData(paths: HomePaths, name: string): Promise<number> {
  const { copiedAt, aside } = await withHomeLock(paths, () => restoreStore(paths, name));
  console.log(
    `${PRODUCT_NAME}'s own data is the copy from ${dateText(copiedAt)} (${ageText(copiedAt)}) again.`,
  );
  if (aside) console.log(`The file from before is kept at ${aside}.`);
  console.log(
    `Start ${PRODUCT_NAME} to go on. What was held or approved after the copy is gone, so factories, automations and messages to sessions about their pull requests are off until you turn them on.`,
  );
  return 0;
}

/** `backup list`, `backup now` and `backup restore <name>`; refusals are thrown. */
export async function backupCommand(args: string[], home: string): Promise<number> {
  const paths = homePaths(home);
  const [action, name, ...rest] = args;
  if (rest.length === 0) {
    if (action === "list" && !name) return list(paths);
    if (action === "now" && !name) return copyNow(paths);
    if (action === "restore" && name) return restore(paths, name);
  }
  console.error(`Usage: ${SLUG} backup list, now or restore <name>`);
  return 2;
}
