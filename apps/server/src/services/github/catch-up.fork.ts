/**
 * After a restore of the database (#5) the sync goes on from where the copy stopped, so nothing is
 * missed. But what happened in between is no news: it is stored as the first import is, in one
 * event that wakes nobody.
 */
import type { GithubIssue, GithubPr, NewEvent } from "@codeden/contracts";
import { isNotNull } from "drizzle-orm";
import type { Db } from "../../db/client";
import { githubSyncState } from "../../db/schema";
import { unapplied } from "./issues";
import type { GithubStore, SyncState } from "./store";

/** In place of the time of the first import. As that time it also makes every item an old one. */
const CATCHING_UP = "9999-12-31T00:00:00.000Z";
/** As in `sync.ts`. Gitea lists everything on the first page, also when that is more. */
const PAGE_SIZE = 100;

/** A project that was never synced keeps its first import, which is silent too. */
export function startCatchUp(db: Db): void {
  db.update(githubSyncState)
    .set({ baselineAt: CATCHING_UP })
    .where(isNotNull(githubSyncState.baselineAt))
    .run();
}

const isCatchingUp = (state: SyncState): boolean => state.baselineAt === CATCHING_UP;

/** None while catching up, because until its end real news is silent too. */
export const pauseAfter = (state: SyncState, pause: number): number =>
  isCatchingUp(state) ? 0 : pause;

/**
 * After a poll that failed: back to where it began, or the next one starts after changes that this
 * one listed and never stored. But a pull request that can't be read at all must not stop the sync.
 */
export function repeatPoll(
  store: GithubStore,
  projectId: string,
  state: SyncState,
  failures: number,
): void {
  if (failures <= 5) Object.assign(state, store.syncState(projectId));
}

interface Poll {
  projectId: string;
  state: SyncState;
  events: NewEvent[];
  listed: unknown[];
}

/** Takes the news out of a poll's events. */
export function silencePoll(store: GithubStore, { projectId, state, events, listed }: Poll): void {
  if (!isCatchingUp(state)) return;
  silence(store, projectId, events);
  // Full pages may have more after them, but not when they have nothing new.
  const hasMore =
    listed.length % PAGE_SIZE === 0 && state.since !== store.syncState(projectId).since;
  if (!hasMore) state.baselineAt = state.since ?? new Date().toISOString();
}

/**
 * The same for an issue or a pull request that its page reads before the sync gets to it. What
 * changed since this process started is news: mostly the user did it here.
 */
export function silenceRead(
  store: GithubStore,
  { projectId, updatedAt }: GithubIssue | GithubPr,
  events: NewEvent[],
): void {
  const isOld = Date.parse(updatedAt) < performance.timeOrigin;
  if (isOld && isCatchingUp(store.syncState(projectId))) silence(store, projectId, events);
}

function silence(store: GithubStore, projectId: string, events: NewEvent[]): void {
  events.push(...asImport(projectId, unapplied(store, events.splice(0))));
}

/** As `baseline` in `sync.ts` reports the first import. */
function asImport(projectId: string, news: NewEvent[]): NewEvent[] {
  if (news.length === 0) return [];
  const issues = new Map<number, GithubIssue>();
  const prs = new Map<number, GithubPr>();
  // Each event carries the whole item as it is now.
  for (const { payload } of news) {
    const { issue, pr } = payload as { issue?: GithubIssue; pr?: GithubPr };
    if (issue) issues.set(issue.number, issue);
    if (pr) prs.set(pr.number, pr);
  }
  const payload = { projectId, issues: [...issues.values()], prs: [...prs.values()] };
  // A session's link and its inbox item follow its pull request.
  const linked = payload.prs.filter((pr) => pr.sessionId !== null);
  return [
    { type: "github.synced", sessionId: null, payload },
    ...linked.map((pr) => ({
      type: "pr.updated" as const,
      sessionId: pr.sessionId,
      payload: { pr, changes: ["sessionId"] },
    })),
  ];
}
