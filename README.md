# Navi — Open-Source Desktop & Phone Work Assistant

**Navi** is an open-source (MIT) cross-device work assistant for **Windows Desktop** and **Phone (Android & iPhone)**. It combines an Electron + TypeScript desktop app with a built-in, authenticated LAN **Phone Companion PWA** so you can command Navi from either your desktop or your phone.

## Features

- **Desktop & Phone, synced in real time:**
  - Command Navi by voice or text from your Windows desktop **or** from your phone over local Wi-Fi.
  - Scan a QR code (or enter a 6-digit PIN) to open the installable **Navi Phone Companion** PWA on Android or iPhone—no app store build needed.
  - Live status, screen preview snapshot, quick work command chips, voice mic button, mute, and activity log stay synced over WebSocket.
- **Read-only by default (safe desktop control):**
  - Desktop control starts **OFF** every launch. Incoming `click`, `drag`, `scroll`, `type_text`, and `press_key` commands are decoded and logged without moving your mouse or typing.
  - Flip **Allow desktop control** when you want Windows automation (`SendInput` via a built-in PowerShell/C# `user32.dll` helper—no native C++ build tools needed).
  - Press **`Ctrl+Shift+X`** (or tap **Stop** on your phone) anytime to emergency-stop and lock control back to read-only.
- **Floating click-through overlay:**
  - Always-on-top status pill, live labels, virtual cursor, and ink annotations rendered without stealing clicks or focus.
- **Authenticated local hub (no cloud relay / zero trackers):**
  - All phone ↔ desktop pairing stays on your local network, secured with a random bearer token (sent via URL `#pair=` hash fragment so it never hits HTTP logs), timing-safe 6-digit PIN verification with rate limiting, and one-click PIN rotation.
- **Encrypted credentials:**
  - OAuth tokens are encrypted with Windows DPAPI via Electron `safeStorage` (`account.bin` in Electron `userData`).

## Project layout

```text
desktop/
├── LICENSE                      # MIT License
├── src/main/
│   ├── main.ts                  # Electron app, windows, IPC, global emergency shortcut
│   ├── naviHub.ts               # Authenticated LAN HTTP + WebSocket pairing hub & QR generator
│   ├── auth.ts                  # OAuth 2.0 PKCE + Windows DPAPI token storage
│   ├── signaling.ts             # WebRTC signaling client & error classifier
│   ├── desktopAdapter.ts        # Read-only-first command logger + opt-in Windows SendInput
│   ├── preload.ts               # Sandboxed contextBridge API
│   └── types.ts
├── src/protocol/                # Reused protocol engine (commands/android/session/timing) + host.mjs + h264Sei.ts
├── src/renderer/                # Desktop control UI + floating transparent overlay
├── src/mobile/                  # Installable Phone Companion PWA (Android & iPhone)
└── src/test/                    # Unit & integration tests (protocol + SEI + signaling + NaviHub)
```

## Quick start (Windows)

```powershell
cd C:\Users\laksh\Desktop\navi\desktop
npm install
npm test       # builds main, renderer, mobile PWA and runs all tests
npm start      # launches Navi Desktop
```

### Pairing your phone

1. In Navi Desktop, click **Pair Phone** in the top-right **Phone Companion** panel.
2. Scan the QR code with your Android or iPhone camera (same Wi-Fi network), or open the displayed `http://<your-ip>:3780` URL and enter the 6-digit PIN.
3. *(Optional)* Tap **Add to Home Screen** on your phone to install Navi as a standalone app.

> [!NOTE]
> Make sure you run `npm` commands inside `desktop/`, not in the parent `navi/` folder (which contains the decompiled Android reference files and no `package.json`). Live AI sessions against `https://chatgpt.com/realtime/sd` require a ChatGPT account with Skydive access in a supported region.

## License

[MIT](LICENSE)
