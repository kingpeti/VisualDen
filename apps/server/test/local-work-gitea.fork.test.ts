// Fork (Gitea and Forgejo forge): work kept on this computer when the person picks a repository
// host in the project's settings. Linking a project forgets its local rows, so nothing open may go.
import { join } from "node:path";
import {
  type FactoryItem,
  type GithubIssue,
  githubPrId,
  type Project,
  type ProjectDetection,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { refuseUnderWay } from "../src/services/factory/gitea-items.fork";
import { itemHeld } from "../src/services/factory/hold";
import { type KeptHere, setProjectForge } from "../src/services/projects/gitea-projects";
import { sampleSession } from "./helpers";
import { factorySteps } from "./support/factory-steps";
import { createLocalEnv, type LocalEnv } from "./support/local-env";

const SERVER = "https://git.example.com";
const repo = { owner: "acme", repo: "app", defaultBranch: "main" };
const gitea = { ...repo, remoteUrl: `${SERVER}/acme/app.git`, serverUrl: SERVER };
const github = { ...repo, remoteUrl: "https://github.com/acme/app.git" };

let env: LocalEnv;
beforeEach(() => {
  env = createLocalEnv();
});
afterEach(() => env.close());

const { enable, tick } = factorySteps(() => env);
const project = () => env.factory.ctx.projects.get(env.project.id);
const push = (to = "main") => env.git("push", "--quiet", "origin", `main:${to}`);
function pushToOrigin() {
  const origin = join(env.dir, "origin.git");
  env.git("init", "--quiet", "--bare", "--initial-branch=main", origin);
  env.git("remote", "add", "origin", origin);
  push();
}

function choose(forge: "gitea" | "github" | "none", found: Partial<ProjectDetection>) {
  const { move } = env.factory.ctx;
  if (!move) throw new Error("The environment has no move");
  const projects = {
    get: project,
    detect: async () => ({ github: null, ...found }) as ProjectDetection,
  };
  const kept: KeptHere = {
    isNeeded: (id) => move.isNeeded(id),
    refuseGitea: (id) => move.refuseGitea(id),
    leaveForGitea: (id) => move.leaveForGitea(id),
    refuseUnderWay: (id) => refuseUnderWay(env.factory.ctx, id),
    refresh: async () => ({
      project: env.updateProject({ pendingGithub: github } as Partial<Project>),
    }),
  };
  return setProjectForge(projects as never, env.store, env.project.id, forge, kept);
}

const item = (title: string) =>
  env.work.items.create(env.project.id, { title, body: "", labels: [] }).number;

/** The factory's item for an issue, waiting for an agent. */
const queued = (number: number, url: string) =>
  env.factory.data.createItem({
    projectId: env.project.id,
    workKey: `issue:${number}`,
    title: "Theirs",
    summary: "",
    source: "issue",
    stage: "backlog",
    type: "docs",
    issue: { number, url, title: "Theirs" },
  });

describe("picking a host for a project with local work", () => {
  it("refuses Gitea while something is open or unpushed, and lets go of what is finished", async () => {
    const number = item("One");
    await expect(choose("gitea", { gitea })).rejects.toMatchObject({ code: "local_work_open" });
    expect(project().kind).toBe("local");
    expect(env.work.rows.issue(env.project.id, number)?.state).toBe("open");

    // The project is no factory any more: closing still works, which is the way out.
    env.work.items.setState(env.project.id, number, { state: "closed" });
    // Where origin can't be asked for its default branch, nothing is guessed.
    await expect(choose("gitea", { gitea })).rejects.toMatchObject({ code: "gitea_unreachable" });
    pushToOrigin();
    env.git("commit", "--quiet", "--allow-empty", "-m", "Merged here");
    // The branch that is checked out has it all there, but it isn't the server's default one.
    push("feature");
    const guessed = { ...gitea, defaultBranch: "feature" };
    await expect(choose("gitea", { gitea: guessed })).rejects.toMatchObject({
      code: "local_work_unpushed",
      message: expect.stringContaining("git push origin main"),
    });
    expect(env.work.rows.issue(env.project.id, number)?.state).toBe("closed");

    push();
    await choose("gitea", { gitea });
    expect(project()).toMatchObject({ kind: "github", github: { forge: "gitea" } });
    expect(env.work.projectOf(env.project.id)).toBeNull();
    expect(env.work.rows.issue(env.project.id, number)).toBeUndefined();
  });

  it("starts the move to GitHub instead of dropping it", async () => {
    const number = item("One");
    const { project: next } = await choose("github", { github });
    expect(next).toMatchObject({ kind: "local", pendingGithub: { repo: "app" } });
    expect(env.work.rows.issue(env.project.id, number)?.state).toBe("open");
  });

  it("finishes a move to GitHub that stopped half-way with work in progress", async () => {
    const one = item("One");
    item("Two");
    const { id } = queued(one, env.work.items.get(env.project.id, one).url);
    env.factory.data.updateItem(id, (i) => ({ ...i, stage: "building" }));
    pushToOrigin();
    await choose("github", { github });
    const { there } = env;
    there.push = (issue) => {
      if (there.length > 0) throw new Error("GitHub is having a moment (502)");
      return Array.prototype.push.call(there, issue);
    };
    await expect(env.factory.ctx.move?.finish(project())).rejects.toThrow("502");
    expect(env.factory.data.item(id)?.issue?.url).toContain("https://github.com/");
    there.push = Array.prototype.push;
    await enable();
    for (let n = 0; n < 3; n++) await tick();
    expect(project()).toMatchObject({ kind: "github", github: { repo: "app" } });
  });

  it("keeps a Gitea project while its factory works, and then its queue for the server", async () => {
    const id = env.project.id;
    await choose("gitea", { gitea });
    const [first, second] = [1, 2].map((n) => queued(n, `${SERVER}/acme/app/issues/${n}`).id);
    if (!first || !second) throw new Error("No items");
    const { data } = env.factory;
    const refused = { code: "factory_work_under_way" };
    const due = { after_revert_due: new Date().toISOString() };
    for (const work of [
      { stage: "building" },
      { stage: "verifying" },
      { stage: "watching" },
      { stage: "failed", failureKind: "infrastructure" },
      { stage: "reverted", nudges: due },
      { stage: "backlog", source: "revert" },
    ] as const) {
      const before = data.item(first);
      data.updateItem(first, (i) => ({ ...i, ...work }));
      await expect(choose("none", {})).rejects.toMatchObject(refused);
      await expect(choose("github", { github })).rejects.toMatchObject(refused);
      expect(project().kind).toBe("github");
      data.updateItem(first, (i) => ({ ...i, ...before }));
    }
    const pr = { number: 9, url: `${SERVER}/acme/app/pulls/9`, title: "Theirs", state: "open" };
    data.updateItem(first, (i) => ({ ...i, pr }) as typeof i);
    data.updateItem(second, (i) => ({ ...i, dependsOn: [1] }));
    const queue = () => [first, second].map((i) => ({ ...data.item(i), updatedAt: null }));
    const before = queue();
    // On GitHub their numbers are other issues'.
    await choose("github", { github });
    expect(itemHeld(env.factory.ctx, data.item(first) as FactoryItem)).toBe(true);
    await choose("none", {});
    // The project's own work starts all the same: an open pull request there takes no room here.
    const mine = item("Mine");
    const own = queued(mine, env.work.items.get(id, mine).url);
    await enable("software_factory", { tuning: { maxOpenPrs: 1 } });
    await tick();
    await tick();
    expect(env.starts.map((s) => s.issue?.number)).toEqual([mine]);

    // Work was kept here meanwhile, so connecting again lets go of its numbers, not the server's.
    data.updateItem(own.id, (i) => ({ ...i, stage: "rejected" }));
    env.work.items.setState(id, mine, { state: "closed" });
    pushToOrigin();
    await env.factory.setMode(id, { mode: "assisted" });
    await choose("gitea", { gitea });
    expect(queue()).toEqual(before);
  });

  it("doesn't take an issue of the Gitea server for its own after disconnecting", async () => {
    const id = env.project.id;
    await choose("gitea", { gitea });
    const at = new Date().toISOString();
    const issue: GithubIssue = {
      projectId: id,
      number: 4,
      title: "Somebody else's",
      state: "open",
      url: `${SERVER}/acme/app/issues/4`,
      labels: [],
      author: "mallory",
      body: "",
      comments: 0,
      createdAt: at,
      updatedAt: at,
      closedAt: null,
      stateReason: null,
      sessionIds: [],
    };
    env.store.append([{ type: "issue.opened", sessionId: null, payload: { issue } }]);
    await choose("none", {});
    expect(project().kind).toBe("local");
    expect(env.work.rows.issue(id, 4)?.url).toBe(issue.url);

    expect(() => env.work.items.get(id, 4)).toThrow("no issue #4");
    expect(() => env.work.items.comment(id, 4, "Hello", "user")).toThrow("#4");
    expect(env.factory.ctx.github.issue(id, 4)).toBeNull();
    // Its own go on above the numbers of the server.
    expect(env.work.items.get(id, item("Mine")).number).toBe(5);

    // Nor a pull request there, open from a branch of the same name.
    const submit = (name: string) => {
      const worktreePath = join(env.dir, "wt", name);
      const session = { ...sampleSession, id: name, projectId: id, worktreePath, pr: null };
      env.repo.create(
        { ...session, cwd: worktreePath, branch: null, issue: null, status: "idle" },
        { workspaceMode: "worktree", workspaceFallback: null, forced: null, queuedBehind: [] },
      );
      const agent = env.commitAs(name, `codeden/${name}`, { "one.txt": `${name}\n` });
      return env.work.changes.submit(project(), agent, { title: name });
    };
    const { number } = await submit("first");
    const mine = env.work.rows.pr(id, number);
    if (!mine) throw new Error("The change isn't recorded");
    const url = `${SERVER}/acme/app/pulls/9`;
    const pr = { ...mine, id: githubPrId(id, 9), number: 9, url, headBranch: "codeden/second" };
    env.store.append([{ type: "pr.opened", sessionId: null, payload: { pr } }]);
    expect(await submit("second")).toMatchObject({ number: 10, created: true });
    expect(env.work.rows.pr(id, 9)?.url).toBe(url);
  });
});
