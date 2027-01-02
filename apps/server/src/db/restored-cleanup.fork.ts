/**
 * The clean-up after a restore (#5): what was under way in the copy must not go on by itself, and
 * nothing merges or spends until the owner says so. It runs before any service exists, so nobody
 * hears its events. A start that was cut off repeats it: each step looks for what is still open.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { dateText, isActiveSession, type Project, type Session } from "@codeden/contracts";
import { PRODUCT_NAME } from "@codeden/contracts/identity";
import { eq, inArray, isNull } from "drizzle-orm";
import { EventStore } from "../events/store";
import { McpTokenStore } from "../mcp/tokens";
import type { HomePaths } from "../paths";
import { storeFile } from "../paths.fork";
import { ACTIVE_RUN, lastTurnStatus, RunStore } from "../services/automations/runs";
import { specPending } from "../services/factory/spec-approval";
import { FactoryStore } from "../services/factory/store";
import { TutorialStore } from "../services/factory/tutorial/store";
import { FILE_RESET_NOTICES, reportFileReset } from "../services/file-reset-notice";
import { startCatchUp } from "../services/github/catch-up.fork";
import { InboxService } from "../services/inbox-service";
import { NoticeStore } from "../services/orchestration/notices";
import { ownNotice } from "../services/own-notice.fork";
import { Outbox } from "../services/sessions/outbox";
import { SessionRepo } from "../services/sessions/repo";
import { SettingsStore } from "../settings-store";
import { ageText, hasContent } from "./backup.fork";
import type { Database, Db } from "./client";
import {
  endRunner,
  forgetRestored,
  type Restored,
  readRestored,
  stopEverything,
} from "./restore.fork";
import { rowToProject, rowToSession } from "./rows";
import {
  automationRuns,
  automationSchedules,
  notices,
  projects,
  runnerState,
  runners,
  sessions,
} from "./schema";

const TITLE = "The database was restored from a copy";
const OFF =
  "Factories, automatic merging, automations and messages to sessions about their pull requests are off.";
/** Ids per event, so no query has too many parameters. */
const ID_CHUNK = 500;

/**
 * Every step names what would go on without it. A new service that starts work by itself needs a
 * step here.
 */
export async function settleRestored({ db, client }: Database, paths: HomePaths): Promise<void> {
  await endRunner(paths);
  const restored = readRestored(paths);
  const at = new Date().toISOString();
  numberOn(client, Date.parse(restored?.restoredAt ?? at));

  const services = servicesOf(db);
  turnSettingsOff(services, paths, restored);
  const known = stopFactories(services, at);

  // Before the messages and sessions change: afterwards nobody knows what to tell.
  const goingOn = sessionsGoingOn(db);
  tellOwner(services, restored, { projects: known, goingOn, hasOwnData: hasOwnData(paths) }, at);

  dropMessages(services);
  stopSessions(services, goingOn, at);
  revokeTokens(services);
  cancelRuns(services, at);
  returnFactoryWork(services, known);
  leaveTutorial(services);
  dropNotices(services);
  settleWorktrees(services, at);
  // The scheduler catches up on missed runs. It counts from now without a date.
  db.update(automationSchedules).set({ nextRunAt: null, skipAt: null }).run();
  // `GithubSync` would report all that happened since the copy as news.
  startCatchUp(db);
  await adoptRunnerNumber(db, paths);

  client.exec("PRAGMA user_version = 0");
  forgetRestored(paths);
  console.log(
    `${TITLE}${restored ? ` (${dateText(restored.copiedAt)})` : ""}. ${OFF} The inbox says what to look at.`,
  );
}

/** Yes when the disk can't say: the owner had better look, and the clean-up must not fail for it. */
function hasOwnData(paths: HomePaths): boolean {
  try {
    return hasContent(storeFile(paths));
  } catch {
    return true;
  }
}

/**
 * A tab that was open asks for what came after the last event it saw. That number must not come
 * again, or the tab takes another event for it (`isLostCursor`). The time in microseconds is past
 * every number given so far, also after an earlier restore.
 */
function numberOn(client: DatabaseSync, restoredAt: number): void {
  // A table without an event so far has no row here.
  client.exec(
    "INSERT INTO sqlite_sequence (name, seq) SELECT 'events', 0 WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'events')",
  );
  client
    .prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'events'")
    .run(restoredAt * 1000);
}

function servicesOf(db: Db) {
  const store = new EventStore(db);
  return {
    db,
    store,
    repo: new SessionRepo(db, store),
    outbox: new Outbox(db, store),
    inbox: new InboxService(db, store, () => {
      throw new Error("No agent runs during the clean-up");
    }),
    items: new FactoryStore(db, store),
  };
}
type Services = ReturnType<typeof servicesOf>;

/** The factory's loop, automations and `PrFeedbackService`. */
function turnSettingsOff({ store }: Services, paths: HomePaths, restored: Restored | null): void {
  const settings = new SettingsStore(paths.settings);
  const { reset } = settings;
  const wereOn = stopEverything(settings);
  const settingsReset = reset ?? restored?.settingsReset;
  if (settingsReset) reportFileReset(settingsReset, FILE_RESET_NOTICES.settings, { store });
  if (!wereOn) return;
  const payload = { settings: settings.get() };
  store.append([{ type: "settings.updated", sessionId: null, payload }]);
}

/**
 * The factory's merges, once the owner lets the factories go on. And a project that was to finish
 * its work and then stop: its own switch keeps it stopped, as after `KillSwitches.setGlobal`.
 */
function stopFactories({ db, store, items }: Services, at: string): Project[] {
  const known = db.select().from(projects).all().map(rowToProject);
  for (const project of known) {
    const loop = items.loop(project.id);
    const killSwitch = project.killSwitch || Boolean(loop?.drain ?? loop?.drainAsked);
    if (!project.factoryLimits?.autoMerge && killSwitch === project.killSwitch) continue;
    const factoryLimits = { ...project.factoryLimits, autoMerge: false };
    const next = { ...project, factoryLimits, killSwitch, updatedAt: at };
    store.append([{ type: "project.updated", sessionId: null, payload: { project: next } }]);
  }
  return known;
}

function tellOwner(
  services: Services,
  restored: Restored | null,
  before: Pick<Found, "projects" | "goingOn" | "hasOwnData">,
  at: string,
): void {
  const { inbox } = services;
  const id = `inbox:database-restored:${restored?.restoredAt ?? "unknown"}`;
  if (inbox.find(id)) return;
  const body = restoredBody(restored, {
    ...before,
    messages: waitingMessages(services),
    wakeUps: scheduledWakeUps(services),
  });
  inbox.put(ownNotice({ id, title: TITLE, body }, at));
}

const quoted = (text: string) => `"${text.slice(0, 200)}"`;

/** Each with its session's purpose. */
function waitingMessages({ repo, outbox }: Services): string[] {
  return outbox.sessionsWithMessages().flatMap((sessionId) => {
    const purpose = repo.find(sessionId)?.session.purpose ?? sessionId;
    return outbox.list(sessionId).map(({ input }) => `${quoted(input.text)} (${purpose})`);
  });
}

function scheduledWakeUps({ db }: Services): string[] {
  return db
    .select()
    .from(notices)
    .where(isNull(notices.deliveredAt))
    .orderBy(notices.notBefore)
    .all()
    .flatMap(({ notice }) => (notice.type === "reminder" ? [quoted(notice.data.note)] : []));
}

/** `SessionRecovery` and the lifecycle send them. */
function dropMessages({ outbox }: Services): void {
  for (const sessionId of outbox.sessionsWithMessages()) outbox.clear(sessionId);
}

/**
 * `SessionRecovery`, the lifecycle's queue and `AutoRetry` continue them; agents never move a
 * stopped one.
 */
function stopSessions({ db, repo, inbox }: Services, goingOn: Session[], at: string): void {
  for (const session of goingOn) {
    keepRequest(repo, session);
    inbox.dismissRequestsForSession(session.id, TITLE);
    repo.update(session.id, (current) => ({ ...current, status: "stopped", endedAt: at }));
  }
  // After the status, or a session that only waited for an answer becomes idle in between and a
  // repeat passes it over. For all stopped ones, because a repeat finds the status changed already.
  const stopped = eq(sessions.status, "stopped");
  for (const { id } of db.select({ id: sessions.id }).from(sessions).where(stopped).all())
    repo.closeOrphanedTurns(id);
}

/**
 * Only the queue sends the request that a queued session waits with. Kept as after a first start
 * that failed, the next message brings it along, in the workspace it asked for.
 */
function keepRequest(repo: SessionRepo, { id, status }: Session): void {
  const meta = repo.find(id)?.startMeta;
  if (status !== "queued" || !meta?.pending) return;
  const { workspace, input = meta.handoffBrief } = meta.pending;
  const kept = { workspaceStart: workspace, handoffBrief: input, pending: null };
  repo.setStartMeta(id, () => ({ ...meta, ...kept }));
}

/** Agents that a container or box kept alive call the tools with them. */
function revokeTokens({ db }: Services): void {
  const tokens = new McpTokenStore(db);
  for (const sessionId of tokens.liveSessionIds()) tokens.revokeSession(sessionId);
}

/** They block the next run. `skipped` would wake the project manager. */
function cancelRuns({ db, store }: Services, at: string): void {
  const runs = new RunStore(db, store);
  const active = inArray(automationRuns.status, [...ACTIVE_RUN]);
  for (const run of db.select({ id: automationRuns.id }).from(automationRuns).where(active).all())
    runs.save({ ...runs.get(run.id), status: "cancelled", finishedAt: at });
}

/** As the kill switch does (`stopWork`). An item whose builder is stopped would count as failed. */
function returnFactoryWork({ items }: Services, known: Project[]): void {
  for (const item of known.flatMap(({ id }) => items.items(id, ["building", "verifying"]))) {
    if (item.stage === "building" && specPending(item)) continue;
    items.updateItem(item.id, (current) =>
      current.stage === "building" && !current.pr
        ? {
            ...current,
            stage: "backlog",
            builderSessionId: null,
            note: "Stopped when the database was restored",
          }
        : { ...current, reviewerSessionId: current.review ? current.reviewerSessionId : null },
    );
  }
}

/** `TutorialService` takes its next step. */
function leaveTutorial({ db, store }: Services): void {
  const tutorials = new TutorialStore(db, store);
  const tutorial = tutorials.latest();
  if (tutorial?.status === "active") tutorials.save({ ...tutorial, status: "left" }, new Date());
}

/** `Delivery` and `Reminders` wake project managers and the orchestrator with them. */
function dropNotices({ db, store }: Services): void {
  const undelivered = db
    .select({ id: notices.id })
    .from(notices)
    .where(isNull(notices.deliveredAt))
    .all()
    .map((notice) => notice.id);
  for (let i = 0; i < undelivered.length; i += ID_CHUNK)
    new NoticeStore(db, store).markDelivered(undelivered.slice(i, i + ID_CHUNK));
}

/**
 * `WorktreeCleanup` takes a folder used after the copy for as old as the copy: a new date. And a
 * session whose worktree was removed after the copy, or made again, would take no message.
 */
function settleWorktrees({ db, repo }: Services, at: string): void {
  const elsewhere = runnersElsewhere(db);
  for (const session of repo.workspaceSessions()) {
    const folder = worktreeOf(session);
    if (!folder) continue;
    const isGone = isWorktreeGone(session, folder, elsewhere);
    if (isGone && session.worktreeRemovedAt) continue;
    // A recovery point in the copy is from an earlier release.
    const change = isGone
      ? { worktreeRemovedAt: at, workspace: { ...session.workspace, recovery: undefined } }
      : { worktreeRemovedAt: null };
    repo.update(session.id, (current) => ({ ...current, ...change }));
  }
}

function worktreeOf({ role, worktreePath, workspace, cwd }: Session): string | null {
  if (role !== "agent") return null;
  // One that shares the worktree of another session has it only as its folder.
  return worktreePath ?? (workspace?.owner ? cwd : null);
}

function isWorktreeGone(session: Session, folder: string, elsewhere: Set<string>): boolean {
  const wasGone = Boolean(session.worktreeRemovedAt);
  if (isLeftToCopy(session, elsewhere)) return wasGone;
  // What a removal couldn't delete has no `.git`. A folder in use counts without it too.
  return !existsSync(wasGone ? join(folder, ".git") : folder);
}

/**
 * The disk here says nothing about a worktree in a container or box, or one saved from there. And
 * the first sweep ends a release that was under way, with its recovery point.
 */
function isLeftToCopy({ runnerId, workspace }: Session, elsewhere: Set<string>): boolean {
  if (runnerId && elsewhere.has(runnerId)) return true;
  return Boolean(workspace?.backup || workspace?.releasing);
}

/** The runners in containers and boxes, by the id that sessions carry. */
function runnersElsewhere(db: Db): Set<string> {
  const rows = db.select().from(runners).where(eq(runners.isHome, false)).all();
  return new Set(rows.flatMap((runner) => runner.runnerId ?? []));
}

/**
 * Unfinished sessions, idle ones that wait for a retry, and idle ones of a runner in a container or
 * box: the end of a turn it reports later would make them continue.
 */
function sessionsGoingOn(db: Db): Session[] {
  const elsewhere = runnersElsewhere(db);
  return db
    .select()
    .from(sessions)
    .all()
    .map(rowToSession)
    .filter((session) => {
      if (session.status !== "idle")
        return isActiveSession(session) || session.status === "interrupted";
      if (session.runnerId && elsewhere.has(session.runnerId)) return true;
      return lastTurnStatus(db, session) === "failed";
    });
}

/**
 * The runner's last number becomes the last one the server has seen. Else the runner sends the end
 * of its last turn again, and a session that is idle in the copy continues by itself. Never a
 * higher number: the server drops everything up to it.
 */
async function adoptRunnerNumber(db: Db, paths: HomePaths): Promise<void> {
  // Without it the next runner gets an id of its own and starts at 0.
  if (!existsSync(join(paths.runnerDir, "state.json"))) return;
  const { Journal } = await import("@codeden/runner");
  const { runnerId, lastSeq } = new Journal(paths.runnerDir);
  const row = { runnerId, lastAckedSeq: lastSeq, updatedAt: new Date().toISOString() };
  db.insert(runnerState)
    .values(row)
    .onConflictDoUpdate({ target: runnerState.runnerId, set: row })
    .run();
}

interface Found {
  /** There is data of VisualDen's own features. */
  hasOwnData: boolean;
  projects: Project[];
  goingOn: Session[];
  messages: string[];
  wakeUps: string[];
}

function restoredBody(restored: Restored | null, found: Found): string {
  const age = restored && ageText(restored.copiedAt, new Date(restored.restoredAt));
  const sentences = [
    restored
      ? `${PRODUCT_NAME} went on from a copy of ${dateText(restored.copiedAt)}, which was ${age}.`
      : `${PRODUCT_NAME} went on from a copy of its database.`,
    "What happened after it is missing here; work in project folders is not touched.",
    OFF,
    'Turn them on again when you have looked at your projects: automatic merging in each project, the others in Settings, General ("Global factory kill switch", "Automations", "Pass on pull request feedback").',
    "A project that you stopped after the copy is open again once you lift the stop for all factories.",
    ...whatWasDropped(found),
    "What happened on GitHub in between is read without being announced. From then on, new issues and pull requests wake the project managers again.",
    ...whatToLookAt(found),
    restored?.aside && `The database from before is kept at ${restored.aside}.`,
    restored && found.hasOwnData && aboutOwnData(restored),
  ];
  return sentences.filter(Boolean).join(" ");
}

function aboutOwnData({ storeAside }: Restored): string {
  if (storeAside === undefined)
    return `The copy has none of ${PRODUCT_NAME}'s own data that can be used. What is there is newer than the rest, so look at holds and approvals before you lift the stop.`;
  return `${PRODUCT_NAME}'s own data went back too${storeAside ? `; that from before is kept at ${storeAside}` : ""}.`;
}

function whatWasDropped({ goingOn, messages, wakeUps }: Found) {
  return [
    goingOn.length === 1 && "1 session that was at work is stopped. Send it a message to go on.",
    goingOn.length > 1 &&
      `${goingOn.length} sessions that were at work are stopped. Send one a message to go on.`,
    messages.length === 0
      ? "No messages were waiting."
      : `${messages.length === 1 ? "1 queued message was" : `${messages.length} queued messages were`} dropped: ${messages.join("; ")}.`,
    wakeUps.length > 0 && `Scheduled wake-ups dropped: ${wakeUps.join("; ")}.`,
  ];
}

function whatToLookAt({ projects: known }: Found) {
  return [
    known.some((project) => project.kind !== "local") &&
      "An issue whose pull request was opened after the copy is built again: merge or close those pull requests before you lift the stop.",
    known.some((project) => project.kind === "local") &&
      "Changes made after the copy keep their branches; note them before you go on, because their numbers are used again.",
    'Agents in containers and cloud boxes, if you use them, were not stopped and can cost money. Settings, Storage & runners shows them; those made after the copy are the "unverified resources" there.',
  ];
}
