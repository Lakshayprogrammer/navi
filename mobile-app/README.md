# Navi Mobile App (Android APK + iOS/Android PWA)

This folder wraps Navi's mobile UI (`../dist/mobile`) into a native installable **Android APK** (`io.navi.assistant`) using **Capacitor** — configured to connect seamlessly to **both**:
- Local Wi-Fi hub (`http://192.168.x.x:3780`) with `usesCleartextTraffic=true`
- Remote **Mobile Data (HTTPS)** Cloudflare Tunnel (`https://*.trycloudflare.com`)

## Download the Android APK (no Android Studio needed!)

GitHub Actions automatically builds `navi-android.apk` every time the mobile app changes:
1. Open **https://github.com/Lakshayprogrammer/navi/actions**
2. Click the latest **`Build Navi Android APK`** run (or click **Run workflow**).
3. Under **Artifacts**, download **`navi-android-apk`**, unzip it, and install **`navi-android.apk`** on your Android phone.

## Build locally (optional, requires JDK 21 + Android Studio)

```powershell
# 1. Build web assets
cd ..
npx tsc -p tsconfig.mobile.json
node scripts/copy-mobile.mjs

# 2. Build Android project
cd mobile-app
npm install
npx cap add android
npx cap sync android
npx cap open android
```

## iPhone / iPad

Open **https://navi-iota-umber.vercel.app** (or your tunnel URL) in **Safari**, tap **Share → Add to Home Screen** to install Navi as a standalone app.
