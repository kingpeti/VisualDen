import { isFactoryMode, isLocalGitProject, type Project, tracksWork } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useClient } from "@/lib/api";

/**
 * Fork (docs/fork/gitea.md): whether a project's page shows the work kept on this computer. A
 * factory's always; after it was switched off, while something is still open, since that has to be
 * closed before the project can go to Gitea.
 */
export function useShowsLocalWork(project: Project): boolean {
  const client = useClient();
  const isLeftOver = isLocalGitProject(project) && !isFactoryMode(project.autonomyMode);
  const prs = useQuery({
    queryKey: ["github", "prs", project.id, "open"],
    queryFn: () => client.github.prs(project.id, "open"),
    enabled: isLeftOver,
  });
  const issues = useQuery({
    queryKey: ["github", "issues", project.id, "open"],
    queryFn: () => client.github.issues(project.id, "open"),
    enabled: isLeftOver,
  });
  if (!isLeftOver) return project.kind === "local" && tracksWork(project);
  return Boolean(prs.data?.prs.length || issues.data?.issues.length);
}
