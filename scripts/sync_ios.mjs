import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const wwwDir = path.join(root, 'www');
const iosPublicDir = path.join(root, 'ios', 'App', 'App', 'public');

const dirsToCopy = ['labs', 'js', 'css', 'VaultPreLoads', 'video'];
const filesToCopy = ['index.html'];

function syncInto(targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const file of filesToCopy) {
    const src = path.join(root, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(targetDir, file));
    }
  }
  for (const dir of dirsToCopy) {
    const src = path.join(root, dir);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(targetDir, dir), { recursive: true, force: true });
    }
  }
}

syncInto(wwwDir);
if (fs.existsSync(path.join(root, 'ios', 'App', 'App'))) {
  syncInto(iosPublicDir);
}

console.log('Synced web assets into www/ and ios/App/App/public successfully.');
