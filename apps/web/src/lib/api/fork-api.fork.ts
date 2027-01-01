import { type BackupApi, httpBackupApi } from "./backup-api.fork";
import { type GiteaClientApi, httpGiteaApi } from "./gitea-api.fork";
import type { Fetcher } from "./http";

/**
 * Fork: the client calls of the fork's own features, under `client.fork`. A field that the real or
 * the mock client lacks fails the type check.
 */
export interface ForkClientApi {
  backups: BackupApi;
}

/** Fork: what `CodeDenClient` has beyond upstream's calls: ta1kun's for Gitea, and `fork`. */
export type ForkClientCalls = GiteaClientApi & { fork: ForkClientApi };

/** Fork: the real client's side. Each feature builds its own part of `fork` from `http`. */
export function httpForkApi(http: Fetcher): ForkClientCalls {
  return { ...httpGiteaApi(http), fork: { backups: httpBackupApi(http) } };
}
