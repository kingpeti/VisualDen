import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { errorMessage } from "../services/errors";
import type { ForkServiceEntry } from "../services/fork-services.fork";
import { FORK_ROUTES } from "./api.fork";

/** One entry of the list in `api.fork.ts`: a feature's addresses below `/api`. */
export interface ForkRoutesEntry {
  /** The feature's name, for the log. */
  name: string;
  /** The service behind them. While it isn't available, all of them answer 503 with its name. */
  service?: ForkServiceEntry;
  /**
   * Makes the routes, also when the service failed: only a handler may ask for it
   * (`services.fork.get(entry)`), never this function itself.
   */
  routes(services: AppServices): Hono;
}

/**
 * The fork's own routes in one router, mounted under `/api` by `createApi` before upstream's.
 * That order lets `/projects/handoffs` win over upstream's `/projects/:id`, and it is why
 * `fork-addresses.fork.test.ts` refuses an address that upstream or another entry uses.
 */
export function forkRoutes(
  services: AppServices,
  log: (message: string) => void = () => {},
  entries: readonly ForkRoutesEntry[] = FORK_ROUTES,
): Hono {
  const router = new Hono();
  for (const entry of entries) {
    try {
      const feature = entry.routes(services);
      const { service } = entry;
      // Address by address: this router stands at `/`, so `use()` would also guard upstream's.
      if (service)
        for (const { method, path } of feature.routes)
          router.on(method, path, async (_context, next) => {
            services.fork.get(service);
            await next();
          });
      router.route("/", feature);
    } catch (error) {
      log(`fork routes "${entry.name}" could not be made: ${errorMessage(error)}`);
    }
  }
  return router;
}
