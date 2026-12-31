const fs = require('node:fs');
const path = require('node:path');

const manifestPath = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = fs.readFileSync(manifestPath, 'utf8');

if (!xml.includes('android.permission.RECORD_AUDIO')) {
  xml = xml.replace(
    /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
    [
      '<uses-permission android:name="android.permission.INTERNET" />',
      '    <uses-permission android:name="android.permission.CAMERA" />',
      '    <uses-permission android:name="android.permission.RECORD_AUDIO" />',
      '    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />',
    ].join('\n'),
  );
}

if (!xml.includes('android:usesCleartextTraffic')) {
  xml = xml.replace('<application', '<application android:usesCleartextTraffic="true"');
}

fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('Patched AndroidManifest.xml (cleartext HTTP + microphone permissions).');
