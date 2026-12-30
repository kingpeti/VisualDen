import { globSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A fork feature in a folder of its own is used from outside through its entry file (index) or
// through a *.fork.ts file, so that a sync touches one line and the feature can change inside.

/**
 * The folders of fork features. A new one has `[]`: only its index. ta1kun's Gitea folder stays as
 * it came, so its list names the files that were imported from outside then.
 */
const FOLDERS = {
  "apps/server/src/services/gitea": ["broker", "cli", "forges", "gt", "remote", "tea", "wiring"],
};

const IMPORT = /(?:\bfrom|\bimport|\bimport\()\s*"([^"]+)"/g;

/** Imports that reach into a fork folder past its entry, as `file -> imported file`. */
function strayImports(file, source, folders) {
  if (/\.fork\.tsx?$/.test(file)) return [];
  const stray = [];
  for (const [, name] of source.matchAll(IMPORT)) {
    const target = name.startsWith("@/")
      ? posix.join("apps/web/src", name.slice(2))
      : posix.join(posix.dirname(file), name);
    for (const [folder, entries] of Object.entries(folders)) {
      if (file.startsWith(`${folder}/`) || !target.startsWith(`${folder}/`)) continue;
      const inner = target.slice(folder.length + 1).replace(/\.[jt]sx?$/, "");
      if (inner !== "index" && !inner.endsWith(".fork") && !entries.includes(inner))
        stray.push(`${file} -> ${target}`);
    }
  }
  return stray;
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
    expect(stray("apps/server/src/a.fork.ts", 'import { b } from "./shop/b";')).toEqual([]);
    expect(stray("apps/web/src/router.tsx", 'import { a } from "@/shop/till";')).toEqual([]);

    const inside = [`${server} -> apps/server/src/shop/cart`];
    expect(stray(server, 'import {\n  a,\n  b,\n} from "../shop/cart";')).toEqual(inside);
    expect(stray(server, 'const cart = await import("../shop/cart");')).toEqual(inside);
    expect(stray(server, 'import "../shop/cart";')).toEqual(inside);
    expect(stray("apps/web/src/router.tsx", 'import { a } from "@/shop/cart";')).toHaveLength(1);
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
