---
files:
  - "apps/*/src/**/*.ts"
  - "apps/*/src/**/*.tsx"
  - "apps/*/src/**/*.css"
  - "packages/*/src/**/*.ts"
  - "packages/*/src/**/*.css"
  - "!**/*.fork.ts"
  - "!**/*.fork.tsx"
  - "!**/*.fork.css"
  - "!apps/web/src/fork.css"
  - "!apps/server/src/services/gitea/**"
---

# Upstream files get the smallest edit

These files are upstream CodeDen's: everything in `src/`, stylesheets included, except the fork's
own files. The fork's own are `*.fork.ts` and `*.fork.tsx` files, `apps/web/src/fork.css`, and
every file inside a fork feature's folder: a folder listed in `FOLDERS` in
`scripts/fork/fork-imports.test.mjs` (such as `apps/server/src/services/gitea`), or a new folder
that the same pull request adds together with its line there. A feature's logic belongs in those
files, so don't hold them to this requirement; the upstream files that hook the folder in still
are. Every line VisualDen changes in them can conflict at the next upstream release, and a
conflict solved wrongly loses a fork feature or breaks upstream's code. The footprint job counts the
changed lines, but not how they are changed: a restructuring that stays within the ledger's numbers
still makes every sync harder. FORK.md rules 1 and 7 set the shape.

A pull request's edit to one of these files breaks the requirement when it:

- **puts a feature's logic into the upstream file** instead of a file of its own (`*.fork.ts`,
  `*.fork.tsx` or a feature folder). The upstream file gets an import plus one call, prop, wrapper
  or list entry (in a stylesheet, one `@import`); a line that changes a value in place is fine
  when that is the whole fix.
- **splits, moves, reorders or renames upstream code**: extracting helpers out of a long upstream
  function, reformatting it, renaming its variables or moving it to another file. If splitting
  can't be avoided, the reason in `scripts/fork/footprint.json` for that file must say where each
  part went. Don't suggest such a refactor either, for example to lower a complexity figure.
- **edits a busy file again** (one in `BUSY` in `scripts/fork/footprint.mjs`, such as
  `services/container.ts`, `routes/api.ts`, `router.tsx` or the CLI's `commands.ts`) where an entry
  in its `*.fork.ts` list would do (see "Shared hook points" in FORK.md), without a reason in the
  ledger that says why an entry can't do it.
- **changes a carried upstream pull request** (its reason in the ledger names
  `leonvanzyl/codeden#<n>`): it must stay identical to upstream's (rule 5).

Not covered: a sync's merge commit, which brings upstream's own changes.

## Incorrect

Extracting the new step handling out of upstream's `runOneShot` into helpers, as two reviews of
pull request #337 suggested, rewrites most of the function and conflicts with any upstream change
to it:

```ts
const { rpc } = await this.connect(exe, signal, fail);      // new helper
const threadId = await this.startThread(rpc, request, race); // new helper
```

## Correct

Pull request #338 put the logic in `packages/providers/src/processes/whole-command.fork.ts` and
changed upstream's `apps/runner/src/process/supervisor.ts` by an import and one call:

```ts
import { wholeCommand } from "@codeden/providers/processes";
// ...
const child = this.spawn(wholeCommand(command), [], {
```
