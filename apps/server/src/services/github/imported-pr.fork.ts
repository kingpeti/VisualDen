import type { GithubPr, Session } from "@codeden/contracts";
import type { Db } from "../../db/client";
import { isOldNews } from "./pr-origin";
import { GithubStore } from "./store";

/**
 * That `session` opened `pr` wakes nobody: it was long before `at`, or before its project was first
 * read from GitHub (`baseline` in `sync.ts`). That import is silent, and after a restore every
 * project is read for the first time again (#5). As in `isOldNews`, a pull request older than the
 * session is another matter: somebody just put the session on it.
 */
export function isNoNews(db: Db, pr: GithubPr, session: Session, at: string): boolean {
  const { baselineAt } = new GithubStore(db).syncState(pr.projectId);
  const created = Date.parse(pr.createdAt ?? "");
  // Without one of the times it is no: comparing with NaN is false.
  const wasImported =
    created >= Date.parse(session.createdAt) && created <= Date.parse(baselineAt ?? "");
  return wasImported || isOldNews(pr, session, at);
}
