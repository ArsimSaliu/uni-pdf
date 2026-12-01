#!/usr/bin/env node
/* Copies the bundled UI assets from node_modules into app/:
 *   - Inter variable font (latin, latin-ext, greek) → app/vendor/fonts/
 *   - Lucide icons → an inline SVG sprite inside app/index.html (between the
 *     <!-- icons:start --> and <!-- icons:end --> markers). Inline, because
 *     browsers refuse external SVG sprites on file://.
 *   node scripts/vendor-assets.js   (after npm install) */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nm = path.join(root, 'node_modules');
const vendor = path.join(root, 'app', 'vendor');

// ---- font
const fonts = path.join(vendor, 'fonts');
fs.mkdirSync(fonts, { recursive: true });
for (const sub of ['latin', 'latin-ext', 'greek']) {
  fs.copyFileSync(path.join(nm, '@fontsource-variable/inter/files', `inter-${sub}-wght-normal.woff2`), path.join(fonts, `inter-${sub}.woff2`));
}
fs.copyFileSync(path.join(nm, '@fontsource-variable/inter/LICENSE'), path.join(vendor, 'INTER-LICENSE.txt'));

// ---- icons
const ICONS = [
  'library', 'folder-open', 'panel-left', 'panel-right', 'chevron-left', 'chevron-right', 'chevron-down',
  'zoom-in', 'zoom-out', 'mouse-pointer-2', 'square-dashed', 'pencil', 'highlighter', 'eraser', 'undo-2',
  'search', 'graduation-cap', 'download', 'sun', 'moon', 'monitor', 'circle-help', 'star',
  'message-circle-question-mark', 'trash-2', 'x', 'arrow-up', 'arrow-down', 'sticky-note', 'ellipsis',
  'command', 'check', 'folder', 'plus', 'file-text', 'upload', 'keyboard', 'list', 'layout-grid', 'bug',
  'scale', 'book-open', 'file-plus', 'archive-restore', 'hard-drive-download', 'copy', 'sparkles',
  'notebook-pen', 'file-down', 'arrow-left', 'info', 'rotate-ccw',
  'send', 'square', 'key-round', 'message-square-text', 'quote', 'messages-square', 'bold',
];
const symbols = ICONS.map((name) => {
  const svg = fs.readFileSync(path.join(nm, 'lucide-static/icons', name + '.svg'), 'utf8');
  const inner = svg.replace(/<!--[\s\S]*?-->/g, '').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>[\s\S]*$/, '')
    .replace(/\s*\n\s*/g, '');
  return `<symbol id="i-${name}" viewBox="0 0 24 24">${inner}</symbol>`;
});
const sprite = '<svg xmlns="http://www.w3.org/2000/svg" class="sprite" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
  + symbols.join('') + '</svg>';
fs.copyFileSync(path.join(nm, 'lucide-static/LICENSE'), path.join(vendor, 'LUCIDE-LICENSE.txt'));

const index = path.join(root, 'app', 'index.html');
const html = fs.readFileSync(index, 'utf8');
const re = /<!-- icons:start -->[\s\S]*?<!-- icons:end -->/;
if (!re.test(html)) throw new Error('icon markers not found in app/index.html');
fs.writeFileSync(index, html.replace(re, `<!-- icons:start -->\n  ${sprite}\n  <!-- icons:end -->`));
console.log(`fonts copied, ${ICONS.length} icons written into app/index.html`);

// ---- AI provider SDKs (only loaded when the optional AI chat is used)
// Bundled as classic scripts that set window.Anthropic / window.OpenAI / window.GoogleGenAI,
// so they also work from file:// where ES modules are blocked.
const esbuild = require('esbuild');
const SDKS = [
  ['@anthropic-ai/sdk', 'Anthropic', 'anthropic-sdk.js', `import SDK from '@anthropic-ai/sdk'; window.Anthropic = SDK;`],
  ['openai', 'OpenAI', 'openai-sdk.js', `import SDK from 'openai'; window.OpenAI = SDK;`],
  // Named exports; ApiError is needed to recognise HTTP errors.
  ['@google/genai', 'GoogleGenAI', 'google-genai-sdk.js', `import { GoogleGenAI, ApiError } from '@google/genai'; window.GoogleGenAI = GoogleGenAI; window.GoogleGenAIError = ApiError;`],
];
for (const [pkg, global, file, contents] of SDKS) {
  const version = JSON.parse(fs.readFileSync(path.join(nm, pkg, 'package.json'), 'utf8')).version;
  esbuild.buildSync({
    stdin: { contents, resolveDir: root, loader: 'js' },
    mainFields: ['browser', 'module', 'main'],
    conditions: ['browser'],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    banner: { js: `/* ${pkg} ${version}, Apache-2.0. See THIRD-PARTY-NOTICES.md. */` },
    outfile: path.join(vendor, file),
  });
  fs.copyFileSync(path.join(nm, pkg, 'LICENSE'), path.join(vendor, global.toUpperCase() + '-SDK-LICENSE'));
  console.log(`${pkg} ${version} bundled into app/vendor/${file}`);
}
