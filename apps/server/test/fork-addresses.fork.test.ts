// Fork (Shared hook points): the fork's routes stand before upstream's, so an address that both have
// would silently answer from the fork. This names it, also when upstream takes one at a sync.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { METHODS } from "hono/router";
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
 * Upstream makes the last id in these itself, so a word of the fork in its place takes no address of
 * upstream away. Between two entries it still can: `/projects/all/:report`, `/projects/:id/summary`.
 */
const MADE_IDS = ["/projects/:id", "/projects/:projectId", "/sessions/:id"];

/**
 * `taken` as someone would ask for it: `x` for each parameter, or the word that `own` has there,
 * because it may be one of the parameter's values, as `/providers/codex` for `/providers/:id`.
 */
function asked(taken: string, own: string, madeIds: readonly string[]): string {
  const words = own.split("/");
  const segments = taken.split("/");
  return segments
    .map((segment, index) => {
      if (!segment.startsWith(":")) return segment;
      const word = words[index];
      const isMade = madeIds.includes(segments.slice(0, index + 1).join("/"));
      return !word || /^[:*]/.test(word) || isMade ? "x" : word;
    })
    .join("/");
}

const routesOf = (entries: readonly ForkRoutesEntry[]): RouterRoute[] =>
  forkRoutes(server.services, undefined, entries).routes;

/**
 * The entries' addresses that take one of `taken` away, as `GET /a/:b takes GET /a/c`. Hono's own
 * router says which. An address that takes only some values, as `:id{[0-9]+}`, counts as taking all.
 */
function conflicts(
  entries: readonly ForkRoutesEntry[],
  taken = upstream,
  madeIds: readonly string[] = MADE_IDS,
): string[] {
  const { router } = new Hono();
  const paths = new Set<string>();
  for (const route of routesOf(entries)) {
    const path = route.path.replaceAll(/\{.+?\}(?=[/?]|$)/g, "{.+}");
    router.add(route.method, path, [route.handler, route]);
    paths.add(path);
  }
  const found = taken.flatMap(({ method, path }) => {
    const methods = method === "ALL" ? METHODS.map((name) => name.toUpperCase()) : [method];
    return [...new Set([...paths].map((own) => asked(path, own, madeIds)))].flatMap((address) =>
      methods.flatMap((name) =>
        router
          .match(name, address)[0]
          .map(([[, own]]) => `${own.method} ${own.path} takes ${method} ${path}`),
      ),
    );
  });
  // Each handler of an address is a route of its own.
  return [...new Set(found)];
}

/** The addresses that an entry takes from another one. */
const shared = (entries: readonly ForkRoutesEntry[]): string[] =>
  entries.flatMap((own) =>
    conflicts([own], routesOf(entries.filter((other) => other !== own)), []),
  );

const entry = (routes: Hono): ForkRoutesEntry => ({ name: "Test", routes: () => routes });
const answer = async () => new Response("fork");

describe("the addresses of the fork's routes", () => {
  it("are none of upstream's", () => {
    expect(conflicts(FORK_ROUTES)).toEqual([]);
  });

  it("belong to one entry each, so one that failed can't answer for another", () => {
    expect(shared(FORK_ROUTES)).toEqual([]);
    const guarded = entry(new Hono().use("/fork-test/*", answer).get("/fork-test/a", answer));
    const sibling = entry(new Hono().get("/fork-test/b", answer));
    expect(shared([guarded, sibling])).toEqual(["ALL /fork-test/* takes GET /fork-test/b"]);
    expect(shared([sibling, entry(new Hono().get("/fork-test/a", answer))])).toEqual([]);
    const summary = entry(new Hono().get("/projects/:id/summary", answer));
    const report = entry(new Hono().get("/projects/all/:report", answer));
    expect(shared([summary, report])).toContain(
      "GET /projects/all/:report takes GET /projects/:id/summary",
    );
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

  it("names a word that may be a value of upstream's parameter", () => {
    const words = new Hono()
      .put("/secrets/elevenlabs.apiKey", answer)
      .post("/setup/login/gh", answer)
      .get("/projects/:id/github/issues/open", answer);
    expect(conflicts([entry(words)])).toEqual([
      "GET /projects/:id/github/issues/open takes GET /projects/:id/github/issues/:number",
      "POST /setup/login/gh takes POST /setup/login/:tool",
      "PUT /secrets/elevenlabs.apiKey takes PUT /secrets/:key",
    ]);
  });

  it("allows new ones, also below upstream's", () => {
    const own = new Hono()
      .get("/fork-test", answer)
      .get("/fork-test/:id{[0-9]+}", answer)
      .use("/fork-test/*", answer)
      .get("/projects/:projectId{[^/]+}/fork-test", answer)
      // In `MADE_IDS`.
      .get("/projects/fork-test", answer)
      .delete("/settings", answer);
    expect(conflicts([entry(own)])).toEqual([]);
  });

  it("are none without entries", () => {
    expect(forkRoutes(server.services, undefined, []).routes).toEqual([]);
  });
});
