/**
 * Panel script shared by the first-party panels that speak several languages (RN-52, UX-01). A panel is a sandboxed
 * iframe that cannot import anything, so this is source text to write into its `<script>`, after
 *
 * - `LOCALES`: `{ en: { msg }, uk: { msg }, … }`,
 * - `lang`: the current language code.
 *
 * It defines `autoLang()` (the language Sketchor is set to, else the system's), `tf(text, vars)` (fills `{name}`
 * placeholders; the result is plain text, escape it before it goes into HTML) and `tm(message)`, which translates a
 * finished English message from the plugin. Plugins and packages keep writing English - so reports, saved files and
 * exports never depend on the panel's language - and each English `msg` is the pattern such a message is recognised
 * by: `{n}`, `{n2}` match a number, `[s]` an optional letter, any other name any text. `{reason}`, `{material}` and
 * names with a capital are themselves translated. A message with no pattern stays English.
 */
export const PANEL_MESSAGES_JS = String.raw`
      function autoLang() {
        const system = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
        for (const l of [window.sketchorLocale || ""].concat(Array.from(system))) { const c = String(l).toLowerCase().split("-")[0]; if (Object.hasOwn(LOCALES, c)) return c; }
        return "en";
      }
      /** Fills {name} placeholders. The result is plain text: escape it before it goes into HTML. */
      const tf = (text, vars) => text.replace(/\{(\w+)\}/g, (all, k) => (vars[k] == null ? all : String(vars[k])));
      // Messages arrive from the plugin in finished English; each English pattern in msg becomes a regex that picks its values out.
      const MATCHERS = Object.keys(LOCALES.en.msg).map((key) => {
        const names = [];
        let size = 0;
        const src = LOCALES.en.msg[key].split(/(\{\w+\}|\[s\])/).map((part) => {
          if (part === "[s]") return "s?";
          const m = /^\{(\w+)\}$/.exec(part);
          if (m) { names.push(m[1]); return /^n\d*$/.test(m[1]) ? "(\\d[\\d.,]*)" : "([\\s\\S]+?)"; }
          size += part.length;
          return part.replace(/[$.*+?^{}()|[\]\\]/g, "\\$&");
        }).join("");
        return { key, names, size, re: new RegExp("^" + src + "$") };
      }).sort((a, b) => b.size - a.size);
      function tmWhole(text) {
        for (const m of MATCHERS) {
          const hit = m.re.exec(text);
          if (!hit) continue;
          const vars = {};
          m.names.forEach((n, i) => { vars[n] = n === "reason" || n === "material" || /^[A-Z]/.test(n) ? tm(hit[i + 1]) : hit[i + 1]; });
          return tf(LOCALES[lang].msg[m.key], vars);
        }
        return null;
      }
      /** Translates a message from the plugin: whole, else line by line, else each "name: reason" of a list. Unknown text stays as it is. */
      function tm(msg) {
        const text = String(msg == null ? "" : msg);
        if (lang === "en" || !text) return text;
        const whole = tmWhole(text);
        if (whole !== null) return whole;
        for (const sep of ["\n", "; "]) if (text.indexOf(sep) >= 0) return text.split(sep).map(tm).join(sep);
        for (let i = text.indexOf(": "); i >= 0; i = text.indexOf(": ", i + 1)) {
          const tail = tmWhole(text.slice(i + 2));
          if (tail !== null) return text.slice(0, i + 2) + tail;
        }
        return text;
      }
`;
