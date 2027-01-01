<div align="center">

<img src="build/icon.png" width="128" alt="Arielo icon">

# Arielo

**See what the DJ is about to play, and send timecode that follows the decks.**

[![Latest release](https://img.shields.io/github/v/release/TelioTortay/Arielo?label=release&color=5b45f5)](https://github.com/TelioTortay/Arielo/releases/latest)
[![License: GPL v3](https://img.shields.io/badge/license-GPL_v3-5b45f5)](LICENSE)

macOS (Apple Silicon), Windows and Linux · English and French

[Download](https://github.com/TelioTortay/Arielo/releases) · [Français](docs/README.fr.md) · [Report a bug](https://github.com/TelioTortay/Arielo/issues)

</div>

![Arielo with four decks: structure of the current track at the top, one waveform per deck, timecode at the bottom](docs/images/arielo.png)

Plug your computer into the players' network switch. Arielo shows every deck with its waveform, tells you how long until the drop, and sends timecode to your lighting desk or media server.

## What it does

### Decks

- Up to six players: title, position, BPM, pitch, key, loops, and a waveform that scrolls with the music.
- The decks you can hear are purple. The others stay dark.
- Titles, beat grids and waveforms are read straight from the USB stick or SD card in the player. You don't need rekordbox running.
- When the DJ grabs the jog wheel, scratches or loops, the waveform and the timecode follow.

### Structure

- Arielo finds the intro, breakdowns, builds, drops and outro of each track, and counts down to the next one.
- It follows the deck the audience is hearing. Click another deck and it stays on that one.
- It's all worked out automatically, so it can get things wrong. It's mostly tuned for tracks with builds and drops.

### Timecode

![Output settings: one timecode per deck, with its Art-Net stream, LTC channel and offset](docs/images/outputs.png)

- One timecode per deck, plus one that follows the master.
- **LTC** through a multichannel audio interface, one deck per channel, and **Art-Net Timecode**. Use either or both.
- On Windows, choose between ASIO, WASAPI and DirectSound. On Linux, between PipeWire (or PulseAudio, in stereo) and ALSA.
- 24, 25, 29.97 drop-frame and 30 fps.
- Every deck has its own offset, and so can every track, so a song always lands at the same place in your show file.

### Screens for the crew

Open the link on a phone, a tablet or another computer on the same network, and you get the same decks, structure and timecode. There's nothing to install. It's read-only unless you decide otherwise.

![Arielo on a phone: upcoming sections on the left, decks on the right](docs/images/phone.png)

### No players around?

Local mode plays your own audio files, with playlists and an offset per track. Prepare a set at home: when the same track is loaded on a player, Arielo finds the offset and your edits again. And to see what Arielo looks like before you even have players at hand, there's a simulator with four decks and made-up tracks.

![Local mode: a playlist with a timecode offset for each track](docs/images/local-mode.png)

## Install

Builds are on the [releases page](https://github.com/TelioTortay/Arielo/releases).

- **Mac**: Apple Silicon, macOS 13 or later. Open the `.dmg` and drag Arielo to Applications. Say yes when macOS asks about the local network, or Arielo won't see the players.
- **Windows**: 64-bit. Run the installer. It isn't signed yet, so SmartScreen may show a warning: click "More info", then "Run anyway". In the firewall, allow Arielo on public networks too: that's how Windows classes a cable plugged into a player.
- **Linux**: 64-bit, whichever package suits your distribution.
  - Flatpak, for any distribution with [Flathub](https://flathub.org/setup) set up (Bazzite, SteamOS, Silverblue…): `flatpak install --user ./Arielo-*.flatpak`
  - Debian 13, Ubuntu 24.04 or later: `sudo apt install ./Arielo-*.deb`
  - Fedora: `sudo dnf install ./Arielo-*.rpm`
  - Without installing: make the `.AppImage` executable and run it.

If the page is empty, the first public build isn't out yet. You can still [run it from source](#run-it-from-source).

## Connect it to the players

Leave the network interface on DHCP, and connect the computer to the players with a direct cable or in a separate VLAN. Open Arielo and pick **Pro DJ Link** in the top bar: the decks appear on their own.

Arielo joins the network under number 7, and leaves 1 to 6 to the players. TCNet also works, through the PRO DJ LINK Bridge.

### On Linux

- **Direct cable to a player**: many distributions don't give the computer an address by themselves. If Arielo doesn't list the cable's interface, set that connection to "Link-Local Only" (IPv4) in your network settings, or run `nmcli connection modify "<connection>" ipv4.method link-local`, then plug the cable back in. Use `ipv4.method auto` to go back to DHCP.
- **Firewall**: let in UDP ports 50000 to 50002 (Pro DJ Link), 60000, 60001 and 65023 (TCNet), and TCP port 4280 for the crew's page. Fedora Workstation and Bazzite already do.
- **Two interfaces on the same network** as the players: Linux picks one, maybe not the right one. Turn the other off.
- **LTC**: the "PipeWire / PulseAudio (shared)" driver lists every output of the system and never mixes the channels. That needs `pipewire-alsa` and `pw-dump`, which the packages bring along; without them, Arielo goes through PulseAudio, in stereo only. The "ALSA (direct)" driver takes the interface for Arielo alone. If it isn't listed, or is "in use by another app", the system's sound server has it: turn that interface's profile off in your audio settings.

## Run it from source

You need [Node.js](https://nodejs.org) 24 or later.

```sh
git clone https://github.com/TelioTortay/Arielo.git
cd Arielo
npm install
npm start
```

| Command | What it does |
|---|---|
| `npm test` | Runs the automated tests |
| `npm run stress` | Hammers the engine with damaged packets and random input |
| `npm run typecheck` | Checks the types |
| `npm run headless` | Runs without a window: open <http://127.0.0.1:4280> in a browser |
| `npm run dist:win` | Builds the Windows installer |
| `npm run dist:linux` | Builds the `.deb`, `.rpm`, `.flatpak` and `.AppImage` (needs `rpmbuild`, `flatpak-builder` and the Flathub remote) |
| `npm run dist:mac:dmg` | Builds the Mac app, without notarization |

Arielo is written in TypeScript, with Electron and Preact. The engine talks to the players and makes the timecode; the interface is a web page, the same one your phone gets.

In Local mode, beat grids can come from [Beat This!](https://github.com/CPJKU/beat_this), a neural network from JKU Linz. It runs on your computer. The model (190 MB) isn't included: you download it from Settings › Analysis. Without it, Arielo uses its own, simpler method.

To add a language, copy [`src/shared/i18n/en.ts`](src/shared/i18n/en.ts), translate it, and add it to [`index.ts`](src/shared/i18n/index.ts). `npm run typecheck` tells you if a line is missing.

Most code comments, and the [changelog](CHANGELOG.md) up to 2.2.0, are in French. Issues and pull requests are welcome in either language.

## About AI

Most of Arielo's code was written with Claude, Anthropic's AI assistant. I decide what the app does, how it looks and how it should behave in a control booth, and I try it myself on real players.

The timecode code is covered by automated tests: for example, the LTC it generates is decoded again and checked. You can read them in [`src/tools/selftest.ts`](src/tools/selftest.ts). If you spot something odd, please open an issue.

## Thanks

Arielo wouldn't exist without the people who worked out how these players talk to each other and published it, above all [Deep Symmetry](https://github.com/Deep-Symmetry) with dysentery, Beat Link and Crate Digger.

## License

Arielo is free software, released under the [GNU GPL v3](LICENSE). Copyright © 2026 Télio Tortay.

It's built on other people's work:

| | License |
|---|---|
| [Electron](https://github.com/electron/electron) (with Chromium, Node.js and FFmpeg) | MIT, plus [the licenses of its components](THIRD_PARTY_LICENSES.md#electron-chromium-nodejs-and-ffmpeg) |
| [audify](https://github.com/almoghamdani/audify) | MIT |
| [RtAudio](https://github.com/thestk/rtaudio) | MIT-style |
| [Opus](https://opus-codec.org) | BSD 3-Clause |
| [Steinberg ASIO SDK](https://www.steinberg.net/developers/) (Windows) | GPL v3 option |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT |
| [Beat This!](https://github.com/CPJKU/beat_this) | MIT |
| [ws](https://github.com/websockets/ws), [node-bindings](https://github.com/TooTallNate/node-bindings), [file-uri-to-path](https://github.com/TooTallNate/file-uri-to-path), [Preact](https://github.com/preactjs/preact) | MIT |
| [Archivo](https://github.com/Omnibus-Type/Archivo) typeface | SIL OFL 1.1 |

The full texts are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

ASIO is a trademark and software of Steinberg Media Technologies GmbH. CDJ, rekordbox and PRO DJ LINK are trademarks of AlphaTheta Corporation. Arielo is an independent project: it isn't made, approved or supported by AlphaTheta or Pioneer DJ.
