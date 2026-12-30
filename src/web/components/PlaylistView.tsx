// Mode Local : playlists et morceaux, sous le player.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { LibraryTrack } from '../../shared/types';
import { formatClock, normalizeTc } from '../../shared/timecode';
import { AUDIO_EXT, canLinkFiles, droppedFiles, importFiles, reanalyzeFromServer, relocate, TRACK_MIME } from '../audioImport';
import { focusOnMount } from '../sections';
import { getState, send, useAppState } from '../store';
import { Dropdown, MenuItem, MenuLabel } from './Dropdown';
import { LOCAL_DECK, localCmd } from './LocalPlayer';
import { T, tr } from '../i18n';

const ALL = '__all__';
const ROW_MIME = 'application/x-axis-row';

export function PlaylistView() {
  const st = useAppState();
  const lib = st.library;
  const cfg = st.config;
  const [selected, setSelected] = useState<string>(ALL);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [plFilter, setPlFilter] = useState('');
  const [editingOffset, setEditingOffset] = useState<string | null>(null);
  // saisie en cours de l'offset d'une ligne : gardée ici, sinon chaque rafraîchissement de la liste
  // (position du player, ~20 fois par seconde) remettrait la valeur enregistrée dans le champ
  const [offsetDraft, setOffsetDraft] = useState('');
  const offsetCancelled = useRef(false);
  const renameCancelled = useRef(false);
  const editOffset = (id: string, current: string | undefined) => {
    offsetCancelled.current = false;
    setOffsetDraft(current ?? '');
    setEditingOffset(id);
  };
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  // sélection multiple (ids) et point de départ des sélections Maj + clic
  const [sel, setSel] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [batchOffset, setBatchOffset] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const addInput = useRef<HTMLInputElement>(null);
  const relocateInput = useRef<HTMLInputElement>(null);
  const relocating = useRef<LibraryTrack | null>(null);
  const canLink = canLinkFiles() && !st.readOnly;

  const playlist = lib.playlists.find((p) => p.id === selected);
  if (selected !== ALL && !playlist) setSelected(ALL);
  const byId = new Map(lib.tracks.map((t) => [t.id, t]));
  const base: LibraryTrack[] = playlist
    ? playlist.trackIds.map((id) => byId.get(id)).filter((t): t is LibraryTrack => !!t)
    : [...lib.tracks].sort((a, b) => a.addedAt - b.addedAt);
  const q = filter.trim().toLowerCase();
  const tracks = q ? base.filter((t) => `${t.title} ${t.artist} ${t.fileName}`.toLowerCase().includes(q)) : base;
  // étapes d'import en cours, par nom de fichier ; les fichiers déjà listés affichent l'étape dans leur ligne
  const jobs = new Map(st.imports.map((j) => [j.name, j.step]));
  const listed = new Set(tracks.map((t) => t.fileName));
  const loadedKey = st.decks.find((d) => d.deck === LOCAL_DECK)?.track?.key;
  const playing = !!st.decks.find((d) => d.deck === LOCAL_DECK)?.playing;

  // la sélection ne garde que les morceaux affichés (changement de playlist, recherche, suppression)
  const visibleIds = tracks.map((t) => t.id).join(',');
  useEffect(() => {
    const vis = new Set(visibleIds.split(','));
    setSel((s) => (([...s].every((id) => vis.has(id)) ? s : new Set([...s].filter((id) => vis.has(id))))));
  }, [visibleIds]);
  const selTracks = tracks.filter((t) => sel.has(t.id));

  /** Clic sur une ligne : seule (clic), ajout / retrait (Ctrl ou Cmd), plage (Maj). */
  const clickRow = (e: MouseEvent, t: LibraryTrack) => {
    if ((e.target as HTMLElement).closest('button, input, .dd')) return;
    bodyRef.current?.focus({ preventScroll: true });
    if (e.shiftKey && anchor.current) {
      const ids = tracks.map((x) => x.id);
      const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(t.id)].sort((x, y) => x - y);
      if (a >= 0) return setSel(new Set([...(e.ctrlKey || e.metaKey ? sel : []), ...ids.slice(a, b + 1)]));
    }
    anchor.current = t.id;
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(sel);
      if (next.has(t.id)) next.delete(t.id);
      else next.add(t.id);
      return setSel(next);
    }
    setSel(new Set([t.id]));
  };

  /** Retire la sélection de la playlist affichée, ou de la bibliothèque (les fichiers ne sont jamais supprimés). */
  const removeSelection = () => {
    if (!selTracks.length || st.readOnly) return;
    const n = selTracks.length;
    const what = n > 1 ? T.pl.selected(n) : T.pl.quoted(selTracks[0].title);
    if (playlist) {
      if (n > 1 && !confirm(T.pl.removeFromConfirm(what, playlist.name))) return;
      for (const t of selTracks) send({ t: 'playlistRemove', id: playlist.id, trackId: t.id });
    } else {
      if (!confirm(n > 1 ? T.pl.removeAllConfirm(what) : T.pl.removeOneConfirm(selTracks[0].title))) return;
      for (const t of selTracks) send({ t: 'trackDelete', id: t.id });
    }
    setSel(new Set());
  };

  const applyBatchOffset = (value: string | null) => {
    const raw = value?.trim() || null;
    const v = raw && cfg ? normalizeTc(raw, cfg.timecode.fps) : raw;
    if (raw && !v) return alert(T.common.badTc(raw));
    send({ t: 'setTrackOffsets', keys: selTracks.map((t) => t.id), offset: v });
    setBatchOffset('');
  };

  /** Clavier dans la liste : Suppr retire la sélection, Échap désélectionne, Ctrl/Cmd + A sélectionne tout. */
  const onListKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel.size) {
      e.preventDefault();
      // la touche ne doit pas aussi agir ailleurs (éditeur de sections ouvert)
      e.stopPropagation();
      removeSelection();
    } else if (e.key === 'Escape' && sel.size) {
      setSel(new Set());
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      setSel(new Set(tracks.map((t) => t.id)));
    }
  };

  const load = (t: LibraryTrack, play = false) => {
    if (!t.analyzed || st.readOnly) return;
    localCmd({ action: 'load', trackId: t.id });
    if (play) localCmd({ action: 'play' });
  };

  const onDropFiles = (e: DragEvent) => {
    e.preventDefault();
    // une ligne transmet ses fichiers ici : sans ça, le dépôt remonte aussi à la liste (import en double)
    e.stopPropagation();
    setDropTarget(null);
    if (!canLink) return;
    const files = droppedFiles(e);
    if (files.length) void importFiles(files, { playlistId: playlist?.id });
  };

  const onDropRow = (e: DragEvent, index: number) => {
    const id = e.dataTransfer?.getData(ROW_MIME);
    if (!id || !playlist) return onDropFiles(e);
    e.preventDefault();
    e.stopPropagation();
    setDropTarget(null);
    send({ t: 'playlistMove', id: playlist.id, trackId: id, toIndex: index });
  };

  const saveOffset = (key: string, value: string) => {
    setEditingOffset(null);
    const raw = value.trim();
    const v = raw && cfg ? normalizeTc(raw, cfg.timecode.fps) : raw;
    if (raw && !v) return alert(T.common.badTc(raw));
    send({ t: 'setTrackOffset', key, offset: v || null });
  };

  const btMessage = st.status?.beatTracker.message;
  const listName = playlist ? playlist.name : T.pl.all;

  /** Dépôt sur une playlist de la colonne : morceau de la liste -> ajout ; fichiers -> liés dans cette playlist. */
  const sideDrop = (target: string, playlistId: string | null) => ({
    onDragOver: (e: DragEvent) => {
      if (st.readOnly) return;
      e.preventDefault();
      setDropTarget(target);
    },
    onDragLeave: () => setDropTarget((t) => (t === target ? null : t)),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setDropTarget(null);
      if (st.readOnly) return;
      // un ou plusieurs morceaux (sélection glissée d'un coup), un id par ligne
      const ids = (e.dataTransfer?.getData(TRACK_MIME) ?? '').split('\n').filter(Boolean);
      if (ids.length) {
        if (playlistId) send({ t: 'playlistAdd', id: playlistId, trackIds: ids });
        return;
      }
      const files = droppedFiles(e);
      if (files.length && canLink) void importFiles(files, { playlistId: playlistId ?? undefined });
    },
  });

  /** Crée une playlist, la sélectionne et passe directement en renommage. */
  const createPlaylist = () => {
    const known = new Set(lib.playlists.map((p) => p.id));
    send({ t: 'playlistCreate', name: T.pl.newName(lib.playlists.length + 1) });
    const wait = setInterval(() => {
      const created = getState().library.playlists.find((p) => !known.has(p.id));
      if (created) {
        clearInterval(wait);
        setPlFilter('');
        setSelected(created.id);
        setRenaming(created.id);
      }
    }, 50);
    setTimeout(() => clearInterval(wait), 2000);
  };

  return (
    <div class="pl">
      <aside class="pl-side">
        {lib.playlists.length > 8 && (
          <input class="pl-side-filter" placeholder={T.pl.filter} value={plFilter} onInput={(e) => setPlFilter((e.target as HTMLInputElement).value)} />
        )}
        <div class="pl-lists">
          <button
            class={`pl-list ${!playlist ? 'active' : ''} ${dropTarget === `side:${ALL}` ? 'drop' : ''}`}
            onClick={() => setSelected(ALL)}
            {...sideDrop(ALL, null)}
          >
            <span class="pl-list-name">{T.pl.all}</span>
            <span class="pl-list-count">{lib.tracks.length}</span>
          </button>
          {lib.playlists.length > 0 && <div class="pl-side-label">{T.pl.playlists}</div>}
          {lib.playlists
            .filter((p) => !plFilter.trim() || p.name.toLowerCase().includes(plFilter.trim().toLowerCase()))
            .map((p) =>
              renaming === p.id ? (
                <input
                  key={p.id}
                  class="pl-rename"
                  ref={focusOnMount}
                  // valeur de départ seulement (la liste se redessine en continu en mode Local)
                  defaultValue={p.name}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') {
                      renameCancelled.current = true;
                      setRenaming(null);
                    }
                  }}
                  onBlur={(e) => {
                    const name = (e.target as HTMLInputElement).value.trim();
                    if (!renameCancelled.current && name && name !== p.name) send({ t: 'playlistRename', id: p.id, name });
                    renameCancelled.current = false;
                    setRenaming(null);
                  }}
                />
              ) : (
                <button
                  key={p.id}
                  class={`pl-list ${selected === p.id ? 'active' : ''} ${dropTarget === `side:${p.id}` ? 'drop' : ''}`}
                  onClick={() => setSelected(p.id)}
                  onDblClick={() => !st.readOnly && setRenaming(p.id)}
                  title={st.readOnly ? p.name : T.pl.renameHint(p.name)}
                  {...sideDrop(`side:${p.id}`, p.id)}
                >
                  <span class="pl-list-name">{p.name}</span>
                  <span class="pl-list-count">{p.trackIds.length}</span>
                  {!st.readOnly && (
                    <span
                      class="pl-list-del"
                      title={T.pl.del}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (confirm(T.pl.delConfirm(p.name))) {
                          send({ t: 'playlistDelete', id: p.id });
                          if (selected === p.id) setSelected(ALL);
                        }
                      }}
                    >
                      ×
                    </span>
                  )}
                </button>
              ),
            )}
        </div>
        {!st.readOnly && (
          <button class="pl-new" onClick={createPlaylist}>
            {T.pl.create}
          </button>
        )}
      </aside>
      <div class="pl-main">
      <div class="pl-head">
        {/* le nom de la liste affichée ; les playlists sont dans la colonne de gauche */}
        <span class="pl-name">{listName}</span>
        <span class="pl-count muted">{T.common.tracks(base.length)}</span>
        <input class="pl-search" placeholder={T.pl.search} value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} />
        {canLink && (
          <button class="pl-add" title={T.pl.addHint} onClick={() => addInput.current?.click()}>
            {T.pl.add}
          </button>
        )}
        <input
          ref={addInput}
          type="file"
          multiple
          accept={AUDIO_EXT.join(',')}
          hidden
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            void importFiles(Array.from(input.files ?? []), { playlistId: playlist?.id });
            input.value = '';
          }}
        />
        <input
          ref={relocateInput}
          type="file"
          accept={AUDIO_EXT.join(',')}
          hidden
          onChange={(e) => {
            const input = e.target as HTMLInputElement;
            const f = input.files?.[0];
            if (f && relocating.current) void relocate(relocating.current, f);
            input.value = '';
          }}
        />
      </div>
      <div
        ref={bodyRef}
        tabIndex={-1}
        onKeyDown={onListKey}
        class={`pl-body ${dropTarget === 'body' ? 'drop' : ''}`}
        onDragOver={(e) => {
          if (!canLink && !e.dataTransfer?.types.includes(ROW_MIME)) return;
          e.preventDefault();
          if (!e.dataTransfer?.types.includes(ROW_MIME)) setDropTarget('body');
        }}
        onDragLeave={() => setDropTarget(null)}
        onDrop={onDropFiles}
      >
        {selTracks.length >= 2 && !st.readOnly && (
          <div class="pl-selbar">
            <span class="pl-selcount">{T.common.tracks(selTracks.length)}</span>
            <form
              class="pl-seloffset"
              onSubmit={(e) => {
                e.preventDefault();
                applyBatchOffset(batchOffset);
              }}
            >
              <input class="mono" placeholder="Offset HH:MM:SS:FF" value={batchOffset} onInput={(e) => setBatchOffset((e.target as HTMLInputElement).value)} />
              <button type="submit" disabled={!batchOffset.trim()} title={T.pl.applyHint}>
                {T.pl.apply}
              </button>
            </form>
            <button class="link-btn" title={T.pl.resetOffsetHint} onClick={() => applyBatchOffset(null)}>
              {T.pl.resetOffset}
            </button>
            <span class="pl-selsp" />
            {lib.playlists.filter((p) => p.id !== playlist?.id).length > 0 && (
              <Dropdown label={T.pl.addTo} title={T.pl.addToHint}>
                {(close) =>
                  lib.playlists
                    .filter((p) => p.id !== playlist?.id)
                    .map((p) => (
                      <MenuItem key={p.id} onClick={() => (send({ t: 'playlistAdd', id: p.id, trackIds: selTracks.map((t) => t.id) }), close())}>
                        {p.name}
                      </MenuItem>
                    ))
                }
              </Dropdown>
            )}
            <button class="pl-seldel" title={T.pl.delKey} onClick={removeSelection}>
              {playlist ? T.pl.removeFrom : T.pl.removeAll}
            </button>
            <button class="pl-selclose" title={T.pl.deselect} onClick={() => setSel(new Set())}>
              ×
            </button>
          </div>
        )}
        {tracks.length > 0 && (
          <div class="pl-row pl-cols">
            <span />
            <span>#</span>
            <span>{T.pl.colTitle}</span>
            <span class="r">BPM</span>
            <span class="r">{T.pl.colLength}</span>
            <span>{T.pl.colOffset}</span>
            <span />
          </div>
        )}
        {btMessage && ['bt.downloading', 'bt.failed', 'bt.unavailable'].includes(btMessage.k) && (
          <div class="pl-model">{tr(btMessage)}</div>
        )}
        {st.imports.filter((j) => !listed.has(j.name)).map((j) => (
          <div class="pl-row importing" key={`imp-${j.name}`}>
            <span class="pl-play"><span class="spinner" /></span>
            <span />
            <span class="pl-t">
              <span class="pl-title">{j.name}</span>
              <span class="pl-sub">{T.imp[j.step]}</span>
            </span>
          </div>
        ))}
        {tracks.map((t, i) => {
          const loaded = t.id === loadedKey;
          // analyse en cours (file d'import) : l'étape s'affiche dans la ligne du morceau
          const step = jobs.get(t.fileName);
          const offset = cfg?.timecode.trackOffsets[t.id];
          return (
            <div
              key={t.id}
              class={`pl-row ${sel.has(t.id) ? 'selected' : ''} ${loaded ? 'loaded' : ''} ${t.missing ? 'missing' : ''} ${!t.analyzed ? 'pending' : ''} ${dropTarget === t.id ? 'drop-row' : ''}`}
              draggable={!st.readOnly}
              onClick={(e) => clickRow(e, t)}
              onDragStart={(e) => {
                // glisser une ligne sélectionnée emporte toute la sélection (vers une playlist)
                const ids = sel.has(t.id) && sel.size > 1 ? selTracks.map((x) => x.id) : [t.id];
                e.dataTransfer?.setData(TRACK_MIME, ids.join('\n'));
                if (playlist) e.dataTransfer?.setData(ROW_MIME, t.id);
              }}
              onDragOver={(e) => {
                if (playlist && e.dataTransfer?.types.includes(ROW_MIME)) {
                  e.preventDefault();
                  e.stopPropagation();
                  setDropTarget(t.id);
                }
              }}
              onDrop={(e) => onDropRow(e, i)}
              onDblClick={() => load(t)}
              title={`${t.path}\n${t.missing ? T.pl.missing : T.pl.loadHint}`}
            >
              <button
                class="pl-play"
                disabled={!t.analyzed || st.readOnly}
                title={loaded && playing ? T.pl.pause : T.pl.loadPlay}
                onClick={() => (loaded ? localCmd({ action: playing ? 'pause' : 'play' }) : load(t, true))}
              >
                {loaded && playing ? (
                  <span class="eq"><i /><i /><i /></span>
                ) : !t.analyzed && step ? (
                  <span class="spinner" />
                ) : (
                  <svg viewBox="0 0 16 16" width="12" height="12"><path d="M5 3.5v9l7.5-4.5z" fill="currentColor" /></svg>
                )}
              </button>
              <span class="pl-n mono">{i + 1}</span>
              <span class="pl-t">
                <span class="pl-title">{t.title}</span>
                <span class="pl-sub">
                  {t.missing ? <span class="warn">{T.pl.missing}</span> : step ? <span class="pl-step">{T.imp[step]}</span> : t.artist || t.fileName}
                </span>
              </span>
              <span class="r mono">{t.analyzed && t.bpm ? t.bpm.toFixed(1) : '—'}</span>
              <span class="r mono muted">{t.analyzed ? formatClock(t.durationMs) : '—'}</span>
              <span class="pl-tc" onDblClick={(e) => e.stopPropagation()}>
                {editingOffset === t.id ? (
                  <input
                    class="mono"
                    ref={focusOnMount}
                    placeholder="HH:MM:SS:FF"
                    value={offsetDraft}
                    onInput={(e) => setOffsetDraft((e.target as HTMLInputElement).value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') {
                        offsetCancelled.current = true;
                        setEditingOffset(null);
                      }
                    }}
                    onBlur={() => (offsetCancelled.current ? setEditingOffset(null) : saveOffset(t.id, offsetDraft))}
                  />
                ) : (
                  <button class={`pl-tc-btn mono ${offset ? '' : 'muted'}`} disabled={st.readOnly} title={T.pl.offsetHint} onClick={() => editOffset(t.id, offset)}>
                    {offset ?? T.common.offsetDeck}
                  </button>
                )}
              </span>
              <span class="pl-actions" onDblClick={(e) => e.stopPropagation()}>
                {t.missing && canLink ? (
                  <button class="link-btn" onClick={() => ((relocating.current = t), relocateInput.current?.click())}>{T.pl.relocate}</button>
                ) : !t.analyzed && !step && !st.readOnly ? (
                  <button class="link-btn" onClick={() => void reanalyzeFromServer(t)}>{T.pl.analyze}</button>
                ) : null}
                {!st.readOnly && (
                  <Dropdown label={<span class="dots">⋯</span>} title={T.pl.actions} bare>
                    {(close) => (
                      <>
                        {lib.playlists.filter((p) => p.id !== playlist?.id).length > 0 && <MenuLabel>{T.pl.addTo}</MenuLabel>}
                        {lib.playlists
                          .filter((p) => p.id !== playlist?.id)
                          .map((p) => (
                            <MenuItem key={p.id} active={p.trackIds.includes(t.id)} onClick={() => (send({ t: 'playlistAdd', id: p.id, trackIds: [t.id] }), close())}>
                              {p.name}
                            </MenuItem>
                          ))}
                        {lib.playlists.filter((p) => p.id !== playlist?.id).length > 0 && <div class="dd-sep" />}
                        {playlist ? (
                          <MenuItem onClick={() => (send({ t: 'playlistRemove', id: playlist.id, trackId: t.id }), close())}>{T.pl.removeFrom}</MenuItem>
                        ) : (
                          <MenuItem
                            onClick={() => {
                              close();
                              if (confirm(T.pl.removeOneConfirm(t.title))) send({ t: 'trackDelete', id: t.id });
                            }}
                          >
                            {T.pl.removeAll}
                          </MenuItem>
                        )}
                      </>
                    )}
                  </Dropdown>
                )}
              </span>
            </div>
          );
        })}
        {tracks.length === 0 && st.imports.length === 0 && (
          <div class="pl-empty">
            {q ? (
              <span class="muted">{T.pl.noResult}</span>
            ) : canLink ? (
              <>
                <button class="pl-add-big" onClick={() => addInput.current?.click()}>{T.pl.addBig}</button>
                <span class="muted">{T.pl.orDrop}</span>
              </>
            ) : (
              <span class="muted">{playlist ? T.pl.emptyList : T.pl.addElsewhere}</span>
            )}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}
