import { dirname } from "node:path";
import type { RunnerLock } from "@codeden/contracts";
import { probeRunner } from "./lock";
import { endThenList, type Round } from "./process/end";
import { isAlive } from "./process/tree";

/** Linux gives a start in whole seconds. */
const START_SLACK_MS = 2_000;

/**
 * Whether the runner of `lock` runs on after `stopRunner` (#5). Silence proves nothing: a runner
 * that is too busy gives no answer, and a computer that is too busy no list of processes. It is gone
 * only when its process is, or when what has its pid now started after the lock was written. After a
 * change of the clock that can be the runner itself, with its home on the command line.
 */
export async function isRunnerLeft(
  lockFile: string,
  lock: RunnerLock,
  round: Round = endThenList,
): Promise<boolean> {
  if (!isAlive(lock.pid)) return false;
  if (await probeRunner(lock)) return true;
  const rows = await round([]).catch(() => []);
  const row = rows.find(({ pid }) => pid === lock.pid);
  const isLater = (row?.startedAt ?? 0) > Date.parse(lock.startedAt) + START_SLACK_MS;
  const home = dirname(dirname(lockFile));
  return !isLater || Boolean(row?.commandLine?.includes(home));
}
