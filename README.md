# VisualDen

**VisualDen is an independent fork of [CodeDen](https://github.com/leonvanzyl/codeden), the desktop and browser app for running AI coding agents side by side.**

It is not the official app and is not run by CodeDen's author. CodeDen is made by leonvanzyl. VisualDen also contains the [fork of ta1kun](https://github.com/ta1kun/codeden) with everything that fork adds. Both use the MIT licence, and so does VisualDen.

The fork stays close to both and takes over their new releases. On top of them it collects useful features of other CodeDen forks and builds its own, above all for checking agents' work, for automation and for showing what happens: in 3D, in 2D, in statistics and in reports. The [issues](https://github.com/kingpeti/VisualDen/issues) are the plan.

![A session in CodeDen: a product page accessibility review, with before and after screenshots beside the changes to the page’s colors](docs/images/session.png)

## What it adds to CodeDen today

From ta1kun's fork, among others:

- projects on Gitea and Forgejo, beside GitHub
- notifications on the phone through ntfy or Gotify
- a command from the chat runs in the terminal with one click
- the context meter in every chat's header, and Esc stops the running turn
- Claude sessions without settings hooks and plugins, per project
- more questions before an agent reaches SSH keys and AWS credentials

VisualDen's own work has just begun: so far it tests changes on Windows too, and keeps count of how far it moves away from CodeDen. [FORK.md](FORK.md) describes each feature, the rules and how the fork is kept up to date.

## Run it

VisualDen has no release yet, so there is nothing to download. Run it from source. You need [Git](https://git-scm.com/), [Node.js 24.5.0 or newer](https://nodejs.org/), pnpm 10 (`npm install -g pnpm@10`) and at least one coding agent: Claude Code, Codex, OpenCode, Cursor CLI or Antigravity CLI.

```sh
git clone https://github.com/kingpeti/VisualDen.git
cd VisualDen
pnpm install
pnpm build
node apps/cli/dist/cli.js --home ../visualden-data --port 4417
```

It opens in the browser. `--home` and `--port` keep it apart from CodeDen: without them it still uses CodeDen's own data folder (`~/.codeden`) and port (4317), so never leave them out on a computer where CodeDen is installed. Keys saved in the settings are the exception: both apps keep them under the same name in the system's keychain, so a change in one changes the other.

To update, stop it with `node apps/cli/dist/cli.js stop --home ../visualden-data` (Ctrl+C leaves the part that runs the agents alive), run `git pull`, `pnpm install` and `pnpm build`, and start it again. The app announces CodeDen's releases, not VisualDen's: such a version comes with `git pull` only after VisualDen has taken it over. Don't use `npx codeden`: it starts the official CodeDen.

## Documentation

The documents in `docs/` come from CodeDen and describe the app that VisualDen builds on. Where they tell you to download or install something, they mean the official CodeDen; where they ask you to open an issue, open it [in VisualDen](https://github.com/kingpeti/VisualDen/issues).

- [Getting started](docs/getting-started.md): requirements, projects and the first session
- [Software factory](docs/software-factory.md) and [how its loop works](docs/factory-loop.md)
- [The Den](docs/den.md), [automations](docs/automations.md), [the workbench](docs/workbench.md), [orchestration](docs/orchestration.md)
- [GitHub](docs/github.md), [remote access](docs/remote-access.md), [security](docs/security.md), [troubleshooting](docs/troubleshooting.md)
- [Architecture](docs/architecture.md) and [design](docs/DESIGN.md)

## Contributing and support

Report problems of VisualDen in [its issues](https://github.com/kingpeti/VisualDen/issues), and security problems privately as [SECURITY.md](SECURITY.md) says. Please don't take them to CodeDen's author unless they also happen in the official app. Before you change code, read the rules in [FORK.md](FORK.md), then [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE), as CodeDen. Copyright of the original stays with its author; credits per source are in [FORK.md](FORK.md#credits).
