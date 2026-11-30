#!/usr/bin/env node
/*
 * Sets up (or removes) the Claude Code hook without VS Code, e.g. when playing
 * in the browser. Same as the extension's "Set Up / Remove Claude Code Hook".
 *
 *   node tools/hook.js setup | remove | status
 */
'use strict';
const hooks = require('../src/hook-setup');

const cmd = process.argv[2] || 'status';
if (cmd === 'setup') {
  hooks.findNode().then(found => {
    try {
      const command = hooks.install(found || process.execPath);
      console.log(`Hook set up in ${hooks.settingsPath()}:\n  ${command}\nRestart Claude Code to start using it.`);
    } catch (e) {
      console.error(`Couldn't update ${hooks.settingsPath()} (${e.message}). Nothing was changed.`);
      process.exit(1);
    }
  });
} else if (cmd === 'remove') {
  console.log(hooks.uninstall({ removeAll: true })
    ? 'Hook removed. Restart Claude Code to finish.' : 'The hook wasn’t set up.');
} else if (cmd === 'status') {
  console.log(`Claude Code hook: ${hooks.status()}`);
} else {
  console.error('Usage: node tools/hook.js setup | remove | status');
  process.exit(1);
}
