// Fork (Gitea and Forgejo forge): work kept on this computer when the person picks a repository
// host in the project's settings. Linking a project forgets its local rows, so nothing open may go.
import { join } from "node:path";
import {
  type GithubIssue,
  githubPrId,
  type Project,
  type ProjectDetection,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isElsewhere } from "../src/services/factory/hold";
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
    refresh: async () => ({
      project: env.updateProject({ pendingGithub: github } as Partial<Project>),
    }),
  };
  return setProjectForge(projects as never, env.store, env.project.id, forge, kept);
}

const item = (title: string) =>
  env.work.items.create(env.project.id, { title, body: "", labels: [] }).number;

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
    const origin = join(env.dir, "origin.git");
    env.git("init", "--quiet", "--bare", "--initial-branch=main", origin);
    env.git("remote", "add", "origin", origin);
    push();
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

  it("builds nothing for the server's issues after disconnecting, and goes on with them there", async () => {
    const id = env.project.id;
    await choose("gitea", { gitea });
    const issue = (number: number) => ({
      number,
      url: `${SERVER}/acme/app/issues/${number}`,
      title: "Theirs",
    });
    const theirs = (["backlog", "building"] as const).map((stage, i) => {
      const work = { projectId: id, title: "Theirs", summary: "", source: "issue" as const };
      const at = { workKey: `issue:${i + 1}`, stage, type: "docs" as const, issue: issue(i + 1) };
      return env.factory.data.createItem({ ...work, ...at });
    });
    const stages = () => theirs.map((i) => env.factory.data.item(i.id)?.stage);
    await choose("none", {});
    await enable();
    await tick();
    await tick();
    expect(env.starts).toEqual([]);
    expect(stages()).toEqual(["backlog", "building"]);

    await env.factory.setMode(id, { mode: "assisted" });
    await choose("gitea", { gitea });
    const { ctx } = env.factory;
    const items = theirs.flatMap((i) => env.factory.data.item(i.id) ?? []);
    expect(items.map((i) => isElsewhere(ctx, i))).toEqual([false, false]);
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
