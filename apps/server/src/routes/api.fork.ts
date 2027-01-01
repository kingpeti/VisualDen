import { DATABASE_BACKUPS } from "../services/database-backups.fork";
import { databaseBackupRoutes } from "./database-backups.fork";
import type { ForkRoutesEntry } from "./fork-routes.fork";
import { forkStoreRoutes } from "./fork-store.fork";

/** The fork's own routes. Only entries stand here; their addresses begin below `/api`. */
export const FORK_ROUTES: readonly ForkRoutesEntry[] = [
  { name: "Database backups", service: DATABASE_BACKUPS, routes: databaseBackupRoutes },
  // Without `service`: it says why the data can't be used.
  { name: "VisualDen's own data", routes: forkStoreRoutes },
];
