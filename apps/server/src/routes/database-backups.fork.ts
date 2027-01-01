import { Hono } from "hono";
import type { AppServices } from "../services/container";
import { DATABASE_BACKUPS } from "../services/database-backups.fork";

/** The list of the database's copies and "Back up now" (#5). A restore is terminal only. */
export function databaseBackupRoutes(services: AppServices) {
  const backups = () => services.fork.get(DATABASE_BACKUPS);
  return new Hono()
    .get("/database-backups", (context) => context.json(backups().list()))
    .post("/database-backups", async (context) => context.json(await backups().backUp("manual")));
}
