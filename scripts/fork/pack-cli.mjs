#!/usr/bin/env node
// Packs the command line program as VisualDen's own package. apps/cli/package.json keeps upstream's
// name, because it stands next to the version that every release changes. So this packs a copy with
// VisualDen's name, command and addresses. Run `pnpm build` first.
//
//   node scripts/fork/pack-cli.mjs    (the .tgz goes into the current folder)
//
// Prints npm's JSON about the package. It is installed from the file: nothing is published, and
// the name isn't registered on npm.

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRANCH,
  NPM_PACKAGE,
  REPOSITORY,
  SLUG,
} from "../../packages/contracts/src/identity.fork.ts";

const cli = fileURLToPath(new URL("../../apps/cli", import.meta.url));
const address = `https://github.com/${REPOSITORY}`;

/** The package.json of the copy. Its scripts and workspace packages only work in the checkout. */
export function ownPackageJson({ scripts, devDependencies, ...pkg }) {
  return {
    ...pkg,
    name: NPM_PACKAGE,
    repository: { type: "git", url: `git+${address}.git`, directory: "apps/cli" },
    homepage: address,
    bugs: { url: `${address}/issues` },
    bin: { [SLUG]: "./dist/cli.js" },
  };
}

/** The README that upstream's script made for npm, with its links to files leading here. */
export function ownReadme(readme) {
  return readme
    .replaceAll("https://github.com/leonvanzyl/codeden/blob/main/", `${address}/blob/${BRANCH}/`)
    .replaceAll(
      "https://raw.githubusercontent.com/leonvanzyl/codeden/main/",
      `https://raw.githubusercontent.com/${REPOSITORY}/${BRANCH}/`,
    );
}

/** Runs a command and returns what it printed. npm is a .cmd file on Windows: `shell`. */
function run(command, args, options = {}) {
  const line = options.shell ? [[command, ...args].join(" ")] : [command, args];
  const result = spawnSync(...line, { encoding: "utf8", ...options });
  if (result.status !== 0)
    throw new Error(`${command} failed:\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function pack() {
  if (!existsSync(join(cli, "dist", "cli.js"))) throw new Error("run `pnpm build` first");
  const copy = mkdtempSync(join(tmpdir(), "visualden-pack-"));
  try {
    run(process.execPath, [join(cli, "scripts", "copy-readme.mjs")]);
    cpSync(join(cli, "dist"), join(copy, "dist"), { recursive: true });
    cpSync(join(cli, "LICENSE"), join(copy, "LICENSE"));
    writeFileSync(join(copy, "README.md"), ownReadme(readFileSync(join(cli, "README.md"), "utf8")));
    const pkg = JSON.parse(readFileSync(join(cli, "package.json"), "utf8"));
    writeFileSync(join(copy, "package.json"), `${JSON.stringify(ownPackageJson(pkg), null, 2)}\n`);
    // Packed into the copy and then copied: the folder's name never goes through a shell.
    // npm 12 prints an object with the package's name as the key, older ones a list.
    const packed = Object.values(
      JSON.parse(run("npm", ["pack", "--json"], { cwd: copy, shell: true })),
    );
    cpSync(join(copy, packed[0].filename), packed[0].filename);
    return JSON.stringify(packed);
  } finally {
    rmSync(copy, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url))
  process.stdout.write(pack());
