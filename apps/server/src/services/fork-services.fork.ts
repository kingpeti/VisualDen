import type { WsHub } from "../realtime/hub";
import type { AppServices } from "./container";
import { FORK_SERVICES } from "./container.fork";
import { errorMessage, ServiceError } from "./errors";

/**
 * What the server calls on a service of the fork. Both are optional (`object &` allows a class with
 * neither). An error in either is logged with the entry's name and stops nothing else.
 *
 * Nobody catches what a running service does by itself. Its timers, promises and `store.subscribe`
 * listeners have to catch their own errors: a listener that throws fails the upstream code that
 * appended the event.
 */
export type ForkService = object & {
  /** Refuses an async `create`: a promise is no service, and nobody would catch its rejection. */
  then?: never;
  /**
   * Runs once, after upstream's services started and before the server listens. The server doesn't
   * wait for a promise; the service counts as available until it is rejected.
   */
  start?(hub: WsHub): void | Promise<void>;
  /**
   * Runs once, before upstream's services stop and with the database open. The server waits for it
   * without a limit, so a service that waits for running work sets its own. Also runs when `start`
   * failed or hasn't finished, because that may have left a timer; a `start` that waits for
   * something checks afterwards whether `stop` was called.
   */
  stop?(): void | Promise<void>;
};

/** One entry of the list in `container.fork.ts`, and the key that finds its service again. */
export interface ForkServiceEntry<Service extends ForkService = ForkService> {
  /** The feature's name as the user knows it: stands in the log and in the 503 of its routes. */
  name: string;
  /** Makes the service from upstream's, and from those of entries further up (`services.fork`). */
  create(services: AppServices): Service;
}

/** The fork's own services (`AppServices.fork`). Without entries nothing here does anything. */
export class ForkServices {
  /** Every service that was made, in the list's order. */
  private readonly made = new Map<ForkServiceEntry, ForkService>();
  private readonly notStarted = new Set<ForkServiceEntry>();

  constructor(private readonly log: (message: string) => void = () => {}) {}

  /** Makes them, now that upstream's are there, and hands `services` back. */
  create(services: AppServices, entries: readonly ForkServiceEntry[] = FORK_SERVICES): AppServices {
    for (const entry of entries) {
      try {
        this.made.set(entry, entry.create(services));
      } catch (error) {
        this.log(`fork service "${entry.name}" could not be made: ${errorMessage(error)}`);
      }
    }
    return services;
  }

  /** Starts upstream's last service, then the fork's: one line for both in `server.ts`. */
  startAfter(last: { start(): void }, hub: WsHub): void {
    last.start();
    for (const [entry, service] of this.made) void this.startOne(entry, service, hub);
  }

  /** Stops them in reverse order, one after the other. */
  async stop(): Promise<void> {
    for (const [entry, service] of [...this.made].reverse()) {
      try {
        await service.stop?.();
      } catch (error) {
        this.log(`fork service "${entry.name}" failed to stop: ${errorMessage(error)}`);
      }
    }
  }

  /** The service of an entry. Throws a 503 with the entry's name when making or starting it failed. */
  get<Service extends ForkService>(entry: ForkServiceEntry<Service>): Service {
    const service = this.made.get(entry);
    if (!service || this.notStarted.has(entry))
      throw new ServiceError(
        503,
        "feature_unavailable",
        `${entry.name} is not available. The server's log says why.`,
      );
    // The one type assertion here: a Map can't say that `create` put each service under its entry.
    return service as Service;
  }

  private async startOne(entry: ForkServiceEntry, service: ForkService, hub: WsHub): Promise<void> {
    try {
      await service.start?.(hub);
    } catch (error) {
      this.notStarted.add(entry);
      this.log(`fork service "${entry.name}" failed to start: ${errorMessage(error)}`);
    }
  }
}

/**
 * Upstream's services with the place for the fork's. They are made later (`create`), because an
 * upstream service may ask for `services.fork` before that.
 */
export const withForkServices = (
  log: ((message: string) => void) | undefined,
  services: Omit<AppServices, "fork">,
): AppServices => Object.assign(services, { fork: new ForkServices(log) });
