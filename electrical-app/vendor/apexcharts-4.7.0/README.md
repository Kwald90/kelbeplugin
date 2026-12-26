# ApexCharts 4.7.0 (vendored)

The charts of the back office (master rule I). Loaded only by a screen that draws one, through
`electrical-app/js/lib/apex.js`; never from a CDN.

- **Upstream:** https://github.com/apexcharts/apexcharts.js
- **Package:** https://www.npmjs.com/package/apexcharts
- **Version:** 4.7.0 (pinned, published 2025-04-24)
- **Licence:** MIT, see `LICENSE`. Version 5 and later are published under a different licence
  ("SEE LICENSE IN LICENSE"), so do not move past 4.x without Kelvin reading it.

## What is here

- `apexcharts.esm.js`, `apexcharts.css`, `LICENSE`: copied verbatim from the npm tarball. No changes.

## With our page policy

`style-src 'self'` blocks the `<style>` elements ApexCharts adds. It skips its main one when an element
with the id `apexcharts-css` is already there, so `js/lib/apex.js` loads `apexcharts.css` as a file with that
id. Its second one is for its own legend; ours is drawn in HTML (`legend.show: false`). It uses no
`eval` or `new Function`.

## Updating

Replace the three files from a pinned 4.x tarball, bump the folder name here and in `js/lib/apex.js`, run
`node tools/gen-precache.mjs` and the browser test `tests/e2e/parts.e2e.mjs`, which fails on any blocked style.
