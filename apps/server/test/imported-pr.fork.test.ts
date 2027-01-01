// Fork: a pull request from the first read of a project on GitHub is no news
// (services/github/imported-pr.fork.ts). After a restore of the database (#5) every project is read
// for the first time again.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project } from "@codeden/contracts";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src";
import { NoticeStore } from "../src/services/orchestration/notices";
import { sampleSession } from "./helpers";
import { FakeGithub } from "./support/fake-github";
import { waitUntil } from "./support/harness";
import { removeTree } from "./support/remove-tree";

let home: string;
let server: RunningServer;
const github = new FakeGithub();
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "imported-pr-"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: "i".repeat(64),
    runner: false,
    builtinProviders: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: home,
    factory: { autoTick: false },
    github: { sync: false, fetch: github.fetch, baseUrl: "https://api.github.test" },
    exec: async (command) => ({
      code: command === "gh" ? 0 : null,
      stdout: command === "gh" ? "tok-1\n" : "",
      stderr: "",
      notFound: command !== "gh",
      timedOut: false,
      path: command === "gh" ? "gh" : null,
    }),
  });
  const project = Project.parse({
    id: "widgets",
    name: "Widgets",
    slug: "widgets",
    path: home,
    kind: "github",
    github: {
      owner: github.owner,
      repo: github.repo,
      remoteUrl: "https://github.com/acme/widgets.git",
      defaultBranch: "main",
    },
    defaultBranch: "main",
    defaultProvider: null,
    autonomy: null,
    timezone: null,
    createdAt: minutesAgo(600),
    updatedAt: minutesAgo(600),
    archivedAt: null,
  });
  server.store.append([{ type: "project.created", sessionId: null, payload: { project } }]);
  for (const id of ["before", "taken-over", "after"]) {
    const started = { startedBy: { kind: "pm", id: "pm" } as const, createdAt: minutesAgo(300) };
    const session = { ...sampleSession, id, projectId: "widgets", branch: id, ...started };
    const payload = { session: { ...session, status: "stopped" as const } };
    server.store.append([{ type: "session.created", sessionId: id, payload }]);
  }
});
afterAll(async () => {
  await server.close();
  await removeTree(home);
});

it("wakes a project manager for a new pull request, but not for one from the first read", async () => {
  const wakes = async (sessionId: string, createdAt: string) => {
    github.addPr(sessionId, { createdAt, updatedAt: new Date().toISOString() });
    await server.services.github.syncNow("widgets");
    const opened = () =>
      new NoticeStore(server.database.db, server.store)
        .list({ projectId: "widgets" })
        .find((notice) => notice.type === "pr.opened" && notice.sessionId === sessionId);
    return (await waitUntil(opened)).wake;
  };
  expect(await wakes("before", minutesAgo(30))).toBe(false);
  // Older than its session, so the session didn't open it.
  expect(await wakes("taken-over", minutesAgo(400))).toBe(true);
  expect(await wakes("after", new Date().toISOString())).toBe(true);
});
