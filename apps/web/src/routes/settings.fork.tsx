import { BackupCard } from "@/components/settings/backup-card.fork";
import type { ForkCard } from "./settings-cards.fork";

/** Fork: the fork's own cards in upstream's settings sections. Only entries stand here. */
export const FORK_CARDS: readonly ForkCard[] = [
  { name: "Database backups", section: "storage", Card: BackupCard },
];
