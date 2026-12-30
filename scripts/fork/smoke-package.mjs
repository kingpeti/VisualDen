#!/usr/bin/env node
// Checks the command line program the way a user gets it: packs apps/cli, installs the package
// into an empty folder, starts it, waits for the server and its runner, and stops it. Run `pnpm build` first.
//
//   node scripts/fork/smoke-package.mjs
//
// It never touches a real installation: the home is a temp folder and the port a free one.

import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const windows = process.platform === "win32";
const cli = fileURLToPath(new URL("../../apps/cli", import.meta.url));
const temp = mkdtempSync(join(realpathSync.native(tmpdir()), "fork-package-"));
const home = join(temp, "home");
const project = join(temp, "project");

// Settings of a CodeDen this script may run under (its home, its port) must not reach the test.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("CODEDEN_")),
);
env.CODEDEN_UPDATE_CHECK = "0";
// For every command: the program looks in its home for a newer version to run instead.
env.CODEDEN_HOME = home;

/** Runs a command to its end and returns its output. npm is a .cmd file on Windows: `shell`. */
function run(command, args, { cwd = project, shell = false } = {}) {
  const line = shell ? [[command, ...args].join(" ")] : [command, args];
  const result = spawnSync(...line, { cwd, env, shell, encoding: "utf8", timeout: 300_000 });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

/** Processes whose command line names this run's temp folder: the server, its runner, agents. */
function ownProcesses() {
  // The folder's name goes in by the environment, so that the listing doesn't find itself.
  const [command, args] = windows
    ? [
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          'Get-CimInstance Win32_Process | Where-Object { "$($_.CommandLine)".Contains($env:FORK_SMOKE) } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }',
        ],
      ]
    : ["ps", ["-Awwo", "pid=,args="]];
  const result = spawnSync(command, args, {
    env: { ...env, FORK_SMOKE: basename(temp) },
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.status !== 0) throw new Error(`cannot list the processes:\n${result.stderr}`);
  return result.stdout.split(/\r?\n/).filter((line) => line.includes(basename(temp)));
}

let server;
let log = "";
try {
  mkdirSync(project);
  const packed = run("npm", ["pack", "--json", "--pack-destination", `"${temp}"`], {
    cwd: cli,
    shell: true,
  });
  // The prepack script may print lines of its own before the JSON.
  const [{ name, version, filename }] = JSON.parse(packed.slice(packed.search(/^\[/m)));
  run("npm", ["init", "-y"], { shell: true });
  run("npm", ["install", "--no-audit", "--no-fund", `"${join(temp, filename)}"`], { shell: true });

  const installed = join(project, "node_modules", name);
  const { bin } = JSON.parse(readFileSync(join(installed, "package.json"), "utf8"));
  const [command, entry] = Object.entries(bin)[0];
  const printed = run("npx", ["--no-install", command, "--version"], { shell: true });
  if (!printed.includes(version))
    throw new Error(`${command} --version printed "${printed}", the package is ${version}`);
  console.log(`installed ${name} ${version}`);

  const program = join(installed, entry);
  server = spawn(process.execPath, [program, "--home", home, "--port", "0", "--no-open"], {
    cwd: project,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (chunk) => {
      log += chunk;
    });

  // Asks the server at the address, and with the token, that it printed.
  const ask = async (path) => {
    const { origin, searchParams } = new URL(log.match(/^Open: (\S+)/m)[1]);
    const headers = { authorization: `Bearer ${searchParams.get("token")}` };
    const signal = AbortSignal.timeout(2_000);
    return (await fetch(`${origin}${path}`, { headers, signal })).json();
  };
  let up = false;
  let cause;
  const deadline = Date.now() + 90_000;
  while (!up) {
    if (server.exitCode !== null) throw new Error(`the server ended with code ${server.exitCode}`);
    if (Date.now() > deadline)
      throw new Error("the server did not answer, or did not reach its runner, in 90 s", { cause });
    await sleep(500);
    try {
      // /api/health is ok without a runner; the snapshot says whether the server reached it.
      const health = await ask("/api/health");
      const { runner } = await ask("/api/snapshot");
      up = health.ok === true && runner.state === "connected";
      cause = `runner ${runner.state}, last error: ${runner.lastError}`;
    } catch (error) {
      // Not up yet: no address printed, or no answer.
      cause = error;
    }
  }
  console.log("the server answers /api/health and is connected to its runner");
  const runner = JSON.parse(readFileSync(join(home, "runner", "runner.json"), "utf8"));

  // After a crash "stop" names no server, or no runner, or one that the server has started since.
  // Not with `run`, which blocks this script: outside Windows a server that has ended counts as
  // running until its parent, this script, takes note.
  const { stdout: stopped } = await promisify(execFile)(
    process.execPath,
    [program, "stop", "--home", home],
    { cwd: project, env, timeout: 300_000 },
  );
  for (const line of [`Stopped server (pid ${server.pid})`, `Stopped runner (pid ${runner.pid})`])
    if (!stopped.includes(line)) throw new Error(`"stop" did not say "${line}":\n${stopped}`);
  let left = ownProcesses();
  for (let attempt = 0; left.length && attempt < 10; attempt++) {
    await sleep(1_000);
    left = ownProcesses();
  }
  if (left.length) throw new Error(`still running after "stop":\n${left.join("\n")}`);
  console.log("stopped, and no process is left");
} catch (error) {
  console.error(error);
  // The server prints its address with the installation token, which belongs in no log.
  if (log) console.error(`\nOutput of the server:\n${log.replace(/token=[^\s&]+/g, "token=***")}`);
  const runnerLog = join(home, "logs", "runner.log");
  if (existsSync(runnerLog))
    console.error(`\nOutput of the runner:\n${readFileSync(runnerLog, "utf8")}`);
  process.exitCode = 1;
} finally {
  try {
    server?.kill();
    // Only processes that name this run's own temp folder.
    if (process.exitCode)
      for (const line of ownProcesses())
        try {
          process.kill(Number.parseInt(line, 10));
        } catch {
          // It has ended by itself.
        }
  } finally {
    // Windows keeps files of a program that has just ended locked for a moment.
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}
