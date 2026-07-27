# Distributing Ropeteam (macOS)

The build is already wired for Developer ID signing, hardened runtime, and
notarization. Everything below is driven by environment variables — with none
set, `npm run package` still produces a working **unsigned (ad-hoc signed)**
DMG for local/dev use.

## How the wiring works

`package.json → build.mac`:

- `hardenedRuntime: true` — required for notarization.
- `entitlements` / `entitlementsInherit` → `buildres/entitlements.mac.plist`
  (JIT for Chromium, microphone + camera for the check-in call).
- No `identity` key — electron-builder picks the identity from `CSC_NAME` /
  `CSC_LINK`, or auto-discovers a **Developer ID Application** certificate in
  your Keychain. With no certificate anywhere it logs
  `skipped macOS application code signing` and continues unsigned.
- `notarize: true` — in electron-builder 26 this is a boolean; the Apple team
  ID and credentials come from environment variables. When they are absent the
  builder logs `skipped macOS notarization` and continues, so notarization
  activates only on machines where `APPLE_TEAM_ID` (plus the credentials
  below) is exported.
- `afterPack` → `scripts/adhoc-sign.cjs` — ad-hoc signs unsigned local builds
  so macOS keeps the microphone permission between launches. It detects when a
  real identity is in play (config, `CSC_*` env, or a Developer ID cert in the
  Keychain) and no-ops so it never interferes with real signing.

## One-time human setup (cannot be automated)

1. **Apple Developer Program** — enroll the team account at
   https://developer.apple.com/programs/ ($99/year). Note the 10-character
   **Team ID** (Membership page).
2. **Developer ID Application certificate** — in Xcode
   (Settings → Accounts → Manage Certificates → “+” → Developer ID
   Application) or at https://developer.apple.com/account/resources/certificates.
   Then either:
   - install it into your login **Keychain** on the build Mac (electron-builder
     auto-discovers it), or
   - export it as a `.p12` and use `CSC_LINK` / `CSC_KEY_PASSWORD` (good for CI):
     ```sh
     export CSC_LINK=/path/to/DeveloperIDApplication.p12   # or a base64 string / file URL
     export CSC_KEY_PASSWORD='p12 export password'
     ```
3. **App-specific password** for notarization — create one at
   https://account.apple.com (Sign-In and Security → App-Specific Passwords).

## Building a signed + notarized release

```sh
export APPLE_ID="you@company.com"
export APPLE_APP_SPECIFIC_PASSWORD="xxxx-xxxx-xxxx-xxxx"
export APPLE_TEAM_ID="ABCDE12345"
# plus CSC_LINK / CSC_KEY_PASSWORD if the cert is not in the Keychain

npm run package
```

The DMG lands in `release/`. The build signs with the Developer ID identity,
uploads to Apple's notary service (`notarytool`), and staples the ticket.
Verify with:

```sh
spctl -a -vv release/mac-universal/Ropeteam.app
xcrun stapler validate release/mac-universal/Ropeteam.app
```

Alternative credentials electron-builder 26 also accepts (instead of the
`APPLE_ID` trio): `APPLE_API_KEY` + `APPLE_API_KEY_ID` + `APPLE_API_ISSUER`
(App Store Connect API key — recommended for CI), or `APPLE_KEYCHAIN_PROFILE`
(a `notarytool store-credentials` profile).

## Unsigned dev builds keep working

With none of the variables above set, `npm run package` produces an ad-hoc
signed app (stable code identity, so the mic permission sticks). Because it is
not notarized, Gatekeeper flags the first launch on another Mac:

- **Right-click the app → Open → Open** (once), or
- `xattr -cr /Applications/Ropeteam.app` if macOS reports it as “damaged”
  after a download.

On the Mac that built it, it opens normally.
