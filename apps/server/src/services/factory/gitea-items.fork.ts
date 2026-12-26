import { type FactoryItem, isLocalGitProject, isLocalWorkUrl } from "@codeden/contracts";
import { conflict } from "../errors";
import type { FactoryContext } from "./context";
import { legacyCiWait } from "./legacy-ci";
import { recoverable } from "./recover";
import { AFTER_REVERT_DUE } from "./revert";
import { ACTIVE_STAGES } from "./store";
import { ownsTurnRaceFailure } from "./turn-race";

// Fork (Gitea and Forgejo forge, docs/fork/gitea.md): the factory's items when a project is
// disconnected from its Gitea server.

/** Work the loop goes on with by itself, which would then be merged on this computer. */
function isUnderWay(ctx: FactoryContext, item: FactoryItem): boolean {
  if (item.stage === "backlog") return item.source === "revert";
  if (item.stage === "reverted") return Boolean(item.nudges[AFTER_REVERT_DUE]);
  if (item.stage === "failed")
    return recoverable(item) || legacyCiWait(item) || ownsTurnRaceFailure(ctx, item);
  return ACTIVE_STAGES.includes(item.stage);
}

/** Refuses to disconnect a Gitea project while its factory has work under way there. */
export function refuseUnderWay(ctx: FactoryContext, projectId: string): void {
  const project = ctx.projects.get(projectId);
  if (project.kind !== "github" || project.github.forge !== "gitea") return;
  const n = ctx.store.items(projectId).filter((i) => isUnderWay(ctx, i)).length;
  if (n === 0) return;
  const [what, them] = n === 1 ? ["1 item is", "it"] : [`${n} items are`, "them"];
  throw conflict(
    `${what} still under way in the factory for ${project.github.serverUrl}. Let the factory finish ${them} first: switch it on if it is off, resume it if it is paused, and settle what waits for you there. If the server is gone for good, leave the factory on for about half an hour, until what it can't reach has failed, then press Stop now. After that, switch to assisted or manual and disconnect again.`,
    "factory_work_under_way",
  );
}

/**
 * Whether an item is for an issue of the Gitea server its project was disconnected from. It stays
 * in the queue until the project is connected again: built here, it would be merged on this
 * computer. A project that is moving to GitHub, or was disconnected from it, isn't concerned.
 */
export function isForGitea(ctx: FactoryContext, item: FactoryItem): boolean {
  const url = item.issue?.url;
  if (!url || isLocalWorkUrl(url) || url.startsWith("https://github.com/")) return false;
  const project = ctx.projects.get(item.projectId);
  return isLocalGitProject(project) && !(project.kind === "local" && project.pendingGithub);
}
