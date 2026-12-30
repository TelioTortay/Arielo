// Écoute des decks en mode Local : un <audio> par deck, asservi à la position du moteur
// (le moteur reste l'horloge de référence du timecode).
//
// Règles, apprises à l'usage :
//  - ne jamais toucher à la vitesse de lecture : même ±1 à 3 %, la correction de hauteur du navigateur
//    s'entend (ondulations) ;
//  - ne pas sauter à chaque petit écart : un saut coupe le son le temps que le lecteur redémarre, et le
//    lecteur repart toujours un peu en retard ; sauter à chaque mesure faisait des hachures en boucle.
// Donc : vitesse fixe, sauts rares (écart > 120 ms, en pratique après un déplacement dans le morceau),
// compensés du délai de redémarrage mesuré sur les sauts précédents. Les deux horloges dérivent de moins
// d'une milliseconde par minute : en lecture continue, il n'y a plus aucune correction.

import { deckPosition, enginePosition, getState } from './store';

interface Player {
  el: HTMLAudioElement;
  /** Branchement du lecteur sur le gain commun (null : volume du lecteur, faute de Web Audio). */
  node: MediaElementAudioSourceNode | null;
  /** Avant cet instant (performance.now), on ne mesure pas : le lecteur redémarre après un saut. */
  settleUntil: number;
  /** Mesures d'écart prises après le dernier saut, pour apprendre le délai de redémarrage. */
  learn: number[] | null;
  /** Position à la mesure précédente, deck à l'arrêt. */
  pausedPos: number;
  /** Dernier saut : position du moteur visée et instant (performance.now). */
  jumpPos: number;
  jumpAt: number;
  /** Sauts successifs retombés à côté (écart encore > JUMP juste après). */
  misses: number;
}

const players = new Map<number, Player>();

/** Retard (s) avec lequel le lecteur repart après un saut, appris au fil des sauts. */
let lead = 0.05;

/** Diagnostic (tests) : nombre de sauts, dernier écart mesuré, avance apprise. */
export const monitorStats = { jumps: 0, drift: 0, lead, webAudio: false };
(window as unknown as { axisMonitorStats: typeof monitorStats }).axisMonitorStats = monitorStats;

/** Écart (s) au-delà duquel on se recale. */
const JUMP = 0.12;

/**
 * Volume : un gain Web Audio commun, qui glisse en douceur vers la valeur demandée. Changer `volume` du
 * lecteur appliquait chaque palier d'un coup : à chaque pas, une marche dans le signal, entendue comme un
 * craquement pendant qu'on règle.
 */
let ctx: AudioContext | null = null;
let gain: GainNode | null = null;
let gainTarget = -1;

function audioGraph(): { ctx: AudioContext; gain: GainNode } | null {
  if (!ctx) {
    try {
      ctx = new AudioContext();
      gain = ctx.createGain();
      gain.connect(ctx.destination);
    } catch {
      return null;
    }
  }
  return ctx && gain ? { ctx, gain } : null;
}

function player(deck: number): Player {
  let p = players.get(deck);
  if (!p) {
    const el = new Audio();
    el.preload = 'auto';
    let node: MediaElementAudioSourceNode | null = null;
    const g = audioGraph();
    if (g) {
      try {
        node = g.ctx.createMediaElementSource(el);
        node.connect(g.gain);
        monitorStats.webAudio = true;
      } catch {
        node = null;
      }
    }
    p = { el, node, settleUntil: 0, learn: null, pausedPos: -1, jumpPos: 0, jumpAt: 0, misses: 0 };
    players.set(deck, p);
  }
  return p;
}

function applyVolume(p: Player, vol: number): void {
  if (!p.node || !ctx || !gain) {
    if (Math.abs(p.el.volume - vol) > 1e-3) p.el.volume = vol;
    return;
  }
  if (ctx.state === 'suspended') void ctx.resume();
  if (Math.abs(gainTarget - vol) > 1e-4) {
    gainTarget = vol;
    // approche exponentielle (constante de 25 ms) : suit le geste sans marche audible
    gain.gain.setTargetAtTime(vol, ctx.currentTime, 0.025);
  }
}

function jump(p: Player, pos: number, settleMs = 500): void {
  monitorStats.jumps++;
  p.el.currentTime = pos + lead;
  p.jumpPos = pos;
  p.jumpAt = performance.now();
  p.settleUntil = p.jumpAt + settleMs;
  p.learn = [];
}

function sync(): void {
  const st = getState();
  const active = new Set<number>();
  const now = performance.now();
  if (st.prefs.monitor && st.status?.mode === 'local') {
    for (const d of st.decks) {
      if (!d.track || d.source !== 'local') continue;
      active.add(d.deck);
      const p = player(d.deck);
      const a = p.el;
      if (a.playbackRate !== 1) a.playbackRate = 1;
      // courbe au carré : le réglage paraît régulier à l'oreille (le gain linéaire tasse tout en haut)
      applyVolume(p, Math.max(0, Math.min(1, st.prefs.volume)) ** 2);
      const src = `/api/library/${d.track.key}/audio`;
      if (!a.src.endsWith(src)) {
        a.src = src;
        p.settleUntil = 0;
      }
      // en lecture, le moteur fait foi : la position d'un geste, gardée 300 ms après le relâchement pour
      // l'affichage, ferait rejouer un passage ; à l'arrêt, on suit le geste (le lecteur s'y prépare)
      const pos = (d.rate > 0 ? enginePosition(d) : deckPosition(d)) / 1000;
      if (d.rate > 0) {
        if (a.paused) {
          p.misses = 0;
          jump(p, pos);
          void a.play().catch(() => {});
          continue;
        }
        // redémarrage en cours (saut, mise en mémoire tampon) : un écart mesuré maintenant n'a pas de sens
        if (a.seeking || a.readyState < 3 || now < p.settleUntil) continue;
        const drift = a.currentTime - pos;
        monitorStats.drift = drift;
        // le moteur a bougé depuis le saut (recherche, scrub) : les mesures ne disent rien de l'avance
        if (p.learn && Math.abs(pos - (p.jumpPos + (now - p.jumpAt) / 1000)) > 0.05) p.learn = null;
        if (p.learn && Math.abs(drift) > JUMP) {
          // saut retombé à côté : l'avance apprise est fausse. Attendre les 6 mesures pour la corriger ne
          // marche pas (on ressauterait avant, toutes les 500 ms, sans fin) : on la corrige tout de suite de
          // l'écart mesuré. Si ça rate encore (lecteur qui ne se cale pas à cet endroit), on espace les
          // tentatives au lieu de hacher le son.
          p.misses++;
          lead = p.misses >= 3 ? 0.05 : Math.max(0, Math.min(0.3, lead - drift));
          monitorStats.lead = lead;
          jump(p, pos, p.misses >= 3 ? 4000 : 500);
          continue;
        }
        if (p.learn) {
          // le saut visait pos + lead : la médiane de quelques mesures dit de combien corriger l'avance
          // (la position du lecteur avance par à-coups de 10 à 20 ms, une seule mesure ne suffit pas)
          p.learn.push(drift);
          if (p.learn.length >= 6) {
            const med = [...p.learn].sort((x, y) => x - y)[3];
            lead = Math.max(0, Math.min(0.3, lead - med));
            monitorStats.lead = lead;
            p.learn = null;
            p.misses = 0;
          }
        }
        if (Math.abs(drift) > JUMP) jump(p, pos);
      } else {
        if (!a.paused) a.pause();
        // à l'arrêt, le lecteur se recale pour repartir vite ; pendant un geste (position qui bouge), on
        // attend qu'elle se pose : un seek tous les 40 ms chargeait inutilement le décodeur (Windows)
        const still = Math.abs(pos - p.pausedPos) < 0.001;
        p.pausedPos = pos;
        if (still && Math.abs(a.currentTime - pos) > 0.05 && !a.seeking) a.currentTime = pos;
      }
    }
  }
  for (const [n, p] of players) {
    if (!active.has(n)) {
      p.el.pause();
      p.el.removeAttribute('src');
      p.el.load();
      p.node?.disconnect();
      players.delete(n);
    }
  }
}

export function startMonitor(): void {
  setInterval(sync, 50);
}
