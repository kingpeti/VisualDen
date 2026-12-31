import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A stand-in for the desktop server whose database is damaged: it refuses with the offer of a
// copy until VISUALDEN_RESTORE names it, and exits half a second later. It also refuses while
// an earlier refused one still runs, and always with a `still-broken` file in the home.
const home = process.argv[process.argv.indexOf("--home") + 1];
const refused = join(home, "refused-pid");

function runs(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const earlierRuns = existsSync(refused) && runs(Number(readFileSync(refused, "utf8")));
if (
  process.env.VISUALDEN_RESTORE === "copy.db" &&
  !earlierRuns &&
  !existsSync(join(home, "still-broken"))
) {
  process.send({
    type: "ready",
    url: "http://127.0.0.1:1",
    port: 1,
    launchUrl: "http://127.0.0.1:1/",
    version: "0.0.0",
  });
  process.on("message", (message) => {
    if (message.type === "shutdown") process.exit(0);
  });
} else {
  writeFileSync(refused, String(process.pid));
  process.send(
    {
      type: "failed",
      code: "restore_database:copy.db",
      message:
        "The database is damaged.\n\nRun this and then start it:\n  restore\nTo start empty, move it.",
    },
    () => setTimeout(() => process.exit(1), 500),
  );
}
