import { homedir } from "node:os";
import { DATA_FOLDER, UPSTREAM_DATA_FOLDER } from "@codeden/contracts/identity";
import { type PathContext, pathApi, samePath } from "./paths";
import { braceAlternatives } from "./secrets";

/**
 * VisualDen and the official CodeDen keep their data in two folders, and an agent of one must not
 * reach the other's: with the install token there it could drive that app and approve its own
 * requests. Upstream's rules know one folder, the session's own (`codedenHome`). They ask here
 * whether the same path touches one of the two default folders as well.
 */

/** Marks a context made here, so that the rules don't ask again for it. */
const ONE_HOME = Symbol("one home");
type OneHome = PathContext & { [ONE_HOME]?: true };

/**
 * `$CODEDEN_HOME` at the start of a path, in the forms and letter cases that `resolvePattern` knows:
 * always the session's own folder, never the other one.
 */
const OWN_HOME = [
  /^(["']?)(?:\$CODEDEN_HOME|\$\{CODEDEN_HOME\})(?=$|[\\/])/,
  /^(["']?)(?:\$env:CODEDEN_HOME|\$\{env:CODEDEN_HOME\}|%CODEDEN_HOME%)(?=$|[\\/])/i,
];

const withOwnHome = (path: string, own: string) =>
  OWN_HOME.reduce(
    (text, variable) => text.replace(variable, (_, quote: string) => quote + own),
    path,
  );

/** The session's context once per other folder; none without a home (upstream's rule is off then). */
function otherHomes(ctx: PathContext): OneHome[] {
  const own = ctx.codedenHome;
  if (!own || (ctx as OneHome)[ONE_HOME]) return [];
  // Not `homeOf`: `HOME` can be a Git Bash path on Windows, and `resolveHome` doesn't use it there.
  const user = ctx.home ?? homedir();
  return [DATA_FOLDER, UPSTREAM_DATA_FOLDER]
    .map((folder) => pathApi(ctx).join(user, folder))
    .filter((home) => !samePath(home, own, ctx))
    .map((home) => ({ ...ctx, codedenHome: home, [ONE_HOME]: true }));
}

/**
 * True when `target` touches another folder, by the rule `touches` that asks; false when that rule is
 * off (no home) or has no path to judge; undefined when the session's own folder decides.
 */
export function touchesOtherHome(
  target: string,
  ctx: PathContext,
  touches: (target: string, ctx: PathContext) => boolean,
): boolean | undefined {
  if (!ctx.codedenHome || !target.trim()) return false;
  const path = withOwnHome(target.trim(), ctx.codedenHome);
  return otherHomes(ctx).some((other) => touches(path, other)) || undefined;
}

/** The root from which `walk` reaches another folder, by the rule `reaches` that asks. */
export function reachesOtherHome<Walk extends { roots: string[] }>(
  walk: Walk,
  ctx: PathContext,
  reaches: (walk: Walk, ctx: PathContext) => string | undefined,
): string | undefined {
  const others = otherHomes(ctx);
  // Without a path a search starts in the current folder, as upstream's rules know.
  return (walk.roots.length > 0 ? walk.roots : ["."]).find((root) => {
    // `{$CODEDEN_HOME/../x,y}`: the variable stands at the start of a path only once they are apart.
    const roots = braceAlternatives(root).map((path) => withOwnHome(path, ctx.codedenHome ?? ""));
    return others.some((other) => reaches({ ...walk, roots }, other) !== undefined);
  });
}
