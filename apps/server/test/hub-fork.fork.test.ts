// Fork (#6): the live message on the real socket, also to a window that has not subscribed.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UiServerMessage } from "@codeden/contracts";
import { afterEach, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import type { WsHub } from "../src/realtime/hub";
import type { ForkServiceEntry } from "../src/services/fork-services.fork";
import { removeTree } from "./support/remove-tree";
import { TestWsClient } from "./support/ws-client";

const lists = vi.hoisted((): { services: ForkServiceEntry[] } => ({ services: [] }));
vi.mock("../src/services/container.fork", () => ({ FORK_SERVICES: lists.services }));
vi.mock("../src/routes/api.fork", () => ({ FORK_ROUTES: [] }));

let server: RunningServer | undefined;
let home = "";
afterEach(async () => {
  await server?.close();
  await removeTree(home);
});

it("reaches every window, leaves the log alone and passes the contract", async () => {
  home = mkdtempSync(join(tmpdir(), "visualden-hub-fork-"));
  let hub: WsHub | undefined;
  lists.services.push({
    name: "Store",
    create: () => ({
      start(given: WsHub) {
        hub = given;
      },
    }),
  });
  server = await startServer({
    port: 0,
    dataDir: join(home, "data"),
    token: "t".repeat(64),
    runner: false,
    secrets: "memory",
    checkSetupOnStart: false,
    userHome: join(home, "user"),
  });
  const [subscribed, silent] = await Promise.all([
    TestWsClient.connect(server.url, "t".repeat(64)),
    TestWsClient.connect(server.url, "t".repeat(64)),
  ]);
  subscribed.send({ type: "subscribe", fromSeq: 0, sessionIds: ["some-session"] });
  subscribed.send({ type: "ping", id: "subscribed" });
  await subscribed.waitFor((candidate) => candidate.type === "pong");
  const head = server.store.headSeq();
  hub?.broadcastFork("groups");
  for (const client of [subscribed, silent]) {
    const message = await client.waitFor((candidate) => candidate.type === "fork");
    expect(UiServerMessage.parse(message)).toEqual({ type: "fork", feature: "groups" });
  }
  expect(server.store.headSeq()).toBe(head);
});
