# Markdown preview dependencies

- Marked **18.3.0**, MIT. `marked.js` is `lib/marked.esm.js` from the npm package. [Upstream](https://github.com/markedjs/marked).
- DOMPurify **3.5.0**, Apache-2.0 OR MPL-2.0. `purify.js` is `dist/purify.es.mjs` from the npm package. [Upstream](https://github.com/cure53/DOMPurify).
- Turndown **7.2.5** and turndown-plugin-gfm **1.0.2**, MIT, browser ESM builds from npm. Used to convert edited preview blocks back to Markdown; unchanged source blocks are retained verbatim. [Turndown](https://github.com/mixmark-io/turndown), [GFM plugin](https://github.com/mixmark-io/turndown-plugin-gfm).

License texts are included alongside the modules. All modules ship with the app and work offline. Preview HTML is sanitized in a detached fragment before insertion into the privileged Tauri page. Raster images referenced by relative paths within the library are resolved through `notes_image`; remote images are shown as placeholders. Executable HTML, forms, and arbitrary URI schemes are not supported.
