import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";

/**
 * Upstream's help with VisualDen's name, command and data folder (`CODEDEN_HOME` keeps its name), and
 * without the update that it would offer (#8).
 */
export const ownHelp = (help: string): string =>
  help
    .replaceAll("CodeDen", PRODUCT_NAME)
    .replaceAll("codeden", SLUG)
    .replace(/^( *\w+ update +).*$/m, "$1Say how to update: there are no releases yet");
