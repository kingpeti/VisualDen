import { z } from "zod";
import { Timestamp } from "./common";

/** Why a copy of the database was made. */
export const BackupKind = z.enum(["upgrade", "daily", "manual"]);
export type BackupKind = z.infer<typeof BackupKind>;

export const DatabaseBackup = z.object({
  /** The file's name in the folder of the copies. */
  name: z.string(),
  kind: BackupKind,
  createdAt: Timestamp,
  /** The version that made the copy. */
  version: z.string(),
  lastMigration: z.string(),
  bytes: z.number().int().nonnegative(),
});
export type DatabaseBackup = z.infer<typeof DatabaseBackup>;

export const DatabaseBackups = z.object({ folder: z.string(), backups: z.array(DatabaseBackup) });
export type DatabaseBackups = z.infer<typeof DatabaseBackups>;

/** Local time, "2026-12-31 18:05". */
export function dateText(at: string): string {
  const date = new Date(at);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16).replace("T", " ");
}

/** "308 MB", "1.2 GB". */
export function sizeText(bytes: number): string {
  const megabytes = Math.max(1, Math.round(bytes / 1024 ** 2));
  return megabytes < 1024 ? `${megabytes} MB` : `${(megabytes / 1024).toFixed(1)} GB`;
}

/** Error code of a server that could start from a copy: this, then the copy's name. */
export const RESTORE_OFFER = "restore_database:";
/** Holds the copy's name once the owner said yes. The server takes it out of its environment. */
export const RESTORE_VARIABLE = "VISUALDEN_RESTORE";
