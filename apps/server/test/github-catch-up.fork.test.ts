// Fork: after a restore of the database (#5) the GitHub sync reads everything that happened since
// the copy, and none of it is news (services/github/catch-up.fork.ts).
import type { NewEvent } from "@codeden/contracts";
import { afterEach, beforeEach, expect, it } from "vitest";
import { silencePoll, startCatchUp } from "../src/services/github/catch-up.fork";
import type { FakeRequest } from "./support/fake-github";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

let env: GithubEnv;
const PROJECT = "p-gh";

beforeEach(() => {
  env = createGithubEnv();
});
afterEach(() => env.close());

const sync = () => env.service.syncNow(PROJECT);
const stateOf = (number: number) => env.service.data.issue(PROJECT, number)?.state;
const openPrs = () => env.service.data.prs(PROJECT, "open").map((pr) => pr.number);
const typesSince = (mark: number) => env.events.slice(mark).map((event) => event.type);

function close(number: number): void {
  env.gh.touch(number, (issue) => {
    issue.state = "closed";
    if (issue.pr) Object.assign(issue.pr, { merged: true, mergedAt: issue.updatedAt });
  });
}

/** Runs `act` before each request is answered. */
function onRequest(act: (request: FakeRequest) => void): void {
  const push = env.gh.requests.push.bind(env.gh.requests);
  env.gh.requests.push = (...added) => {
    added.forEach(act);
    return push(...added);
  };
}

it("stores what happened since the copy as one silent event, and then reports news again", async () => {
  const session = env.addSession({ branch: "work" });
  for (const title of ["Stays open", "Gets closed", "Gets comments"]) env.gh.addIssue({ title });
  const mine = env.gh.addPr("work").number;
  const other = env.gh.addPr("other").number;
  await sync();

  startCatchUp(env.db.db);
  close(2);
  env.gh.touch(3, (issue) => {
    issue.labels.push("ready");
    issue.comments.push({ id: 1, body: "Hi", author: "lee", createdAt: issue.updatedAt });
  });
  close(mine);
  close(other);
  const added = env.gh.addIssue({ title: "New in between" }).number;
  const mark = env.events.length;
  await sync();
  expect(typesSince(mark)).toEqual(["github.synced", "pr.updated"]);
  expect(env.events.at(-1)).toMatchObject({
    sessionId: session.id,
    payload: { pr: { number: mine, state: "merged" }, changes: ["sessionId"] },
  });
  expect([1, 2, 3, added].map(stateOf)).toEqual(["open", "closed", "open", "open"]);
  expect(openPrs()).toEqual([]);

  const later = env.events.length;
  env.gh.addIssue({ title: "New" });
  close(1);
  await sync();
  expect(typesSince(later).sort()).toEqual(["issue.opened", "issue.updated"]);
});

it("stays silent until the last of more changes than one poll lists", async () => {
  for (let count = 0; count < 130; count++) env.gh.addIssue();
  await sync();
  startCatchUp(env.db.db);
  for (let number = 1; number <= 130; number++) close(number);
  const mark = env.events.length;
  await sync();
  expect(stateOf(130)).toBe("open");
  // Without a pause, because news from now on would be lost too.
  expect(Date.parse(env.service.sync.status(PROJECT).nextSyncAt ?? "")).toBeLessThanOrEqual(
    Date.now(),
  );
  await sync();
  expect(stateOf(130)).toBe("closed");
  expect(typesSince(mark)).toEqual(["github.synced", "github.synced"]);

  const later = env.events.length;
  env.gh.addIssue();
  await sync();
  expect(typesSince(later)).toEqual(["issue.opened"]);
});

it("ends also when nothing happened since the copy", async () => {
  env.gh.addPr("work", {}, { checks: [{ name: "ci", status: "IN_PROGRESS", conclusion: null }] });
  await sync();
  startCatchUp(env.db.db);
  const mark = env.events.length;
  await sync();
  expect(typesSince(mark)).toEqual([]);
  // No change of the pull request itself, so only the end of the catching up makes it news.
  const pr = env.gh.issues.get(1)?.pr;
  if (pr) pr.checks = [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }];
  await sync();
  expect(typesSince(mark)).toContain("pr.checks_failed");
});

it("leaves a project whose first import failed that import", async () => {
  env.gh.addIssue();
  env.gh.rateLimited = true;
  await expect(sync()).rejects.toThrow("rate limit");
  env.gh.rateLimited = false;
  startCatchUp(env.db.db);
  expect(env.service.data.syncState(PROJECT).baselineAt).toBeNull();
  await sync();
  expect(stateOf(1)).toBe("open");
});

it("loses nothing of a poll that fails halfway", async () => {
  env.gh.addIssue();
  env.gh.addPr("work");
  await sync();
  startCatchUp(env.db.db);
  close(1);
  // Each listing starts 2 minutes before the newest change it knows.
  for (let second = 0; second < 180; second++) env.gh.tick();
  close(2);
  // The issues are listed, and then GitHub refuses to tell about the pull requests.
  let isRefusing = true;
  onRequest(({ path }) => {
    env.gh.rateLimited = isRefusing && path.endsWith("/graphql");
  });
  await expect(sync()).rejects.toThrow("rate limit");
  isRefusing = false;
  const mark = env.events.length;
  await sync();
  expect([stateOf(1), openPrs()]).toEqual(["closed", []]);
  expect(typesSince(mark)).toEqual(["github.synced"]);
});

it("goes on after five tries when a pull request can't be read at all", async () => {
  env.gh.addIssue();
  await sync();
  const { number } = env.gh.addPr("unreadable");
  onRequest(({ body }) => {
    env.gh.rateLimited = JSON.stringify(body).includes(`pullRequest(number: ${number})`);
  });
  for (let second = 0; second < 180; second++) env.gh.tick();
  const later = env.gh.addIssue().number;
  for (let attempt = 0; attempt < 6; attempt++) await expect(sync()).rejects.toThrow("rate limit");
  await sync();
  expect(stateOf(later)).toBe("open");
});

/** As Gitea does, and after one command that changed all of them. */
function listAllAtOnce(): void {
  const updatedAt = env.gh.tick();
  for (const issue of env.gh.issues.values()) Object.assign(issue, { title: "New", updatedAt });
  onRequest(({ query }) => {
    if (query.has("since")) query.set("per_page", "1000");
  });
}

it.each([
  [100, 2],
  [130, 1],
  [200, 2],
])("ends when a forge lists %i changes at once, after %i polls", async (count, polls) => {
  for (let added = 0; added < count; added++) env.gh.addIssue();
  await sync();
  startCatchUp(env.db.db);
  listAllAtOnce();
  for (let poll = 0; poll < polls; poll++) await sync();
  const mark = env.events.length;
  env.gh.addIssue();
  await sync();
  expect(typesSince(mark)).toEqual(["issue.opened"]);
});

it("ends when a forge lists 200 changes from before the copy again", async () => {
  for (let added = 0; added < 200; added++) env.gh.addIssue();
  listAllAtOnce();
  await sync();
  startCatchUp(env.db.db);
  await sync();
  const mark = env.events.length;
  env.gh.addIssue();
  await sync();
  expect(typesSince(mark)).toEqual(["issue.opened"]);
});

it("announces nothing old even when a page reads it before the first poll", async () => {
  env.addSession({ branch: "work" });
  const { number } = env.gh.addPr("work");
  const own = env.gh.addPr("own").number;
  await sync();
  startCatchUp(env.db.db);
  close(number);
  const mark = env.events.length;
  await env.service.getPrDetails(`${PROJECT}:${number}`);
  const added = env.gh.addIssue().number;
  await env.service.getIssue(PROJECT, added);
  expect(stateOf(added)).toBe("open");
  const old = new Set(typesSince(mark));
  expect([...old].filter((type) => /^(issue|pr)\.(opened|merged)$/.test(type))).toEqual([]);
  expect(openPrs()).toEqual([own]);

  // But what the user does here is news.
  env.gh.tick = () => new Date(Date.now() + 1000).toISOString();
  await env.service.mergePr(`${PROJECT}:${own}`, { method: "squash" });
  expect(typesSince(mark)).toContain("pr.merged");
  await env.service.createIssue(PROJECT, { title: "Mine", body: "", labels: [] });
  expect(typesSince(mark)).toContain("issue.opened");
});

it("doesn't put an older state over a change that the user made during the poll", async () => {
  env.gh.addIssue();
  await sync();
  startCatchUp(env.db.db);
  const { data } = env.service;
  const issue = await env.service.getIssue(PROJECT, 1);
  close(1);
  await env.service.getIssue(PROJECT, 1);
  const events: NewEvent[] = [
    { type: "issue.updated", sessionId: null, payload: { issue, changes: ["labels"] } },
  ];
  silencePoll(data, { projectId: PROJECT, state: data.syncState(PROJECT), events, listed: [] });
  expect(events).toEqual([]);
});
