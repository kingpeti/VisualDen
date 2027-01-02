import { type ChildProcess, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/** What was told to end gets this long to do so by itself, as in the runner's `killTree`. */
const GRACE_MS = 2_000;

/** A process. Ids are reused, so only the same id with the same start is the same process. */
interface Row {
  pid: number;
  ppid: number;
  start: string;
}

/**
 * Ends a process and everything it started on macOS and Linux: politely, and what still runs after
 * `GRACE_MS` by force. The first signal is out when this returns, in case the caller exits next.
 */
export function endTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  // Asked first: once a process has ended, nothing tells any more what it started.
  const started = startedBy(child.pid);
  child.kill("SIGTERM");
  for (const { pid } of started) tell(pid, "SIGTERM");
  setTimeout(() => {
    child.kill("SIGKILL");
    if (started.length === 0) return;
    const running = new Map(processes().map(({ pid, start }) => [pid, start]));
    for (const { pid, start } of started) if (running.get(pid) === start) tell(pid, "SIGKILL");
  }, GRACE_MS).unref();
}

function tell(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // It has ended.
  }
}

/** The processes that `root` started, and those that they started. */
function startedBy(root: number): Row[] {
  const rows = processes();
  const tree = new Set([root]);
  // A set also visits what is added to it meanwhile.
  for (const parent of tree) {
    for (const { pid, ppid } of rows) if (ppid === parent) tree.add(pid);
  }
  return rows.filter(({ pid }) => pid !== root && tree.has(pid));
}

/** Every process, or none when the system doesn't tell: then only the program itself is ended. */
function processes(): Row[] {
  try {
    return process.platform === "linux" ? fromProc() : fromPs();
  } catch {
    return [];
  }
}

/** Linux without `ps`, which the Docker image doesn't have. */
function fromProc(): Row[] {
  return readdirSync("/proc").flatMap((name) => {
    if (!/^\d+$/.test(name)) return [];
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      // `pid (program) state ppid ... start ...`; the program's name may hold spaces and parentheses.
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return [{ pid: Number(name), ppid: Number(fields[1]), start: fields[19] ?? "" }];
    } catch {
      return []; // It has ended.
    }
  });
}

function fromPs(): Row[] {
  const { stdout } = spawnSync("ps", ["-A", "-o", "pid=,ppid=,lstart="], {
    encoding: "utf8",
    timeout: 2_000,
  });
  return [...(stdout ?? "").matchAll(/^\s*(\d+)\s+(\d+)\s+(.+)$/gm)].map(
    ([, pid, ppid, start]) => ({ pid: Number(pid), ppid: Number(ppid), start: start ?? "" }),
  );
}
