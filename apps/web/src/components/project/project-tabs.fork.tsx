import type { Project } from "@codeden/contracts";
import { type LinkProps, useMatchRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ForkEntry, notAvailable } from "@/components/common/fork-entry.fork";
import { TabLink } from "@/components/common/tab-nav";
import { FORK_TABS } from "./project-header.fork";

/**
 * Fork: a tab of a project, before Settings. The list is `FORK_TABS` in `project-header.fork.tsx`.
 * The tab's page shows `<ProjectHeader project={project} section="fork" />` at its top.
 */
export interface ForkTab {
  /** The tab's text, and the entry's name in the log. */
  name: string;
  /** The address of its page, which `framedPages` in `router.fork.tsx` has. */
  to: Exclude<
    Extract<LinkProps["to"], `/projects/$projectId/${string}`>,
    `/projects/$projectId/${string}$${string}`
  >;
  /** A hook, called at every render: whether the project has the tab. Without it, it does. */
  useIsShown?: (project: Project) => boolean;
}

const always = () => true;

function Tab({ project, tab }: { project: Project; tab: ForkTab }) {
  const { name, to, useIsShown = always } = tab;
  const isShown = useIsShown(project);
  const matchRoute = useMatchRoute();
  if (!isShown) return null;
  const params = { projectId: project.id };
  return (
    <TabLink link={{ to, params }} active={Boolean(matchRoute({ to, params, fuzzy: true }))}>
      {name}
    </TabLink>
  );
}

/** Fork: the fork's tabs in a project's header. */
export function ForkTabs({
  project,
  tabs = FORK_TABS,
}: {
  project: Project;
  tabs?: readonly ForkTab[];
}): ReactNode {
  return tabs.map((tab) => (
    <ForkEntry
      // With the project, so that a condition that failed for one is asked again for the next.
      key={`${project.id} ${tab.name}`}
      name={tab.name}
      fallback={
        <span className="flex h-10 shrink-0 items-center text-[13px] whitespace-nowrap text-muted-foreground pointer-coarse:h-11">
          {notAvailable(tab.name)}
        </span>
      }
    >
      <Tab project={project} tab={tab} />
    </ForkEntry>
  ));
}
