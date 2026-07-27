'use strict';

// electron-builder afterPack hook: ad-hoc sign the packaged app on machines
// with no signing identity.
//
// When electron-builder finds no identity it skips signing entirely — and
// macOS cannot persist TCC grants (microphone!) for an unsigned app, so users
// were re-prompted on every call. An ad-hoc signature (`codesign --sign -`)
// costs nothing and gives the app a stable code identity per build: the mic
// grant then sticks after the first Allow. (Gatekeeper "damaged" + the
// one-time right-click → Open step are unchanged — only Developer ID +
// notarization fix those.) With a real identity present this hook is a no-op
// and the builder's own Developer ID signing takes over.
const { execSync } = require('node:child_process');
const path = require('node:path');

// afterPack runs BEFORE electron-builder signs, so when a real identity is in
// play this hook must stay out of the way and let the builder do the signing.
// Real signing is planned when: an identity is configured, CSC_LINK/CSC_NAME
// provide a cert, or auto-discovery would find a Developer ID cert in the
// keychain (unless CSC_IDENTITY_AUTO_DISCOVERY=false turns that off).
function realSigningPlanned(context) {
  const macConfig = context.packager.platformSpecificBuildOptions || {};
  if (macConfig.identity === null) return false; // signing explicitly disabled
  if (typeof macConfig.identity === 'string' && macConfig.identity) return true;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return true;
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY === 'false') return false;
  try {
    const out = execSync('security find-identity -v -p codesigning', {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    return out.includes('Developer ID Application');
  } catch {
    return false;
  }
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // Universal builds pack each arch into *-temp dirs first and then merge —
  // signing those temps changes their CodeResources and breaks the merge
  // ("expected identical SHAs"). Only the final merged app gets signed.
  if (context.appOutDir.includes('-temp')) return;
  if (realSigningPlanned(context)) {
    console.log('  • real signing identity available — skipping ad-hoc sign');
    return;
  }
  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  console.log(`  • ad-hoc signing ${appPath}`);
  execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'inherit' });
};
