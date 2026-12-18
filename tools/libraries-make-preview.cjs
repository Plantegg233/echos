/* Echos — builds tools/libraries-preview.html from index.html for browser
 * verification of the libraries feature BEFORE the lead adds the tags to
 * index.html. The preview is index.html + <base href="../"> so every relative
 * asset resolves against echos/, + the libraries.css link and the libraries.js
 * script (placed before app.js). Remove this helper file if it outlives the
 * integration.
 *
 * Run: node echos/tools/libraries-make-preview.cjs
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

if (!/libraries\.css/.test(html)) {
  html = html.replace(
    /(<link[^>]+href=["']extras\.css["'][^>]*>)/,
    '$1\n<link rel="stylesheet" href="libraries.css">'
  );
}
if (!/libraries\.js/.test(html)) {
  html = html.replace(
    /(<script[^>]+src=["']app\.js["'][^>]*><\/script>)/,
    '<script src="libraries.js" defer></script>\n$1'
  );
}
if (!/<base\s/.test(html)) {
  html = html.replace(/<head([^>]*)>/i, '<head$1>\n<base href="../">');
}

const out = path.join(root, 'tools', 'libraries-preview.html');
fs.writeFileSync(out, html);
const order = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1]).join(' -> ');
console.log('preview written:', out);
console.log('scripts:', order);
console.log('css has libraries:', /href=["']libraries\.css/.test(html), '| base:', /<base href="\.\.\/">/.test(html));
