#!/usr/bin/env node
/*
 * Reads your VS Code look (colour theme, light/dark mode, editor font) and
 * turns it into the same --vscode-* CSS variables a real webview gets, so the
 * prototype looks like it already lives inside VS Code.
 *
 *   node tools/vscode_theme.js     writes prototype/vscode-theme.js
 *   node tools/serve.js            serves the prototype and rebuilds it on every reload
 *
 * Sources, best first:
 *   1. VS Code's own cache of the active theme (state.vscdb, via the sqlite3 CLI):
 *      exact colours, including VS Code's computed defaults.
 *   2. The theme's JSON file (built-in or from ~/.vscode/extensions), following "include".
 *   3. workbench.colorCustomizations from settings.json on top of either.
 * With window.autoDetectColorScheme on, both preferred themes are exported and
 * the page follows your OS light/dark setting, like VS Code does.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const HOME = os.homedir();

function userDir() {
  if (process.platform === 'darwin') return path.join(HOME, 'Library/Application Support/Code/User');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || '', 'Code/User');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'Code/User');
}

function appExtensionsDir() {
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Visual Studio Code.app', path.join(HOME, 'Applications/Visual Studio Code.app')]
        .map(p => path.join(p, 'Contents/Resources/app/extensions'))
    : process.platform === 'win32'
      ? [path.join(process.env.LOCALAPPDATA || '', 'Programs/Microsoft VS Code/resources/app/extensions')]
      : ['/usr/share/code/resources/app/extensions', '/opt/visual-studio-code/resources/app/extensions'];
  return candidates.find(p => fs.existsSync(p));
}

// settings.json and theme files are JSON with comments and trailing commas.
function parseJsonc(text) {
  let out = '', i = 0, inStr = false;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n; i += 2; continue; }
      if (c === '"') inStr = false;
      i++;
    } else if (c === '"') { inStr = true; out += c; i++; }
    else if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; }
    else if (c === '/' && n === '*') { i = text.indexOf('*/', i + 2); i = i < 0 ? text.length : i + 2; }
    else { out += c; i++; }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readJsonc(file) {
  try { return parseJsonc(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

// Every theme VS Code knows about: id/label → { file, type }.
function listThemes() {
  const themes = {};
  const dirs = [appExtensionsDir(), path.join(HOME, '.vscode/extensions')].filter(Boolean);
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch (_) {}
    for (const ext of entries) {
      const pkg = readJsonc(path.join(dir, ext, 'package.json'));
      const list = pkg && pkg.contributes && pkg.contributes.themes;
      if (!Array.isArray(list)) continue;
      for (const t of list) {
        const entry = { file: path.join(dir, ext, t.path), type: uiType(t.uiTheme) };
        if (t.id) themes[t.id] = entry;
        if (t.label && !t.label.startsWith('%')) themes[t.label] = themes[t.label] || entry;
      }
    }
  }
  return themes;
}

const uiType = ui => ui === 'vs' ? 'light' : ui === 'hc-light' ? 'light' : 'dark';

function themeFileColors(file, depth = 0) {
  const json = readJsonc(file);
  if (!json || depth > 5) return {};
  const base = json.include ? themeFileColors(path.resolve(path.dirname(file), json.include), depth + 1) : {};
  return { ...base, ...(json.colors || {}) };
}

// VS Code's cached copy of the active theme, fully resolved.
function storedTheme() {
  try {
    const db = path.join(userDir(), 'globalStorage/state.vscdb');
    const raw = execFileSync('sqlite3', [db, "select value from ItemTable where key='colorThemeData'"],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const d = JSON.parse(raw);
    return { settingsId: d.settingsId, type: uiType(String(d.id).split(' ')[0]), colors: d.colorMap || {} };
  } catch (_) { return null; }
}

// Terminal colours aren't in most themes; these are VS Code's built-in defaults.
const ANSI_DEFAULTS = {
  dark: {
    'terminal.ansiRed': '#cd3131', 'terminal.ansiGreen': '#0dbc79', 'terminal.ansiYellow': '#e5e510',
    'terminal.ansiBlue': '#2472c8', 'terminal.ansiMagenta': '#bc3fbc', 'terminal.ansiCyan': '#11a8cd',
    'terminal.ansiBrightGreen': '#23d18b', 'terminal.ansiBrightYellow': '#f5f543',
    'terminal.ansiBrightMagenta': '#d670d6', 'terminal.ansiBrightCyan': '#29b8db',
  },
  light: {
    'terminal.ansiRed': '#cd3131', 'terminal.ansiGreen': '#107c10', 'terminal.ansiYellow': '#949800',
    'terminal.ansiBlue': '#0451a5', 'terminal.ansiMagenta': '#bc05bc', 'terminal.ansiCyan': '#0598bc',
    'terminal.ansiBrightGreen': '#14ce14', 'terminal.ansiBrightYellow': '#b5ba00',
    'terminal.ansiBrightMagenta': '#bc05bc', 'terminal.ansiBrightCyan': '#0598bc',
  },
};

function resolveTheme(id, settings, themes, stored) {
  const known = themes[id];
  let type = known ? known.type : /light/i.test(id) ? 'light' : 'dark';
  let colors;
  if (stored && stored.settingsId === id && Object.keys(stored.colors).length) {
    colors = stored.colors;
    type = stored.type;
  } else {
    colors = known ? themeFileColors(known.file) : {};
  }
  const custom = settings['workbench.colorCustomizations'] || {};
  const flat = Object.fromEntries(Object.entries(custom).filter(([k]) => !k.startsWith('[')));
  const perTheme = custom[`[${id}]`] || {};
  const all = { ...ANSI_DEFAULTS[type], ...colors, ...flat, ...perTheme };
  const vars = {};
  for (const [k, v] of Object.entries(all)) if (typeof v === 'string') vars['--vscode-' + k.replace(/\./g, '-')] = v;
  return { name: id, type, vars };
}

function buildTheme() {
  const settings = readJsonc(path.join(userDir(), 'settings.json')) || {};
  const themes = listThemes();
  const stored = storedTheme();
  const DEFAULT_DARK = 'Dark 2026', DEFAULT_LIGHT = 'Light 2026';

  const font = {
    family: settings['editor.fontFamily'] ||
      (process.platform === 'darwin' ? "Menlo, Monaco, 'Courier New', monospace"
        : process.platform === 'win32' ? "Consolas, 'Courier New', monospace"
          : "'Droid Sans Mono', 'monospace', monospace"),
    size: Number(settings['editor.fontSize']) || (process.platform === 'darwin' ? 12 : 14),
  };

  const result = { generated: new Date().toISOString(), font, mode: 'dark', themes: {} };
  if (settings['window.autoDetectColorScheme']) {
    result.mode = 'auto';
    result.themes.dark = resolveTheme(settings['workbench.preferredDarkColorTheme'] || DEFAULT_DARK, settings, themes, stored);
    result.themes.light = resolveTheme(settings['workbench.preferredLightColorTheme'] || DEFAULT_LIGHT, settings, themes, stored);
  } else {
    const id = settings['workbench.colorTheme'] || (stored && stored.settingsId) || DEFAULT_DARK;
    const t = resolveTheme(id, settings, themes, stored);
    result.mode = t.type;
    result.themes[t.type] = t;
  }
  return result;
}

function themeScript() {
  return `// Generated by tools/vscode_theme.js from your VS Code settings. Do not edit.\n` +
    `window.TI_VSCODE = ${JSON.stringify(buildTheme(), null, 1)};\n`;
}

module.exports = { buildTheme, themeScript, parseJsonc };

if (require.main === module) {
  const out = path.join(__dirname, '../prototype/vscode-theme.js');
  fs.writeFileSync(out, themeScript());
  const t = buildTheme();
  const names = Object.values(t.themes).map(x => `${x.name} (${x.type})`).join(' / ');
  console.log(`Wrote ${path.relative(process.cwd(), out)}: ${names}, mode ${t.mode}, font ${t.font.size}px ${t.font.family}`);
}
