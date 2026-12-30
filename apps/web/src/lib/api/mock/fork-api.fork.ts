import type { ForkClientApi } from "../fork-api.fork";
import type { MockWorld } from "./world";

/** Fork: the mock's side of `client.fork`. Each feature builds its own part from `world`. */
export function mockForkApi(_world: MockWorld): ForkClientApi {
  return {};
}
