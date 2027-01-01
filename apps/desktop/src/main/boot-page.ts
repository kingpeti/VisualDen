import { MARK_COLOR, MARK_PATH } from "@codeden/contracts/identity";

/** The window's background in each theme, the same as the UI's (`apps/web/index.html`). */
export const BOOT_BACKGROUND = { dark: "#1a1d23", light: "#f9fafb" } as const;

/**
 * The page the window shows from the moment it opens until the server's UI loads: the mark on
 * the UI's background, then "Starting CodeDen…" when it takes a moment. The UI's own loading
 * screen (`index.html`) looks the same, so the hand-over doesn't flash.
 */
export function bootPage(dark: boolean): string {
  const background = dark ? BOOT_BACKGROUND.dark : BOOT_BACKGROUND.light;
  const text = dark ? "#8b909a" : "#6b7280";
  const tile = dark ? "rgba(255,255,255,0.06)" : "rgba(15,17,21,0.06)";
  return `<!doctype html><html><head><meta charset="utf-8"><title>CodeDen</title><style>
html,body{margin:0;height:100%;background:${background};color-scheme:${dark ? "dark" : "light"}}
body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:${text};cursor:default;user-select:none}
svg{width:44px;height:44px;animation:pulse 1.6s ease-in-out infinite}
p{margin:0;opacity:0;animation:show .3s ease-out .4s forwards}
@keyframes pulse{50%{opacity:.55}}@keyframes show{to{opacity:1}}
@media (prefers-reduced-motion:reduce){svg{animation:none}}
</style></head><body role="status" aria-label="Starting CodeDen">
<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="8" fill="${tile}"/>
<path fill="${MARK_COLOR}" fill-rule="evenodd" d="${MARK_PATH}"/></svg>
<p>Starting CodeDen…</p></body></html>`;
}
