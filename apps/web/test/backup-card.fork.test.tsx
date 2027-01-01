import type { DatabaseBackup } from "@codeden/contracts";
import { fireEvent, screen } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { BackupCard } from "@/components/settings/backup-card.fork";
import { createMockClient } from "@/lib/api/mock";
import { renderWithClient } from "./utils";

const copy = (createdAt: Date, megabytes: number): DatabaseBackup => ({
  name: `${createdAt.getTime()}.db`,
  kind: "daily",
  createdAt: createdAt.toISOString(),
  version: "1.0.0",
  lastMigration: "",
  bytes: megabytes * 1024 ** 2,
});

describe("the card of the database's copies", () => {
  it("sums up the copies and names the folder", async () => {
    const client = createMockClient();
    client.fork.backups.list = async () => ({
      folder: "/data/backups/database",
      backups: [copy(new Date(2026, 11, 31, 18, 5), 1000), copy(new Date(2026, 11, 30), 229)],
    });
    renderWithClient(<BackupCard />, client);
    expect(
      await screen.findByText("2 copies, 1.2 GB. The newest is from 2026-12-31 18:05."),
    ).toBeTruthy();
    expect(screen.getByText(/The copies are in \/data\/backups\/database\./)).toBeTruthy();
  });

  it("copies on a click and shows the new copy", async () => {
    const success = vi.spyOn(toast, "success");
    renderWithClient(<BackupCard />);
    await screen.findByText("No copies yet.");
    fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
    expect(await screen.findByText(/^1 copy, 3 MB\./)).toBeTruthy();
    expect(success).toHaveBeenCalledWith("Database copied");
  });

  it("shows why a copy failed", async () => {
    const failure = vi.spyOn(toast, "error");
    const client = createMockClient();
    client.fork.backups.create = async () => {
      throw new Error("There is no room.");
    };
    renderWithClient(<BackupCard />, client);
    fireEvent.click(await screen.findByRole("button", { name: "Back up now" }));
    await vi.waitFor(() =>
      expect(failure).toHaveBeenCalledWith("The database could not be copied", {
        description: "There is no room.",
      }),
    );
  });
});
