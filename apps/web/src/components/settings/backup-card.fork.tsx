import { dateText, sizeText } from "@codeden/contracts";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { SettingRow, SettingsSection } from "./settings-ui";

const KEY = ["fork", "database-backups"];

/** Fork (#5): the copies of the database, in Settings, Storage & runners. */
export function BackupCard() {
  const client = useClient();
  const queryClient = useQueryClient();
  const copies = useQuery({
    queryKey: KEY,
    queryFn: () => client.fork.backups.list(),
    retry: false,
  });
  const create = useMutation({
    mutationFn: () => client.fork.backups.create(),
    onSuccess: () => {
      toast.success("Database copied");
      return queryClient.invalidateQueries({ queryKey: KEY });
    },
    onError: (error) =>
      toast.error("The database could not be copied", { description: error.message }),
  });
  const backups = copies.data?.backups ?? [];
  const [newest] = backups;
  const total = backups.reduce((sum, copy) => sum + copy.bytes, 0);
  const summary = () => {
    if (copies.error) return copies.error.message;
    if (!copies.data) return "Loading…";
    if (!newest) return "No copies yet.";
    const count = `${backups.length} ${backups.length === 1 ? "copy" : "copies"}`;
    return `${count}, ${sizeText(total)}. The newest is from ${dateText(newest.createdAt)}.`;
  };
  return (
    <SettingsSection
      title="Database backups"
      description={`${PRODUCT_NAME} copies its database before an upgrade changes it, and once a day while it runs.`}
      hint="Kept are the last 3 copies from before an upgrade, the last 7 daily ones and the last 3 made by hand. They don't count towards the workspace budget above."
    >
      <SettingRow label="Copies" help={summary()}>
        <Button
          variant="outline"
          size="sm"
          disabled={create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? "Copying…" : "Back up now"}
        </Button>
      </SettingRow>
      <SettingRow label="Not in the copies" stacked>
        <p className="text-2xs leading-relaxed text-muted-foreground">
          {`Project folders, worktrees, boxes, the runner's folder and the settings file. To go back to a copy, stop ${PRODUCT_NAME} and run "${SLUG} backup restore <name>" in a terminal; "${SLUG} backup list" shows the names. If ${PRODUCT_NAME} doesn't use its usual data folder, add --home "<folder>".`}
          {copies.data && ` The copies are in ${copies.data.folder}.`}
        </p>
      </SettingRow>
    </SettingsSection>
  );
}
