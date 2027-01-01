import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { withForkHelp } from "./fork-commands.fork";

/**
 * Upstream's help with VisualDen's name, command and data folder (`CODEDEN_HOME` keeps its name), and
 * without the update that it would offer (#8), and with the fork's own commands.
 */
export const ownHelp = (help: string): string =>
  withForkHelp(
    help
      .replaceAll("CodeDen", PRODUCT_NAME)
      .replaceAll("codeden", SLUG)
      .replace(/^( *\w+ update +).*$/m, "$1Say how to update: there are no releases yet"),
  );
