import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";

/** Upstream's help with VisualDen's name, command and data folder (`CODEDEN_HOME` keeps its name). */
export const ownHelp = (help: string): string =>
  help.replaceAll("CodeDen", PRODUCT_NAME).replaceAll("codeden", SLUG);
