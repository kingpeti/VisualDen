import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentEvent,
  agentEventToNewEvent,
  dateText,
  FactoryLimits,
  type GithubPr,
  type Item,
  Project,
  ReviewVerdict,
  type Session,
  SpecApproval,
  Tutorial,
} from "@codeden/contracts";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import { Journal } from "@codeden/runner";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { backupFolder } from "../src/db/backup.fork";
import { type Database, openDatabase } from "../src/db/client";
import { type Restored, readRestored } from "../src/db/restore.fork";
import { rowToProject } from "../src/db/rows";
import { openSafely } from "../src/db/safe-start.fork";
import {
  automationSchedules,
  githubIssues,
  githubSyncState,
  notices,
  projects,
  runnerState,
  runners,
} from "../src/db/schema";
import { EventStore } from "../src/events/store";
import { McpTokenStore } from "../src/mcp/tokens";
import { ensureHome, type HomePaths } from "../src/paths";
import { RunStore } from "../src/services/automations/runs";
import { FactoryStore, type NewFactoryItem } from "../src/services/factory/store";
import { TutorialStore } from "../src/services/factory/tutorial/store";
import { InboxService } from "../src/services/inbox-service";
import { NoticeStore } from "../src/services/orchestration/notices";
import { Outbox } from "../src/services/sessions/outbox";
import { PrFeedbackService } from "../src/services/sessions/pr-feedback";
import { SessionRepo } from "../src/services/sessions/repo";
import { SettingsStore } from "../src/settings-store";
import { sampleSession } from "./helpers";
import { removeTree } from "./support/remove-tree";

const OLD = "2026-12-01T08:00:00.000Z";
const REQUEST = { text: "Build the parser", attachments: [] };
const LONG = `Then ${"look ".repeat(60)}`;
const RESTORED: Restored = {
  copy: "daily-20261231T100000Z-v0.18.0-20261226093731_last.db",
  copiedAt: "2026-12-31T10:00:00.000Z",
  restoredAt: "2026-12-31T15:30:00.000Z",
  aside: join("home", "codeden.db.damaged-20261231T153000000Z"),
};
const ITEM = `inbox:database-restored:${RESTORED.restoredAt}`;
const SANDBOXES =
  'Agents in containers and cloud boxes, if you use them, were not stopped and can cost money. Settings, Storage & runners shows them; those made after the copy are the "unverified resources" there.';
/** Would each start or continue something by itself. */
const GOING_ON = [
  "created",
  "queued",
  "starting",
  "running",
  "waiting",
  "asking",
  "interrupted",
  "retry",
  "boxed",
  "manager",
  "orchestrator",
];

let root: string;
let filled: string;
let runnerId: string;
let token: string;
let opened: Database | undefined;

const servicesOf = ({ db }: Database) => {
  const store = new EventStore(db);
  return {
    store,
    repo: new SessionRepo(db, store),
    outbox: new Outbox(db, store),
    inbox: new InboxService(db, store, () => async () => {}),
    runs: new RunStore(db, store),
    items: new FactoryStore(db, store),
    tutorials: new TutorialStore(db, store),
    tokens: new McpTokenStore(db),
  };
};

/** As a restore leaves it. */
function markRestored(paths: HomePaths, details: Restored | null): void {
  const client = new DatabaseSync(paths.db);
  client.exec("PRAGMA user_version = 1");
  client.close();
  if (!details) return;
  mkdirSync(backupFolder(paths), { recursive: true });
  writeFileSync(join(backupFolder(paths), "restored.json"), JSON.stringify(details));
}

/** The start of the server up to its services. `prepare` gets the database before the clean-up. */
async function start(paths: HomePaths, prepare?: (database: Database) => void): Promise<Database> {
  return openSafely(
    (file, migrationsDir) => {
      opened = openDatabase(file, migrationsDir);
      prepare?.(opened);
      return opened;
    },
    paths,
    undefined,
  );
}

function newHome(from?: string): HomePaths {
  const home = mkdtempSync(join(root, "home-"));
  if (from) cpSync(from, home, { recursive: true });
  return ensureHome(home);
}

function addProjects(store: EventStore): void {
  const project = (id: string, more: object) =>
    Project.parse({
      id,
      kind: "local",
      name: id,
      slug: id,
      path: join(root, id),
      isGitRepo: true,
      defaultBranch: "main",
      defaultProvider: null,
      autonomy: null,
      autonomyMode: "dark_factory",
      visionPath: ".codeden/VISION.md",
      factoryLimits: FactoryLimits.parse({ autoMerge: true, maxMergesPerDay: 3 }),
      killSwitch: false,
      timezone: null,
      createdAt: OLD,
      updatedAt: OLD,
      archivedAt: null,
      ...more,
    });
  const github = { owner: "acme", repo: "app", remoteUrl: "https://github.com/acme/app.git" };
  const onGithub = { kind: "github", github: { ...github, defaultBranch: "main" } };
  const careful = FactoryLimits.parse({ autoMerge: false });
  for (const next of [
    project("local", {}),
    project("archived", { ...onGithub, archivedAt: OLD }),
    project("careful", { factoryLimits: careful }),
    project("finishing", { factoryLimits: careful }),
    project("told-to-finish", { factoryLimits: careful }),
  ])
    store.append([{ type: "project.created", sessionId: null, payload: { project: next } }]);
}

function addSessions({ store, repo, outbox }: ReturnType<typeof servicesOf>): void {
  const add = (id: string, more: Partial<Session> = {}) => {
    const session = { ...sampleSession, id, purpose: `Work of ${id}`, workKey: `request:${id}` };
    const row = { ...session, status: "idle" as const, rootThreadId: "root", ...more };
    store.append([{ type: "session.created", sessionId: id, payload: { session: row } }]);
  };
  const tell = (id: string, ...events: AgentEvent[]) =>
    store.append(events.map((event) => agentEventToNewEvent(id, event)));
  const turn = { threadId: "root", turnId: "turn" };
  const started = { type: "turn.started", ...turn } as const;
  const asks = (id: string, more: { turnId?: string; deferred?: boolean } = {}): AgentEvent => {
    const { turnId = "turn", ...rest } = more;
    const question = { id, question: "Which one?", options: [], multiSelect: false };
    const item: Item = {
      id,
      kind: "user_question",
      status: "in_progress",
      requestId: id,
      questions: [{ ...question, allowFreeText: true }],
      ...rest,
    };
    return { type: "item.started", threadId: "root", turnId, item };
  };

  for (const status of ["created", "queued", "starting", "interrupted"] as const)
    add(status, { status });
  repo.setStartMeta("queued", () => ({
    workspaceMode: "worktree",
    workspaceFallback: null,
    forced: null,
    queuedBehind: [],
    pending: { input: REQUEST, workspace: { mode: "worktree" } },
  }));
  add("running");
  tell("running", asks("late", { turnId: "earlier", deferred: true }), started);
  add("waiting");
  tell("waiting", started, {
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
  });
  // Asks although no turn of it runs: closing the question alone makes it idle.
  add("asking", { status: "running" });
  tell("asking", asks("lost", { turnId: "gone" }));
  add("retry");
  const error = { message: "overloaded", kind: "transient" } as const;
  tell("retry", started, { type: "turn.failed", ...turn, error });
  add("boxed", { runnerId: "box-journal" });
  add("manager", { status: "running", role: "pm", projectId: "local" });
  add("orchestrator", { status: "running", role: "orchestrator" });

  add("quiet");
  tell("quiet", started, asks("open", { deferred: true }), { type: "turn.completed", ...turn });
  add("settled", { runnerId });
  add("done", { status: "completed" });
  add("broken", { status: "failed" });
  add("tree");

  outbox.push("quiet", { text: "And the README", attachments: [] });
  outbox.push("quiet", { text: LONG, attachments: [] });
  outbox.push("running", { text: "Push it", attachments: [] });
  for (const id of ["running", "retry", "tree"])
    expect(repo.get(id).status, id).toBe(id === "running" ? "running" : "idle");
  expect([repo.get("waiting").status, repo.get("asking").status]).toEqual(["waiting", "waiting"]);
}

const RECOVERY = { head: "a".repeat(40), branch: "codeden/work" };
/** What the copy says about worktrees, and the folders that are there now. */
function addWorktrees({ repo, store }: ReturnType<typeof servicesOf>): void {
  const folder = (id: string) => join(root, "wt", id);
  const saved = { digest: "b".repeat(64), refs: "c".repeat(64), bytes: 1 };
  const worktrees: Record<string, Partial<Session>> = {
    swept: { workspace: { recovery: RECOVERY } },
    shares: { worktreePath: null, cwd: folder("swept"), workspace: { owner: "swept" } },
    releasing: { workspace: { releasing: true, recovery: RECOVERY } },
    back: { worktreeRemovedAt: OLD, workspace: { recovery: RECOVERY } },
    remains: { worktreeRemovedAt: OLD },
    removed: { worktreeRemovedAt: OLD, workspace: { recovery: RECOVERY } },
    "in-a-box": { runnerId: "box-journal" },
    // The folder is no proof: its work is in the saved box.
    saved: { worktreeRemovedAt: OLD, worktreePath: folder("back"), workspace: { backup: saved } },
  };
  for (const id of ["tree", "back", "remains"]) mkdirSync(folder(id), { recursive: true });
  writeFileSync(join(folder("back"), ".git"), "");
  const base = { ...sampleSession, status: "completed" as const, updatedAt: OLD };
  for (const [id, more] of Object.entries(worktrees)) {
    const session = { ...base, id, worktreePath: folder(id), ...more };
    store.append([{ type: "session.created", sessionId: id, payload: { session } }]);
  }
  const tree = { ...repo.get("tree"), worktreePath: folder("tree"), updatedAt: OLD };
  store.append([{ type: "session.updated", sessionId: "tree", payload: { session: tree } }]);
}

function addFactoryWork({ items, runs, tutorials }: ReturnType<typeof servicesOf>): void {
  const pr = { number: 7, url: "https://github.com/acme/app/pull/7", state: "open" } as const;
  const review = ReviewVerdict.parse({
    verdict: "approve",
    summary: "Fine",
    vision: { aligned: true },
    tests: { adequate: true },
    security: { concerns: [] },
  });
  const add = (title: string, more: Partial<NewFactoryItem>) =>
    items.createItem({
      projectId: "local",
      workKey: `factory:${title}`,
      title,
      summary: "",
      source: "discovery",
      stage: "building",
      builderSessionId: "done",
      ...more,
    });
  add("without a pull request", {});
  add("waits for a yes", {
    specApproval: SpecApproval.parse({ state: "pending", requestedAt: OLD }),
  });
  add("with a pull request", { pr, reviewerSessionId: "running" });
  add("in review", { stage: "verifying", pr, reviewerSessionId: "running" });
  add("reviewed", { stage: "verifying", pr, reviewerSessionId: "done", review });

  const drain = { startedAt: OLD, itemIds: [], deadline: null };
  items.saveLoop({ ...items.loopOrNew("finishing"), drain });
  items.noteSwitch("told-to-finish", { drainAsked: { id: "drain" } });

  for (const status of ["queued", "running", "completed"] as const)
    runs.save({
      id: status,
      automationId: "nightly",
      projectId: "local",
      status,
      triggeredBy: "cron",
      startedBy: { kind: "automation", id: "nightly" },
      purpose: "Nightly",
      workKey: "automation:nightly",
      scope: { projectId: "local" },
      progress: null,
      skipReason: null,
      sessionId: null,
      startedAt: OLD,
      finishedAt: status === "completed" ? OLD : null,
      error: null,
    });

  tutorials.save(
    Tutorial.parse({
      id: "tutorial",
      status: "active",
      step: "switch_on",
      offer: { name: "To-do", folder: "to-do", dailyBudgetUsd: 5, minutes: 10, agents: [] },
      projectId: "local",
      goals: [],
      proposal: null,
      appUrl: null,
      cost: null,
      busy: false,
      problem: null,
      moments: [],
      createdAt: OLD,
      updatedAt: OLD,
    }),
    new Date(OLD),
  );
}

/** What a copy can hold: a little of everything that goes on by itself. */
function fill(paths: HomePaths): void {
  const database = openDatabase(paths.db);
  const { db } = database;
  const services = servicesOf(database);

  // Its state.json says 0: it is written late.
  const journal = new Journal(paths.runnerDir);
  for (const reason of ["one", "two"]) journal.append({ kind: "runner.draining", reason });
  runnerId = journal.runnerId;
  db.insert(runnerState)
    .values([
      { runnerId, lastAckedSeq: 99, updatedAt: OLD },
      { runnerId: "box-journal", lastAckedSeq: 5, updatedAt: OLD },
    ])
    .run();
  const runner = { state: "connected", createdAt: OLD } as const;
  db.insert(runners)
    .values([
      { ...runner, id: "local", backend: "local", isHome: true, runnerId },
      { ...runner, id: "box", backend: "upstash-box", runnerId: "box-journal" },
      // Never answered, so it has no number, like the sessions that never had a runner.
      { ...runner, id: "new-box", backend: "upstash-box", runnerId: null },
    ])
    .run();

  addProjects(services.store);
  addSessions(services);
  addWorktrees(services);
  addFactoryWork(services);
  token = services.tokens.mint({ role: "agent", sessionId: "running", projectId: null });
  const schedule = { automationId: "nightly", projectId: "local", signature: "0 3 * * *|UTC" };
  db.insert(automationSchedules)
    .values({ ...schedule, nextRunAt: OLD, skipAt: OLD, updatedAt: OLD })
    .run();
  db.insert(githubSyncState)
    .values({ projectId: "archived", since: OLD, baselineAt: OLD, updatedAt: OLD })
    .run();
  const issue = { title: "Fix it", url: "", labels: [], updatedAt: OLD, syncedAt: OLD };
  db.insert(githubIssues)
    .values([
      { ...issue, projectId: "archived", number: 1, state: "open" },
      { ...issue, projectId: "archived", number: 2, state: "closed" },
      { ...issue, projectId: "local", number: 3, state: "open" },
    ])
    .run();
  for (const [id, note, notBefore] of [
    ["later", LONG, "2999-01-01T00:00:00.000Z"],
    ["due", "Look again", OLD],
  ] as const)
    new NoticeStore(db, services.store).create({
      id: `reminder:${id}`,
      type: "reminder",
      projectId: "local",
      target: "pm",
      sessionId: null,
      title: "Wake-up",
      wake: true,
      notBefore,
      data: { note, requestedBy: null },
    });
  database.close();
  new SettingsStore(paths.settings);
  markRestored(paths, RESTORED);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "restored-cleanup-"));
  const paths = newHome();
  filled = paths.home;
  fill(paths);
});
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  opened?.close();
  opened = undefined;
  vi.restoreAllMocks();
});
afterAll(() => removeTree(root));

describe("the clean-up after a restore", () => {
  it("stops what would go on by itself and leaves the rest", async () => {
    const database = await start(newHome(filled));
    const { repo, outbox, inbox, runs, items, tutorials, tokens } = servicesOf(database);
    const { db } = database;

    const stopped = repo.list().filter((session) => session.status === "stopped");
    expect(stopped.map((session) => session.id).sort()).toEqual([...GOING_ON].sort());
    expect(stopped.every((session) => session.endedAt !== null)).toBe(true);
    const others = ["quiet", "settled", "done", "broken", "tree"];
    expect(others.map((id) => repo.get(id).status)).toEqual([
      "idle",
      "idle",
      "completed",
      "failed",
      "idle",
    ]);
    // As after a first start that failed: the next message starts it with its request.
    expect(repo.find("queued")?.startMeta).toMatchObject({
      workspaceStart: { mode: "worktree" },
      handoffBrief: REQUEST,
      pending: null,
    });
    expect(repo.turn("running", "turn")?.status).toBe("interrupted");
    expect(repo.item("asking", "lost")?.item.status).toBe("cancelled");
    expect(inbox.list().map((item) => item.id)).toEqual([ITEM, "inbox:quiet:open"]);
    expect(outbox.sessionsWithMessages()).toEqual([]);
    expect(tokens.verify(token)).toBeUndefined();

    expect(["queued", "running", "completed"].map((id) => runs.get(id).status)).toEqual([
      "cancelled",
      "cancelled",
      "completed",
    ]);
    const found = (title: string) => items.items("local").find((item) => item.title === title);
    expect(found("without a pull request")).toMatchObject({
      stage: "backlog",
      builderSessionId: null,
    });
    expect(found("waits for a yes")).toMatchObject({ stage: "building", builderSessionId: "done" });
    for (const title of ["with a pull request", "in review"])
      expect(found(title)).toMatchObject({ builderSessionId: "done", reviewerSessionId: null });
    expect(found("reviewed")).toMatchObject({ stage: "verifying", reviewerSessionId: "done" });
    expect(tutorials.latest()).toMatchObject({ status: "left", step: "switch_on" });
    expect(db.select().from(notices).all()).toHaveLength(2);
    expect(new NoticeStore(db, new EventStore(db)).scheduled("pm", "local")).toEqual([]);

    expect(db.select().from(automationSchedules).all()).toMatchObject([
      { nextRunAt: null, skipAt: null, paused: false },
    ]);
    // The sync goes on from the copy's own place, and silently (github-catch-up.fork.test.ts).
    const [sync] = db.select().from(githubSyncState).all();
    expect(sync).toMatchObject({ projectId: "archived", since: OLD });
    expect(sync?.baselineAt).toMatch(/^9999/);
    expect(db.select().from(githubIssues).all()).toHaveLength(3);
  });

  it("corrects what the copy says about worktrees", async () => {
    const { repo } = servicesOf(await start(newHome(filled)));
    const isGone = (id: string) => repo.get(id).worktreeRemovedAt !== null;
    for (const id of ["swept", "shares", "remains", "removed", "saved"])
      expect(isGone(id), id).toBe(true);
    for (const id of ["tree", "back", "releasing", "in-a-box"]) {
      expect(isGone(id), id).toBe(false);
      // The sweep takes a worktree for a day old by this date.
      expect(Date.now() - Date.parse(repo.get(id).updatedAt), id).toBeLessThan(60_000);
    }
    expect(repo.get("swept").workspace?.recovery).toBeUndefined();
    for (const id of ["releasing", "removed"])
      expect(repo.get(id).workspace?.recovery, id).toEqual(RECOVERY);
  });

  it("turns off what merges, spends or sends", async () => {
    const paths = newHome(filled);
    const { db } = await start(paths);
    const settings = SettingsStore.read(paths.settings);
    expect(settings.factory.killSwitch).toBe(true);
    expect(settings.automations.enabled).toBe(false);
    expect(settings.sessions.prFeedback).toBe(false);

    const told = new EventStore(db).listAfter(0, 10_000);
    expect(
      told.filter((event) => event.type === "settings.updated").map((event) => event.payload),
    ).toEqual([{ settings }]);

    const after = db.select().from(projects).orderBy(projects.id).all().map(rowToProject);
    const off = FactoryLimits.parse({ autoMerge: false, maxMergesPerDay: 3 });
    expect(after).toMatchObject([
      { id: "archived", factoryLimits: off, archivedAt: OLD, github: { repo: "app" } },
      { id: "careful", killSwitch: false, updatedAt: OLD },
      { id: "finishing", killSwitch: true },
      { id: "local", factoryLimits: off, killSwitch: false, archivedAt: null },
      { id: "told-to-finish", killSwitch: true },
    ]);
  });

  it("tells what happened, with the messages that were dropped", async () => {
    const paths = newHome(filled);
    const item = servicesOf(await start(paths)).inbox.get(ITEM);
    expect(item).toMatchObject({ status: "open", priority: "high", notify: "failure" });
    expect(item.title).toBe("The database was restored from a copy");
    const off =
      "Factories, automatic merging, automations and messages to sessions about their pull requests are off.";
    expect(item.body).toBe(
      [
        `${PRODUCT_NAME} went on from a copy of ${dateText(RESTORED.copiedAt)}, which was 5 hours old.`,
        "What happened after it is missing here; work in project folders is not touched.",
        off,
        'Turn them on again when you have looked at your projects: automatic merging in each project, the others in Settings, General ("Global factory kill switch", "Automations", "Pass on pull request feedback").',
        "A project that you stopped after the copy is open again once you lift the stop for all factories.",
        "11 sessions that were at work are stopped. Send one a message to go on.",
        `3 queued messages were dropped: "And the README" (Work of quiet); "${LONG.slice(0, 200)}" (Work of quiet); "Push it" (Work of running).`,
        `Scheduled wake-ups dropped: "Look again"; "${LONG.slice(0, 200)}".`,
        "What happened on GitHub in between is read without being announced. From then on, new issues and pull requests wake the project managers again.",
        "An issue whose pull request was opened after the copy is built again: merge or close those pull requests before you lift the stop.",
        "Changes made after the copy keep their branches; note them before you go on, because their numbers are used again.",
        SANDBOXES,
        `The database from before is kept at ${RESTORED.aside}.`,
      ].join(" "),
    );
    expect(console.log).toHaveBeenLastCalledWith(
      `The database was restored from a copy (${dateText(RESTORED.copiedAt)}). ${off} The inbox says what to look at.`,
    );
    expect(readRestored(paths)).toBeNull();
  });

  it("tells less when there was less, and copes without restored.json", async () => {
    const bodyWith = async (add: (services: ReturnType<typeof servicesOf>) => void) => {
      const paths = newHome();
      const database = openDatabase(paths.db);
      add(servicesOf(database));
      database.close();
      markRestored(paths, null);
      const { inbox } = servicesOf(await start(paths));
      const { body } = inbox.get("inbox:database-restored:unknown");
      opened?.close();
      return body;
    };
    const first = `${PRODUCT_NAME} went on from a copy of its database. What happened after it`;
    const last = "What happened on GitHub in between is read without being announced.";

    const empty = await bodyWith(() => {});
    expect(empty?.startsWith(first)).toBe(true);
    expect(empty).toContain(`all factories. No messages were waiting. ${last}`);
    expect(empty?.endsWith(`wake the project managers again. ${SANDBOXES}`)).toBe(true);

    const one = await bodyWith(({ store, outbox }) => {
      store.append([
        { type: "session.created", sessionId: "s1", payload: { session: sampleSession } },
      ]);
      outbox.push("s1", { text: "Push it", attachments: [] });
    });
    expect(one).toContain(
      `all factories. 1 session that was at work is stopped. Send it a message to go on. 1 queued message was dropped: "Push it" (Say hello). ${last}`,
    );
  });

  it("says whether VisualDen's own data went back too, when there is any", async () => {
    const bodyWith = async (details: Partial<Restored>, isUnreachable = false) => {
      const paths = newHome();
      openDatabase(paths.db).close();
      const store = join(paths.home, "visualden.db");
      // A link to itself: every look at it fails.
      if (isUnreachable) symlinkSync(store, store, "junction");
      else writeFileSync(store, "what the features remember");
      markRestored(paths, { ...RESTORED, ...details });
      const { body } = servicesOf(await start(paths)).inbox.get(ITEM);
      opened?.close();
      if (isUnreachable) rmSync(store);
      return body;
    };
    for (const isUnreachable of [false, true])
      expect(await bodyWith({}, isUnreachable)).toMatch(
        /The copy has none of VisualDen's own data that can be used\. What is there is newer than the rest, so look at holds and approvals before you lift the stop\.$/,
      );
    expect(await bodyWith({ storeAside: null })).toMatch(/VisualDen's own data went back too\.$/);
    expect(await bodyWith({ storeAside: "the old file" })).toMatch(
      /VisualDen's own data went back too; that from before is kept at the old file\.$/,
    );
  });

  it("leaves the same behind when it is cut off at any write", async () => {
    const calm = newHome(filled);
    const { store } = servicesOf(await start(calm, (database) => rememberHead(database)));
    const written = store.listAfter(head).map(({ seq }) => seq);
    opened?.close();
    const expected = contentOf(calm);

    const cuts = [
      "UPDATE ON mcp_tokens",
      "UPDATE ON automation_schedules",
      "UPDATE ON github_sync_state",
      "INSERT ON runner_state",
      "UPDATE OF start_meta ON sessions",
      ...[head, ...written.slice(0, -1)].map(
        (seq) => `INSERT ON events WHEN (SELECT max(seq) FROM events) = ${seq}`,
      ),
    ];
    for (const cut of cuts) {
      const paths = newHome(filled);
      const cutOff = start(paths, ({ client }) =>
        client.exec(
          `CREATE TEMP TRIGGER cut BEFORE ${cut} BEGIN SELECT RAISE(ABORT, 'power cut'); END`,
        ),
      );
      await expect(cutOff, cut).rejects.toThrow(
        "The clean-up after the restore did not finish: power cut",
      );
      opened?.close();
      expect(markOf(paths), cut).toBe(1);
      (await start(paths)).close();
      expect(contentOf(paths), cut).toEqual(expected);
      expect(markOf(paths), cut).toBe(0);
    }
  });

  it("changes nothing but the dates of worktrees when it runs again", async () => {
    const paths = newHome(filled);
    (await start(paths)).close();
    markRestored(paths, RESTORED);
    const { store } = servicesOf(await start(paths, (database) => rememberHead(database)));
    const again = store.listAfter(head).map(({ type, sessionId }) => `${type} ${sessionId}`);
    const there = ["tree", "releasing", "back", "in-a-box"];
    expect(again).toEqual(there.map((id) => `session.updated ${id}`));
  });

  it("numbers its events by the time of the restore, out of reach of every open tab", async () => {
    const paths = newHome(filled);
    const { store } = servicesOf(await start(paths, (database) => rememberHead(database)));
    expect(store.listAfter(head)[0]?.seq).toBe(Date.parse(RESTORED.restoredAt) * 1000 + 1);
  });

  it("does so too when the copy has no event yet", async () => {
    const paths = newHome();
    openDatabase(paths.db).close();
    markRestored(paths, RESTORED);
    const { store } = servicesOf(await start(paths));
    expect(store.listAfter(0)[0]?.seq).toBe(Date.parse(RESTORED.restoredAt) * 1000 + 1);
  });

  it("delivers any number of notices", async () => {
    const paths = newHome(filled);
    const { db } = await start(paths, (database) => {
      const [row] = database.db.select().from(notices).all();
      if (!row) throw new Error("no notice to copy");
      for (let index = 0; index < 1001; index++) {
        const id = `reminder:${index}`;
        const notice = { ...row.notice, id };
        database.db
          .insert(notices)
          .values({ ...row, id, notice })
          .run();
      }
    });
    const left = db.select().from(notices).all();
    expect(left).toHaveLength(1003);
    expect(left.filter((notice) => notice.deliveredAt === null)).toEqual([]);
  });

  it("still says that broken settings were reset", async () => {
    const paths = newHome(filled);
    writeFileSync(paths.settings, "{ broken");
    const { inbox } = servicesOf(await start(paths));
    expect(inbox.list().map((item) => item.title)).toContain(
      "Settings were reset: settings.json could not be read",
    );
    expect(SettingsStore.read(paths.settings).factory.killSwitch).toBe(true);
  });

  it("sends an idle session nothing about its pull request", async () => {
    const paths = newHome(filled);
    const { store, repo } = servicesOf(await start(paths));
    const settings = new SettingsStore(paths.settings);
    const sent: string[] = [];
    const feedback = new PrFeedbackService({
      store,
      repo,
      settings: () => settings.get(),
      send: async (sessionId) => sent.push(sessionId),
    });
    feedback.start();
    // As the first look at GitHub reports the pull requests of sessions.
    const conflicting = (headSha: string): void => {
      const at = new Date().toISOString();
      const pr: GithubPr = {
        id: "local:12",
        projectId: "local",
        number: 12,
        title: "Work",
        state: "open",
        url: "https://github.com/acme/app/pull/12",
        author: null,
        headBranch: "work",
        baseBranch: "main",
        headSha,
        checks: { state: "none", total: 0, passed: 0, failed: 0, pending: 0, checks: [] },
        reviewDecision: "none",
        reviews: [],
        mergeable: "conflicting",
        linkedIssues: [],
        commits: [],
        sessionId: "quiet",
        createdAt: at,
        updatedAt: at,
        mergedAt: null,
        closedAt: null,
      };
      store.append([
        { type: "pr.updated", sessionId: "quiet", payload: { pr, changes: ["sessionId"] } },
      ]);
    };
    conflicting("first");
    await feedback.idle();
    expect(sent).toEqual([]);
    settings.update({ sessions: { prFeedback: true } });
    conflicting("second");
    await feedback.idle();
    expect(sent).toEqual(["quiet"]);
    feedback.stop();
  });
});

describe("the runner's number", () => {
  const numbers = ({ db }: Database) =>
    new Map(
      db
        .select()
        .from(runnerState)
        .all()
        .map((row) => [row.runnerId, row.lastAckedSeq]),
    );

  it("becomes exactly the last one of its journal, whatever the copy has", async () => {
    const expected = new Map([
      [runnerId, 2],
      ["box-journal", 5],
    ]);
    expect(numbers(await start(newHome(filled)))).toEqual(expected);
  });

  it("leaves a torn last line out", async () => {
    const paths = newHome(filled);
    appendFileSync(join(paths.runnerDir, "journal.jsonl"), '{"type":"event","seq":3,"ts":"20');
    expect(numbers(await start(paths)).get(runnerId)).toBe(2);
  });

  it("is left alone without a runner's folder, and none is made up", async () => {
    const paths = newHome();
    openDatabase(paths.db).close();
    markRestored(paths, null);
    expect(numbers(await start(paths)).size).toBe(0);
    expect(existsSync(join(paths.runnerDir, "state.json"))).toBe(false);
  });
});

let head = 0;
function rememberHead({ db }: Database): void {
  head = new EventStore(db).headSeq();
}

function markOf(paths: HomePaths): unknown {
  const client = new DatabaseSync(paths.db, { readOnly: true });
  const mark = client.prepare("PRAGMA user_version").get()?.user_version;
  client.close();
  return mark;
}

/** Every table but the event log and the search index, without times, and the settings. */
function contentOf(paths: HomePaths): unknown {
  const client = new DatabaseSync(paths.db, { readOnly: true });
  const tables = client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%fts%' AND name <> 'events' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
  const rows = tables.map((table) => [table, client.prepare(`SELECT * FROM "${table}"`).all()]);
  client.close();
  const text = JSON.stringify({ rows, settings: SettingsStore.read(paths.settings) });
  return JSON.parse(text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>"));
}
