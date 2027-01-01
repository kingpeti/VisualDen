/**
 * VisualDen's own data at the start (#6). `prepareStore` looks at the file and copies it before this
 * version changes it, while the start can still wait. `openStore` does the rest once `codeden.db` is
 * open. Neither stops the start: what is wrong becomes the reason why the features are off.
 */
import { closeSync, openSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import {
  type CopyOptions,
  DatabaseRefusal,
  hasContent,
  isDamage,
  isDiskError,
  isStoreCopied,
  makeCopy,
  storeCopies,
  whenFree,
} from "../db/backup.fork";
import { keepSideFiles } from "../db/restore.fork";
import type { HomePaths } from "../paths";
import { storeFile } from "../paths.fork";
import { errorMessage } from "../services/errors";
import { STORE_MIGRATIONS, type StoreMigration } from "./migrations";
import { missingIn, openAndMigrate, UnusableFile } from "./open";

/** Why VisualDen's own data can't be used. */
export interface StoreOff {
  /** Whole sentences for the owner. */
  reason: string;
  /** A copy helps. Not so when the file is fine and only out of reach. */
  needsCopy: boolean;
}

/** From `prepareStore` to `openStore`. `startServer` hands both the same object. */
const prepared = new WeakMap<HomePaths, StoreOff | { missing: readonly StoreMigration[] }>();

export function offBecause(paths: HomePaths, error: unknown): StoreOff {
  const isDamaged = isDamage(error);
  const sentence = error instanceof DatabaseRefusal && !isDamaged;
  return {
    reason: sentence
      ? error.message
      : `${storeFile(paths)} ${isDamaged ? "is damaged" : "can't be used"} (${errorMessage(error)}).`,
    needsCopy: isDamaged || isDiskError(error) || error instanceof UnusableFile,
  };
}

const isNew = (missing: readonly StoreMigration[]) => missing.length === STORE_MIGRATIONS.length;

function look(paths: HomePaths): readonly StoreMigration[] {
  const file = storeFile(paths);
  // Without the right to write, only the first change would show it.
  if (hasContent(file)) closeSync(openSync(file, "r+"));
  const missing = missingIn(file, STORE_MIGRATIONS);
  if (isNew(missing) && storeCopies(paths).length > 0)
    throw new UnusableFile(`${file} is missing or empty, and there are copies of it.`);
  return missing;
}

/** Throws when there is no copy of the file as it is now: then nothing changes it. */
async function copyBeforeChange(paths: HomePaths, options: CopyOptions): Promise<void> {
  // The copy before an upgrade of `codeden.db` has it too, and so has the one of an earlier try.
  if (await isStoreCopied(paths)) return;
  console.log(`This version changes ${PRODUCT_NAME}'s own data, so it copies the databases first.`);
  let reason = "";
  const onStoreLeftOut = (error: unknown) => {
    reason = ` ${errorMessage(error).replace(/\.$/, "")}.`;
  };
  await makeCopy(paths, "upgrade", { ...options, onStoreLeftOut }).catch(onStoreLeftOut);
  if (await isStoreCopied(paths)) return;
  throw new DatabaseRefusal(
    `${storeFile(paths)} was not changed for this version, because it could not be copied first.${reason}`,
  );
}

export async function prepareStore(paths: HomePaths, options: CopyOptions = {}): Promise<void> {
  const file = storeFile(paths);
  try {
    const missing = await whenFree(() => look(paths), file);
    if (isNew(missing)) await keepSideFiles(file, options.now);
    else if (missing.length > 0) await copyBeforeChange(paths, options);
    prepared.set(paths, { missing });
  } catch (error) {
    prepared.set(paths, offBecause(paths, error));
  }
}

export function openStore(paths: HomePaths): DatabaseSync | StoreOff {
  try {
    // Tests make the services without a start.
    const state = prepared.get(paths) ?? { missing: look(paths) };
    return "missing" in state ? openAndMigrate(storeFile(paths), state.missing) : state;
  } catch (error) {
    return offBecause(paths, error);
  }
}
