import { getState, liveDecks, setPinned, useAppState } from '../store';
import { Deck } from './Deck';
import { LocalPlayer } from './LocalPlayer';
import { PlaylistView } from './PlaylistView';

export function DecksPanel() {
  const st = useAppState();
  const mode = st.status?.mode ?? st.config?.sources.mode ?? 'prolink';
  if (mode === 'local') {
    return (
      <section class="decks local-view">
        <LocalPlayer />
        <PlaylistView />
      </section>
    );
  }
  // aplat violet : decks à l'écoute (voie ouverte sur la table, sinon master) ; liseré : deck épinglé
  const live = new Set(liveDecks(st).map((d) => d.deck));
  const tcByDeck = new Map(st.tc.filter((o) => o.id !== 'master').map((o) => [Number(o.id), o]));
  // les 6 platines possibles, toujours : celles hors ligne se replient et laissent leur place aux autres
  const online = st.decks.filter((d) => d.online).length;
  const density = online <= 2 ? 2 : online <= 4 ? 4 : 6;
  return (
    <section class={`decks deck-list n${density}`}>
      {[1, 2, 3, 4, 5, 6].map((n) => (
        <Deck
          key={n}
          slot={n}
          deck={st.decks.find((d) => d.deck === n)}
          selected={n === st.pinned}
          live={live.has(n)}
          tc={tcByDeck.get(n)}
          readOnly={st.readOnly}
          onSelect={() => setPinned(getState().pinned === n ? null : n)}
        />
      ))}
    </section>
  );
}
