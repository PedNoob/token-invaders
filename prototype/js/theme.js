/*
 * Token Invaders — applies your VS Code look to the page.
 *
 * Inside a real VS Code webview the --vscode-* variables already exist.
 * Here they come from vscode-theme.js (made by tools/vscode_theme.js), or,
 * without it, from built-in copies of the default Dark/Light 2026 themes,
 * following the OS light/dark setting.
 */
(function () {
  'use strict';
  const FALLBACK = {
    mode: 'auto',
    font: null,
    themes: {
      dark: { type: 'dark', vars: {
        '--vscode-editor-background': '#121314', '--vscode-editor-foreground': '#bbbebf',
        '--vscode-foreground': '#bfbfbf', '--vscode-descriptionForeground': '#8c8c8c',
        '--vscode-textLink-foreground': '#48a0c7', '--vscode-errorForeground': '#f48771',
        '--vscode-sideBar-background': '#191a1b', '--vscode-panel-background': '#191a1b',
        '--vscode-panel-border': '#2a2b2c', '--vscode-button-background': '#297aa0',
        '--vscode-button-foreground': '#ffffff', '--vscode-button-secondaryBackground': '#00000000',
        '--vscode-button-secondaryForeground': '#cccccc', '--vscode-button-secondaryBorder': '#333536',
        '--vscode-terminal-ansiBrightCyan': '#29b8db', '--vscode-terminal-ansiYellow': '#e5e510',
        '--vscode-terminal-ansiBrightGreen': '#23d18b', '--vscode-terminal-ansiBrightMagenta': '#d670d6',
      } },
      light: { type: 'light', vars: {
        '--vscode-editor-background': '#ffffff', '--vscode-editor-foreground': '#202020',
        '--vscode-foreground': '#202020', '--vscode-descriptionForeground': '#606060',
        '--vscode-textLink-foreground': '#0069cc', '--vscode-errorForeground': '#ad0707',
        '--vscode-sideBar-background': '#fafafd', '--vscode-panel-background': '#fafafd',
        '--vscode-panel-border': '#e4e5e6', '--vscode-button-background': '#0069cc',
        '--vscode-button-foreground': '#ffffff', '--vscode-button-secondaryBackground': '#eaeaea',
        '--vscode-button-secondaryForeground': '#202020', '--vscode-button-secondaryBorder': '#d8d8d8',
        '--vscode-terminal-ansiBrightCyan': '#0598bc', '--vscode-terminal-ansiYellow': '#949800',
        '--vscode-terminal-ansiBrightGreen': '#107c10', '--vscode-terminal-ansiBrightMagenta': '#bc05bc',
      } },
    },
  };

  const cfg = window.TI_VSCODE || FALLBACK;
  const media = window.matchMedia('(prefers-color-scheme: light)');
  const listeners = [];
  let applied = [];

  function pick() {
    const want = cfg.mode === 'auto' ? (media.matches ? 'light' : 'dark') : cfg.mode;
    return cfg.themes[want] || cfg.themes.dark || cfg.themes.light;
  }

  function apply() {
    const root = document.documentElement.style;
    for (const k of applied) root.removeProperty(k);
    const theme = pick();
    applied = Object.keys(theme.vars);
    for (const k of applied) root.setProperty(k, theme.vars[k]);
    if (cfg.font) {
      root.setProperty('--vscode-editor-font-family', cfg.font.family);
      root.setProperty('--vscode-editor-font-size', cfg.font.size + 'px');
    }
    root.setProperty('color-scheme', theme.type === 'light' ? 'light' : 'dark');
    document.documentElement.dataset.theme = theme.type;
    for (const fn of listeners) fn(theme);
  }

  apply();
  if (cfg.mode === 'auto') media.addEventListener('change', apply);

  window.TITheme = {
    name: () => pick().name || (pick().type === 'light' ? 'Light 2026' : 'Dark 2026'),
    fromVSCode: !!window.TI_VSCODE,
    onChange: fn => listeners.push(fn),
  };
})();
