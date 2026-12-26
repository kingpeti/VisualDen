import { forgeOf, type GitHubRepo, type GithubIssue } from "@codeden/contracts";
import { ServiceError } from "../../errors";
import type { GithubService } from "../../github/github-service";

/**
 * What GitHub itself says, for the steps of the tutorial (§13) that must not go by CodeDen's own
 * copy: a push or a request may have been cut off between the two.
 */
export type OnGithub = Pick<GithubService, "client" | "githubRepo" | "getIssue">;

/** An unknown branch or commit, or a repository that is still empty. */
const NOT_THERE = new Set(["github_not_found", "github_conflict", "github_validation"]);

/** Fork: null for a repository on Gitea, which github.com is never asked about. */
function onGithubItself(github: OnGithub, projectId: string): GitHubRepo | null {
  const repo = github.githubRepo(projectId);
  return forgeOf(repo) === "github" ? repo : null;
}

/** Whether this branch of the project's repository, or this commit's history, has the commit. */
export async function hasCommit(
  github: OnGithub,
  projectId: string,
  { commit, branch }: { commit: string; branch: string },
): Promise<boolean> {
  const at = onGithubItself(github, projectId);
  if (!at) return false;
  const { owner, repo } = at;
  const basehead = `${commit}...${branch}`;
  try {
    const { data } = await github.client.run((o) =>
      o.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead, per_page: 1 }),
    );
    return data.status === "identical" || data.status === "ahead";
  } catch (error) {
    if (error instanceof ServiceError && NOT_THERE.has(error.code)) return false;
    throw error;
  }
}

/** The commit a pull request was merged as; null while it isn't, or when GitHub doesn't say. */
export async function mergeCommit(
  github: OnGithub,
  projectId: string,
  number: number,
): Promise<string | null> {
  const at = onGithubItself(github, projectId);
  if (!at) return null;
  const { owner, repo } = at;
  const { data } = await github.client.run((o) =>
    o.rest.pulls.get({ owner, repo, pull_number: number }),
  );
  return data.merged ? data.merge_commit_sha : null;
}

/** The issue with this mark in its text, among the newest ones there; also kept here from now on. */
export async function markedIssue(
  github: OnGithub,
  projectId: string,
  mark: string,
): Promise<GithubIssue | undefined> {
  const at = onGithubItself(github, projectId);
  if (!at) return undefined;
  const { owner, repo } = at;
  const { data } = await github.client.run((o) =>
    o.rest.issues.listForRepo({ owner, repo, state: "all", sort: "created", per_page: 100 }),
  );
  const found = data.find((i) => !i.pull_request && i.body?.includes(mark));
  return found && github.getIssue(projectId, found.number);
}
