# WordPress shortcode

`sketchor-view.php` is a one-file plugin that adds a `[sketchor]` shortcode.

**Install:** copy the file to `wp-content/plugins/sketchor-view/sketchor-view.php` and switch on "Sketchor View"
under *Plugins*, or zip the file and use *Plugins → Add New → Upload Plugin*.

```
[sketchor src="/wp-content/uploads/2026/12/bracket.glb"]
[sketchor src="/wp-content/uploads/plate.dxf" motion="draw" theme="light" height="480"]
[sketchor src="https://example.com/plate.dxf" label="Base plate" iframe]
```

- `src` is the file's address: `https://…`, or `/…` for a file on this site.
- `width` and `height` are numbers (pixels) or CSS lengths such as `80%` or `60vh`. Without a height it is 4:3.
- Every attribute in the table of [the embed's README](../README.md#attributes) works, except `cache`. A value the
  viewer would not accept is left out.
- `iframe` uses the iframe endpoint instead of a script on your page. The file is then fetched from the Sketchor
  site, so your server must send CORS headers for it; without `iframe`, files on your own site need none.
- WordPress refuses to upload CAD files by default. Put them on the server by FTP, or allow the types with a
  plugin for that.
- The page loads `sketchor-embed.js` from `sketchor.sergioalexo.com`. To serve it yourself, copy the embed's `dist/`
  folder to your site and add this to your theme's `functions.php`:

  ```php
  add_filter( 'sketchor_view_script_url', function () {
      return 'https://example.com/sketchor/sketchor-embed.js';
  } );
  ```

Without the plugin, a *Custom HTML* block with the iframe from the embed's README does the same.
