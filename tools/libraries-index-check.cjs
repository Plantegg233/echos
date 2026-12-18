/* libraries-index-check.cjs — prints which integration hooks index.html currently has. */
const fs = require('fs');
const path = require('path');
const s = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
for (const needle of ['id="app"', 'inspectLayer', 'playerLayer', 'loginLayer', 'recAdminLayer', 'searchLayer', 'toastStack', 'libraries.js', 'libraries.css', 'protection.js', 'community.js', 'styles.css', 'extras.css']) {
  console.log(needle.padEnd(18), s.includes(needle) ? 'yes' : 'NO');
}
console.log('--- scripts');
(s.match(/<script[^>]*src="[^"]+"[^>]*>/g) || []).forEach((x) => console.log(' ', x));
console.log('--- links');
(s.match(/<link[^>]*href="[^"]+"[^>]*>/g) || []).forEach((x) => console.log(' ', x));
