/*
 * Token Invaders — run by VS Code (vscode:uninstall) after the extension is
 * removed: takes our hook out of Claude Code's settings and deletes
 * ~/.token-invaders (the hook script and its record of past prompts), so
 * nothing is left behind.
 */
'use strict';
require('./hook-setup').uninstall({ removeAll: true });
