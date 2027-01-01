import type { ForkClientCalls } from "../fork-api.fork";
import { mockBackupApi } from "./backup.fork";
import { mockGiteaApi } from "./gitea.fork";
import type { MockWorld } from "./world";

/** Fork: the mock's side. Each feature builds its own part of `fork` from `world`. */
export function mockForkApi(world: MockWorld): ForkClientCalls {
  return { ...mockGiteaApi(world), fork: { backups: mockBackupApi() } };
}
