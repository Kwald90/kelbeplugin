# iOS app (`mobile`)

The Capacitor wrapper that ships the PWA as the Fishtape iOS app, with Fishtape's own native plugins.

## Purpose
`mobile/` packages `electrical-app/` with Capacitor 8 into an iOS app (bundle id `com.fishtapehq.app`, `mobile/capacitor.config.json`). The app runs at `capacitor://localhost`, so it calls a configured API origin with a bearer token kept in the iOS Keychain instead of a cookie. Native plugins add what WKWebView lacks: an ARKit tape, Keychain storage, printing, background geofencing, on-device dictation, Apple Pencil gestures and "Open in Fishtape". It is built on the build Mac over SSH and uploaded to TestFlight. An Android build of the same wrapper exists for sideloading (`.github/workflows/build-android.yml`), without the iOS-only plugins.

## Screens
No screens of its own; it shows the PWA. Native UI it adds:
- AR tape view behind Wire Runs > AR tape (`mobile/ios/App/App/FishtapeMeasure/MeasureViewController.swift`)
- iOS print sheet, share sheet, and the in-app browser for outside pages
- iOS edge swipe back and forward (`electrical-app/js/lib/swipe-back.js`)

## Server routes/API
None of its own. The app talks to the same API as the web; session-starting calls ask for `mode: 'bearer'` (`electrical-app/js/session.js:46`), and tokens go out as `Authorization` and `X-Fishtape-Device` (`session.js:68-76`). See [auth](auth.md).

## Code
- `mobile/package.json` : scripts `copy:web`, `sync` (copy then `cap sync ios`), `open`, `build:sim`, `build:device`, `test`
- `mobile/capacitor.config.json` : app id, name, `webDir: www`, iOS content inset and no link preview
- `mobile/scripts/copy-web.mjs` : copies the PWA into `www/` and writes `www/config.js`; skips tests and anything that looks like a secret (`copy-web.mjs:21-22`)
- `mobile/scripts/web-config.mjs` : API origin per `FISHTAPE_ENV` (staging default, production)
- `mobile/scripts/testflight.sh` : production build, unsigned archive, manual-signed export, upload, wait, add to the internal TestFlight group
- `mobile/scripts/asc.mjs`, `asc-release.mjs`, `register-bundle-id.mjs` : App Store Connect API helpers (key read from the build Mac's home folder, never printed)
- Native plugins, registered in `mobile/ios/App/App/MainViewController.swift:11-17`:
  - `FishtapeMeasure` : ARKit tape (`FishtapeMeasure/FishtapeMeasurePlugin.swift`; JS side `electrical-app/js/lib/ar-measure.js`)
  - `FishtapeKeychain` : only the `session` and `device` tokens (`Plugins/FishtapeKeychainPlugin.swift`)
  - `FishtapePrint` : print sheet, since WKWebView ignores `window.print()`
  - `FishtapeGeofence` : job-site arrivals and departures in the background (JS side `lib/location.js`, `lib/auto-day-device.js`)
  - `FishtapeSpeech` : on-device dictation for walkthroughs (JS side `lib/transcribe.js`)
  - `FishtapePencil` : Pencil double-tap and squeeze (JS side `js/canvas/gestures.js`)
  - `FishtapeLabelReader` : barcodes, and the print on a tool's plate, in one picture, read on the phone by Apple's Vision; the
    picture is not sent or kept (`Plugins/FishtapeLabelReaderPlugin.swift`; JS side `lib/native.js` `readLabelImage()`)
  - `FishtapeIncomingFiles` : files handed to the app by other apps (JS side `lib/files-share.js`)
- npm Capacitor plugins (Swift Package Manager, `mobile/ios/App/CapApp-SPM/Package.swift`): Browser, Filesystem, Geolocation, Share, pinned exactly in `mobile/package.json`.
- `electrical-app/js/lib/native.js` : `isNativeApp()` :17, `saveAndShare()` :53 (Filesystem + share sheet), `openExternal()` :73, `getSecret()`/`setSecret()`/`removeSecret()` :104-114 (Keychain), `installNativePrint()` :170 (runs on import, :180)
- `electrical-app/js/lib/swipe-back.js` : `swipeAllowed()` :23 turns the gesture off over drawing surfaces; `initSwipeBack()` :46, called from `electrical-app/js/app.js:799`; native side posts to the `ftSwipeBack` handler (`MainViewController.swift:33-38`)

## Data
- No server tables. The Keychain holds the session and shared-device tokens only.
- iOS permissions in `mobile/ios/App/App/Info.plist:81-93`: location when in use and always, background mode `location`, camera, microphone, speech recognition.
- Privacy manifest: `mobile/ios/App/App/PrivacyInfo.xcprivacy` (checked by `mobile/scripts/privacy-manifest.test.mjs`).
- Build output goes to `$FISHTAPE_BUILD_DIR`, outside the repo (`testflight.sh` header).

## Permissions
- No module switch or plan tier; the same roles apply as on the web ([auth](auth.md)).
- Location, camera, microphone and speech prompts come from iOS on first use.

## Tests
- Unit: `electrical-app/tests/native.test.mjs`, `session-native.test.mjs`, `swipe-back.test.mjs`, `measurements.test.mjs`.
- Mobile scripts: `mobile/scripts/web-config.test.mjs`, `privacy-manifest.test.mjs`, `asc-release.test.mjs`, `xcode-uuid.test.mjs` (`cd mobile && npm test`).
- E2E: None found. Server: None.

## Related docs
- [Mobile README](../mobile/README.md), [TestFlight UX record](../mobile/UX-TESTFLIGHT.md), [privacy manifest](../mobile/privacy-manifest.md), [Send to Fishtape](../mobile/send-to-fishtape.md), [AR LiDAR measure](../mobile/ar-lidar-measure.md)
- Sibling areas: [auth](auth.md), [deploy](deploy.md)

## Known gaps / next upgrades
- Public App Store release: the listing is filled in and the public privacy policy is `site/privacy.html` (PROGRESS 2026-12-26). Reviewers use the built-in demo, so Apple may still ask for a sign-in. It releases on its own after approval (App Store Connect, set 2026-12-27).
- App Store screenshots: 1206 x 2622 (required), 1320 x 2868 and iPad 2064 x 2752, made with the demo data under a made-up company name.
- Google/Microsoft sign-in is hidden in the iOS app; needs native OIDC with PKCE (docs/BACKLOG.md:140).
- The sign-up welcome link is web-only in the app (docs/BACKLOG.md:139).
- Build Mac password change and no-sleep setting (docs/BACKLOG.md:97).
- The production API origin in `web-config.mjs` is marked "not live yet" in its header comment.
- No TODO/FIXME/VERIFY comments found in `mobile/` or the two JS libs.
