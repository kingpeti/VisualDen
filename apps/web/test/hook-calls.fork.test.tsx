import { type AnyRoute, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Flame } from "lucide-react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { router } from "@/router";
import { useLayoutStore } from "@/stores/layout";
import { renderWithClient } from "./utils";

/*
 * The calls in upstream's files (FORK.md, "Shared hook points"): the real app, with entries of the
 * test's own in each of the fork's lists. A call that a sync lost fails here.
 */

vi.mock("@/router.fork", async () => {
  const { createRoute } = await import("@tanstack/react-router");
  const { namedPage } = await import("@/components/common/fork-entry.fork");
  const { ProjectHeader } = await import("@/components/project/project-header");
  const { useSnapshot } = await import("@/lib/queries");

  function DebtPage() {
    const project = useSnapshot().data?.projects.find(({ id }) => id === "p-notes");
    return project ? <ProjectHeader project={project} section="fork" /> : null;
  }
  const page = (parent: AnyRoute, path: string, name: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => parent, path, ...namedPage(name), component });

  return {
    framedPages: (shell: AnyRoute) => [
      page(shell, "/try-board", "Board", () => <p>The board</p>),
      page(shell, "/try-broken", "Broken", () => {
        throw new Error("broken on purpose");
      }),
      page(shell, "/try-gone", "Gone", () => {
        throw new Error("Failed to fetch dynamically imported module: gone.js");
      }),
      page(shell, "/projects/$projectId/try-debt", "Debt", DebtPage),
      page(shell, "/projects/$projectId/try-debt/$item", "Debt item", DebtPage),
    ],
    windowPages: (root: AnyRoute) => [page(root, "/try-wall", "Wall", () => <p>The wall</p>)],
    FORK_ROWS: [{ name: "Board", icon: Flame, to: "/try-board", useBadge: () => 2 }],
  };
});
vi.mock("@/components/project/project-header.fork", () => ({
  FORK_TABS: [{ name: "Debt", to: "/projects/$projectId/try-debt" }],
}));
vi.mock("@/routes/settings.fork", () => ({
  FORK_CARDS: [{ name: "Backup", section: "about", Card: () => <p>Back up now</p> }],
}));

/** Opens the app, then the address: the router is one for all tests and starts on the last page. */
function open(address: string) {
  const app = renderWithClient(<RouterProvider router={router} />);
  act(() => router.history.push(address));
  return app;
}

/** The links to Home, the test's page and Inbox, in their order on the screen. */
const places = (area: HTMLElement) =>
  [...area.querySelectorAll("a")]
    .map((link) => link.getAttribute("href") ?? "")
    .filter((href) => ["/", "/try-board", "/inbox"].includes(href));

afterEach(() => {
  useLayoutStore.setState({ sidebarCollapsed: false });
  vi.restoreAllMocks();
});

describe("a page of the fork", () => {
  it("opens inside the frame, with its row above Inbox", async () => {
    open("/try-board");
    expect(await screen.findByText("The board")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(places(nav)).toEqual(["/", "/try-board", "/inbox"]);
    const row = within(nav).getByRole("link", { name: /^Board/ });
    expect(row.getAttribute("aria-current")).toBe("page");
  });

  it("has its row in the narrow sidebar", async () => {
    useLayoutStore.setState({ sidebarCollapsed: true });
    open("/try-board");
    const row = await screen.findByRole("link", { name: "Board, 2" });
    const isMarked = () => row.parentElement?.classList.contains("bg-sidebar-accent");
    expect(isMarked()).toBe(true);
    expect(places(document.body)).toEqual(["/", "/try-board", "/inbox"]);
    act(() => router.history.push("/inbox"));
    await waitFor(() => expect(isMarked()).toBe(false));
  });

  it("has its row in the phone's menu", async () => {
    const { matchMedia } = window;
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(matchMedia(query), { matches: /max-width|coarse/.test(query) }),
    );
    open("/inbox");
    fireEvent.click(await screen.findByTestId("mobile-nav-button"));
    const menu = await screen.findByTestId("mobile-nav");
    fireEvent.click(within(menu).getByRole("link", { name: /^Board/ }));
    expect(await screen.findByText("The board")).toBeTruthy();
  });

  it("can fill the window", async () => {
    open("/try-wall");
    expect(await screen.findByText("The wall")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });

  it("keeps a failure to itself, and the log names it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    open("/try-broken");
    expect((await screen.findByRole("alert")).textContent).toContain("Broken: not available");
    expect(screen.getByRole("navigation", { name: "Main" })).toBeTruthy();
    expect(log).toHaveBeenCalledWith("VisualDen: Broken: not available.", expect.any(Error));
  });

  it("asks for a reload when its code is gone after an update, like upstream's pages", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("here"));
    open("/try-gone");
    expect(await screen.findByRole("button", { name: "Reload" })).toBeTruthy();
    expect(log).not.toHaveBeenCalledWith("VisualDen: Gone: not available.", expect.anything());
  });
});

it("shows a project's tab before Settings, marked on its page and on those below it", async () => {
  for (const address of ["/projects/p-notes/try-debt", "/projects/p-notes/try-debt/7"]) {
    const app = open(address);
    const sections = await screen.findByRole("navigation", { name: /sections$/ });
    const tabs = within(sections).getAllByRole("link");
    expect(tabs.slice(-2).map((tab) => tab.textContent?.trim())).toEqual(["Debt", "Settings"]);
    const marked = tabs.filter((tab) => tab.getAttribute("aria-current") === "page");
    expect(marked, address).toEqual([tabs.at(-2)]);
    app.unmount();
  }
});

it("shows a card at the end of a settings section", async () => {
  open("/settings/about");
  const card = await screen.findByText("Back up now");
  const about = screen.getByRole("heading", { name: "About" });
  expect(about.compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
});
