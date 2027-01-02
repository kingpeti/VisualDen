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
  const root = child.pid;
  // Once it has ended, its id may be another process's.
  if (root === undefined || child.signalCode !== null) return;
  const tell = (rows: Row[], signal: NodeJS.Signals) => {
    child.kill(signal);
    for (const { pid } of rows) {
      if (pid === root) continue;
      try {
        process.kill(pid, signal);
      } catch {
        // It has ended.
      }
    }
  };
  // Asked first: once a process has ended, nothing tells any more what it started.
  const tree = treeOf([root], processes());
  tell(tree, "SIGTERM");
  setTimeout(() => {
    const rows = processes();
    const left = tree.filter(({ pid, start }) =>
      rows.some((row) => row.pid === pid && row.start === start),
    );
    // And what these have started since.
    const roots = left.map(({ pid }) => pid);
    tell(treeOf(roots, rows), "SIGKILL");
  }, GRACE_MS).unref();
}

/** Of `rows`, these processes and everything that they started. */
function treeOf(roots: number[], rows: Row[]): Row[] {
  const tree = new Set(roots);
  // A set also visits what is added to it meanwhile.
  for (const parent of tree) {
    for (const { pid, ppid } of rows) if (ppid === parent) tree.add(pid);
  }
  return rows.filter(({ pid }) => tree.has(pid));
}

/** Every process, or none when the system doesn't tell: then only the program itself is ended. */
function processes(): Row[] {
  // `taskkill` does it there; this is only for when that can't be started.
  if (process.platform === "win32") return [];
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
