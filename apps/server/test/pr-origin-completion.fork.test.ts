// Fork: when a session with pull requests from other branches (services/github/pr-origin.ts) is
// done. A merge ends a session, so one that still has an open one, or its issue, must go on.
import { agentEventToNewEvent, type Session } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Outbox } from "../src/services/sessions/outbox";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const P = "p-gh";
const START = Date.parse("2026-11-10T09:00:00Z");
const ISSUE = { number: 1, url: "https://github.com/acme/widgets/issues/1" };
const settle = () => new Promise((r) => setTimeout(r, 20));
/** Polls by count, since the clock stands still here. */
async function waitUntil(done: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await settle();
  expect(done()).toBe(true);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  env = createGithubEnv();
  await env.service.syncNow(P); // the silent first import
  env.service.start({ sync: false });
});
afterEach(async () => {
  await env.close();
  vi.useRealTimers();
});

const session = () =>
  env.addSession({ createdAt: new Date(START - 60_000).toISOString(), issue: ISSUE });

/** One finished turn of `s` with a command that ran for 5 s from the start. */
function ran(s: Session, command: string) {
  const ids = { threadId: "t1", turnId: "u1" };
  const item = {
    id: "c1",
    kind: "tool_call",
    toolKind: "command",
    toolName: "Bash",
    command,
  } as const;
  const push = (event: Parameters<typeof agentEventToNewEvent>[1]) =>
    env.store.append([agentEventToNewEvent(s.id, event)]);
  push({ type: "thread.started", thread: { id: "t1" } });
  push({ type: "turn.started", ...ids });
  push({ type: "item.started", ...ids, item: { ...item, status: "in_progress" } });
  vi.setSystemTime(START + 5_000);
  const output = { text: "", truncated: false };
  push({ type: "item.completed", ...ids, item: { ...item, output, status: "completed" } });
  push({ type: "turn.completed", ...ids });
  env.repo.update(s.id, (x) => ({ ...x, status: "idle" }));
}

const opened = (head: string, ms: number) =>
  env.gh.addPr(head, { author: "octo", createdAt: new Date(START + ms).toISOString() }).number;
const create = (head: string) => `gh pr create --head octo:${head} | tail -1`;
const merge = (n: number) => env.service.mergePr(`${P}:${n}`, { method: "squash" });

describe("a session with pull requests from other branches", () => {
  it("is done when the last of its two merges", async () => {
    env.gh.addIssue({ title: "Bug" });
    const s = session();
    const [a, b] = [opened("feature/a", 2_000), opened("feature/b", 3_000)];
    for (const n of [a, b]) env.gh.touch(n, (i) => Object.assign(i, { body: "Fixes #1" }));
    ran(s, `${create("feature/a")}; ${create("feature/b")}`);
    await env.service.syncNow(P);
    await merge(a);
    await settle();
    expect(env.repo.get(s.id)).toMatchObject({ status: "idle", pr: { number: b, state: "open" } });
    expect(env.runnerCalls).toEqual([]);

    await merge(b);
    await waitUntil(() => env.repo.get(s.id).status === "completed");
  });

  it("goes on with its issue after a side one merged, and with messages still queued", async () => {
    env.gh.addIssue({ title: "Bug" });
    const s = session();
    const side = opened("feature/flaky-test", 2_000);
    ran(s, create("feature/flaky-test"));
    await env.service.syncNow(P);
    await merge(side);
    await settle();
    expect(env.repo.get(s.id)).toMatchObject({ status: "idle", pr: { state: "merged" } });

    const main = opened(s.branch as string, 20_000);
    await env.service.syncNow(P);
    new Outbox(env.db.db, env.store).push(s.id, { text: "One more thing", attachments: [] });
    await merge(main);
    await waitUntil(() => env.gh.issues.get(1)?.comments.length === 1);
    expect(env.repo.get(s.id).status).toBe("idle");
    expect(env.runnerCalls).toEqual([]);
  });
});
