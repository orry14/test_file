'use strict';

// electron-builder afterPack hook: ad-hoc sign the packaged app.
//
// With `identity: null` electron-builder skips signing entirely — and macOS
// cannot persist TCC grants (microphone!) for an unsigned app, so users were
// re-prompted on every call. An ad-hoc signature (`codesign --sign -`) costs
// nothing and gives the app a stable code identity per build: the mic grant
// then sticks after the first Allow. (Gatekeeper "damaged" + the one-time
// `xattr -cr` step are unchanged — only Developer ID + notarization fix those.)
const { execSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // Universal builds pack each arch into *-temp dirs first and then merge —
  // signing those temps changes their CodeResources and breaks the merge
  // ("expected identical SHAs"). Only the final merged app gets signed.
  if (context.appOutDir.includes('-temp')) return;
  const appPath = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  console.log(`  • ad-hoc signing ${appPath}`);
  execSync(`codesign --force --deep --sign - "${appPath}"`, { stdio: 'inherit' });
};
