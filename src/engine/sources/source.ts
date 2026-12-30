import { EventEmitter } from 'node:events';
import type { DeckState, DeviceInfo, SourceKind } from '../../shared/types';
import type { TrackAssets } from '../media/types';
import type { Msg } from '../../shared/i18n/messages';

export type DeckPatch = Partial<Omit<DeckState, 'deck' | 'source' | 'track' | 'analysis'>>;

/**
 * Une source de decks (Pro DJ Link, TCNet, simulateur).
 * Événements :
 *  - 'deck'    (deck: number, patch: DeckPatch)
 *  - 'unload'  (deck: number)                       plus de morceau chargé
 *  - 'track'   (deck: number, assets: TrackAssets)  morceau chargé + données d'analyse
 *  - 'devices' (devices: DeviceInfo[])
 *  - 'status'  (running: boolean, message: Msg)
 */
export abstract class DeckSource extends EventEmitter {
  abstract readonly kind: SourceKind;
  abstract start(): Promise<void>;
  abstract stop(): Promise<void>;

  protected deck(deck: number, patch: DeckPatch): void {
    this.emit('deck', deck, patch);
  }
  protected track(deck: number, assets: TrackAssets): void {
    this.emit('track', deck, assets);
  }
  protected unload(deck: number): void {
    this.emit('unload', deck);
  }
  protected devices(list: DeviceInfo[]): void {
    this.emit('devices', list);
  }
  protected status(running: boolean, message: Msg): void {
    this.emit('status', running, message);
  }
}
