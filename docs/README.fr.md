<div align="center">

<img src="../build/icon.png" width="128" alt="Icône d'Arielo">

# Arielo

**Voir venir le prochain drop, et envoyer un timecode qui suit les platines.**

[![Dernière version](https://img.shields.io/github/v/release/TelioTortay/Arielo?label=version&color=5b45f5)](https://github.com/TelioTortay/Arielo/releases/latest)
[![Licence : GPL v3](https://img.shields.io/badge/licence-GPL_v3-5b45f5)](../LICENSE)

macOS (Apple Silicon), Windows et Linux · en français et en anglais

[Télécharger](https://github.com/TelioTortay/Arielo/releases) · [English](../README.md) · [Signaler un problème](https://github.com/TelioTortay/Arielo/issues)

</div>

![Arielo avec quatre decks : la structure du morceau en haut, une waveform par deck, le timecode en bas](images/fr/arielo.png)

On branche son ordinateur sur le switch des platines. Arielo affiche chaque deck avec sa waveform, annonce dans combien de temps tombe le drop, et envoie le timecode à la console lumière ou au serveur vidéo.

## Ce qu'il sait faire

### Les decks

- Jusqu'à six platines : titre, position, BPM, pitch, tonalité, boucles, et une waveform qui défile avec la musique.
- Les decks qu'on entend sont en violet. Les autres restent sombres.
- Titres, grilles et waveforms sont lus directement sur la clé USB ou la carte SD de la platine. Pas besoin de lancer rekordbox.
- Le DJ pose la main sur le jog, scratche ou lance une boucle ? La waveform et le timecode suivent.

### La structure

- Arielo repère l'intro, les breakdowns, les builds, les drops et l'outro de chaque morceau, avec un compte à rebours jusqu'à la suite.
- Il suit le deck que le public entend. Un clic sur un autre deck, et c'est celui-là qu'il garde.
- Tout est calculé automatiquement, donc il peut se tromper. Il est surtout réglé pour les morceaux avec des builds et des drops.

### Le timecode

![Réglages des sorties : un timecode par deck, avec son flux Art-Net, son canal LTC et son offset](images/fr/sorties.png)

- Un timecode par deck, et un autre qui suit le master.
- En **LTC**, sur une carte son multicanal, avec un canal par deck. En **Art-Net Timecode**. Ou les deux.
- Sous Windows, au choix : ASIO, WASAPI ou DirectSound. Sous Linux : PipeWire (ou PulseAudio, en stéréo) ou ALSA.
- 24, 25, 29,97 drop-frame et 30 i/s.
- Chaque deck a son offset, et chaque morceau peut avoir le sien : un titre retombe toujours au même endroit de la conduite.

### Des écrans pour l'équipe

On ouvre le lien sur un téléphone, une tablette ou un autre ordinateur du même réseau, et on retrouve les decks, la structure et le timecode. Il n'y a rien à installer. C'est en lecture seule, sauf si vous en décidez autrement.

![Arielo sur téléphone : les sections à venir à gauche, les decks à droite](images/fr/telephone.png)

### Pas de platines sous la main ?

Le mode Local lit vos propres fichiers, avec des playlists et un offset par morceau. On prépare son set à la maison ; quand le même morceau est chargé sur une platine, Arielo retrouve l'offset et vos corrections. Et pour voir à quoi ressemble Arielo avant même d'avoir des platines à disposition, il y a un simulateur, avec quatre decks et des morceaux inventés.

![Le mode Local : une playlist, avec un offset de timecode par morceau](images/fr/mode-local.png)

## Installation

Les versions prêtes à l'emploi sont sur la [page des releases](https://github.com/TelioTortay/Arielo/releases).

- **Mac** : Apple Silicon, macOS 13 ou plus récent. Ouvrez le `.dmg` et glissez Arielo dans Applications. Acceptez l'accès au réseau local quand macOS le demande, sinon Arielo ne verra pas les platines.
- **Windows** : version 64 bits. Lancez l'installateur. Il n'est pas encore signé, donc SmartScreen peut afficher un avertissement : cliquez sur « Informations complémentaires », puis « Exécuter quand même ». Dans le pare-feu, autorisez aussi Arielo sur les réseaux publics : c'est ainsi que Windows classe un câble branché sur une platine.
- **Linux** : 64 bits, avec le paquet qui convient à votre distribution.
  - Flatpak, partout où [Flathub](https://flathub.org/fr/setup) est configuré (Bazzite, SteamOS, Silverblue…) : `flatpak install --user ./Arielo-*.flatpak`
  - Debian 13, Ubuntu 24.04 ou plus récent : `sudo apt install ./Arielo-*.deb`
  - Fedora : `sudo dnf install ./Arielo-*.rpm`
  - Sans rien installer : rendez l'`.AppImage` exécutable et lancez-la.

Si la page est vide, la première version publique n'est pas encore sortie. En attendant, on peut [lancer Arielo depuis les sources](#lancer-arielo-depuis-les-sources).

## Le brancher sur les platines

Laissez la carte réseau en DHCP, puis reliez l'ordinateur aux platines par une liaison directe ou dans un VLAN séparé. Ouvrez Arielo et choisissez **Pro DJ Link** dans la barre du haut : les decks apparaissent tout seuls.

Arielo prend le numéro 7 sur le réseau, et laisse les numéros 1 à 6 aux platines. TCNet fonctionne aussi, avec le PRO DJ LINK Bridge.

### Sous Linux

- **Câble direct vers une platine** : beaucoup de distributions ne donnent pas d'adresse toutes seules à l'ordinateur. Si Arielo ne propose pas l'interface du câble, passez cette connexion en « Lien-local uniquement » (IPv4) dans vos réglages réseau, ou lancez `nmcli connection modify "<connexion>" ipv4.method link-local`, puis rebranchez le câble. Pour revenir au DHCP : `ipv4.method auto`.
- **Pare-feu** : laissez entrer les ports UDP 50000 à 50002 (Pro DJ Link), 60000, 60001 et 65023 (TCNet), et le port TCP 4280 pour la page de l'équipe. Fedora Workstation et Bazzite le font déjà.
- **Deux interfaces sur le même réseau** que les platines : Linux en choisit une, pas forcément la bonne. Coupez l'autre.
- **LTC** : le pilote « PipeWire / PulseAudio (partagé) » propose toutes les sorties du système, et ne mélange jamais les canaux. Il lui faut `pipewire-alsa` et `pw-dump`, que les paquets amènent avec eux ; sans eux, Arielo passe par PulseAudio, en stéréo seulement. Le pilote « ALSA (direct) » prend l'interface pour Arielo seul. Si elle n'est pas dans la liste, ou si elle est « utilisée par un autre logiciel », c'est le serveur de son du système qui la tient : désactivez le profil de cette interface dans vos réglages audio.

## Lancer Arielo depuis les sources

Il faut [Node.js](https://nodejs.org/fr) 24 ou plus récent.

```sh
git clone https://github.com/TelioTortay/Arielo.git
cd Arielo
npm install
npm start
```

| Commande | Effet |
|---|---|
| `npm test` | Lance les tests automatiques |
| `npm run stress` | Malmène le moteur avec des paquets abîmés et des entrées aléatoires |
| `npm run typecheck` | Vérifie les types |
| `npm run headless` | Tourne sans fenêtre : ouvrez <http://127.0.0.1:4280> dans un navigateur |
| `npm run dist:win` | Construit l'installateur Windows |
| `npm run dist:linux` | Construit le `.deb`, le `.rpm`, le `.flatpak` et l'`.AppImage` (il faut `rpmbuild`, `flatpak-builder` et le dépôt Flathub) |
| `npm run dist:mac:dmg` | Construit l'app Mac, sans notarisation |

Arielo est écrit en TypeScript, avec Electron et Preact. Le moteur dialogue avec les platines et fabrique le timecode ; l'interface est une page web, la même que sur votre téléphone.

En mode Local, la grille des temps peut venir de [Beat This!](https://github.com/CPJKU/beat_this), un réseau de neurones de l'université de Linz (JKU). Il tourne sur votre ordinateur. Le modèle (190 Mo) n'est pas fourni avec l'app : il se télécharge dans Réglages › Analyse. Sans lui, Arielo utilise sa propre méthode, plus simple.

Pour ajouter une langue, copiez [`src/shared/i18n/en.ts`](../src/shared/i18n/en.ts), traduisez-le et ajoutez-le dans [`index.ts`](../src/shared/i18n/index.ts). `npm run typecheck` signale les lignes oubliées.

Les bugs, les idées et les pull requests sont les bienvenus, en français comme en anglais. Les nouveautés de chaque version sont dans le [journal](../CHANGELOG.md).

## Et l'IA dans tout ça ?

L'essentiel du code d'Arielo a été écrit avec Claude, l'assistant d'Anthropic. C'est moi qui décide de ce que fait l'app, de son allure et de son comportement en régie, et je l'essaie moi-même sur de vraies platines.

Le timecode est couvert par des tests automatiques : le LTC généré, par exemple, est redécodé et vérifié. Ils sont dans [`src/tools/selftest.ts`](../src/tools/selftest.ts) si vous voulez y jeter un œil. Et si quelque chose vous paraît bizarre, ouvrez un ticket.

## Merci

Arielo n'existerait pas sans ceux qui ont compris comment ces platines se parlent et qui l'ont publié, en premier lieu [Deep Symmetry](https://github.com/Deep-Symmetry), avec dysentery, Beat Link et Crate Digger.

## Licence

Arielo est un logiciel libre, sous [GNU GPL v3](../LICENSE). Copyright © 2026 Télio Tortay.

Il s'appuie sur le travail d'autres personnes : [Electron](https://github.com/electron/electron), [audify](https://github.com/almoghamdani/audify), [RtAudio](https://github.com/thestk/rtaudio), [Opus](https://opus-codec.org), l'[ASIO SDK de Steinberg](https://www.steinberg.net/developers/), [ONNX Runtime](https://github.com/microsoft/onnxruntime), [Beat This!](https://github.com/CPJKU/beat_this), [ws](https://github.com/websockets/ws), [node-bindings](https://github.com/TooTallNate/node-bindings), [file-uri-to-path](https://github.com/TooTallNate/file-uri-to-path), [Preact](https://github.com/preactjs/preact) et la police [Archivo](https://github.com/Omnibus-Type/Archivo). Leurs licences sont dans [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md).

ASIO est une marque et un logiciel de Steinberg Media Technologies GmbH. CDJ, rekordbox et PRO DJ LINK sont des marques d'AlphaTheta Corporation. Arielo est un projet indépendant : il n'est ni fabriqué, ni approuvé, ni pris en charge par AlphaTheta ou Pioneer DJ.
