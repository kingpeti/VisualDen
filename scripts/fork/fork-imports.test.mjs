import { globSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Code outside a fork feature's folder uses the feature through its entry file (index) or a *.fork.ts
// file in the folder, so that a sync touches one line and the feature can change inside. Tests, which
// stand outside src, may reach inside.

/**
 * The folders of fork features. A new one has `[]`: only its index. ta1kun's Gitea folder stays as
 * it came, so its list names the files that were imported from outside then.
 */
const FOLDERS = {
  "apps/server/src/fork-store": [],
  "apps/server/src/services/gitea": ["broker", "cli", "forges", "gt", "remote", "tea", "wiring"],
};

// A block comment may stand before the name, as Vite's "ignore" mark in a dynamic import.
const IMPORT = /(?:\bfrom|\bimport|\bimport\()\s*(?:\/\*.*?\*\/\s*)?"([^"]+)"/g;

/** The path an import names, from the repository's root. */
const resolveImport = (file, name) =>
  name.startsWith("@/")
    ? posix.join("apps/web/src", name.slice(2))
    : posix.join(posix.dirname(file), name);

/** Whether `target` is a file in `folder` that only the folder itself may import. */
function isPrivate(target, folder, entries) {
  if (!target.startsWith(`${folder}/`)) return false;
  const inner = target.slice(folder.length + 1).replace(/\.[jt]sx?$/, "");
  return !inner.endsWith(".fork") && !["index", ...entries].includes(inner);
}

/** Imports that reach into a fork folder past its entry, as `file -> imported file`. */
function strayImports(file, source, folders) {
  const others = Object.entries(folders).filter(([folder]) => !file.startsWith(`${folder}/`));
  return [...source.matchAll(IMPORT)]
    .map(([, name]) => resolveImport(file, name))
    .filter((target) => others.some(([folder, entries]) => isPrivate(target, folder, entries)))
    .map((target) => `${file} -> ${target}`);
}

describe("imports of fork features", () => {
  const folders = { "apps/server/src/shop": [], "apps/web/src/shop": ["till"] };
  const stray = (file, source) => strayImports(file, source, folders);

  it("allows a folder's entry, its own files and *.fork.ts files, and nothing else", () => {
    const server = "apps/server/src/services/container.ts";
    for (const name of [
      "../shop",
      "../shop/index",
      "../shop/hooks.fork",
      "../shopping/cart",
      "zod",
    ])
      expect(stray(server, `import { a } from "${name}";`)).toEqual([]);
    expect(stray("apps/server/src/shop/a.ts", 'import { b } from "./b";')).toEqual([]);
    expect(stray("apps/web/src/router.tsx", 'import { a } from "@/shop/till";')).toEqual([]);

    const inside = [`${server} -> apps/server/src/shop/cart`];
    expect(stray(server, 'import {\n  a,\n  b,\n} from "../shop/cart";')).toEqual(inside);
    expect(stray(server, 'const cart = await import("../shop/cart");')).toEqual(inside);
    expect(stray(server, 'await import(/* @vite-ignore */ "../shop/cart");')).toEqual(inside);
    expect(stray(server, 'import "../shop/cart";')).toEqual(inside);
    expect(stray("apps/web/src/router.tsx", 'import { a } from "@/shop/cart";')).toHaveLength(1);
    expect(stray("apps/server/src/till.fork.ts", 'import { b } from "./shop/b";')).toHaveLength(1);
  });

  it("finds none in this checkout", () => {
    const root = fileURLToPath(new URL("../..", import.meta.url));
    const files = globSync("{apps,packages}/*/src/**/*.{ts,tsx}", { cwd: root }).map((file) =>
      file.replaceAll("\\", "/"),
    );
    for (const folder of Object.keys(FOLDERS))
      expect(files.some((file) => file.startsWith(`${folder}/`))).toBe(true);
    expect(
      files.flatMap((file) => strayImports(file, readFileSync(join(root, file), "utf8"), FOLDERS)),
    ).toEqual([]);
  });
});
