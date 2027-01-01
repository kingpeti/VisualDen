import { dirname } from "node:path";
import type { RunnerLock } from "@codeden/contracts";
import { isLockOwner, probeRunner } from "./lock";
import { endThenList, type Round } from "./process/end";
import { isAlive } from "./process/tree";

/**
 * Whether the runner of `lock` runs on after `stopRunner` (#5). It is gone only when its process is,
 * or when the list of processes shows another program with its pid: one that is too busy doesn't
 * answer either, and a computer that is too busy gives no list.
 */
export async function isRunnerLeft(
  lockFile: string,
  lock: RunnerLock,
  round: Round = endThenList,
): Promise<boolean> {
  if (!isAlive(lock.pid)) return false;
  if (await probeRunner(lock)) return true;
  const rows = await round([]).catch(() => []);
  if (rows.length === 0) return true;
  const row = rows.find(({ pid }) => pid === lock.pid);
  return isLockOwner(row, lock, dirname(dirname(lockFile)));
}
