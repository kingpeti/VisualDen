#!/usr/bin/env node
// Checks that every fork-only feature in FORK.md is still wired in, so an upstream sync that
// drops one fails `pnpm test` instead of shipping without it.
//
//   node scripts/fork/check-features.mjs [root]    (root defaults to this checkout)
//
// One entry per feature section of FORK.md, same name. Each anchor is a file and a string that
// must be in it: the feature's own module, and the hook that wires it into an upstream file
// (the part a sync loses first). The call of a list also names the list's file. Prints OK/MISSING
// per feature; exits 1 if any is missing.
// When a sync moves a file, update the anchor and FORK.md in the same pull request.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The lists behind the shared hook points. */
const LISTS = {
  services: "apps/server/src/services/container.fork.ts",
  routes: "apps/server/src/routes/api.fork.ts",
  schemas: "packages/contracts/src/index.fork.ts",
  settings: "packages/contracts/src/settings.fork.ts",
  pages: "apps/web/src/router.fork.tsx",
  tabs: "apps/web/src/components/project/project-header.fork.tsx",
  cards: "apps/web/src/routes/settings.fork.tsx",
  client: "apps/web/src/lib/api/fork-api.fork.ts",
  mock: "apps/web/src/lib/api/mock/fork-api.fork.ts",
  commands: "apps/cli/src/commands.fork.ts",
  server: "apps/server/src/index.fork.ts",
};

/** @type {{ name: string, anchors: [file: string, text: string, list?: string][] }[]} */
export const FEATURES = [
  // VisualDen's own features. Those of ta1kun's fork follow.
  {
    name: "Footprint ledger and import test",
    anchors: [
      [".github/workflows/fork-ci.yml", "node scripts/fork/footprint.mjs"],
      ["scripts/fork/footprint.mjs", "export const BUSY"],
      ["scripts/fork/footprint.json", "apps/server/src/services/container.ts"],
      ["scripts/fork/fork-imports.test.mjs", "const FOLDERS"],
      ["AGENTS.md", "This repository is VisualDen"],
      ["CONTRIBUTING.md", "This repository is VisualDen"],
      ["README.md", "# VisualDen"],
      ["SECURITY.md", "kingpeti/VisualDen/security"],
    ],
  },
  {
    name: "Checks on Windows and macOS",
    anchors: [
      [".github/workflows/fork-ci.yml", "runs-on: windows-latest"],
      [".github/workflows/fork-ci.yml", "runs-on: macos-latest"],
      [".github/workflows/fork-ci.yml", "node scripts/fork/run-tests.mjs"],
      [".github/workflows/fork-ci.yml", "node scripts/fork/smoke-package.mjs"],
      [".github/workflows/macos-retry.yml", "gh run rerun --job"],
      ["scripts/fork/run-tests.mjs", "windows-known-failures.json"],
      ["scripts/fork/smoke-package.mjs", "/api/health"],
      ["scripts/fork/windows-known-failures.json", "["],
    ],
  },
  {
    name: "Key search byte by byte",
    anchors: [
      ["apps/server/src/services/factory/setup-secrets.ts", '{ env: { LC_ALL: "C" } }'],
      ["apps/server/src/services/factory/setup-secrets.ts", "...BYTES,"],
      ["apps/server/src/services/factory/setup-secrets.ts", "commit], BYTES)"],
      ["apps/server/src/services/factory/setup-secrets.ts", "messages, BYTES)"],
    ],
  },
  {
    name: "Arguments of .cmd files arrive unchanged",
    anchors: [
      ["packages/providers/src/util/cmd-file.fork.ts", "export function spawnCmdFile"],
      ["packages/providers/src/util/cmd-file.fork.ts", "if (/[^ !#-\\uffff]/.test(arg)) {"],
      ["packages/providers/src/util/exec.ts", "return spawnCmdFile(cmd.path, args, options);"],
      ["packages/providers/src/util/exec.ts", "? cmdFileArgs(cmd.path, args)"],
    ],
  },
  {
    name: "Shared hook points",
    anchors: [
      ["apps/server/src/services/container.ts", "= withForkServices(opts.log, {", LISTS.services],
      [
        "apps/server/src/services/container.ts",
        "return services.fork.create(services)",
        LISTS.services,
      ],
      [
        "apps/server/src/server.ts",
        "services.fork.startAfter(services.updates, hub)",
        LISTS.services,
      ],
      ["apps/server/src/server.ts", "await services.fork.stop()", LISTS.services],
      ["apps/server/src/routes/api.ts", "forkRoutes(s, ctx.log)", LISTS.routes],
      ["packages/contracts/src/index.ts", 'export * from "./index.fork"', LISTS.schemas],
      ["packages/contracts/src/settings.ts", "fork: ForkSettings.prefault({})", LISTS.settings],
      ["apps/web/src/router.tsx", "rootRoute._addFileChildren([", LISTS.pages],
      ["apps/web/src/router.tsx", "...windowPages(rootRoute)", LISTS.pages],
      ["apps/web/src/router.tsx", "shell._addFileChildren([", LISTS.pages],
      ["apps/web/src/router.tsx", "...framedPages(shell)", LISTS.pages],
      ["apps/web/src/components/shell/sidebar/sidebar.tsx", "<HomeRow ", LISTS.pages],
      ["apps/web/src/components/shell/sidebar/sidebar-rail.tsx", "<HomeRailItem ", LISTS.pages],
      ["apps/web/src/components/project/project-header.tsx", '| "fork"', LISTS.tabs],
      ["apps/web/src/components/project/project-header.tsx", "<ForkTabs ", LISTS.tabs],
      ["apps/web/src/routes/settings.tsx", "{withForkCards(active)}", LISTS.cards],
      ["apps/web/src/lib/api/client.ts", "readonly fork: ForkClientApi", LISTS.client],
      ["apps/web/src/lib/api/http-client.ts", "...httpForkApi(http)", LISTS.client],
      ["apps/web/src/lib/api/mock/index.ts", "...mockForkApi(world)", LISTS.mock],
      ["apps/cli/src/commands.ts", "return forkCommand(positionals, home", LISTS.commands],
      ["apps/server/src/index.ts", 'export * from "./index.fork"', LISTS.server],
      [LISTS.services, "export const FORK_SERVICES"],
      [LISTS.routes, "export const FORK_ROUTES"],
      [LISTS.schemas, 'export * from "./settings.fork"'],
      [LISTS.settings, "export const ForkSettings"],
      [LISTS.pages, "export const FORK_ROWS"],
      [LISTS.tabs, "export const FORK_TABS"],
      [LISTS.cards, "export const FORK_CARDS"],
      [LISTS.client, "export function httpForkApi"],
      [LISTS.mock, "export function mockForkApi"],
      [LISTS.commands, "export const FORK_COMMANDS"],
    ],
  },
  {
    name: "Own identity beside CodeDen",
    anchors: [
      ["packages/contracts/src/identity.fork.ts", 'APP_ID = "com.kingpeti.visualden"'],
      ["packages/contracts/package.json", '"./identity": "./src/identity.fork.ts"'],
      ["packages/contracts/src/desktop.ts", "DEEP_LINK_SCHEME = SLUG"],
      ["apps/server/src/paths.ts", "join(homedir(), DATA_FOLDER)"],
      ["apps/server/src/services/secrets.ts", "service = SLUG"],
      ["apps/server/src/services/container.ts", "ownUpdates(createUpdates(opts))"],
      ["apps/server/src/services/container.ts", "join(userHome, CLONE_FOLDER)"],
      ["apps/server/src/execution/docker/args.ts", "{SLUG}-runner:"],
      [
        "packages/providers/src/policy/codeden-home.ts",
        "known = touchesOtherHome(target, ctx, touchesCodedenCredentials)",
      ],
      ["packages/providers/src/policy/codeden-home.ts", "ctx, touchesCodedenHome)"],
      [
        "packages/providers/src/policy/codeden-search.ts",
        "reachesOtherHome(walk, ctx, walkReaches)",
      ],
      ["packages/providers/src/policy/codeden-search.ts", "ctx, walkReachesHome)"],
      ["apps/cli/src/launcher.ts", "staysHere(entry, input.selfEntry"],
      ["apps/cli/src/launcher.ts", "join(homedir(), DATA_FOLDER)"],
      ["apps/cli/src/main.ts", "showHomeHint(args)"],
      ["apps/cli/src/update-command.ts", "updateRefusal(opts.launch.source)"],
      ["apps/desktop/scripts/package.mjs", "../electron-builder.fork.mjs"],
      ["apps/desktop/src/main/main.ts", "setAppUserModelId(APP_ID)"],
      ["apps/desktop/src/main/args.ts", "join(home, DATA_FOLDER)"],
      ["apps/desktop/src/main/menu.ts", "ownLabels(template)"],
      ["apps/desktop/src/main/tray.ts", "ownLabels(items)"],
      ["apps/desktop/src/main/tray.ts", "ownText(this.view.tooltip)"],
      ["apps/desktop/src/main/window.ts", "title: PRODUCT_NAME"],
      ["apps/desktop/src/main/window.ts", "ownText(bootPage("],
      ["apps/desktop/src/main/window.ts", "ownText(page)"],
      ["apps/desktop/src/main/desktop-app.ts", "{PRODUCT_NAME} could not start its server"],
      ["apps/cli/src/cli.ts", "{SLUG}: "],
      ["apps/server/src/security.ts", "{PRODUCT_NAME} is locked"],
      ["apps/web/src/components/shell/logo.tsx", "MARK_PATH"],
      ["scripts/fork/smoke-package.mjs", "pack-cli.mjs"],
      ["scripts/fork/identity.test.mjs", "const UPSTREAM"],
    ],
  },
  {
    name: "Database backups",
    anchors: [
      ["apps/server/src/server.ts", "await openSafely(openDatabase, paths"],
      ["apps/server/src/db/safe-start.fork.ts", "await settleRestored("],
      ["apps/server/src/db/backup.fork.ts", "quick_check"],
      ["apps/server/src/db/restore.fork.ts", "killSwitch: true"],
      ["apps/server/src/db/restored-cleanup.fork.ts", "stopEverything(settings)"],
      ["apps/server/src/realtime/hub.ts", "isLostCursor(this.store, fromSeq)"],
      [
        "apps/server/src/services/github/sync.ts",
        "silencePoll(this.deps.store, { projectId, state, events, listed })",
      ],
      ["apps/server/src/services/github/sync.ts", "repeatPoll(this.deps.store"],
      ["apps/server/src/services/github/pull-requests.ts", "silenceRead(deps.store, next, events)"],
      ["apps/server/src/services/github/issues.ts", "silenceRead(deps.store, next, events)"],
      [
        "apps/server/src/services/orchestration/orchestration-service.ts",
        "isNoNews(this.deps.db, pr, s, at)",
      ],
      ["apps/desktop/src/main/connection.ts", 'from "./server-process.fork"'],
      [LISTS.server, "restoreCopy"],
      [LISTS.services, "DATABASE_BACKUPS"],
      [LISTS.routes, "databaseBackupRoutes"],
      [LISTS.commands, 'name: "backup"'],
      [LISTS.cards, "BackupCard"],
    ],
  },
  {
    name: "A locked file never counts as empty",
    anchors: [
      ["packages/providers/src/util/retry-fs.fork.ts", "export function retryTransientFs"],
      ["packages/providers/src/index.ts", 'from "./util/retry-fs.fork"'],
      ["apps/server/src/json-file.fork.ts", "export class UnreadableFileError"],
      ["apps/server/src/json-file.ts", "const text = readTextFile(file);"],
      ["apps/server/src/json-file.ts", "renameOver(tmp, file);"],
      ["apps/server/src/user-json-file.ts", "const text = readTextFile(file);"],
      ["apps/server/src/execution/ledger-file.fork.ts", '"runner_usage_unreadable"'],
      ["apps/server/src/execution/limits.ts", 'new LedgerFile(join(home, "runner-usage.json"))'],
      ["apps/server/src/execution/limits.ts", "this.readAgain(kind);"],
      [
        "apps/server/src/execution/limits.ts",
        "if (this.holds([id, backend, running, now])) return;",
      ],
      ["apps/server/src/execution/limits.ts", "this.reload();\n    this.ledger?.refusePaid(kind);"],
      [
        "apps/server/src/execution/limits.ts",
        "observe(records: RunnerRecord[], items: SandboxSummary[]) {\n    this.reload();",
      ],
      [
        "apps/server/src/runner/launcher.ts",
        "orWhileLocked(() => readLiveRunnerLock(opts.lockFile))",
      ],
      ["apps/server/src/services/updates/app-dir.ts", "orWhileLocked(() => pinned(home))"],
      ["apps/server/src/services/updates/app-dir.ts", "pointer = pinned(home);"],
      [
        "apps/server/src/services/updates/last-result.ts",
        "orWhileLocked(() => readJsonFile(file))",
      ],
    ],
  },
  {
    name: "A side job in Codex can't end the runner",
    anchors: [
      ["packages/providers/src/codex/one-shot.ts", "{ cwd: tmpdir(), signal },"],
      ["packages/providers/src/codex/one-shot.ts", "await race(starting);"],
      ["packages/providers/src/codex/one-shot.ts", "=> race(rpc.request(method, params));"],
      ["packages/providers/src/codex/one-shot.ts", "starting.then(({ rpc }) => rpc.close())"],
    ],
  },
  {
    name: "A command with a line break never passes on its first line",
    anchors: [
      ["packages/providers/src/processes/whole-command.fork.ts", "export function wholeCommand("],
      ["packages/providers/src/processes/index.ts", 'from "./whole-command.fork"'],
      ["apps/runner/src/process/supervisor.ts", "this.spawn(wholeCommand(command)"],
      ["apps/server/src/services/preview/guard.ts", "spawn(wholeCommand(order.command)"],
    ],
  },
  {
    name: "A silent Codex can't hold up images",
    anchors: [
      ["packages/providers/src/image/codex-turn.ts", "      cwd,\n      signal,\n    );"],
      [
        "packages/providers/src/image/codex.ts",
        "startAppServer(resolved, handlers, { cwd, signal })",
      ],
      ["packages/providers/src/image/codex.ts", "      stop.signal,"],
      ["packages/providers/src/image/codex.ts", "connecting.then((rpc) =>"],
      ["packages/providers/src/image/codex.ts", "      stop.abort();"],
    ],
  },
  {
    name: "A silent Codex can't hold up forks and history",
    anchors: [
      ["packages/providers/src/codex/short-server.fork.ts", "signal: limit.signal"],
      ["packages/providers/src/codex/fork.ts", 'await startShortServer(\n    "fork",'],
      ["packages/providers/src/codex/history.ts", "await startShortServer(\n    job,"],
    ],
  },
  {
    name: "A provider's program that ignores being stopped doesn't stay",
    anchors: [
      ["packages/providers/src/util/end-tree.fork.ts", 'tell(treeOf(roots, rows), "SIGKILL")'],
      // Not in the test: nobody can choose the id of a new process there.
      ["packages/providers/src/util/end-tree.fork.ts", "row.start === start"],
      ["packages/providers/src/util/exec.ts", "  endTree(child);"],
    ],
  },
  {
    name: "A silent Codex can't lock a session",
    anchors: [
      ["packages/providers/src/codex/start-limits.fork.ts", "signal: stop.signal"],
      ["packages/providers/src/codex/session.ts", "await this.limits.start("],
      ["packages/providers/src/codex/session.ts", "await this.limits.openThread("],
      ["packages/providers/src/codex/session.ts", "this.limits.close();"],
    ],
  },
  {
    name: "The data folder is checked where it comes in",
    anchors: [
      ["packages/contracts/src/data-folder.fork.ts", "export function dataFolder"],
      ["packages/contracts/package.json", '"./data-folder": "./src/data-folder.fork.ts"'],
      ["apps/server/src/paths.ts", "if (explicit !== undefined) return dataFolder(explicit);"],
      ["apps/server/src/paths.ts", "return dataFolder(fromEnv);"],
      ["apps/server/src/paths.ts", "homePaths(dataFolder(home))"],
      [
        "apps/cli/src/launcher.ts",
        "args[i + 1] !== undefined) return dataFolder(args[i + 1] as string);",
      ],
      ["apps/cli/src/launcher.ts", 'return dataFolder(arg.slice("--home=".length));'],
      ["apps/cli/src/launcher.ts", "dataFolder(env.CODEDEN_HOME)"],
      ["apps/runner/src/main.ts", "home: dataFolder(home),"],
      ["apps/desktop/src/main/launch-args.fork.ts", "home: dataFolder(args.home)"],
      ["apps/desktop/src/main/args.ts", 'explicitHome = value() ?? "";'],
      ["apps/desktop/src/main/main.ts", "launchArgs(process.argv.slice(1))"],
      ["scripts/fork/data-folder.test.mjs", "const CALLERS = ["],
      [".github/codeql/extensions/visualden-javascript/codeql-pack.yml", "models/*.model.yml"],
      [
        ".github/codeql/extensions/visualden-javascript/models/data-folder.model.yml",
        "Member[dataFolder].ReturnValue",
      ],
    ],
  },
  // From ta1kun's fork.
  {
    name: "Gitea and Forgejo forge",
    anchors: [
      ["apps/server/src/services/github/forge.ts", "export interface Forge {"],
      ["apps/server/src/services/github/forge.ts", "export function forgeFor("],
      ["apps/server/src/services/gitea/forge.ts", "class GiteaForge implements Forge"],
      ["apps/server/src/services/gitea/wiring.ts", "new GiteaForges("],
      ["apps/server/src/services/container.ts", "giteaWiring(exec)"],
      ["apps/server/src/services/container.ts", "...gitea.projectDeps"],
      ["apps/server/src/services/container.ts", "giteaToken: gitea.giteaToken"],
      ["apps/server/src/routes/gitea.fork.ts", '.get("/gitea/servers"'],
      ["apps/server/src/routes/api.ts", '.route("/", giteaForkRoutes(s))'],
      ["apps/server/src/services/projects/project-service.ts", "withGiteaPick("],
      ["apps/server/src/services/projects/project-service.ts", "withGiteaCloneHint("],
      ["apps/server/src/services/projects/detect.ts", "giteaDetection("],
      ["apps/server/src/services/projects/reconcile.ts", "reconcileGitea("],
      ["apps/server/src/services/setup/checks.ts", "tea: checkTea"],
      ["apps/server/src/services/gitea/broker.ts", "export function sandboxRefusal("],
      ["apps/server/src/services/git-broker.ts", "return giteaCredential(runner, remoteUrl, repo"],
      ["apps/server/src/execution/sandboxes.ts", "sandboxRefusal(project)"],
      ["packages/contracts/src/entities/project.ts", 'z.enum(["github", "gitea"])'],
      ["packages/providers/src/policy/read-only.ts", 'if (name === "gt") return gtDenial(args)'],
      ["packages/providers/src/policy/read-only.ts", 'if (name === "tea") return teaDenial(args)'],
      ["packages/providers/src/policy/read-only-tea.ts", "export function teaDenial("],
      ["apps/web/src/lib/forge-host.ts", "export function cloneUrlFor("],
      ["apps/web/src/lib/api/client.ts", "CodeDenClient extends GiteaClientApi"],
      ["apps/web/src/components/setup/add-project-dialog.tsx", "client.giteaServers()"],
      ["apps/web/src/routes/project.tsx", "<ProjectForge project={project} />"],
      ["apps/web/src/components/project/project-header.tsx", "hostName(project)"],
      ["apps/server/src/services/factory/setup-state.ts", "connectionFor(projectId)"],
      ["apps/server/src/services/factory/setup-guide.ts", 'hostOf(project) === "Gitea"'],
      ["apps/server/src/services/factory/tutorial/facts.ts", 'hostOf(project) === "Gitea"'],
      [
        "apps/server/src/services/factory/tutorial/on-github.ts",
        "onGithubItself(github, projectId)",
      ],
      ["apps/server/src/services/local-work/move.ts", "leaveForGitea(projectId: string)"],
      ["apps/server/src/services/projects/gitea-projects.ts", "kept.leaveForGitea(id)"],
      ["apps/server/src/services/projects/gitea-projects.ts", "await kept.refuseGitea(id)"],
      ["apps/server/src/services/container.ts", "leaveLocalWork: async (projectId) =>"],
      ["apps/server/src/services/local-work/move.ts", "await this.branchOnOrigin(project)"],
      ["apps/server/src/services/local-work/changes.ts", "branch && isLocalWorkUrl(p.url)"],
      ["apps/server/src/services/factory/hold.ts", "if (isForGitea(ctx, item)) return true;"],
      ["apps/server/src/services/factory/wip.ts", "=== null || isForGitea(ctx, item)) continue;"],
      [
        "apps/server/src/services/projects/gitea-projects.ts",
        'if (choice !== "gitea") kept.refuseUnderWay(id)',
      ],
      ["apps/server/src/services/projects/project-service.ts", "this.deps.refuseUnderWay?.(id)"],
      ["apps/server/src/services/container.ts", "refuseUnderWay(factory.ctx, projectId)"],
      ["apps/server/src/services/local-work/items.ts", "export function keptIssue("],
      ["apps/server/src/services/local-work/factory-port.ts", "keptIssue(this.work.rows"],
      ["apps/web/src/routes/project.tsx", "useShowsLocalWork(project)"],
      ["apps/web/src/components/project/project-header.tsx", "useShowsLocalWork(project)"],
      ["apps/web/src/components/den/model/links.ts", "own.origin !== asked.origin"],
      ["apps/web/src/components/den/window/decision.tsx", "On {hostOfUrl(pr.url)}"],
      ["apps/server/src/mcp/tools/pm/sessions.ts", "forgeFor(project.github).issueUrl("],
      ["apps/web/src/components/inbox/inbox-actions.tsx", "hostOfUrl(item.pr.url)"],
      ["apps/web/src/components/github/project-github.tsx", "<LocalRepositoryHint"],
      ["apps/web/src/components/workbench/github-panel.tsx", "<LocalRepositoryHint"],
      ["docs/fork/gitea.md", "## Design (§9 Forges)"],
      ["docs/github.md", "(fork/gitea.md)"],
    ],
  },
  {
    name: "Context meter chip",
    anchors: [
      ["apps/web/src/components/thread/thread-header.tsx", "<SessionContextChip"],
      ["apps/web/src/components/usage/context-chip.tsx", "export function SessionContextChip("],
      ["apps/web/src/lib/context-usage.ts", "export function contextReading("],
      ["apps/web/src/components/thread/thread-view.tsx", "<SessionContextChip"],
      ["apps/web/src/components/workbench/details-panel.tsx", "contextReading(usage)"],
      ["apps/server/src/services/sessions/snapshot.ts", "const usage = row.usage ?? null;"],
    ],
  },
  {
    name: "Alt+Enter inserts a newline",
    anchors: [
      [
        "apps/web/src/components/composer/composer-box.fork.ts",
        "export function insertNewlineOnAltEnter(",
      ],
      ["apps/web/src/components/composer/composer-box.tsx", "!e.shiftKey && !e.altKey"],
      ["apps/web/src/components/composer/composer.tsx", "insertNewlineOnAltEnter("],
      ["apps/web/src/components/orchestration/role-chat.tsx", "insertNewlineOnAltEnter("],
      ["apps/web/src/lib/shortcuts.ts", 'combo: "alt+enter"'],
    ],
  },
  {
    name: "Follow-up chips on one row",
    anchors: [
      ["apps/web/src/components/thread/followup-chips.tsx", "scroll-fade-x"],
      ["apps/web/src/components/thread/followup-chips.tsx", "wheelScrollsSideways"],
      ["apps/web/src/fork.css", "@utility scroll-fade-x"],
      ["apps/web/src/index.css", '@import "./fork.css";'],
      ["apps/web/src/lib/wheel-sideways.ts", "export function wheelToSideways("],
    ],
  },
  {
    name: "Run in terminal",
    anchors: [
      ["apps/web/src/lib/terminal-run.ts", "export const TerminalRunContext"],
      ["apps/web/src/components/shell/app-shell.fork.tsx", "!focused && !isInWindow}"],
      ["apps/web/src/router.tsx", '"@/components/shell/app-shell.fork"'],
      ["apps/web/src/components/thread/shell-code-block.tsx", "export function ShellCodeBlock("],
      ["apps/web/src/components/thread/markdown-renderer.tsx", "renderers: shellRenderers"],
      [
        "apps/web/src/components/workbench/terminal-view.tsx",
        "useTerminalRuns(termRef, runTarget)",
      ],
      ["apps/web/src/components/workbench/terminal-drawer.tsx", "runTarget={active === t}"],
    ],
  },
  {
    name: "New folder hardening",
    anchors: [
      ["apps/server/src/services/files/fs-browser.fork.ts", "accessSync(dir, constants.R_OK)"],
      ["apps/server/src/services/files/fs-browser.ts", "assertListable(parent);"],
      ["packages/contracts/src/api.ts", "charCodeAt(0) === 127"],
    ],
  },
  {
    name: "Clone folder",
    anchors: [
      ["packages/contracts/src/settings.ts", "cloneDir: z.string().min(1).nullable()"],
      ["apps/server/src/services/projects/clone-folder.ts", "export function checkCloneFolder("],
      ["apps/server/src/services/projects/project-service.ts", "cloneParent(source.parentDir"],
      ["apps/server/src/services/container.ts", "cloneDir: () => opts.settings.get()"],
      ["apps/server/src/routes/api.ts", "checkCloneFolder(cloneDir, s.paths.home)"],
      ["apps/web/src/components/setup/clone-into.tsx", "export function CloneInto("],
      ["apps/web/src/components/setup/add-project-dialog.tsx", "<CloneInto"],
      [
        "apps/web/src/components/settings/clone-folder.tsx",
        "export function CloneFolderSettingsSection(",
      ],
      ["apps/web/src/components/settings/sections-core.tsx", "<CloneFolderSettingsSection />"],
    ],
  },
  {
    name: "Agents may run Unrestricted per project",
    anchors: [
      ["packages/contracts/src/settings.ts", "agentsUnrestrictedProjects: z.array("],
      [
        "apps/server/src/services/sessions/permissions.ts",
        "agentsUnrestricted.includes(s.projectId)",
      ],
      [
        "apps/server/src/services/sessions/session-service.ts",
        "settings.autonomy.agentsUnrestrictedProjects,",
      ],
      ["apps/server/src/services/sessions/session-service.ts", "async lowerUnrestricted("],
      [
        "apps/server/src/services/sessions/reconfigure.ts",
        "allowedLevel(session.autonomy, session, agentsUnrestricted)",
      ],
      ["apps/server/src/services/sessions/launcher.ts", "this.deps.agentsUnrestricted?.()"],
      [
        "apps/server/src/services/container.ts",
        "agentsUnrestricted: () => opts.settings.get().autonomy.agentsUnrestrictedProjects",
      ],
      ["apps/server/src/routes/api.ts", ".lowerUnrestricted(turnedOff)"],
      ["apps/server/src/mcp/tools/orchestrator/projects.ts", "patch.autonomy === null &&"],
      [
        "apps/web/src/components/project/agents-unrestricted.tsx",
        "export function AgentsUnrestrictedRow(",
      ],
      [
        "apps/web/src/components/project/project-settings.tsx",
        "<AgentsUnrestrictedRow project={project} />",
      ],
      ["docs/security.md", "**Letting agents run Unrestricted in one project.**"],
    ],
  },
  {
    name: "Inline scripts don't ask about CodeDen's home",
    anchors: [
      ["packages/providers/src/policy/inline-code.ts", "const COMMENT = /^\\/?\\*+\\s/;"],
      ["packages/providers/src/policy/inline-code.ts", 'interpreter(bin) !== "python"'],
      ["packages/providers/src/policy/inline-code.ts", "export function inlineCodeFiles("],
      ["packages/providers/src/policy/codeden-home.ts", "export function besideWorktree("],
      ["packages/providers/src/policy/risk.ts", "besideWorktree(item, here)"],
    ],
  },
  {
    name: "Unrestricted asks about every guard",
    anchors: [
      ["packages/providers/src/policy/deletes.ts", "return mostSevere(found);"],
      ["packages/providers/src/policy/risk.ts", "return mostSevere([verdict, folder ?? SAFE]);"],
      ["packages/providers/src/policy/risk.ts", "of mounts(bin, args)"],
      ["packages/providers/src/policy/codeden-home.ts", "[target, ...braceAlternatives(target)]"],
      ["packages/providers/src/policy/copies.ts", "words: [dest], also }"],
      ["packages/providers/src/policy/codeden-command.ts", "linkTarget(bin, args, ctx)"],
      ["packages/providers/src/policy/variables.ts", "holdsSubstitution(rest, KNOWN_NAME)"],
      ["packages/providers/src/claude/permissions.ts", "this.runTimePaths.refusal("],
      ["packages/providers/src/opencode/policy.ts", "this.runTimePaths.refusal("],
    ],
  },
  {
    name: "SSH keys and AWS credentials ask at every level",
    anchors: [
      ["packages/providers/src/policy/personal-keys.ts", "export function personalKeyCommand("],
      ["packages/providers/src/policy/risk.ts", "personalKeyCommand(cmd, here)) ?? SAFE"],
      ["packages/providers/src/policy/risk.ts", "touchesPersonalKey(source, ctx)"],
      ["packages/providers/src/policy/targets.ts", "touchesPersonalKey(target, ctx)"],
      ["packages/providers/src/claude/tools.ts", "touchesPersonalKey(searched, ctx)"],
      ["packages/providers/src/opencode/policy.ts", "this.folderRisk(dirOf(resource), call)"],
      ["packages/providers/src/policy/shell.ts", "b.fromFile = true;"],
      ["docs/security.md", "**Reading your SSH keys and AWS credentials always asks.**"],
    ],
  },
  {
    name: "Agents edit with their file tool",
    anchors: [
      ["apps/server/src/services/orchestration/prompts.ts", "export const FILE_EDIT_RULE ="],
      ["apps/server/src/services/orchestration/prompts.ts", "FILE_EDIT_RULE}\n- Never start"],
      ["apps/server/src/mcp/prompt.ts", "import { CODEDEN_HOME_RULE, FILE_EDIT_RULE, rolePrompt }"],
      [
        "apps/server/src/services/factory/prompts.ts",
        "import { CODEDEN_HOME_RULE, FILE_EDIT_RULE }",
      ],
      [
        "apps/server/src/services/factory/prompts-scout.ts",
        "import { CODEDEN_HOME_RULE, FILE_EDIT_RULE }",
      ],
    ],
  },
  {
    name: "Esc stops the running turn",
    anchors: [
      ["apps/web/src/lib/shortcuts.ts", '{ id: "stopEsc", combo: "escape"'],
      ["apps/web/src/lib/shortcuts.ts", 'if (part === "escape") return "Esc";'],
      ["apps/web/src/components/composer/composer.tsx", 'const combo = shortcut("stopEsc").combo;'],
      [
        "apps/web/src/components/thread/thread-actions.tsx",
        'formatCombo(shortcut("stopEsc").combo)',
      ],
      [
        "apps/web/src/components/factory-view/scene/use-hover.ts",
        'document.addEventListener("keydown", onKey);',
      ],
    ],
  },
  {
    name: "Clean agent sessions",
    anchors: [
      ["packages/providers/src/claude/clean.ts", "disableAllHooks: true"],
      [
        "packages/providers/src/claude/adapter.ts",
        "await cleanSettings(resolveSettings, opts.cwd)",
      ],
      ["packages/providers/src/claude/session.ts", "cleanSettings: this.config.cleanSettings"],
      ["packages/providers/src/claude/options.ts", "...input.cleanSettings"],
      ["packages/contracts/src/settings.ts", "cleanSessions: z.record(z.string(), z.boolean())"],
      ["apps/server/src/services/sessions/launcher.ts", "{ cleanSession: true }"],
      ["apps/server/src/services/container.ts", "opts.settings.get().cleanSessions"],
      [
        "apps/web/src/components/project/project-settings.tsx",
        "<ProjectCleanSessionsRow project={project} />",
      ],
    ],
  },
  {
    name: "Phone notifications",
    anchors: [
      ["packages/contracts/src/settings.ts", "phone: PhoneNotificationSettings.prefault({})"],
      ["packages/contracts/src/api.ts", '"ntfy.token"'],
      ["apps/server/src/services/container.ts", "phoneNotifications: new PhoneNotifications({"],
      ["apps/server/src/server.ts", "services.phoneNotifications.start();"],
      ["apps/server/src/services/inbox-service.ts", "this.onReopened?.(item)"],
      ["packages/contracts/src/api.ts", '"gotify.token"'],
      ["apps/server/src/services/phone-notifications.ts", '"X-Gotify-Key"'],
      ["apps/server/src/routes/api.ts", '["server", "ntfy.token"]'],
      ["apps/server/src/routes/api.ts", '["gotifyServer", "gotify.token"]'],
      ["apps/server/src/routes/api.ts", '.route("/notifications/phone"'],
      ["apps/web/src/routes/settings.tsx", "<PhoneNotificationSection />"],
    ],
  },
  {
    name: "Projects get the height of the phone menu",
    anchors: [
      ["apps/web/src/components/shell/sidebar/sidebar.tsx", "{drawer && places}"],
      ["apps/web/src/components/shell/sidebar/sidebar.tsx", "<SidebarFooter compact={drawer} />"],
      ["apps/web/src/components/shell/sidebar/project-list.tsx", "useSensor(MouseDragSensor"],
    ],
  },
  {
    name: "The chat stays in view above a phone's keyboard",
    anchors: [
      ["apps/web/index.html", "interactive-widget=resizes-content"],
      [
        "apps/web/src/components/thread/transcript.tsx",
        "if (stick.current) virtualizer.scrollToEnd();",
      ],
      [
        "apps/web/src/components/composer/model-picker/trigger.tsx",
        "export const COMPOSER_TRIGGER_CLASS",
      ],
      [
        "apps/web/src/components/composer/session-options.tsx",
        "className={COMPOSER_TRIGGER_CLASS}",
      ],
      ["apps/web/src/components/composer/draft-options.tsx", "className={COMPOSER_TRIGGER_CLASS}"],
    ],
  },

  {
    name: "The Den forgets an unanswered stop everything",
    anchors: [
      [
        "apps/web/src/components/den/live/stopping.ts",
        "would stop all of them.\n    this.isAboutAll = false;",
      ],
      ["changes/den-stop-asked-factory.md", "section: fixed"],
    ],
  },
  {
    name: "Git's messages in English",
    anchors: [
      ["apps/server/src/services/exec.ts", 'LC_ALL: undefined, LC_MESSAGES: "C"'],
      ["changes/807-git-messages-in-english.md", "section: fixed"],
    ],
  },
  {
    name: "A project opens on its project manager",
    anchors: [
      ["apps/web/src/routes/project.tsx", 'return <Navigate to="/projects/$projectId/pm"'],
      ["apps/web/src/components/project/project-header.tsx", 'search: { tab: "sessions" }'],
      ["apps/web/src/lib/project-pages.ts", "export const projectHome = ("],
      ["apps/web/src/components/shell/sidebar/project-group.tsx", "{...projectHome(project)}"],
      ["apps/web/src/components/composer/composer-box.tsx", "focusToken === mountToken.current"],
    ],
  },
  {
    name: "Pull requests agents open themselves",
    anchors: [
      ["apps/server/src/services/github/sync.ts", "openingSession(this.deps.store, projectId"],
      ["apps/server/src/services/github/follow-up.ts", "endingPr(session, all, pr)"],
      ["apps/server/src/services/github/review-inbox.ts", "linkedLate(events"],
      ["apps/server/src/services/sessions/pr-feedback.ts", "linkedLate(events"],
      ["apps/server/src/services/orchestration/github-notices.ts", "linkedLate(events"],
      ["apps/server/src/services/inbox-service.ts", "opts.quiet || existing"],
      ["packages/providers/src/policy/pull-request-commands.ts", "asGhArgs(bin, words)"],
    ],
  },
];

/** Every feature with the anchors it is missing under `root` (empty when it is intact). */
export function checkFeatures(root) {
  return FEATURES.map(({ name, anchors }) => {
    const missing = [];
    for (const [file, text, list] of anchors) {
      const hint = list ? ` (the call of ${list})` : "";
      let source;
      try {
        source = readFileSync(join(root, file), "utf8");
      } catch {
        missing.push(`${file}: file missing${hint}`);
        continue;
      }
      if (!source.includes(text)) missing.push(`${file}: no ${JSON.stringify(text)}${hint}`);
    }
    return { name, missing };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? fileURLToPath(new URL("../..", import.meta.url)));
  const results = checkFeatures(root);
  for (const { name, missing } of results) {
    console.log(`${missing.length ? "MISSING" : "OK     "} ${name}`);
    for (const line of missing) console.log(`        ${line}`);
  }
  if (results.some((result) => result.missing.length)) {
    console.log("\nA fork feature lost its anchor. See FORK.md: restore it, or update its anchor.");
    // Not process.exit: on Linux a pipe takes stdout asynchronously, and exiting at once cut the
    // list short once it grew past what the pipe took in one go.
    process.exitCode = 1;
  }
}
