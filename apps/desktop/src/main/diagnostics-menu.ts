import { writeFile } from "node:fs/promises";
import { PRODUCT_NAME, SLUG } from "@codeden/contracts/identity";
import { dialog } from "electron";
import type { Diagnostics } from "./diagnostics";

export async function exportDiagnostics(diagnostics: Diagnostics): Promise<void> {
  try {
    const { filePath } = await dialog.showSaveDialog({
      title: "Export Diagnostics",
      defaultPath: `${SLUG}-diagnostics.json`,
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (filePath) await writeFile(filePath, diagnostics.json(), { mode: 0o600 });
  } catch {
    dialog.showErrorBox(
      "Export Diagnostics",
      `${PRODUCT_NAME} could not save the diagnostics file.`,
    );
  }
}
