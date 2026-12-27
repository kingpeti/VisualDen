import { useInPageWindow } from "@/lib/page-window";
import { TerminalRunContext } from "@/lib/terminal-run";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";
import { AppShell } from "./app-shell";

/**
 * Fork: the app shell inside `TerminalRunContext`, so code blocks' Run buttons know the bottom
 * terminal drawer exists. Phones, focus mode and the Den's window don't show the drawer (same rule
 * as `AppShell`): a command run there would wait unseen and start when the full app opens.
 */
export function AppShellWithTerminalRun() {
  const viewport = useViewport();
  const focusMode = useLayoutStore((s) => s.focusMode);
  const focused = focusMode && !viewport.drawerNav;
  const isInWindow = useInPageWindow();
  return (
    <TerminalRunContext value={!viewport.phone && !focused && !isInWindow}>
      <AppShell />
    </TerminalRunContext>
  );
}
