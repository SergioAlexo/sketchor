/**
 * UX-01: a plugin panel is an opaque-origin iframe, so it can't read which language the user picked for Sketchor.
 * The host tells it the way it hands over the theme (`panelTheme.ts`): `window.sketchorLocale` is set in the
 * panel's `<head>`, and a later change arrives as a `sketchorLocale` message, which updates that global and fires a
 * `sketchorlocale` event, so the panel can repaint without reloading and losing its state.
 */
export function panelLocaleHead(locale: string): string {
  const script =
    `window.sketchorLocale=${JSON.stringify(clean(locale))};` +
    "addEventListener('message',function(e){var d=e.data;if(!d||typeof d.sketchorLocale!=='string'||e.source!==parent)return;" +
    "window.sketchorLocale=d.sketchorLocale;dispatchEvent(new Event('sketchorlocale'));});";
  return `<script>${script}</script>`;
}

/** The message the host posts to a live panel when the language changes. */
export function panelLocaleMessage(locale: string): { sketchorLocale: string } {
  return { sketchorLocale: clean(locale) };
}

/** A language tag has only these characters; anything else could close the script. */
const clean = (locale: string) => locale.replace(/[^A-Za-z0-9-]/g, "");
