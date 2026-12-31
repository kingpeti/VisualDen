// Fork (Shared hook points): services and routes that come in through the lists alone. The lists are
// mocked with entries of the test's own; the server around them is the real one.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import { projects } from "../src/db/schema";
import { WsHub } from "../src/realtime/hub";
import type { ForkRoutesEntry } from "../src/routes/fork-routes.fork";
import type { Exec } from "../src/services/exec";
import type { ForkService, ForkServiceEntry } from "../src/services/fork-services.fork";
import { removeTree } from "./support/remove-tree";

const lists = vi.hoisted((): { services: ForkServiceEntry[]; routes: ForkRoutesEntry[] } => ({
  services: [],
  routes: [],
}));
vi.mock("../src/services/container.fork", () => ({ FORK_SERVICES: lists.services }));
vi.mock("../src/routes/api.fork", () => ({ FORK_ROUTES: lists.routes }));

/** Fails the type check when a list takes an async `create` again. Its rejection ends the server. */
export const refusesAsyncCreate: Promise<ForkService> extends ForkService ? false : true = true;

const TOKEN = "b".repeat(64);
let home: string;
let server: RunningServer | undefined;
let logged: string[];
let calls: string[];

const noTools: Exec = async () => ({
  code: null,
  stdout: "",
  stderr: "",
  notFound: true,
  timedOut: false,
  path: null,
});

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codeden-fork-services-"));
  logged = [];
  calls = [];
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  lists.services.length = 0;
  lists.routes.length = 0;
  await removeTree(home);
});

const start = async () => {
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    exec: noTools,
    userHome: join(home, "user"),
    log: (line) => logged.push(line),
  });
  return server;
};

const get = async (path: string) => {
  const response = await fetch(`${server?.url}/api${path}`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  const json: unknown = await response.json();
  return { status: response.status, json };
};

const forkLog = () => logged.filter((line) => line.startsWith("fork "));

/** An entry whose service notes what happens to it. */
const entry = (name: string, service: ForkService = {}): ForkServiceEntry => ({
  name,
  create: () => {
    calls.push(`create ${name}`);
    return {
      start: (hub) => {
        calls.push(`start ${name}`);
        return service.start?.(hub);
      },
      stop: () => {
        calls.push(`stop ${name}`);
        return service.stop?.();
      },
    };
  },
});

/** Routes of a service, answering at `/fork-test/<path>`. */
const routes = (path: string, service: ForkServiceEntry): ForkRoutesEntry => ({
  name: service.name,
  service,
  routes: () =>
    new Hono().get(`/fork-test/${path}/:id`, (context) =>
      context.json({ id: context.req.param("id") }),
    ),
});

const unavailable = (name: string) => ({
  status: 503,
  json: {
    error: {
      code: "feature_unavailable",
      message: `${name} is not available. The server's log says why.`,
    },
  },
});

describe("the fork's services and routes", () => {
  it("adds a service and its routes with one entry each", async () => {
    class Greeter {
      hub: WsHub | undefined;
      constructor(readonly count: () => number) {}
      start(hub: WsHub): void {
        this.hub = hub;
      }
    }
    const greeter: ForkServiceEntry<Greeter> = {
      name: "Greeter",
      create: ({ projects: upstream }) => new Greeter(() => upstream.list().length),
    };
    lists.services.push(greeter);
    lists.routes.push({
      name: "Greeter",
      service: greeter,
      routes: (services) =>
        new Hono().get("/fork-test/greeting", (context) =>
          context.json({ projects: services.fork.get(greeter).count() }),
        ),
    });

    const { services } = await start();
    expect(services.fork.get(greeter).hub).toBeInstanceOf(WsHub);
    expect(await get("/fork-test/greeting")).toEqual({ status: 200, json: { projects: 0 } });
    expect(forkLog()).toEqual([]);
  });

  it("starts them in order and stops them in reverse, before upstream's and the database", async () => {
    const { promise: stopped, resolve } = Promise.withResolvers<void>();
    lists.services.push(
      entry("First", {
        stop: () => {
          calls.push(`projects ${server?.database.db.select().from(projects).all().length}`);
        },
      }),
      entry("Second", { stop: () => stopped }),
    );
    const running = await start();
    const { lifecycle } = running.services;
    const stopUpstream = lifecycle.stop.bind(lifecycle);
    vi.spyOn(lifecycle, "stop").mockImplementation(() => {
      calls.push("stop upstream");
      stopUpstream();
    });
    const closed = running.close();
    await new Promise((done) => setImmediate(done));
    expect(calls.at(-1)).toBe("stop Second");
    resolve();
    await closed;
    expect(calls).toEqual([
      "create First",
      "create Second",
      "start First",
      "start Second",
      "stop Second",
      "stop First",
      "projects 0",
      "stop upstream",
    ]);
  });

  it("names one that fails, answers 503 at its routes and goes on with the others", async () => {
    const unmade: ForkServiceEntry = {
      name: "Unmade",
      create: () => {
        throw new Error("no folder");
      },
    };
    const broken = entry("Broken", {
      start: () => {
        throw new Error("no port");
      },
    });
    const late = entry("Late", { start: () => Promise.reject(new Error("no answer")) });
    const stuck = entry("Stuck", { stop: () => Promise.reject(new Error("still busy")) });
    const needy: ForkServiceEntry = {
      name: "Needy",
      create: ({ fork }) => fork.get(unmade),
    };
    const fine = entry("Fine");
    lists.services.push(unmade, broken, late, stuck, needy, fine);
    lists.routes.push(
      routes("unmade", unmade),
      routes("broken", broken),
      routes("late", late),
      {
        name: "Eager",
        routes: ({ fork }) => {
          fork.get(unmade);
          return new Hono();
        },
      },
      routes("fine", fine),
    );

    const running = await start();
    expect(forkLog().sort()).toEqual([
      'fork routes "Eager" could not be made: Unmade is not available. The server\'s log says why.',
      'fork service "Broken" failed to start: no port',
      'fork service "Late" failed to start: no answer',
      'fork service "Needy" could not be made: Unmade is not available. The server\'s log says why.',
      'fork service "Unmade" could not be made: no folder',
    ]);
    expect(await get("/fork-test/unmade/1")).toEqual(unavailable("Unmade"));
    expect(await get("/fork-test/broken/1")).toEqual(unavailable("Broken"));
    expect(await get("/fork-test/late/1")).toEqual(unavailable("Late"));
    expect(await get("/fork-test/fine/1")).toEqual({ status: 200, json: { id: "1" } });
    expect((await get("/health")).status).toBe(200);
    // Its routes stand before upstream's, but only its own addresses are closed.
    expect((await get("/settings")).status).toBe(200);

    await running.close();
    // A failed start may have left something open; what was never made has nothing to stop.
    expect(calls.filter((call) => call.startsWith("stop"))).toEqual([
      "stop Fine",
      "stop Stuck",
      "stop Late",
      "stop Broken",
    ]);
    expect(forkLog().at(-1)).toBe('fork service "Stuck" failed to stop: still busy');
  });
});
