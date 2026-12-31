import { Link, type LinkProps } from "@tanstack/react-router";
import { AlertTriangle, type LucideIcon } from "lucide-react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { ForkEntry, notAvailable } from "@/components/common/fork-entry.fork";
import { FORK_ROWS } from "@/router.fork";
import { NavRow, useIsActive } from "./nav-row";

/** Fork: a page's row above Inbox. The list is `FORK_ROWS` in `router.fork.tsx`. */
export interface ForkRow {
  /** The row's text, and the entry's name in the log. */
  name: string;
  icon: LucideIcon;
  /** The page's address. A row has no parameters to fill in. */
  to: Exclude<Extract<LinkProps["to"], `/${string}`>, `${string}$${string}`>;
  /** A hook, called at every render: whether the row shows. Without it, it always does. */
  useIsShown?: () => boolean;
  /** A hook, called at every render: the number on the row. 0 shows none. */
  useBadge?: () => number;
}

type RailItem = ComponentType<{ label: string; active?: boolean; children: ReactNode }>;

const always = () => true;
const none = () => 0;

/** The row's number, or null while the row is hidden. */
function useRow({ useIsShown = always, useBadge = none }: ForkRow): number | null {
  const isShown = useIsShown();
  const badge = useBadge();
  return isShown ? badge : null;
}

function OpenRow({ row }: { row: ForkRow }) {
  const badge = useRow(row);
  if (badge === null) return null;
  return (
    <NavRow href={row.to} link={{ to: row.to }}>
      <row.icon className="size-4 text-muted-foreground" />
      <span className="flex-1 truncate">{row.name}</span>
      {badge > 0 && <span className="text-xs text-muted-foreground tabular-nums">{badge}</span>}
    </NavRow>
  );
}

function NarrowRow({ row, RailItem }: { row: ForkRow; RailItem: RailItem }) {
  const badge = useRow(row);
  const isActive = useIsActive(row.to);
  if (badge === null) return null;
  const label = badge > 0 ? `${row.name}, ${badge}` : row.name;
  return (
    <RailItem label={label} active={isActive}>
      <Link to={row.to} aria-label={label}>
        <row.icon className="size-4" />
        {badge > 0 && (
          <span className="absolute top-0.5 right-0 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-status-waiting px-1 text-[9px] font-bold text-primary-foreground">
            {badge}
          </span>
        )}
      </Link>
    </RailItem>
  );
}

/** Fork: the rows of the fork's pages in the open sidebar, which is the phone's drawer too. */
export function ForkRows({ rows = FORK_ROWS }: { rows?: readonly ForkRow[] }): ReactNode {
  return rows.map((row) => (
    <ForkEntry
      key={row.name}
      name={row.name}
      fallback={
        // The size of `rowBase`, without the hover and focus of a link.
        <div className="flex min-h-[var(--nav-row)] w-full min-w-0 items-center gap-2.5 px-2.5 py-1 text-[13px] text-muted-foreground pointer-coarse:min-h-11">
          <AlertTriangle className="size-4" />
          <span className="flex-1 truncate">{notAvailable(row.name)}</span>
        </div>
      }
    >
      <OpenRow row={row} />
    </ForkEntry>
  ));
}

/** Fork: the same rows in the narrow sidebar, which hands over its private `RailItem`. */
export function ForkRailRows({
  RailItem,
  rows = FORK_ROWS,
}: {
  RailItem: RailItem;
  rows?: readonly ForkRow[];
}): ReactNode {
  return rows.map((row) => (
    <ForkEntry
      key={row.name}
      name={row.name}
      fallback={
        // The size of a `RailItem`, without its hover.
        <div
          title={notAvailable(row.name)}
          className="flex size-9 items-center justify-center text-muted-foreground pointer-coarse:size-10"
        >
          <AlertTriangle role="img" aria-label={notAvailable(row.name)} className="size-4" />
        </div>
      }
    >
      <NarrowRow row={row} RailItem={RailItem} />
    </ForkEntry>
  ));
}

/** Fork: Home's row with the fork's below it, so that `sidebar.tsx` gets no line more. */
export function HomeRow(home: ComponentProps<typeof NavRow>): ReactNode {
  return (
    <>
      <NavRow {...home} />
      <ForkRows />
    </>
  );
}

/** Fork: the same in the narrow sidebar. */
export function HomeRailItem({
  RailItem,
  ...home
}: ComponentProps<RailItem> & { RailItem: RailItem }): ReactNode {
  return (
    <>
      <RailItem {...home} />
      <ForkRailRows RailItem={RailItem} />
    </>
  );
}
