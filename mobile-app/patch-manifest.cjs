const fs = require('node:fs');
const path = require('node:path');

const manifestPath = path.join(__dirname, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = fs.readFileSync(manifestPath, 'utf8');

const wantedPermissions = [
  'android.permission.INTERNET',
  'android.permission.CAMERA',
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.WAKE_LOCK',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
];

const missingPerms = wantedPermissions.filter((p) => !xml.includes(p));
if (missingPerms.length > 0) {
  const permLines = missingPerms.map((p) => `    <uses-permission android:name="${p}" />`).join('\n');
  xml = xml.replace(
    /<uses-permission android:name="android\.permission\.INTERNET"\s*\/>/,
    `<uses-permission android:name="android.permission.INTERNET" />\n${permLines}`,
  );
}

if (!xml.includes('android.hardware.camera')) {
  xml = xml.replace(
    '<application',
    '    <uses-feature android:name="android.hardware.camera" android:required="false" />\n    <uses-feature android:name="android.hardware.microphone" android:required="false" />\n    <application',
  );
}

if (!xml.includes('android:usesCleartextTraffic')) {
  xml = xml.replace('<application', '<application android:usesCleartextTraffic="true"');
}

if (!xml.includes('android:hardwareAccelerated')) {
  xml = xml.replace('<application', '<application android:hardwareAccelerated="true"');
}

fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('Patched AndroidManifest.xml cleanly at', manifestPath);
