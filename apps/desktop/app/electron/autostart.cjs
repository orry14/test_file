'use strict';

// Launch-at-login via a macOS LaunchAgent. Works in dev (unpackaged) mode,
// unlike app.setLoginItemSettings which would register the bare Electron
// binary without our app path.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const LABEL = 'com.ropeteam.app';

function plistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
}

function appRoot() {
  return path.join(__dirname, '..');
}

// Dev: launch electron with the app dir. Packaged: launch the app binary itself.
function programArguments() {
  const packaged = !process.defaultApp === true && process.execPath.includes('.app/');
  if (packaged) return [process.execPath];
  return [path.join(appRoot(), 'node_modules', '.bin', 'electron'), appRoot()];
}

function isEnabled() {
  return fs.existsSync(plistPath());
}

function enable() {
  const args = programArguments().map((a) => `    <string>${a}</string>`).join('\n');
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(plistPath()), { recursive: true });
  fs.writeFileSync(plistPath(), plist);
  try {
    execFileSync('launchctl', ['load', plistPath()], { stdio: 'ignore' });
  } catch { /* already loaded is fine */ }
  return true;
}

function disable() {
  try {
    execFileSync('launchctl', ['unload', plistPath()], { stdio: 'ignore' });
  } catch { /* not loaded is fine */ }
  try { fs.unlinkSync(plistPath()); } catch { /* gone is fine */ }
  return false;
}

function setEnabled(on) {
  return on ? enable() : disable();
}

module.exports = { isEnabled, setEnabled, LABEL };
