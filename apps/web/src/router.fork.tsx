import type { AnyRoute } from "@tanstack/react-router";
import type { ForkRow } from "@/components/shell/sidebar/sidebar-rows.fork";

/*
 * Fork: the pages of the fork's own features. `router.tsx` hands over the parent route, because
 * this file can't import it back. A page is one `createRoute` in one of the two lists:
 *
 *   createRoute({
 *     getParentRoute: () => shell,
 *     path: "/dashboard",
 *     ...namedPage("Dashboard"),
 *     component: lazyPage(() => import("@/routes/dashboard.fork"), "DashboardPage"),
 *   }),
 *
 * Written out one by one, never made in a loop, and without a return type: this way the type
 * check knows each address and refuses a link to a page that doesn't exist. The page reads its
 * parameters itself: `useParams({ from: "/shell/projects/$projectId/debt" })`.
 *
 * For the same reason `router.tsx` calls `_addFileChildren`. With `addChildren` the routes that
 * upstream writes inside its lists have the address `any`, and then a link to any page passes.
 * `hook-points.fork.test.tsx` fails the type check in that case.
 */

/** Pages inside the app's frame, with the sidebar. */
export const framedPages = <Shell extends AnyRoute>(_shell: Shell) => [] as const;

/** Pages that fill the window. */
export const windowPages = <Root extends AnyRoute>(_root: Root) => [] as const;

/** The pages' rows in the sidebar, above Inbox. */
export const FORK_ROWS: readonly ForkRow[] = [];
