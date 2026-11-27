// Builds Hold'em Lab from the single source file PokerLab.jsx.
//
//   node build.mjs                     -> holdem-lab.html (one self-contained file, works offline)
//   node build.mjs --android           -> also writes android/app/src/main/assets (then build the APK with Gradle)
//   node build.mjs --artifact <file>   -> also writes a page for claude.ai Artifacts (React from cdnjs)
//   node build.mjs --test-only         -> bundles tests/engine.test.mjs into .build/ for `node --test`
//   node build.mjs --script <file.mjs> -> bundles and runs a helper script (e.g. tests/preflop-table.mjs)
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '.build');
fs.mkdirSync(out, { recursive: true });
const args = process.argv.slice(2);
const argAfter = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };

const jsx = { jsx: 'transform', jsxFactory: 'React.createElement', jsxFragment: 'React.Fragment', loader: { '.jsx': 'jsx', '.js': 'jsx' } };

async function bundleNode(entry, outfile) {
  await build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', logLevel: 'warning', ...jsx });
}

if (args.includes('--test-only')) {
  await bundleNode(path.join(here, 'tests/engine.test.mjs'), path.join(out, 'engine.test.mjs'));
  process.exit(0);
}
const script = argAfter('--script');
if (script) {
  const outfile = path.join(out, path.basename(script));
  await bundleNode(path.resolve(script), outfile);
  execFileSync(process.execPath, [outfile, ...args.slice(args.indexOf(script) + 1)], { stdio: 'inherit' });
  process.exit(0);
}

// Tailwind: compile only the classes PokerLab.jsx uses.
fs.writeFileSync(path.join(out, 'input.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
execFileSync(path.join(here, 'node_modules/.bin/tailwindcss'), [
  '-i', path.join(out, 'input.css'), '-o', path.join(out, 'tw.css'), '--content', path.join(here, 'PokerLab.jsx'), '--minify',
], { stdio: ['ignore', 'ignore', 'inherit'] });
const css = fs.readFileSync(path.join(out, 'tw.css'), 'utf8');

const entry = path.join(out, 'entry.jsx');
fs.writeFileSync(entry, `import React from 'react';
import { createRoot } from 'react-dom/client';
import App from '../PokerLab.jsx';
createRoot(document.getElementById('root')).render(<App />);
`);

const common = {
  entryPoints: [entry], bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning', ...jsx,
};
const safe = (js) => js.replace(/<\/script/gi, '<\\/script');

// 1) Standalone: React bundled in, nothing loaded from the network except optional web fonts.
const full = await build(common);
const standalone = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Hold'em Lab</title>
<meta name="description" content="A No-Limit Texas Hold'em trainer: play against AI opponents with live equity, outs, pot odds, EV and range maths.">
<style>${css}html,body{margin:0;background:#0b1114}</style>
</head>
<body>
<div id="root"></div>
<script>${safe(full.outputFiles[0].text)}</script>
</body>
</html>
`;
fs.writeFileSync(path.join(here, 'holdem-lab.html'), standalone);
console.log(`holdem-lab.html  ${(standalone.length / 1024).toFixed(0)} KB`);

// 2) Android: the same bundle as an asset of the WebView app, with the web fonts downloaded at
//    build time and shipped inside the APK (with their OFL licences), so the app needs no network.
if (args.includes('--android')) {
  const assets = path.join(here, 'android/app/src/main/assets');
  fs.rmSync(assets, { recursive: true, force: true });
  fs.mkdirSync(path.join(assets, 'fonts'), { recursive: true });
  const fontFace = androidFonts(path.join(assets, 'fonts'));
  const js = safe(full.outputFiles[0].text).replace(/@import url\((?:'|\\')https:\/\/fonts\.googleapis\.com[^)]*\);?/g, '');
  const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<title>Hold'em Lab</title>
<style>${fontFace}${css}html,body{margin:0;background:#0b1114;overscroll-behavior:none}</style>
</head>
<body>
<div id="root"></div>
<script>window.__HOLDEM_ANDROID__=true;</script>
<script>${js}</script>
</body>
</html>
`;
  fs.writeFileSync(path.join(assets, 'index.html'), page);
  console.log(`android/app/src/main/assets/index.html  ${(page.length / 1024).toFixed(0)} KB`);
}

function androidFonts(dir) {
  const cache = path.join(out, 'fonts');
  fs.mkdirSync(cache, { recursive: true });
  const curl = (url, file) => execFileSync('curl', ['-sfL', '--max-time', '60', '-A', 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36', '-o', file, url]);
  try {
    const cssFile = path.join(cache, 'fonts.css');
    if (!fs.existsSync(cssFile)) curl('https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,800&family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@400;600&display=swap', cssFile);
    const blocks = fs.readFileSync(cssFile, 'utf8').split('/* ').filter((b) => b.startsWith('latin */'));
    let faces = '';
    for (const b of blocks) {
      const url = b.match(/url\((https:[^)]+)\)/)[1];
      const name = url.split('/').slice(-3).join('-');
      const cached = path.join(cache, name);
      if (!fs.existsSync(cached)) curl(url, cached);
      fs.copyFileSync(cached, path.join(dir, name));
      faces += b.slice(b.indexOf('@font-face')).replace(url, `fonts/${name}`).replace(/\s+/g, ' ');
    }
    for (const fam of ['inter', 'bricolagegrotesque', 'jetbrainsmono']) {
      const lic = path.join(cache, `OFL-${fam}.txt`);
      if (!fs.existsSync(lic)) curl(`https://raw.githubusercontent.com/google/fonts/main/ofl/${fam}/OFL.txt`, lic);
      fs.copyFileSync(lic, path.join(dir, `OFL-${fam}.txt`));
    }
    return faces;
  } catch (e) {
    console.warn(`Web fonts could not be downloaded (${e.message.split('\n')[0]}); the app will use system fonts.`);
    return '';
  }
}

// 3) Artifact page: React and ReactDOM come from cdnjs as UMD globals.
const artifactPath = argAfter('--artifact');
if (artifactPath) {
  const globals = {
    name: 'umd-globals',
    setup(b) {
      b.onResolve({ filter: /^react(-dom)?(\/client|\/jsx-runtime)?$/ }, (a) => ({ path: a.path, namespace: 'umd' }));
      const jsxRuntime = `var R = window.React;
function jsx(type, props, key) { var p = Object.assign({}, props); if (key !== undefined) p.key = key; return R.createElement(type, p); }
module.exports = { jsx: jsx, jsxs: jsx, Fragment: R.Fragment };`;
      b.onLoad({ filter: /.*/, namespace: 'umd' }, (a) => ({
        contents: a.path.startsWith('react-dom') ? 'module.exports = window.ReactDOM;'
          : a.path.endsWith('jsx-runtime') ? jsxRuntime : 'module.exports = window.React;',
        loader: 'js',
      }));
    },
  };
  const art = await build({ ...common, plugins: [globals] });
  const page = `<title>Hold'em Lab</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>${css}:root{color-scheme:dark}html,body{background:#0b1114}</style>
<div id="root"></div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js"></script>
<script>${safe(art.outputFiles[0].text)}</script>
`;
  fs.mkdirSync(path.dirname(path.resolve(artifactPath)), { recursive: true });
  fs.writeFileSync(path.resolve(artifactPath), page);
  console.log(`${artifactPath}  ${(page.length / 1024).toFixed(0)} KB`);
}
