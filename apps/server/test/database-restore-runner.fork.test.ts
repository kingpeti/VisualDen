import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  type AgentEvent,
  Automation,
  agentEventToNewEvent,
  type DatabaseBackup,
  Project,
  StartSessionRequest,
} from "@codeden/contracts";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  isProcessAlive,
  type RunningServer,
  readLiveRunnerLock,
  type StartServerOptions,
  startServer,
} from "../src";
import { makeCopy } from "../src/db/backup.fork";
import { openDatabase } from "../src/db/client";
import { endRunner, restoreCopy, withHomeLock } from "../src/db/restore.fork";
import { automationSchedules } from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { effectiveTimezone } from "../src/services/automations/cron";
import { NoticeStore } from "../src/services/orchestration/notices";
import { searchTranscripts } from "../src/services/search/search";
import { Outbox } from "../src/services/sessions/outbox";
import { SessionRepo } from "../src/services/sessions/repo";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";
import { TestWsClient } from "./support/ws-client";

// A session waits 15 s for the runner, which takes longer to start on a busy machine.
vi.mock("../src/services/runner-port", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/runner-port")>();
  const runnerPort: typeof original.runnerPort = (...args) => {
    const port = original.runnerPort(...args);
    return { ...port, waitForConnection: () => port.waitForConnection(60_000) };
  };
  return { ...original, runnerPort };
});

const TOKEN = "r".repeat(64);
const AT_WORK = ["message", "retry", "running", "waiting"] as const;
type Name = "quiet" | "queued" | (typeof AT_WORK)[number];

let home: string;
let server: RunningServer;
const ids = new Map<Name, string>();
const idOf = (name: Name) => ids.get(name) ?? name;
const options = (): StartServerOptions => ({
  port: 0,
  dataDir: join(home, "data"),
  token: TOKEN,
  enableFakeProvider: true,
  builtinProviders: false,
  waitForRunner: true,
  secrets: "memory",
  checkSetupOnStart: false,
  userHome: home,
  github: { sync: false },
  factory: { autoTick: false },
  autoRetry: { delaysMs: [200, 200, 200] },
  orchestration: { wake: { debounceMs: 200 } },
});

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "database-restore-"));
  server = await startServer(options());
});
afterAll(async () => {
  await server.close({ stopRunner: true });
  // The server is gone already when the test ended between two starts.
  await endRunner(server.paths);
  await removeTree(home);
});

const statusOf = (name: Name) => server.services.sessionRepo.get(idOf(name)).status;
const send = (name: Name, text: string) =>
  server.services.sessions.send(idOf(name), {
    input: { text, attachments: [] },
    whenBusy: "queue",
  });
/** Who got a turn since then: the session's name, or its role when the server made it. */
const turnsSince = (seq: number) =>
  server.store
    .listAfter(seq, 100_000)
    .filter((event) => event.type === "agent.turn.started")
    .map(({ sessionId }) => {
      const known = [...ids].find(([, id]) => id === sessionId)?.[0];
      return known ?? server.services.sessionRepo.get(sessionId ?? "").role;
    });

function addProject(): Project {
  const path = join(home, "project");
  mkdirSync(path);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("commit", "-q", "--allow-empty", "-m", "init");
  const at = new Date().toISOString();
  const project = Project.parse({
    id: "project",
    kind: "local",
    name: "Project",
    slug: "project",
    path,
    isGitRepo: true,
    defaultBranch: "main",
    defaultProvider: "fake",
    autonomy: null,
    autonomyMode: "assisted",
    visionPath: ".codeden/VISION.md",
    killSwitch: false,
    timezone: null,
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
  });
  server.store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
  return project;
}

async function startSession(name: Name, text: string): Promise<void> {
  const started = await server.services.sessions.start(
    StartSessionRequest.parse({
      projectId: "project",
      role: "agent",
      provider: "fake",
      workKey: `request:${name}`,
      purpose: name,
      startedBy: { kind: "user" },
      workspace: { mode: "repo_root" },
      input: { text, attachments: [] },
    }),
  );
  if (started.status !== "started") throw new Error(`${name}: ${started.status}`);
  ids.set(name, started.sessionId);
  await waitUntil(() => statusOf(name) === "idle");
}

/** Leaves the closed database as a server does that is at work. */
function leaveAtWork(project: Project): number {
  const database = openDatabase(server.paths.db);
  const { db } = database;
  const store = new EventStore(db);
  const repo = new SessionRepo(db, store);
  const tell = (
    name: Name,
    build: (turn: { threadId: string; turnId: string }) => AgentEvent[],
  ) => {
    const { id, rootThreadId } = repo.get(idOf(name));
    const turn = { threadId: rootThreadId ?? "", turnId: "cut-off" };
    store.append(build(turn).map((event) => agentEventToNewEvent(id, event)));
  };
  const error = { message: "overloaded", kind: "transient" } as const;
  tell("retry", (turn) => [
    { type: "turn.started", ...turn },
    { type: "turn.failed", ...turn, error },
  ]);
  tell("running", (turn) => [{ type: "turn.started", ...turn }]);
  tell("waiting", (turn) => [
    { type: "turn.started", ...turn },
    {
      type: "item.started",
      ...turn,
      item: {
        id: "approval",
        kind: "approval_request",
        status: "in_progress",
        requestId: "approval",
        action: "command",
        title: "Run rm -r build",
        options: ["allow_once", "deny"],
      },
    },
  ]);
  // It never ran: only its start metadata has the request.
  ids.set("queued", "queued");
  const more = { id: "queued", purpose: "queued", workKey: "request:queued", rootThreadId: null };
  repo.create(
    { ...repo.get(idOf("quiet")), ...more, status: "queued", resumeToken: null },
    {
      workspaceMode: "worktree",
      workspaceFallback: null,
      forced: null,
      queuedBehind: [],
      pending: {
        input: { text: "Draw the harbour", attachments: [] },
        workspace: { mode: "worktree" },
      },
    },
  );
  new Outbox(db, store).push(idOf("message"), { text: "And the README", attachments: [] });
  const past = new Date(Date.now() - 86_400_000).toISOString();
  new NoticeStore(db, store).create({
    id: "reminder:due",
    type: "reminder",
    projectId: project.id,
    target: "pm",
    sessionId: null,
    title: "Wake-up",
    wake: true,
    notBefore: past,
    data: { note: "Look again", requestedBy: null },
  });
  const automation = Automation.parse({
    id: "nightly",
    name: "Nightly",
    description: null,
    enabled: true,
    source: "database",
    templateId: null,
    trigger: { type: "cron", expression: "0 3 * * *" },
    action: { type: "start_session", prompt: "Look at the project", provider: "fake" },
    target: { type: "project", projectId: project.id },
    guards: { catchUpMissed: true },
    createdAt: past,
    updatedAt: past,
  });
  store.append([{ type: "automation.saved", sessionId: null, payload: { automation } }]);
  db.insert(automationSchedules)
    .values({
      automationId: automation.id,
      projectId: project.id,
      signature: `0 3 * * *|${effectiveTimezone(project, undefined)}`,
      nextRunAt: past,
      updatedAt: past,
    })
    .run();
  const head = store.headSeq();
  database.close();
  return head;
}

/** Without a restore all of it goes on. Meanwhile the runner gets ahead of the copy. */
async function goOnUntilCrash(head: number): Promise<void> {
  server = await startServer(options());
  await waitUntil(() => {
    const turns = new Set<string>(turnsSince(head));
    return [...AT_WORK, "queued", "pm"].every((name) => turns.has(name));
  });
  await waitUntil(() => server.services.automations.runs.list().length > 0);
  await send("quiet", "[approval] Paint it red");
  await waitUntil(() => statusOf("quiet") === "waiting");
  // As when the server crashes: the runner is still there, in the middle of a turn.
  await server.close();
}

async function restore({ name }: DatabaseBackup): Promise<void> {
  const runner = readLiveRunnerLock(server.paths.runnerLock);
  expect(runner && isProcessAlive(runner.pid)).toBe(true);
  await withHomeLock(server.paths, () => restoreCopy(server.paths, name));
  expect(runner && isProcessAlive(runner.pid)).toBe(false);
}

const sessionsWith = (word: string) =>
  new Set(
    searchTranscripts(server.database.db, { q: word, includeArchived: true, limit: 10 }).hits.map(
      (hit) => hit.sessionId,
    ),
  );

async function goesOn(name: Name, head: number): Promise<void> {
  await send(name, `Go on, ${name}`);
  await waitUntil(() => {
    const [last] = server.store
      .listAfter(head, 100_000)
      .filter((event) => event.sessionId === idOf(name) && event.type.startsWith("agent.turn."))
      .slice(-1);
    return last?.type === "agent.turn.completed";
  });
  await waitUntil(() => statusOf(name) === "idle");
}

it("goes on from a copy without a single turn of its own, and then does what the owner says", async () => {
  const project = addProject();
  await startSession("quiet", "Paint the lighthouse");
  for (const name of AT_WORK) await startSession(name, "Hello");
  await server.close({ stopRunner: true });
  await endRunner(server.paths);
  const head = leaveAtWork(project);
  const copy = await makeCopy(server.paths, "manual");
  await goOnUntilCrash(head);
  await restore(copy);

  server = await startServer(options());
  await delay(4_000);
  expect(turnsSince(head)).toEqual([]);
  expect(server.services.automations.runs.list()).toEqual([]);
  const cutOff = ["queued", "retry", "running", "waiting"] as const;
  expect(cutOff.map(statusOf)).toEqual(cutOff.map(() => "stopped"));
  expect([statusOf("quiet"), statusOf("message")]).toEqual(["idle", "idle"]);
  expect(sessionsWith("lighthouse")).toEqual(new Set([idOf("quiet")]));
  expect(server.services.inbox.list().map((item) => item.title)).toContain(
    "The database was restored from a copy",
  );

  // The runner starts its count where the server thinks it is, so nothing of this gets lost.
  for (const name of ["quiet", "running", "queued"] as const) await goesOn(name, head);
  expect(turnsSince(head)).toEqual(["quiet", "running", "queued"]);
  expect(sessionsWith("harbour")).toEqual(new Set(["queued"]));
  expect(server.services.sessionRepo.get("queued").worktreePath).not.toBeNull();
});

it("tells a tab that is open since before to load everything again", async () => {
  const copy = await makeCopy(server.paths, "manual");
  // One event more than the copy has. The clean-up alone adds more than that.
  server.services.sessionRepo.update(idOf("quiet"), (session) => ({ ...session, title: "Red" }));
  const seen = server.store.headSeq();
  await server.close();
  await restore(copy);
  server = await startServer(options());

  const tab = await TestWsClient.connect(server.url, TOKEN);
  tab.send({ type: "subscribe", fromSeq: seen, agentEvents: false });
  const answer = await tab.waitFor(({ type }) => type === "resync" || type === "events");
  expect(answer.type).toBe("resync");
  // The session that it shows too, or what the restore lost would stay on the screen.
  tab.send({ type: "watch_session", sessionId: idOf("quiet"), fromSeq: seen });
  const session = await tab.waitFor(({ type }) => type.startsWith("transcript"));
  tab.close();
  expect(session.type).toBe("transcript_resync");

  // Without a restore a session gets only what is new, however much the others did meanwhile.
  const late = await TestWsClient.connect(server.url, TOKEN);
  const fromSeq = server.store.listAfter(0, 1)[0]?.seq ?? 0;
  late.send({ type: "watch_session", sessionId: idOf("quiet"), fromSeq });
  const update = await late.waitFor(({ type }) => type.startsWith("transcript"));
  late.close();
  expect(update.type).toBe("transcript");
});

it("ends a runner that is still there before it cleans up", async () => {
  await server.close();
  const runner = readLiveRunnerLock(server.paths.runnerLock);
  expect(runner && isProcessAlive(runner.pid)).toBe(true);
  // A version that doesn't know the mark ran in between.
  const client = new DatabaseSync(server.paths.db);
  client.exec("PRAGMA user_version = 1");
  client.close();

  server = await startServer(options());
  expect(runner && isProcessAlive(runner.pid)).toBe(false);
});
