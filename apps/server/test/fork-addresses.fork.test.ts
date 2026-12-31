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
let upstream: Address[];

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
  const { routes } = createApi({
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
  });
  // `/*` is only the limit on bodies, which comes before the fork's routes.
  upstream = routes.filter(({ path }) => path !== "/*").map(upstreamAddress);
});

afterAll(async () => {
  await server.close();
  await removeTree(home);
});

interface Address {
  method: string;
  path: string;
  /** What `overlap` compares: `path` up to its first pattern, as `:id{}` for `:id{[0-9]+}/runs`. */
  segments: string[];
}

const address = ({ method, path }: RouterRoute, compared = path): Address => ({
  method,
  path,
  segments: compared.replace(/\{.*/, "{}").split("/"),
});

/** Upstream makes these ids itself, so no word of the fork can be one. */
const MADE_ID = /^\/(projects|sessions)\/:\w+/;

const upstreamAddress = (route: RouterRoute): Address =>
  address(route, route.path.replace(MADE_ID, "/$1/(id)"));

const addressesOf = (entries: readonly ForkRoutesEntry[]): Address[] =>
  forkRoutes(server.services, undefined, entries).routes.map((route) => address(route));

// A pattern counts as taking whatever comes, or nothing: `{.+}` takes a slash too, and reading one
// is Hono's business.
const takesMore = (segment: string) => segment === "*" || segment.includes("{");
const mayBeMissing = (segment: string) => takesMore(segment) || segment.endsWith("?");
const takesAnyWord = (segment: string) => segment.startsWith(":") || takesMore(segment);

type Pair = [readonly string[], readonly string[]];

/** What is left to compare when `left`'s first segment is missing, or takes one and goes on. */
function withoutPairing(left: readonly string[], right: readonly string[]): Pair[] {
  const [first, ...rest] = left;
  if (first === undefined) return [];
  const missing: Pair[] = mayBeMissing(first) ? [[rest, right]] : [];
  const goesOn: Pair[] = takesMore(first) && right.length > 0 ? [[left, right.slice(1)]] : [];
  return [...missing, ...goesOn];
}

/** What is left to compare when the first segments of both stand for the same word. */
function afterPairing([one, ...left]: readonly string[], [other, ...right]: readonly string[]) {
  if (one === undefined || other === undefined) return [];
  const isPair = one === other || [one, other].some(takesAnyWord);
  return isPair ? [[left, right] satisfies Pair] : [];
}

/** Whether one address can match both. */
function overlap(left: readonly string[], right: readonly string[]): boolean {
  if (left.length === 0 && right.length === 0) return true;
  return [
    ...withoutPairing(left, right),
    ...withoutPairing(right, left),
    ...afterPairing(left, right),
  ].some(([one, other]) => overlap(one, other));
}

/** The entries' addresses that take one of `taken` away, as `GET /a/:b takes GET /a/c`. */
function conflicts(entries: readonly ForkRoutesEntry[], taken = upstream): string[] {
  const own = addressesOf(entries);
  const found = taken.flatMap(({ method, path, segments }) =>
    own
      .filter((mine) => mine.method === method || [mine.method, method].includes("ALL"))
      .filter((mine) => overlap(mine.segments, segments))
      .map((mine) => `${mine.method} ${mine.path} takes ${method} ${path}`),
  );
  // Each handler of an address is a route of its own.
  return [...new Set(found)];
}

/** The addresses that an entry takes from a later one. */
const shared = (entries: readonly ForkRoutesEntry[]): string[] =>
  entries.flatMap((own, index) => conflicts([own], addressesOf(entries.slice(index + 1))));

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
    expect(shared([summary, report])).toEqual([
      "GET /projects/:id/summary takes GET /projects/all/:report",
    ]);
    const files = entry(new Hono().get("/fork-test/:path{.+}/a", answer));
    const deep = entry(new Hono().get("/fork-test/b/c/:rest", answer));
    expect(shared([files, deep])).toEqual([
      "GET /fork-test/:path{.+}/a takes GET /fork-test/b/c/:rest",
    ]);
    const nested = entry(new Hono().get("/fork-test/:path{[a-z]{2}/.+}", answer));
    expect(shared([nested, entry(new Hono().get("/fork-test/en/x", answer))])).toHaveLength(1);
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
      .get("/projects/:projectId/fork-test", answer)
      // In the place of an id that upstream makes.
      .get("/projects/fork-test", answer)
      .delete("/settings", answer);
    expect(conflicts([entry(own)])).toEqual([]);
  });

  it("are none without entries", () => {
    expect(forkRoutes(server.services, undefined, []).routes).toEqual([]);
  });
});
