import { type GiteaClientApi, httpGiteaApi } from "./gitea-api.fork";
import type { Fetcher } from "./http";

/**
 * Fork: the client calls of the fork's own features, under `client.fork`. The first feature turns
 * this type into an interface with one field per feature, `missions: MissionsApi`. A field that
 * the real or the mock client then lacks fails the type check.
 */
export type ForkClientApi = Record<string, never>;

/** Fork: what `CodeDenClient` has beyond upstream's calls: ta1kun's for Gitea, and `fork`. */
export type ForkClientCalls = GiteaClientApi & { fork: ForkClientApi };

/** Fork: the real client's side. Each feature builds its own part of `fork` from `http`. */
export function httpForkApi(http: Fetcher): ForkClientCalls {
  return { ...httpGiteaApi(http), fork: {} };
}
