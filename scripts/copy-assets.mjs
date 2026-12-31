import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyDir(src, dest, extensions) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath, extensions);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

copyDir(path.join(root, 'src', 'protocol'), path.join(root, 'dist', 'protocol'), ['.mjs', '.json']);
copyDir(path.join(root, 'src', 'renderer'), path.join(root, 'dist', 'renderer'), ['.html', '.css']);
copyDir(path.join(root, 'src', 'mobile'), path.join(root, 'dist', 'mobile'), ['.html', '.css', '.json', '.js', '.svg']);
fs.copyFileSync(
  path.join(root, 'node_modules', 'jsqr', 'dist', 'jsQR.js'),
  path.join(root, 'dist', 'mobile', 'jsQR.js'),
);

console.log('Copied protocol, renderer, and mobile PWA assets into dist/.');
