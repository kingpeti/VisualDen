// Fork (Gitea and Forgejo forge): work kept on this computer when the person picks a repository
// host in the project's settings. Linking a project forgets its local rows, so nothing open may go.
import type { Project, ProjectDetection } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type KeptHere, setProjectForge } from "../src/services/projects/gitea-projects";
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

const project = () => env.factory.ctx.projects.get(env.project.id);

function choose(forge: "gitea" | "github", found: Partial<ProjectDetection>) {
  const { move } = env.factory.ctx;
  if (!move) throw new Error("The environment has no move");
  const projects = {
    get: project,
    detect: async () => ({ github: null, ...found }) as ProjectDetection,
  };
  const kept: KeptHere = {
    isNeeded: (id) => move.isNeeded(id),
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
  it("refuses Gitea while something is open, and lets go of what is finished", async () => {
    const number = item("One");
    await expect(choose("gitea", { gitea })).rejects.toMatchObject({ code: "local_work_open" });
    expect(project().kind).toBe("local");
    expect(env.work.rows.issue(env.project.id, number)?.state).toBe("open");

    env.work.items.setState(env.project.id, number, { state: "closed" });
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
});
