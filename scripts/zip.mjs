// Packs dist/ into release/docvue-chrome-<version>.zip for the Chrome Web Store.
// Uses JSZip (already a dependency) so it works the same on Windows, macOS and Linux.
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import JSZip from 'jszip';

const dist = 'dist';
const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
const zip = new JSZip();

function add(folder) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) add(path);
    else zip.file(relative(dist, path).split(sep).join('/'), readFileSync(path));
  }
}

add(dist);
mkdirSync('release', { recursive: true });
const out = join('release', `docvue-chrome-${manifest.version}.zip`);
writeFileSync(out, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } }));
console.log(`Wrote ${out}`);
