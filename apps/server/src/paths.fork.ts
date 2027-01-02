import { join } from "node:path";
import type { HomePaths } from "./paths";

/** The database of VisualDen's own features (#6), beside upstream's `codeden.db`. */
export const storeFile = ({ home }: HomePaths): string => join(home, "visualden.db");
