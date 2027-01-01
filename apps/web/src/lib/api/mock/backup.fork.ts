import type { DatabaseBackup } from "@codeden/contracts";
import type { BackupApi } from "../backup-api.fork";

/** Fork (#5): copies that only exist in this tab. As the server, it keeps the last 3 made by hand. */
export function mockBackupApi(): BackupApi {
  const backups: DatabaseBackup[] = [];
  let count = 0;
  return {
    list: async () => ({ folder: "/home/me/backups/database", backups: [...backups] }),
    create: async () => {
      const createdAt = new Date().toISOString();
      const made: DatabaseBackup = {
        name: `manual-${++count}.db`,
        kind: "manual",
        createdAt,
        version: "0.0.0",
        lastMigration: "",
        bytes: 3 * 1024 ** 2,
      };
      backups.unshift(made);
      backups.splice(3);
      return made;
    },
  };
}
