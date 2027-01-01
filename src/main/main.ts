// Application Electron : le moteur tourne dans le process principal, l'UI est la même page web
// que celle servie au sondier (http://<ip>:4280/).

import { app, BrowserWindow, ipcMain, Menu, powerSaveBlocker, shell, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { AxisEngine } from '../engine/engine';
import { audioStuck } from '../engine/timecode/linuxOutput';
import { detectLang, DICTS, isLang, type Lang } from '../shared/i18n';

let engine: AxisEngine | null = null;

const APP_NAME = 'Arielo';
app.setName(APP_NAME);

/**
 * Dossier de données (bibliothèque, analyses, corrections, réglages, modèle Beat This!). Le logiciel
 * s'appelait Axis : au premier lancement sous le nouveau nom, l'ancien dossier est renommé. S'il ne peut
 * pas l'être (ancienne version encore ouverte…), on continue avec lui tel quel plutôt que de repartir à vide.
 */
function dataDir(): string {
  // ARIELO_APPDATA : tests seulement (sous Windows, Electron ignore la variable APPDATA)
  const appData = process.env.ARIELO_APPDATA || app.getPath('appData');
  const dir = path.join(appData, APP_NAME);
  const old = path.join(appData, 'Axis');
  if (!fs.existsSync(dir) && fs.existsSync(old)) {
    try {
      fs.renameSync(old, dir);
      console.log(`[arielo] données reprises de ${old}`);
    } catch (e) {
      console.warn(`[arielo] ancien dossier de données gardé (${(e as Error).message})`);
      app.setPath('userData', old);
      return old;
    }
  }
  app.setPath('userData', dir);
  return dir;
}
const DATA = dataDir();

// ---------------------------------------------------------------- menu (macOS)

/** Commande de menu transmise à la page, qui ouvre la fenêtre ou change le réglage (voir onMenu, main.tsx). */
function sendMenu(win: BrowserWindow, action: string): void {
  win.webContents.send('menu', action);
}

/**
 * Menu de l'application, comme celui de Lioro. macOS seulement : sous Windows, pas de barre de menu (la barre du
 * haut d'Arielo en tient lieu) ; Ctrl+, (Réglages) y est géré par la page.
 */
function buildMenu(win: BrowserWindow, lang: Lang): void {
  if (process.platform !== 'darwin') {
    win.removeMenu();
    return;
  }
  const T = DICTS[lang];
  const m = T.menu;
  const go = (action: string) => () => sendMenu(win, action);
  const template: MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { label: m.about, click: go('about') },
        { type: 'separator' },
        { label: m.settings, accelerator: 'Cmd+,', click: go('settings') },
        { type: 'separator' },
        { role: 'hide', label: m.hide },
        { role: 'hideOthers', label: m.hideOthers },
        { role: 'unhide', label: m.showAll },
        { type: 'separator' },
        { role: 'quit', label: m.quit },
      ],
    },
    {
      label: m.edit,
      submenu: [
        { role: 'undo', label: m.undo },
        { role: 'redo', label: m.redo },
        { type: 'separator' },
        { role: 'cut', label: m.cut },
        { role: 'copy', label: m.copy },
        { role: 'paste', label: m.paste },
        { role: 'selectAll', label: m.selectAll },
        { type: 'separator' },
        { label: m.copyLink, accelerator: 'Shift+Cmd+C', click: go('copyLink') },
      ],
    },
    {
      label: m.view,
      submenu: [
        { label: m.grid, accelerator: 'Cmd+G', click: go('grid') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: m.fullscreen },
        { role: 'resetZoom', label: m.actualSize },
        { role: 'zoomIn', label: m.zoomIn },
        { role: 'zoomOut', label: m.zoomOut },
        ...(app.isPackaged
          ? []
          : [
              { type: 'separator' as const },
              { role: 'toggleDevTools' as const, label: m.devTools },
              { role: 'reload' as const, label: m.reload },
            ]),
      ],
    },
    {
      label: m.source,
      submenu: [
        { label: T.modes.prolink, click: go('source:prolink') },
        { label: T.modes.tcnet, click: go('source:tcnet') },
        { label: T.modes.local, click: go('source:local') },
        { label: T.modes.sim, click: go('source:sim') },
      ],
    },
    {
      label: m.window,
      role: 'windowMenu',
      submenu: [
        { role: 'minimize', label: m.minimize },
        { role: 'zoom', label: m.zoom },
        { type: 'separator' },
        { role: 'front', label: m.front },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(async () => {
  // En live : empêcher App Nap / la mise en veille de ralentir les timers (timecode).
  powerSaveBlocker.start('prevent-app-suspension');

  engine = new AxisEngine(DATA, path.join(__dirname, '..', 'web'));
  await engine.start();

  const win = new BrowserWindow({
    width: 1480,
    height: 900,
    minWidth: 1000,
    minHeight: 600,
    backgroundColor: '#050507',
    title: APP_NAME,
    // pas de barre de titre : les boutons de fenêtre sont intégrés à la barre du haut d'Arielo (48 px)
    //  - Windows, Linux : boutons natifs (réduire, agrandir, fermer) dessinés par le système à droite ;
    //  - macOS : pastilles natives à gauche, centrées dans la barre.
    ...(process.platform === 'win32' || process.platform === 'linux'
      ? { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#050507', symbolColor: '#c9c9d1', height: 48 } }
      : process.platform === 'darwin'
        ? { titleBarStyle: 'hidden' as const, trafficLightPosition: { x: 16, y: 17 } }
        : {}),
    // icône de la fenêtre (Windows / Linux ; sur Mac, c'est celle du bundle)
    icon: path.join(__dirname, '..', 'web', 'icon.png'),
    webPreferences: { backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') },
  });
  win.setMenuBarVisibility(false);
  buildMenu(win, detectLang(app.getPreferredSystemLanguages()));
  // langue choisie dans la page (menu Affichage) : le menu suit
  ipcMain.on('language', (e, lang: unknown) => {
    if (e.sender === win.webContents && isLang(lang)) buildMenu(win, lang);
  });
  // Arielo n'utilise ni micro ni caméra : toute demande est refusée sans aller jusqu'au système
  win.webContents.session.setPermissionRequestHandler((_wc, permission, done) => done(permission !== 'media'));
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => permission !== 'media');
  // plein écran : macOS masque ses pastilles -> la page retire la place qui leur est réservée
  const sendFullscreen = () => win.webContents.send('fullscreen', win.isFullScreen());
  win.on('enter-full-screen', sendFullscreen);
  win.on('leave-full-screen', sendFullscreen);
  win.webContents.on('did-finish-load', sendFullscreen);
  // un fichier lâché hors d'une zone de dépôt ne doit pas faire naviguer la fenêtre
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  await win.loadURL(`http://127.0.0.1:${engine.cfg.network.webPort}/`);
  // ARIELO_QUIT_AFTER (ms): tests only, closes the window as a user would (src/tools/linux-e2e.ts)
  const quitAfter = Number(process.env.ARIELO_QUIT_AFTER);
  if (quitAfter > 0) setTimeout(() => win.close(), quitAfter);
});

app.on('window-all-closed', async () => {
  await engine?.stop();
  // Linux: everything is stopped and saved, but a stuck audio stream would keep the process open, without a window
  if (audioStuck()) process.kill(process.pid, 'SIGKILL');
  app.quit();
});
