---
files:
  - "apps/*/src/**/*.ts"
  - "apps/*/src/**/*.tsx"
  - "apps/*/src/**/*.css"
  - "packages/*/src/**/*.ts"
  - "packages/*/src/**/*.css"
  - "**/*.fork.mjs"
---

# A fork change is recorded where a sync looks for it

VisualDen is a fork that merges every upstream CodeDen release. A sync resolves conflicts by hand,
and a change of the fork's that isn't recorded is dropped without anyone noticing: no conflict, no
red test. `scripts/fork/check-features.mjs` and FORK.md are what make a lost feature fail
`pnpm test` and tell the person syncing what to keep (rules 2 and 6 in FORK.md).

So a pull request that changes the app's behavior in shipped code, whether in a `*.fork.*` file or
in an upstream file, does all of these in the same pull request:

1. **FORK.md** has a `###` section under "VisualDen's features" for it (a new one, or the section
   of the feature it extends), with its key files, its tests and a `**Footprint:**` line naming the
   upstream files it edits.
2. **`scripts/fork/check-features.mjs`** has an entry in `FEATURES` under the same name as that
   section. Its anchors cover every edit in an upstream file (the hook, the changed line or call),
   and the feature's own module when it has one (for example its `export function` or
   `export class`). Each entry that wires the feature into a shared fork list (the files in
   `LISTS` in `check-features.mjs`, such as `FORK_COMMANDS`, `FORK_SERVICES` or `FORK_CARDS`; see
   "Shared hook points" in FORK.md) gets an anchor of its own with text specific to the feature,
   such as `[LISTS.commands, 'name: "backup"']`, even when no upstream file changes: the module's
   export and the list's declaration both survive a sync that drops the entry, and the feature
   becomes unreachable. Stylesheets count too: a rule in `apps/web/src/fork.css` is anchored, and
   so is the line in an upstream stylesheet that brings it in (such as `@import "./fork.css";` in
   `index.css`). An anchor must be text that only the fork's version contains: a line that
   upstream's file also has proves nothing after a sync.
3. **A test** exercises the change, named `*.fork.test.ts` or `*.fork.test.tsx` (or `*.test.mjs`
   under `scripts/fork/`), working with the Fake provider where it needs an agent. Rule 2 of
   FORK.md requires it, whatever AGENTS.md says about tests.

When a pull request moves or renames code that an existing anchor names, it updates the anchor and
FORK.md in the same pull request. Report a changed or added anchor that no longer matches the file's
text.

Not covered: a sync's merge commit (it brings upstream's changes, which are not the fork's), and
changes that don't alter behavior, such as comments, formatting or types only.

## Incorrect

Pull request #330 first added a locked-file fix whose checker entry anchored hooks in
`json-file.ts` and `limits.ts`, but not `apps/server/src/json-file.fork.ts`, the module that does the
work, nor the queue and replay of deferred records in `limits.ts`. A sync could drop them and the
check would stay green (excerpt):

```js
{
  name: "A locked file never counts as empty",
  anchors: [
    ["apps/server/src/json-file.ts", "const text = readTextFile(file);"],
    ["apps/server/src/execution/limits.ts", '"runner_usage_unreadable"'],
  ],
},
```

## Correct

Pull request #337 changed `packages/providers/src/codex/one-shot.ts`, added a FORK.md section
"A side job in Codex can't end the runner", `packages/providers/test/codex-one-shot.fork.test.ts`
and an entry that anchors each changed line:

```js
{
  name: "A side job in Codex can't end the runner",
  anchors: [
    ["packages/providers/src/codex/one-shot.ts", "{ cwd: tmpdir(), signal },"],
    ["packages/providers/src/codex/one-shot.ts", "await race(starting);"],
    ["packages/providers/src/codex/one-shot.ts", "=> race(rpc.request(method, params));"],
    ["packages/providers/src/codex/one-shot.ts", "starting.then(({ rpc }) => rpc.close())"],
  ],
},
```
