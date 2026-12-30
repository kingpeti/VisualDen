import type { Fetcher } from "./http";

/**
 * Fork: the client calls of the fork's own features, under `client.fork`. The first feature turns
 * this type into an interface with one field per feature, `missions: MissionsApi`. A field that
 * the real or the mock client then lacks fails the type check.
 */
export type ForkClientApi = Record<string, never>;

/** Fork: the real client's side. Each feature builds its own part from `http`. */
export function httpForkApi(_http: Fetcher): ForkClientApi {
  return {};
}
