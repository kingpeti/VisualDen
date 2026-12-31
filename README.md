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

VisualDen's own work has just begun: so far it can be installed beside CodeDen, keeps checked copies of its database, tests changes on Windows too, and keeps count of how far it moves away from CodeDen. [FORK.md](FORK.md) describes each feature, the rules and how the fork is kept up to date.

## Run it

VisualDen has no release yet, so there is nothing to download. Run it from source. You need [Git](https://git-scm.com/), [Node.js 24.5.0 or newer](https://nodejs.org/), pnpm 10 (`npm install -g pnpm@10`) and at least one coding agent: Claude Code, Codex, OpenCode, Cursor CLI or Antigravity CLI.

```sh
git clone https://github.com/kingpeti/VisualDen.git
cd VisualDen
pnpm install
pnpm build
node apps/cli/dist/cli.js
```

It opens in the browser, on port 4417. Its data is in `~/.visualden`, and new clones go to `~/visualden-projects`. If you started it with `--home ../visualden-data`, as this page said before, your data is still there: keep adding that option, also to `stop`. Only the keys saved in the settings have to be entered once more. Where the app's own texts say `visualden`, type `node apps/cli/dist/cli.js`: the command itself comes with the first release.

To update, stop it with `node apps/cli/dist/cli.js stop` (Ctrl+C leaves the part that runs the agents alive), run `git pull`, `pnpm install` and `pnpm build`, and start it again. It has no releases yet, so it offers no updates by itself. Don't use `npx codeden`: it starts the official CodeDen. There is no `npx visualden`.

## Beside the official CodeDen

Both can be installed and run at the same time. Data, port, links, icon and the keys saved in the settings are separate.

- **To go on with CodeDen's data,** quit CodeDen and run VisualDen's `stop` with `--home` and the full path of the `.codeden` folder, which ends what CodeDen left running. Then make a copy of the folder as a backup, and start VisualDen with the same `--home`. Only do it with a VisualDen that isn't older than that CodeDen, and don't open the folder with CodeDen afterwards: a newer program changes the database. Saved keys have to be entered again.
- **Don't use a copy of `.codeden` as `.visualden`.** The copy names CodeDen's running programs and containers, and each app would stop the other's.
- **One project in both:** its `.codeden/` files and `codeden/...` branches are shared. Its factory and its automations may be on in one of the two only, because both answer to the same issues, and only one of them may work in the project's own folder.
- **Agents:** VisualDen asks before its agents touch CodeDen's data. The official CodeDen doesn't know VisualDen's folder, so it doesn't ask there.
- **`CODEDEN_HOME`** is read by both. Don't set it for the whole system.

## Documentation

The documents in `docs/` come from CodeDen and describe the app that VisualDen builds on. Where they tell you to download or install something, they mean the official CodeDen; where they ask you to open an issue, open it [in VisualDen](https://github.com/kingpeti/VisualDen/issues). Their `~/.codeden`, `codeden` and port 4317 are CodeDen's: in VisualDen it is `~/.visualden`, `node apps/cli/dist/cli.js` and 4417. Taken word for word, steps such as deleting `~/.codeden` hit the official app's data.

- [Getting started](docs/getting-started.md): requirements, projects and the first session
- [Software factory](docs/software-factory.md) and [how its loop works](docs/factory-loop.md)
- [The Den](docs/den.md), [automations](docs/automations.md), [the workbench](docs/workbench.md), [orchestration](docs/orchestration.md)
- [GitHub](docs/github.md), [remote access](docs/remote-access.md), [security](docs/security.md), [troubleshooting](docs/troubleshooting.md)
- [Architecture](docs/architecture.md) and [design](docs/DESIGN.md)

## Contributing and support

Report problems of VisualDen in [its issues](https://github.com/kingpeti/VisualDen/issues), and security problems privately as [SECURITY.md](SECURITY.md) says. Please don't take them to CodeDen's author unless they also happen in the official app. Before you change code, read the rules in [FORK.md](FORK.md), then [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE), as CodeDen. Copyright of the original stays with its author; credits per source are in [FORK.md](FORK.md#credits).
