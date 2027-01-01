import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NO_RELEASES } from "@codeden/contracts/identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { imageName } from "../src/execution/docker/args";
import { containerNameFor } from "../src/execution/docker/backend";
import { resolveHome } from "../src/paths";
import { KeyringSecretStore } from "../src/services/secrets";
import { ownUpdates } from "../src/services/updates/own-updates.fork";
import { UpdateService, type Updates } from "../src/services/updates/service";

describe("the server's own names", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps its data in ~/.visualden", () => {
    vi.stubEnv("CODEDEN_HOME", undefined);
    expect(resolveHome()).toBe(join(homedir(), ".visualden"));
  });

  it("names images and containers after itself", () => {
    expect(imageName("1.2.3")).toBe("visualden-runner:1.2.3");
    expect(containerNameFor("abc")).toBe("visualden-abc");
  });

  it("has keys of its own in the keychain", async () => {
    const services: string[] = [];
    class Entry {
      constructor(service: string) {
        services.push(service);
      }
      getPassword = async () => null;
      setPassword = async () => {};
      deletePassword = async () => true;
    }
    await new KeyringSecretStore(Entry).get("github.token");
    expect(services).toEqual(["visualden"]);
  });
});

describe("updates without releases of its own (#8)", () => {
  const service = (asked: string[]): Updates =>
    new UpdateService({
      home: mkdtempSync(join(tmpdir(), "fork-updates-")),
      mode: () => "auto",
      registry: "https://registry.npmjs.org",
      current: "0.18.0",
      host: {
        source: "packaged",
        restartCommand: "visualden",
        launcherVersion: "0.18.0",
        restart: () => {},
      },
      fetch: async (address) => {
        asked.push(String(address));
        return Response.json({ latest: "0.19.0" });
      },
      install: async () => {
        asked.push("install");
      },
    });

  it("never asks for, offers or installs CodeDen's versions", async () => {
    const asked: string[] = [];
    const updates = ownUpdates(service(asked), {});
    updates.start();
    expect(await updates.status({ refresh: true })).toMatchObject({
      latest: null,
      updateAvailable: false,
      error: NO_RELEASES,
      canRollback: false,
    });
    for (const act of [
      () => updates.install({ version: "0.19.0" }),
      updates.restartNow,
      updates.rollback,
    ])
      expect(act).toThrow(NO_RELEASES);
    updates.stop();
    expect(asked).toEqual([]);
  });

  it("leaves upstream's updater to its tests, which name a registry on this computer, and to the desktop app", () => {
    const updates = service([]);
    expect(ownUpdates(updates, { CODEDEN_UPDATE_REGISTRY: "http://127.0.0.1:1" })).toBe(updates);
    // One set for the whole computer must not bring the official app in.
    for (const CODEDEN_UPDATE_REGISTRY of [
      "https://registry.npmjs.org",
      "http://127.0.0.1:1@npm.example",
    ])
      expect(ownUpdates(updates, { CODEDEN_UPDATE_REGISTRY }).snapshot().error).toBe(NO_RELEASES);
    const desktop = { ...updates, snapshot: () => ({ source: "desktop" }) } as unknown as Updates;
    expect(ownUpdates(desktop, {})).toBe(desktop);
  });
});
