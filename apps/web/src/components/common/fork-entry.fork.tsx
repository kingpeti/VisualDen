import { CatchBoundary, type ErrorRouteComponent, Link } from "@tanstack/react-router";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/common/bits";
import { ReloadPrompt } from "@/components/common/lazy-component";
import { Button } from "@/components/ui/button";
import { isChunkLoadError } from "@/lib/chunk-error";

/** Fork: what stands in the place of a list entry that failed. */
export const notAvailable = (name: string): string => `${name}: not available`;

/** React's own message names a component; this one names the entry. */
function logFailure(name: string, error: unknown): void {
  console.error(`VisualDen: ${notAvailable(name)}.`, error);
}

/**
 * Fork: one entry of a list. When it throws, `fallback` takes its place and the entry is named in
 * the log; the other entries and the page around them go on.
 */
export function ForkEntry({
  name,
  fallback,
  children,
}: {
  name: string;
  fallback: ReactNode;
  children: ReactNode;
}): ReactNode {
  return (
    <CatchBoundary
      getResetKey={() => name}
      errorComponent={() => fallback}
      onCatch={(error) => logFailure(name, error)}
    >
      {children}
    </CatchBoundary>
  );
}

function PageNotAvailable({ name }: { name: string }) {
  return (
    <div role="alert" className="grid h-full min-h-0 flex-1 place-content-center">
      <EmptyState
        icon={<AlertTriangle />}
        title={notAvailable(name)}
        action={
          <Button variant="outline" size="sm" asChild>
            <Link to="/">Home</Link>
          </Button>
        }
      >
        This page stopped with an error. The browser's console has the details.
      </EmptyState>
    </div>
  );
}

/**
 * Fork: options for a page's route, which keep a failure on that page. Code that couldn't be
 * fetched gets the same prompt as on upstream's pages.
 */
export function namedPage(name: string): {
  errorComponent: ErrorRouteComponent;
  onCatch: (error: unknown) => void;
} {
  return {
    errorComponent: ({ error }) =>
      isChunkLoadError(error) ? <ReloadPrompt /> : <PageNotAvailable name={name} />,
    onCatch: (error) => {
      if (!isChunkLoadError(error)) logFailure(name, error);
    },
  };
}
