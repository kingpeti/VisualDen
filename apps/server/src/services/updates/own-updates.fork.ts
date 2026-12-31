import type { UpdateStatus } from "@codeden/contracts";
import { NO_RELEASES } from "@codeden/contracts/identity";
import { conflict } from "../errors";
import type { Updates } from "./service";

/**
 * Upstream's updater asks npm for the package `codeden`, installs it into the data folder and
 * starts it, which would turn VisualDen into the official CodeDen. Until VisualDen has releases of
 * its own (#8) this never asks, offers, installs or starts a version.
 *
 * Two keep upstream's updater: the desktop app, which looks in VisualDen's repository
 * (`apps/desktop/electron-builder.fork.mjs`), and upstream's tests, which bring a registry.
 */
export function ownUpdates(updates: Updates, env: NodeJS.ProcessEnv = process.env): Updates {
  if (env.CODEDEN_UPDATE_REGISTRY || updates.snapshot().source === "desktop") return updates;
  // Also hides a version that the official app installed into a folder given with `--home`.
  const snapshot = (): UpdateStatus => ({
    ...updates.snapshot(),
    latest: null,
    updateAvailable: false,
    checkedAt: null,
    error: NO_RELEASES,
    command: "git pull && pnpm install && pnpm build",
    state: "idle",
    target: null,
    progress: null,
    installError: null,
    canRestart: false,
    installed: [],
    rollbackTo: null,
    canRollback: false,
  });
  const refuse = (): never => {
    throw conflict(NO_RELEASES, "no_releases");
  };
  return {
    start: () => {},
    stop: () => updates.stop(),
    onChange: (listener) => updates.onChange(listener),
    status: async () => snapshot(),
    snapshot,
    install: refuse,
    restartNow: refuse,
    rollback: refuse,
    notes: (version) => updates.notes(version),
  };
}
