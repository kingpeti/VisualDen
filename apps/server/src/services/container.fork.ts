import type { ForkServiceEntry } from "./fork-services.fork";

/**
 * The fork's own services, made at the end of `createServices` in this order. Only entries stand
 * here; a service that another one uses comes first.
 */
export const FORK_SERVICES: readonly ForkServiceEntry[] = [];
