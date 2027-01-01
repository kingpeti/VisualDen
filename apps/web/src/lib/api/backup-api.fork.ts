import { DatabaseBackup, DatabaseBackups } from "@codeden/contracts";
import type { Fetcher } from "./http";

/** Fork (#5): the copies of the database. A restore is terminal only. */
export interface BackupApi {
  list(): Promise<DatabaseBackups>;
  create(): Promise<DatabaseBackup>;
}

export function httpBackupApi({ get, post }: Fetcher): BackupApi {
  return {
    list: () => get("/database-backups", (value) => DatabaseBackups.parse(value)),
    create: () => post("/database-backups", undefined, (value) => DatabaseBackup.parse(value)),
  };
}
