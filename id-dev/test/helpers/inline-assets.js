// The website's pages keep their CSS and JavaScript in files (assets/*.css, assets/*.js) so that the Content-Security-Policy needs no 'unsafe-inline'.
// Many older tests assert on the page's styles and script as one text (and run the demo in jsdom). Importing this module makes fs.readFileSync return such a
// page (index, feedback, support; the generated legal pages are compared with their generator as they are) with its own stylesheets and scripts put back inline, FOR THE TEST ONLY. The shipped pages are never changed; csp.test.js reads them raw (rawRead).
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const SITE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PAGES = new Set(['index.html', 'feedback.html', 'support.html'].map((f) => path.join(SITE, f)));
export const rawRead = fs.readFileSync.bind(fs);

export function inlineAssets(html) {
  return html
    .replace(/<link rel="stylesheet" href="\/assets\/([\w.-]+\.css)">/g, (_m, f) => `<style>\n${rawRead(path.join(SITE, 'assets', f), 'utf8')}</style>`)
    .replace(/<script src="\/assets\/([\w.-]+\.js)"><\/script>/g, (_m, f) => `<script>\n${rawRead(path.join(SITE, 'assets', f), 'utf8')}</script>`);
}

if (!fs.__petaliInline) {
  fs.__petaliInline = true;
  fs.readFileSync = function patched(file, ...rest) {
    const out = rawRead(file, ...rest);
    const name = file instanceof URL ? fileURLToPath(file) : typeof file === 'string' ? file : '';
    if (typeof out === 'string' && name && PAGES.has(path.resolve(name))) return inlineAssets(out);
    return out;
  };
  syncBuiltinESMExports();
}
