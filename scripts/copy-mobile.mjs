import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src', 'mobile');
const dest = path.join(root, 'dist', 'mobile');
const exts = ['.html', '.css', '.json', '.js', '.svg'];

fs.mkdirSync(dest, { recursive: true });
for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
  if (entry.isFile() && exts.some((ext) => entry.name.endsWith(ext))) {
    fs.copyFileSync(path.join(src, entry.name), path.join(dest, entry.name));
  }
}
fs.copyFileSync(
  path.join(root, 'node_modules', 'jsqr', 'dist', 'jsQR.js'),
  path.join(dest, 'jsQR.js'),
);

console.log('Copied mobile PWA assets into dist/mobile/.');
