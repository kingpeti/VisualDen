// Fork (Shared hook points): the fork's routes stand before upstream's, so an address that both have
// would silently answer from the fork. This names it, also when upstream takes one at a sync.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import type { RouterRoute } from "hono/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import { createApi } from "../src/routes/api";
import { type ForkRoutesEntry, forkRoutes } from "../src/routes/fork-routes.fork";
import { ForkServices } from "../src/services/fork-services.fork";
import { removeTree } from "./support/remove-tree";

// So that `createApi` has only the routes of upstream and of ta1kun's part.
vi.mock("../src/routes/api.fork", () => ({ FORK_ROUTES: [] }));
const { FORK_ROUTES } =
  await vi.importActual<typeof import("../src/routes/api.fork")>("../src/routes/api.fork");

const TOKEN = "b".repeat(64);
let home: string;
let server: RunningServer;
let upstream: RouterRoute[];

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "codeden-fork-addresses-"));
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: TOKEN,
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: join(home, "user"),
  });
  upstream = createApi({
    services: server.services,
    runnerStatus: () => server.runners.status(),
    startedAt: 0,
    shutdown: () => {},
    network: {
      network: server.network,
      sessionCookie: () => "session",
      tokenCookie: () => "token",
      token: TOKEN,
    },
  }).routes;
});

afterAll(async () => {
  await server.close();
  await removeTree(home);
});

/**
 * The fork's addresses that take one of upstream's away, as `GET /a/:b takes GET /a/c`. Hono's own
 * router says which: it gets each of upstream's addresses with `x` for every parameter. One of the
 * fork's that takes only some values, as `:id{[0-9]+}`, counts as taking all, so `x` can't miss it.
 */
function conflicts(entries: readonly ForkRoutesEntry[]): string[] {
  const { router } = new Hono();
  for (const route of forkRoutes(server.services, undefined, entries).routes) {
    const path = route.path.replaceAll(/\{.+?\}(?=[/?]|$)/g, "{.+}");
    router.add(route.method, path, [route.handler, route]);
  }
  const found = upstream.flatMap(({ method, path }) =>
    (method === "ALL" ? ["GET", "POST", "PUT", "PATCH", "DELETE"] : [method]).flatMap((asked) =>
      router
        .match(asked, path.replaceAll(/:[^/]+/g, "x"))[0]
        .map(([[, own]]) => `${own.method} ${own.path} takes ${method} ${path}`),
    ),
  );
  // Each handler of an address is a route of its own.
  return [...new Set(found)];
}

const entry = (routes: Hono): ForkRoutesEntry => ({ name: "Test", routes: () => routes });
const answer = async () => new Response("fork");

describe("the addresses of the fork's routes", () => {
  it("are none of upstream's", () => {
    expect(conflicts(FORK_ROUTES)).toEqual([]);
  });

  it("can be made while no service of the fork is available", () => {
    const log: string[] = [];
    const services = { ...server.services, fork: new ForkServices() };
    forkRoutes(services, (line) => log.push(line), FORK_ROUTES);
    expect(log).toEqual([]);
  });

  it("names one that upstream uses, whatever its parameters are called", () => {
    expect(conflicts([entry(new Hono().get("/projects/:name", answer))])).toEqual([
      "GET /projects/:name takes GET /projects/:id",
    ]);
    expect(conflicts([entry(new Hono().patch("/settings", answer))])).toEqual([
      "PATCH /settings takes PATCH /settings",
    ]);
  });

  it("names one that would swallow addresses of upstream", () => {
    expect(conflicts([entry(new Hono().get("/:page", answer))])).toContain(
      "GET /:page takes GET /settings",
    );
    expect(conflicts([entry(new Hono().get("/settings/:part?", answer))])).toEqual([
      "GET /settings/:part? takes GET /settings",
    ]);
    expect(conflicts([entry(new Hono().use("/projects/*", answer))])).toContain(
      "ALL /projects/* takes GET /projects/:id",
    );
    expect(conflicts([entry(new Hono().use(answer))])).toContain("ALL /* takes GET /health");
    const items = "/projects/:id/factory/items";
    expect(conflicts([entry(new Hono().post(`${items}/:path{.+}`, answer))])).toContain(
      `POST ${items}/:path{.+} takes POST ${items}/:itemId/retry`,
    );
  });

  it("names one whose parameter takes only some values", () => {
    expect(conflicts([entry(new Hono().get("/projects/:id{[0-9]{4}}", answer))])).toContain(
      "GET /projects/:id{[0-9]{4}} takes GET /projects/:id",
    );
  });

  it("allows new ones, also below upstream's", () => {
    const own = new Hono()
      .get("/fork-test", answer)
      .get("/fork-test/:id{[0-9]+}", answer)
      .use("/fork-test/*", answer)
      .get("/projects/:projectId{[^/]+}/fork-test", answer)
      // Upstream's `/projects/:id` only gets ids that it made itself.
      .get("/projects/fork-test", answer)
      .delete("/settings", answer);
    expect(conflicts([entry(own)])).toEqual([]);
  });

  it("are none without entries", () => {
    expect(forkRoutes(server.services, undefined, []).routes).toEqual([]);
  });
});
