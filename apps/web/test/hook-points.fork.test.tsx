import { type AnyRoute, createRootRoute, type LinkProps } from "@tanstack/react-router";
import { fireEvent, screen, within } from "@testing-library/react";
import { Flame } from "lucide-react";
import { type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ForkTab, ForkTabs } from "@/components/project/project-tabs.fork";
import { ForkRailRows, type ForkRow, ForkRows } from "@/components/shell/sidebar/sidebar-rows.fork";
import { createHttpClient } from "@/lib/api/http-client";
import { createMockClient } from "@/lib/api/mock";
import { projects } from "@/lib/api/mock/fixtures/world";
import { router } from "@/router";
import { framedPages, windowPages } from "@/router.fork";
import { SettingsPage } from "@/routes/settings";
import { FORK_CARDS } from "@/routes/settings.fork";
import { type ForkCard, ForkCards } from "@/routes/settings-cards.fork";
import { renderWithClient } from "./utils";

/*
 * The fork's lists (FORK.md, "Shared hook points"), each with entries of the test's own.
 * `hook-calls.fork.test.tsx` checks the calls in upstream's files.
 */

/** Fails the type check when links to unknown pages pass again. Then see `router.fork.tsx`. */
export const refusesUnknownPages: "/no-such-page" extends LinkProps["to"] ? false : true = true;

const broken = (): never => {
  throw new Error("broken on purpose");
};

const RailItem = ({ label, children }: { label: string; children: ReactNode }) => (
  <div data-testid="rail-item" title={label}>
    {children}
  </div>
);

const rows: ForkRow[] = [
  { name: "Plain", icon: Flame, to: "/memory" },
  { name: "Busy", icon: Flame, to: "/reports", useBadge: () => 3, useIsShown: () => true },
  { name: "Hidden", icon: Flame, to: "/reports", useIsShown: () => false },
  { name: "Bad condition", icon: Flame, to: "/reports", useIsShown: broken },
  { name: "Bad badge", icon: Flame, to: "/reports", useBadge: broken },
];

const cards: ForkCard[] = [
  { name: "Backup", section: "storage", Card: () => <p>Back up now</p> },
  { name: "Bad card", section: "storage", Card: broken },
  { name: "Elsewhere", section: "general", Card: () => <p>Something else</p> },
];

const sameName: ForkCard[] = [
  { name: "Backup", section: "storage", Card: broken },
  { name: "Backup", section: "general", Card: () => <p>Back up settings</p> },
];

const [project, nextProject] = projects;
if (!project || !nextProject) throw new Error("the mock has fewer than two projects");

const log = vi.spyOn(console, "error");
beforeEach(() => {
  log.mockReset().mockImplementation(() => {});
});
afterEach(() => {
  log.mockReset();
});

/** The entries that the log names. */
const named = () =>
  log.mock.calls
    .map(([text]) => String(text))
    .filter((text) => text.startsWith("VisualDen: "))
    .sort();

describe("rows in the open sidebar", () => {
  it("shows name, number and link, and leaves out a hidden row", async () => {
    renderWithClient(<ForkRows rows={rows} />, undefined, { withRouter: true });
    const plain = await screen.findByRole("link", { name: "Plain" });
    expect(plain.getAttribute("href")).toBe("/memory");
    expect(within(screen.getByRole("link", { name: /^Busy/ })).getByText("3")).toBeTruthy();
    expect(screen.queryByText("Hidden")).toBeNull();
  });

  it("puts a note in place of a row that throws and names it in the log", async () => {
    renderWithClient(<ForkRows rows={rows} />, undefined, { withRouter: true });
    expect(await screen.findByText("Bad condition: not available")).toBeTruthy();
    expect(screen.getByText("Bad badge: not available")).toBeTruthy();
    expect(screen.getAllByRole("link")).toHaveLength(2);
    expect(named()).toEqual([
      "VisualDen: Bad badge: not available.",
      "VisualDen: Bad condition: not available.",
    ]);
  });
});

describe("rows in the narrow sidebar", () => {
  it("draws each row in the item that the sidebar hands over", async () => {
    renderWithClient(<ForkRailRows RailItem={RailItem} rows={rows} />, undefined, {
      withRouter: true,
    });
    expect((await screen.findByRole("link", { name: "Busy, 3" })).textContent).toBe("3");
    expect(screen.getByRole("link", { name: "Plain" }).textContent).toBe("");
    expect(screen.getByRole("img", { name: "Bad condition: not available" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Bad badge: not available" })).toBeTruthy();
    const items = screen.getAllByTestId("rail-item").map((item) => item.title);
    expect(items).toEqual(["Plain", "Busy, 3"]);
  });
});

const TwoProjects = ({ tabs }: { tabs: readonly ForkTab[] }) => {
  const [open, setOpen] = useState(project);
  return (
    <>
      <button type="button" onClick={() => setOpen(nextProject)}>
        Next
      </button>
      <ForkTabs project={open} tabs={tabs} />
    </>
  );
};

describe("tabs of a project", () => {
  const tabs: ForkTab[] = [
    { name: "Vision", to: "/projects/$projectId/vision" },
    {
      name: "Others only",
      to: "/projects/$projectId/vision",
      useIsShown: ({ id }) => id !== project.id,
    },
    { name: "Bad tab", to: "/projects/$projectId/vision", useIsShown: broken },
  ];

  it("links to the project's page, asks the condition and survives a broken one", async () => {
    renderWithClient(<ForkTabs project={project} tabs={tabs} />, undefined, { withRouter: true });
    const tab = await screen.findByRole("link", { name: "Vision" });
    expect(tab.getAttribute("href")).toBe(`/projects/${project.id}/vision`);
    expect(tab.getAttribute("aria-current")).toBeNull();
    expect(screen.queryByText("Others only")).toBeNull();
    expect(screen.getByText("Bad tab: not available")).toBeTruthy();
    expect(named()).toEqual(["VisualDen: Bad tab: not available."]);
  });

  it("asks a condition that failed for one project again for the next", async () => {
    const picky: ForkTab = {
      name: "Picky",
      to: "/projects/$projectId/vision",
      useIsShown: ({ id }) => id !== project.id || broken(),
    };
    renderWithClient(<TwoProjects tabs={[picky]} />, undefined, { withRouter: true });
    expect(await screen.findByText("Picky: not available")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("link", { name: "Picky" })).toBeTruthy();
  });
});

const TwoSections = ({ cards: list }: { cards: readonly ForkCard[] }) => {
  const [section, setSection] = useState("storage");
  return (
    <>
      <button type="button" onClick={() => setSection("general")}>
        Next section
      </button>
      <ForkCards section={section} cards={list} />
    </>
  );
};

describe("cards in the settings", () => {
  it("shows the cards of the open section and survives a broken one", () => {
    renderWithClient(<ForkCards section="storage" cards={cards} />);
    expect(screen.getByText("Back up now")).toBeTruthy();
    expect(screen.queryByText("Something else")).toBeNull();
    expect(screen.getByText("Bad card: not available")).toBeTruthy();
    expect(named()).toEqual(["VisualDen: Bad card: not available."]);
  });

  it("tries a card again in the next section, also when both have the same name", () => {
    renderWithClient(<TwoSections cards={sameName} />);
    expect(screen.getByText("Backup: not available")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next section" }));
    expect(screen.getByText("Back up settings")).toBeTruthy();
  });

  it("names only sections that upstream has", async () => {
    renderWithClient(<SettingsPage section="general" />, undefined, { withRouter: true });
    const picker = await screen.findByTestId<HTMLSelectElement>("settings-section-picker");
    // "desktop" is there only in the desktop app.
    const sections = [...[...picker.options].map((option) => option.value), "desktop"];
    expect(sections).toContain("storage");
    expect(FORK_CARDS.filter((card) => !sections.includes(card.section))).toEqual([]);
  });
});

describe("pages", () => {
  it("open at their own address, so none of the fork's takes one of upstream's", () => {
    // Routes without a path only wrap others: the root and the app's frame.
    const pages = Object.values(router.routesById).filter((route) => "path" in route.options);
    expect(pages.length).toBeGreaterThan(20);
    const taken = pages.filter(({ id, fullPath }) => {
      const address = fullPath.replace(/\{?-?\$[^/]*/g, "x");
      return router.matchRoutes(address, {}).at(-1)?.routeId !== id;
    });
    expect(taken.map((route) => route.fullPath)).toEqual([]);
    // `x` stands for an id. The names of the settings' sections are words, so they stay upstream's.
    const words = pages.filter(({ fullPath }) => /^\/settings\/[^/$]+\/?$/i.test(fullPath));
    expect(words.map((route) => route.fullPath)).toEqual([]);
  });

  it("of the fork have a name for the log", () => {
    const root = createRootRoute();
    const pages: readonly AnyRoute[] = [...framedPages(root), ...windowPages(root)];
    expect(pages.filter((page) => !page.options.onCatch).map((page) => page.fullPath)).toEqual([]);
  });
});

it("gives both clients a place for the fork's calls", () => {
  expect(createHttpClient("http://localhost").fork).toBeDefined();
  expect(createMockClient().fork).toBeDefined();
});
