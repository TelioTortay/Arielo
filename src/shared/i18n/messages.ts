// Messages du moteur : un code et ses valeurs, jamais une phrase. Chaque poste les traduit dans sa langue
// (deux postes ouverts en même temps peuvent être dans deux langues). Textes : fr.ts, en.ts… (rubrique `msg`).

import { fr } from './fr';

type None = Record<string, never>;

export interface MsgArgs {
  /** Texte brut (erreur du système, d'une bibliothèque) : non traduit. */
  raw: { text: string };
  off: None;
  stopped: None;
  error: { cause: Msg };
  'iface.waiting': { name: string };
  'iface.none': None;
  'local.ready': None;
  'sim.ready': None;
  'tcnet.listening': { iface: string; ip: string };
  'tcnet.port': { port: number; detail: string };
  'prolink.listening': { iface: string; ip: string; n: number };
  'prolink.port': { port: number; detail: string };
  'prolink.sendRefusedMac': { names: string; code: string };
  'prolink.sendBlocked': { names: string; code: string };
  'prolink.muteMac': { names: string };
  'prolink.muteWin': { names: string };
  'prolink.muteLinux': { names: string };
  'prolink.trackType': { n: number; type: number };
  'prolink.trackSlot': { n: number; link: boolean };
  'prolink.noSource': { n: number; src: number };
  'prolink.metaFailed': { n: number; cause: Msg };
  'prolink.notInBase': { id: number };
  'prolink.noAnalysis': { title: string };
  'send.failed': { address: string; detail: string };
  'artnet.noIface': None;
  'artnet.sending': { target: string; iface: string };
  'ltc.noDevice': None;
  'ltc.noOutput': None;
  'ltc.running': { n: number };
  'audio.missing': { detail: string };
  'audio.notFound': { id: number };
  'audio.tooFew': { name: string; n: number };
  'audio.gone': { name: string };
  'audio.busy': { name: string };
  'audio.badRate': { name: string; rate: number };
  'audio.lost': None;
  'bt.downloading': { pct: number | null };
  'bt.ready': None;
  'bt.removed': None;
  'bt.failed': { cause: Msg };
  'bt.unavailable': { cause: Msg };
  'bt.http': { status: number };
  'bt.corrupt': None;
  'bt.onnx': { detail: string };
  'bt.empty': None;
  'bt.workerStopped': None;
  'lib.badPath': None;
  'lib.badFormat': None;
  'lib.notFound': None;
  'lib.unknown': None;
  'lib.localOnly': None;
  'lib.readOnly': None;
  'lib.badMel': None;
  'rpc.timeout': { detail: string };
  'rpc.refused': None;
  'rpc.status': { n: number };
  'rpc.closed': None;
  'rpc.noProgram': { prog: number; host: string };
  'nfs.mount': { status: number };
  'nfs.lookup': { name: string; status: number };
  'nfs.read': { status: number };
  'db.field': { type: string };
  'db.header': None;
  'db.message': None;
  'db.closed': None;
  'db.timeout': None;
  'db.noReply': { host: string };
  'db.noNumber': None;
  'db.unavailable': None;
  'db.unexpected': { type: string };
  'db.noTitle': None;
  'anlz.bad': None;
}

export type MsgKey = keyof MsgArgs;
export type Msg = { [K in MsgKey]: { k: K; a: MsgArgs[K] } }[MsgKey];
/** Textes des messages dans une langue ; `r` traduit un message contenu dans un autre (cause). */
export type MsgDict = { [K in MsgKey]: (a: MsgArgs[K], r: (m: Msg) => string) => string };

export function msg<K extends MsgKey>(k: K, ...a: MsgArgs[K] extends None ? [] : [MsgArgs[K]]): Msg {
  return { k, a: a[0] ?? {} } as unknown as Msg;
}

export function renderMsg(m: Msg, d: MsgDict): string {
  // code inconnu (page ouverte avant une mise à jour du moteur) : le code plutôt que rien
  const f = d[m.k] as ((a: unknown, r: (m: Msg) => string) => string) | undefined;
  return f ? f(m.a, (x) => renderMsg(x, d)) : String(m.k);
}

/** Messages signalés dans la barre du haut : aucune platine ne peut marcher tant que ce n'est pas réglé. */
const ALERTS = new Set<MsgKey>(['iface.waiting', 'prolink.sendRefusedMac', 'prolink.sendBlocked', 'prolink.muteMac', 'prolink.muteWin', 'prolink.muteLinux', 'nfs.mount', 'rpc.refused']);
export const isAlert = (m: Msg | null): boolean => !!m && (ALERTS.has(m.k) || ('cause' in m.a && isAlert(m.a.cause)));

/** Erreur à montrer à l'utilisateur. `message` (journaux) est en français. */
export class MsgError extends Error {
  constructor(readonly msg: Msg) {
    super(renderMsg(msg, fr.msg));
  }
}

export const msgOf = (e: unknown): Msg => (e instanceof MsgError ? e.msg : msg('raw', { text: e instanceof Error ? e.message : String(e) }));
