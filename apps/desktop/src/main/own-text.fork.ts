import { PRODUCT_NAME } from "@codeden/contracts/identity";
import type { MenuItemConstructorOptions } from "electron";

/**
 * Upstream's text with VisualDen's name. Only for text that stands in the code: in a path or an
 * error message the word can be somebody's folder.
 */
export const ownText = (text: string): string => text.replaceAll("CodeDen", PRODUCT_NAME);

/** A finished menu with VisualDen's name in every label, also in those that upstream adds later. */
export function ownLabels(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.map((item) => ({
    ...item,
    ...(item.label ? { label: ownText(item.label) } : {}),
    ...(Array.isArray(item.submenu) ? { submenu: ownLabels(item.submenu) } : {}),
  }));
}
