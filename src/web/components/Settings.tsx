// Réglages : volet à droite (les decks restent visibles à côté), sections à gauche, lignes « libellé + explication / commande ».
// Chaque changement s'applique tout de suite (le moteur ne relance que ce qui a changé).

import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { AudioApi, AudioDevice, AxisConfig, FrameRate, LinuxAudioApi, SourceMode } from '../../shared/types';
import { normalizeTc, parseTc } from '../../shared/timecode';
import { send, updateConfig, useAppState } from '../store';
import { Group, NumberInput, Row, Select, TextInput, Toggle } from './ui';
import { T, tr } from '../i18n';

type Section = 'source' | 'analysis' | 'network' | 'timecode' | 'outputs' | 'web';

/** Ce que les réglages affichent : sans cette liste, ils se redessineraient à chaque message des decks (~30/s). */
const USED = ['config', 'status', 'interfaces', 'audioDevices', 'audioApis', 'version'] as const;

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

const SECTIONS: { id: Section; icon: string; group: 'groupGeneral' | 'groupNetwork' | 'groupOutputs' }[] = [
  { id: 'source', icon: 'M3 5.5h9l-2.5-2.5M13 10.5H4l2.5 2.5', group: 'groupGeneral' },
  { id: 'analysis', icon: 'M3 12.5l3-4 2.5 2.5L13 4.5M10 4.5h3v3', group: 'groupGeneral' },
  { id: 'network', icon: 'M3 6.5a7 7 0 0110 0M5 9a4 4 0 016 0M8 12h.01', group: 'groupNetwork' },
  { id: 'timecode', icon: 'M8 4.5V8l2.4 1.6M14 8A6 6 0 112 8a6 6 0 0112 0z', group: 'groupOutputs' },
  { id: 'outputs', icon: 'M2.5 4h11M2.5 8h11M2.5 12h11M5.5 2.5v3M10.5 6.5v3M7 10.5v3', group: 'groupOutputs' },
  { id: 'web', icon: 'M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 014 4l-1 1M9 11.5l-1 1a2.8 2.8 0 01-4-4l1-1', group: 'groupOutputs' },
];

const sectionName = (id: Section): string => (id === 'timecode' ? T.common.timecode : T.set[id]);

const OUTPUTS = ['1', '2', '3', '4', '5', '6', 'master'];

export function Settings({ onClose, onAbout }: { onClose: () => void; onAbout: () => void }) {
  const st = useAppState(USED);
  const [section, setSection] = useState<Section>('source');

  useEffect(() => {
    // après l'animation d'ouverture : lister les cartes son occupe le moteur quelques ms, dans le même processus que
    // la fenêtre. D'ici là, la liste déjà connue est affichée.
    const refresh = setTimeout(() => send({ t: 'refreshInterfaces' }), 350);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !(e.target instanceof HTMLInputElement) && onClose();
    window.addEventListener('keydown', onKey);
    return () => (clearTimeout(refresh), window.removeEventListener('keydown', onKey));
  }, []);

  // téléphone : le menu des sections défile en largeur, la section choisie reste visible
  useEffect(() => document.querySelector('.set-nav-item.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }), [section]);

  const cfg = st.config;
  if (!cfg) return null;
  return (
    <div class="modal-back drawer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal settings">
        <nav class="set-nav">
          <h1 class="set-title">{T.common.settings}</h1>
          {SECTIONS.map((s, i) => (
            <Fragment key={s.id}>
              {s.group !== SECTIONS[i - 1]?.group && <div class="set-nav-group">{T.set[s.group]}</div>}
              <button class={`set-nav-item ${section === s.id ? 'active' : ''}`} onClick={() => setSection(s.id)}>
                <Icon d={s.icon} />
                {sectionName(s.id)}
              </button>
            </Fragment>
          ))}
          <button class="set-version" onClick={onAbout} title={T.about.title}>
            Arielo {st.version}
            <span>{T.about.link}</span>
          </button>
        </nav>
        <div class="set-body" key={section}>
          {section === 'source' && <SourceSection cfg={cfg} />}
          {section === 'analysis' && <AnalysisSection cfg={cfg} />}
          {section === 'network' && <NetworkSection cfg={cfg} />}
          {section === 'timecode' && <TimecodeSection cfg={cfg} />}
          {section === 'outputs' && <OutputsSection cfg={cfg} />}
          {section === 'web' && <WebSection cfg={cfg} />}
        </div>
        <button class="set-close" title={T.common.close} onClick={onClose}>
          ×
        </button>
      </div>
    </div>
  );
}

function Head({ title, sub }: { title: string; sub: string }) {
  return (
    <div class="set-head">
      <h2>{title}</h2>
      <p>{sub}</p>
    </div>
  );
}

const set = updateConfig;

// ---------------------------------------------------------------- source

function SourceSection({ cfg }: { cfg: AxisConfig }) {
  return (
    <>
      <Head title={T.set.source} sub={T.set.sourceSub} />
      <Group>
        <Row label={T.set.sourceRow} hint={T.set.sourceHint}>
          <Select wide value={cfg.sources.mode} options={[
              { value: 'prolink', label: T.set.modeProlink },
              { value: 'tcnet', label: T.set.modeTcnet },
              { value: 'local', label: T.set.modeLocal },
              { value: 'sim', label: T.set.modeSim },
            ]} onChange={(v) => set((c) => (c.sources.mode = v))} />
        </Row>
      </Group>
      <Group title="Pro DJ Link">
        <Row
          label={T.set.number}
          hint={T.set.numberHint}
        >
          <NumberInput value={cfg.sources.virtualPlayer} min={7} max={15} onChange={(v) => set((c) => (c.sources.virtualPlayer = v))} />
        </Row>
      </Group>
      <p class="set-note">{T.set.rekordboxNote}</p>
    </>
  );
}

// ---------------------------------------------------------------- analyse

function AnalysisSection({ cfg }: { cfg: AxisConfig }) {
  const st = useAppState(USED);
  const b = st.status?.beatTracker;
  const downloading = b?.progress !== null && b?.progress !== undefined;
  const failed = !!b && !downloading && b.message?.k === 'bt.failed';
  const n = st.status?.annotations ?? 0;
  return (
    <>
      <Head title={T.set.analysis} sub={T.set.analysisSub} />
      <Group title="Beat This!">
        <Row
          label={T.set.bt}
          hint={T.set.btHint}
        >
          <Toggle on={cfg.analysis.beatThis} disabled={!b?.available} onChange={(v) => set((c) => (c.analysis.beatThis = v))} />
        </Row>
        {b && (
          <Row
            label={
              <span class="bt-state">
                <span class={`dot ${b.installed ? 'ok' : failed ? 'err' : ''}`} />
                {!b.available
                  ? T.set.btNoOnnx
                  : b.installed
                    ? T.set.btInstalled(b.sizeMb)
                    : downloading
                      ? T.set.btProgress(b.progress ?? 0)
                      : T.set.btMissing(b.sizeMb)}
              </span>
            }
            hint={
              failed
                ? tr(b.message)
                : cfg.analysis.beatThis && b.available && !b.installed && !downloading
                  ? T.set.btMissingHint
                  : !cfg.analysis.beatThis && b.installed
                    ? T.set.btUnusedHint
                    : undefined
            }
          >
            {b.available && !b.installed && !downloading && (
              <button class="primary" onClick={() => send({ t: 'beatThisModel', action: 'download' })}>
                {T.set.download}
              </button>
            )}
            {b.installed && (
              <button
                onClick={() => {
                  if (confirm(T.set.btRemoveConfirm(b.sizeMb))) send({ t: 'beatThisModel', action: 'remove' });
                }}
              >
                {T.set.remove}
              </button>
            )}
          </Row>
        )}
        {downloading && (
          <div class="bt-progress">
            <div style={{ width: `${b!.progress}%` }} />
          </div>
        )}
      </Group>
      <Group title={T.common.structure}>
        <Row
          label={T.set.editor}
          hint={T.set.editorHint}
        >
          <Toggle on={!!cfg.analysis.editor} onChange={(v) => set((c) => (c.analysis.editor = v))} />
        </Row>
        <Row
          label={T.set.fixed(n)}
          hint={T.set.fixedHint}
        >
          {n > 0 && (
            <button
              onClick={() => {
                if (confirm(T.set.clearConfirm(n))) send({ t: 'clearAnnotations' });
              }}
            >
              {T.set.clear}
            </button>
          )}
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- réseau

function NetworkSection({ cfg }: { cfg: AxisConfig }) {
  const st = useAppState(USED);
  const options = (all: boolean) => {
    const o: { value: string | null; label: string }[] = [
      { value: null, label: all ? T.set.allIfaces : T.set.autoIface },
      ...st.interfaces.map((i) => ({ value: i.name, label: `${i.name} — ${i.address}` })),
    ];
    return o;
  };
  const iface = (value: string | null, onChange: (v: string | null) => void, all = false) => {
    const o = options(all);
    if (value && !o.some((x) => x.value === value)) o.push({ value, label: T.set.absent(value) });
    return <Select wide value={value} options={o} onChange={onChange} />;
  };
  return (
    <>
      <Head title={T.set.network} sub={T.set.networkSub} />
      <Group
        title={T.set.inputs}
        aside={
          <button class="link-btn" onClick={() => send({ t: 'refreshInterfaces' })}>
            {T.top.refresh}
          </button>
        }
      >
        <Row label="Pro DJ Link" hint={T.set.prolinkHint}>
          {iface(cfg.network.prolinkIface, (v) => set((c) => (c.network.prolinkIface = v)))}
        </Row>
        <Row label="TCNet" hint={T.set.tcnetHint}>
          {iface(cfg.network.tcnetIface, (v) => set((c) => (c.network.tcnetIface = v)))}
        </Row>
      </Group>
      <Group title={T.set.groupOutputs}>
        <Row label="Art-Net Timecode">{iface(cfg.network.artnetIface, (v) => set((c) => (c.network.artnetIface = v)))}</Row>
        <Row label={T.set.webUi} hint={T.set.webUiHint}>
          {iface(cfg.network.webIface, (v) => set((c) => (c.network.webIface = v)), true)}
        </Row>
        <Row label={T.set.webPort} hint={T.set.webPortHint}>
          <NumberInput value={cfg.network.webPort} min={1024} max={65535} width={76} onChange={(v) => set((c) => (c.network.webPort = v))} />
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- timecode

/** Arielo runs on Linux (not necessarily this browser): audio interfaces are chosen by name there. */
const onLinux = (st: { audioApis: string[] }) => st.audioApis.includes('system');

/** The audio interface chosen for the LTC, if it is there. */
const ltcDevice = (st: { audioApis: string[]; audioDevices: AudioDevice[] }, { timecode: { ltc } }: AxisConfig) =>
  st.audioDevices.find((d) => (onLinux(st) ? d.name === ltc.linuxDevice : d.id === ltc.deviceId));

function TimecodeSection({ cfg }: { cfg: AxisConfig }) {
  const st = useAppState(USED);
  const tc = cfg.timecode;
  const linux = onLinux(st);
  return (
    <>
      <Head title={T.common.timecode} sub={T.set.timecodeSub} />
      <Group>
        <Row label={T.set.rate}>
          <Select
            value={tc.fps}
            options={[
              { value: 24 as FrameRate, label: '24 fps' },
              { value: 25 as FrameRate, label: '25 fps (EBU)' },
              { value: 29.97 as FrameRate, label: '29.97 drop-frame' },
              { value: 30 as FrameRate, label: '30 fps' },
            ]}
            onChange={(v) => set((c) => (c.timecode.fps = v))}
          />
        </Row>
        <Row label={T.set.paused}>
          <Select
            value={tc.whenPaused}
            options={[
              { value: 'stop', label: T.set.pausedStop },
              { value: 'freeze', label: T.set.pausedFreeze },
            ]}
            onChange={(v) => set((c) => (c.timecode.whenPaused = v))}
          />
        </Row>
        <Row label={T.set.trackOffsets} hint={T.set.trackOffsetsHint}>
          <Toggle on={tc.useTrackOffsets} onChange={(v) => set((c) => (c.timecode.useTrackOffsets = v))} />
        </Row>
      </Group>
      <Group title="Art-Net Timecode">
        <Row label={T.set.sendArtnet}>
          <Toggle on={tc.artnet.enabled} onChange={(v) => set((c) => (c.timecode.artnet.enabled = v))} />
        </Row>
        <Row label={T.set.target} hint={T.set.targetHint}>
          <TextInput value={tc.artnet.target} placeholder="broadcast" onChange={(v) => set((c) => (c.timecode.artnet.target = v || 'broadcast'))} />
        </Row>
        <Row label={T.set.port}>
          <NumberInput value={tc.artnet.port} min={1} max={65535} width={76} onChange={(v) => set((c) => (c.timecode.artnet.port = v))} />
        </Row>
      </Group>
      <Group title={T.set.ltc}>
        <Row label={T.set.sendLtc} hint={st.audioDevices.length > 0 ? undefined : st.audioApis.length ? T.set.noAudioApi : T.set.noAudio}>
          <Toggle on={tc.ltc.enabled} onChange={(v) => set((c) => (c.timecode.ltc.enabled = v))} />
        </Row>
        {st.audioApis.length > 0 && (
          <Row label={T.set.audioApi} hint={linux ? T.set.audioApiHintLinux : T.set.audioApiHint}>
            <Select
              value={linux ? tc.ltc.linuxApi : tc.ltc.api}
              options={st.audioApis.map((a) => ({ value: a, label: T.set.audioApis[a] }))}
              onChange={(v) => set((c) => void (linux ? (c.timecode.ltc.linuxApi = v as LinuxAudioApi) : (c.timecode.ltc.api = v as AudioApi)))}
            />
          </Row>
        )}
        <Row label={T.set.audio}>
          {linux ? (
            <Select
              wide
              value={tc.ltc.linuxDevice}
              options={[
                { value: null, label: '—' },
                ...st.audioDevices.map((d) => ({ value: d.name as string | null, label: T.set.audioOutputs(d.name, d.outputChannels) })),
                // unplugged: still the one chosen, it is opened again when it comes back
                ...(tc.ltc.linuxDevice !== null && !ltcDevice(st, cfg) ? [{ value: tc.ltc.linuxDevice, label: T.set.audioAbsent(tc.ltc.linuxDevice) }] : []),
              ]}
              onChange={(v) => set((c) => (c.timecode.ltc.linuxDevice = v))}
            />
          ) : (
            <Select
              wide
              value={tc.ltc.deviceId}
              options={[{ value: null, label: '—' }, ...st.audioDevices.map((d) => ({ value: d.id as number | null, label: T.set.audioOutputs(d.name, d.outputChannels) }))]}
              onChange={(v) => set((c) => (c.timecode.ltc.deviceId = v))}
            />
          )}
        </Row>
        <Row label={T.set.sampleRate}>
          <Select
            value={tc.ltc.sampleRate}
            options={[
              { value: 44100, label: '44.1 kHz' },
              { value: 48000, label: '48 kHz' },
              { value: 96000, label: '96 kHz' },
            ]}
            onChange={(v) => set((c) => (c.timecode.ltc.sampleRate = v))}
          />
        </Row>
        <Row label={T.set.level}>
          <NumberInput value={tc.ltc.levelDb} min={-40} max={0} suffix="dBFS" onChange={(v) => set((c) => (c.timecode.ltc.levelDb = v))} />
        </Row>
      </Group>
    </>
  );
}

// ---------------------------------------------------------------- outputs

function OutputsSection({ cfg }: { cfg: AxisConfig }) {
  const st = useAppState(USED);
  const fps = cfg.timecode.fps;
  const device = ltcDevice(st, cfg);
  return (
    <>
      <Head title={T.set.outputs} sub={T.set.outputsSub} />
      <Group>
        <div class="out-row out-head">
          <span>{T.set.colOutput}</span>
          <span>{T.set.colOn}</span>
          <span>{T.set.colStream}</span>
          <span>{T.set.colChannel}</span>
          <span>{T.set.colOffset}</span>
        </div>
        {OUTPUTS.map((id) => {
          const o = cfg.timecode.outputs[id];
          if (!o) return null;
          const channels = Math.max(device?.outputChannels ?? 8, (o.ltcChannel ?? 0) + 1);
          return (
            <div class="out-row" key={id}>
              <span class="out-name">{id === 'master' ? 'Master' : `Deck ${id}`}</span>
              <Toggle on={o.enabled} onChange={(v) => set((c) => (c.timecode.outputs[id].enabled = v))} />
              <NumberInput value={o.artnetStream} min={0} max={255} width={56} onChange={(v) => set((c) => (c.timecode.outputs[id].artnetStream = v))} />
              <Select
                value={o.ltcChannel}
                options={[{ value: null, label: '—' }, ...Array.from({ length: channels }, (_, ch) => ({ value: ch as number | null, label: T.set.channel(ch + 1) }))]}
                onChange={(v) => set((c) => (c.timecode.outputs[id].ltcChannel = v))}
              />
              <TextInput mono width={120} value={o.offset} placeholder="HH:MM:SS:FF" valid={(v) => !!parseTc(v, fps)} format={(v) => normalizeTc(v, fps) ?? v} onChange={(v) => set((c) => (c.timecode.outputs[id].offset = v))} />
            </div>
          );
        })}
      </Group>
      <p class="set-note">{T.set.outputsNote}</p>
    </>
  );
}

// ---------------------------------------------------------------- accès web

function WebSection({ cfg }: { cfg: AxisConfig }) {
  const st = useAppState(USED);
  const [copied, setCopied] = useState<string | null>(null);
  const urls = st.status?.webUrls ?? [];
  return (
    <>
      <Head title={T.set.web} sub={T.set.webSub} />
      <Group title={T.set.links}>
        {urls.length === 0 && <Row label={T.set.noLink} />}
        {urls.map((u) => (
          <Row label={<span class="web-url mono">{u}</span>} key={u}>
            <button
              onClick={() => {
                void navigator.clipboard?.writeText(u);
                setCopied(u);
                setTimeout(() => setCopied(null), 1500);
              }}
            >
              {copied === u ? T.set.copied : T.set.copy}
            </button>
          </Row>
        ))}
      </Group>
      <Group>
        <Row label={T.set.remote} hint={T.set.remoteHint}>
          <Toggle on={cfg.web.allowRemoteControl} onChange={(v) => set((c) => (c.web.allowRemoteControl = v))} />
        </Row>
      </Group>
    </>
  );
}

