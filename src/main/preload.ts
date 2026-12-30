// Pont minimal entre la fenêtre Arielo et Electron : chemin réel d'un fichier déposé (pour lier les morceaux
// du mode Local sans les copier), et fenêtre (système, plein écran) pour les boutons intégrés à la barre du haut.

import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('axis', {
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  platform: process.platform,
  /** Pour la fenêtre « À propos ». */
  versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
  /** Appelé à chaque entrée / sortie du plein écran (et au chargement de la page). */
  onFullscreen: (cb: (on: boolean) => void): void => {
    ipcRenderer.on('fullscreen', (_e, on: boolean) => cb(on));
  },
  /** Langue de l'interface choisie dans la page : le menu macOS la suit. */
  setLanguage: (lang: string): void => ipcRenderer.send('language', lang),
  /** Commandes du menu de l'application (macOS) : about, settings, grid, source:MODE, copyLink. */
  onMenu: (cb: (action: string) => void): void => {
    ipcRenderer.on('menu', (_e, action: string) => cb(action));
  },
});
