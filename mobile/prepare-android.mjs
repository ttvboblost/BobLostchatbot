import { copyFileSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, 'android/app/src/main');
for (const name of ['MainActivity.java', 'OwnerAccessPlugin.java']) {
  copyFileSync(resolve(here, 'native', name), resolve(app, 'java/com/boblost/chatbot', name));
}
const manifestPath = resolve(app, 'AndroidManifest.xml');
let manifest = readFileSync(manifestPath, 'utf8');
manifest = manifest.replace(/android:allowBackup="[^"]*"/, 'android:allowBackup="false"');
manifest = manifest.replace(/android:usesCleartextTraffic="[^"]*"/g, '');
manifest = manifest.replace('<application', '<application android:usesCleartextTraffic="false"');
if (!manifest.includes('android:allowBackup="false"')) manifest = manifest.replace('<application', '<application android:allowBackup="false"');
writeFileSync(manifestPath, manifest);
const res = resolve(app, 'res');
const icon = resolve(here, '../artifacts/boblost-admin/public/icon-512.png');
for (const dir of readdirSync(res).filter(name => /^mipmap-(?:ldpi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)$/.test(name))) {
  for (const name of ['ic_launcher.png', 'ic_launcher_round.png']) copyFileSync(icon, resolve(res, dir, name));
}
rmSync(resolve(res, 'mipmap-anydpi-v26'), { recursive: true, force: true });

// Keep the package and signing identity stable for in-place updates.
const gradlePath = resolve(here, 'android/app/build.gradle');
const gradle = readFileSync(gradlePath, 'utf8')
  .replace(/versionCode\s+\d+/, 'versionCode 3')
  .replace(/versionName\s+"[^"]*"/, 'versionName "1.2"');
writeFileSync(gradlePath, gradle);
