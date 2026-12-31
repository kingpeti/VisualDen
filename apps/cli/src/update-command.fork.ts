import { NO_RELEASES, PRODUCT_NAME } from "@codeden/contracts/identity";
import type { LaunchInfo } from "./launcher";

/**
 * Why `visualden update` can't do anything, or null. Upstream's command would install the official
 * CodeDen, so until VisualDen has releases (#8) only its tests, which bring a registry, get past this.
 */
export function updateRefusal(source: LaunchInfo["source"]): string | null {
  if (source === "source")
    return `You're running ${PRODUCT_NAME} from source: update with \`git pull\`, \`pnpm install\` and \`pnpm build\`.`;
  return process.env.CODEDEN_UPDATE_REGISTRY ? null : NO_RELEASES;
}
