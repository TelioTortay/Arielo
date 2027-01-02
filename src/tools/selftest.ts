// Autotest : maths timecode, LTC (encodage puis décodage), Art-Net, chaînes PDB, analyseur de structure.
//   npm test

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseAnlz } from '../engine/media/anlz';
import type { FrameRate } from '../shared/types';
import { formatTc, framesToTc, msToFrames, normalizeTc, parseTc, tcToFrames, type Timecode } from '../shared/timecode';
import { extrapolate } from '../shared/position';
import { buildBeatGrid } from '../engine/analysis/beats';
import { adjustBeats, waveformFilledMs } from '../engine/analysis/store';
import { VelocityTracker } from '../engine/sources/prolink/velocity';
import { fitGrid } from '../engine/analysis/grid';
import { analyzeStructure } from '../engine/analysis/structure';
import { readDeviceSqlString } from '../engine/media/pdb';
import { DEMO_TRACKS, synthTrack } from '../engine/sources/simulator';
import { buildArtTimecode } from '../engine/timecode/artnet';
import { LtcGenerator } from '../engine/timecode/ltc';
import { decodeLtc } from './ltcDecode';
import { apiCode, audioApis } from '../engine/timecode/audio';
import { alsaChannelMap, alsaNames, parseAlsa, parsePwDump, PlayoutClock, pwStreamProps, steadyFrame, StreamWatch } from '../engine/timecode/linux';
import { ConfigStore } from '../engine/config';
import { dbPlayerNumbers } from '../engine/media/dbserver';
import { sameTrack } from '../engine/media/library';
import { parseCdjStatus } from '../engine/sources/prolink/packets';
import { ProlinkSource } from '../engine/sources/prolink/source';
import { IFACE_GRACE_MS, ifaceChange, ifaceKey } from '../engine/util/netifaces';
import { matchDeviceName, parseProfiler } from '../engine/timecode/audioNames';
import { detectLang, type Dict, DICTS, type Lang } from '../shared/i18n';
import { isAlert, msg, MsgError, msgOf, renderMsg } from '../shared/i18n/messages';

let failures = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL ${name}\n       ${(e as Error).message}`);
  }
}

console.log('Timecode');
for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
  test(`aller-retour frames <-> TC @ ${fps}`, () => {
    for (let f = 0; f < 200000; f += 37) assert.equal(tcToFrames(framesToTc(f, fps), fps), f);
  });
}
test('29.97 DF saute 00 et 01 à chaque minute sauf les dizaines', () => {
  assert.equal(formatTc(framesToTc(1800, 29.97), 29.97), '00:01:00;02');
  assert.equal(formatTc(framesToTc(17982, 29.97), 29.97), '00:10:00;00');
});
test('parseTc', () => {
  assert.deepEqual(parseTc('01:02:03:04', 25), { h: 1, m: 2, s: 3, f: 4 });
  assert.equal(parseTc('01:02:03:25', 25), null);
});

test('offset TC : saisie courte complétée (1:0:0:0, 1, 1:30 -> 01:00:00:00…)', () => {
  assert.equal(normalizeTc('1:0:0:0', 25), '01:00:00:00');
  assert.equal(normalizeTc('1', 25), '01:00:00:00');
  assert.equal(normalizeTc('10', 25), '10:00:00:00');
  assert.equal(normalizeTc('1:30', 25), '01:30:00:00');
  assert.equal(normalizeTc(' 2.5.7 ', 25), '02:05:07:00');
  assert.equal(normalizeTc('1 0 0 12', 25), '01:00:00:12');
  assert.equal(normalizeTc('1:0:0:5', 29.97), '01:00:00;05');
  assert.equal(normalizeTc('24', 25), null);
  assert.equal(normalizeTc('1:0:0:25', 25), null);
  assert.equal(normalizeTc('1:0:0:0:0', 25), null);
  assert.equal(normalizeTc('abc', 25), null);
  assert.equal(normalizeTc('', 25), null);
});

console.log('LTC');
for (const fps of [24, 25, 29.97, 30] as FrameRate[]) {
  test(`encodage/décodage LTC @ ${fps}`, () => {
    const sr = 48000;
    let frame = tcToFrames({ h: 1, m: 2, s: 3, f: 0 }, fps);
    const gen = new LtcGenerator(sr, fps, 0.5, () => framesToTc(frame++, fps));
    const sig = new Float32Array(sr); // 1 s
    gen.fill(sig, 0, 1, sig.length);
    const tcs = decodeLtc(sig, sr, fps);
    assert.ok(tcs.length >= Math.floor(fps) - 2, `${tcs.length} trames décodées`);
    const first = tcToFrames(tcs[0], fps);
    tcs.forEach((tc, k) => assert.equal(tcToFrames(tc, fps), first + k, `trame ${k} : ${formatTc(tc)}`));
    assert.equal(formatTc(tcs[0]).slice(0, 8), '01:02:03');
  });
}

console.log('Art-Net');
test('paquet ArtTimeCode', () => {
  const p = buildArtTimecode({ h: 1, m: 2, s: 3, f: 4 }, 25, 3);
  assert.equal(p.length, 19);
  assert.equal(p.toString('ascii', 0, 7), 'Art-Net');
  assert.equal(p.readUInt16LE(8), 0x9700);
  assert.deepEqual([...p.subarray(13)], [3, 4, 3, 2, 1, 1]);
});

console.log('PDB');
test('chaînes DeviceSQL', () => {
  const short = Buffer.from([((3 + 1) << 1) | 1, 0x41, 0x42, 0x43]);
  assert.equal(readDeviceSqlString(short, 0), 'ABC');
  const u = Buffer.from('Éa', 'utf16le');
  const long = Buffer.concat([Buffer.from([0x90, u.length + 4, 0, 0]), u]);
  assert.equal(readDeviceSqlString(long, 0), 'Éa');
});
test('ms -> frames', () => assert.equal(msToFrames(1000, 25), 25));

console.log('Analyse de structure (morceaux synthétiques)');
let totalBars = 0, correctBars = 0;
DEMO_TRACKS.forEach((spec, i) => {
  const a = synthTrack(spec, i + 1);
  const sections = analyzeStructure({ durationMs: a.info.durationMs, bpm: a.info.bpm, beats: a.beats, waveform: a.waveform, phrases: null });
  // vérité terrain par mesure
  const barMs = (4 * 60000) / spec.bpm;
  const truth: string[] = [];
  for (const [k, n] of spec.plan) for (let j = 0; j < n; j++) truth.push(k);
  let ok = 0;
  truth.forEach((k, b) => {
    const mid = (b + 0.5) * barMs;
    const s = sections.find((x) => x.startMs <= mid && x.endMs > mid);
    if (s?.kind === k) ok++;
  });
  totalBars += truth.length;
  correctBars += ok;
  console.log(`  ${spec.title} : ${Math.round((100 * ok) / truth.length)} % des mesures correctes`);
  console.log(`    attendu : ${spec.plan.map(([k, n]) => `${k}(${n})`).join(' ')}`);
  console.log(`    détecté : ${sections.map((s) => `${s.kind}(${s.bars || '<1'})`).join(' ')}`);
});
const score = correctBars / totalBars;
console.log(`  score global : ${Math.round(score * 100)} %`);
test('analyseur > 80 % sur les morceaux synthétiques', () => assert.ok(score > 0.8, `${Math.round(score * 100)} %`));

console.log('Beatgrid (mode Local)');
DEMO_TRACKS.forEach((spec, i) => {
  test(`tempo et phase : ${spec.title} (${spec.bpm} BPM)`, () => {
    const a = synthTrack(spec, i + 1);
    const g = buildBeatGrid(a.waveform!, a.info.durationMs);
    assert.ok(g, 'pas de grille');
    assert.ok(Math.abs(g.bpm - spec.bpm) < 0.05, `BPM détecté ${g.bpm}`);
    const beatMs = 60000 / spec.bpm;
    const phaseErr = Math.abs(((g.beats[0].timeMs % beatMs) + beatMs / 2) % beatMs - beatMs / 2);
    assert.ok(phaseErr < 15, `décalage de phase ${phaseErr.toFixed(1)} ms`);
  });
});

console.log('Grille Beat This!');
test('128 BPM bruité (±12 ms) avec temps manqués -> grille constante 128, bon premier temps', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const p = 60 / 128, off = 0.31;
  const beats: number[] = [], downs: number[] = [];
  for (let k = 0; k < 400; k++) {
    if (k % 37 === 5) continue; // temps manqués
    const t = off + k * p + rnd() * 0.012;
    beats.push(t);
    if (k % 4 === 2) downs.push(t); // premier temps de mesure = indice 2 modulo 4
  }
  const g = fitGrid(beats, downs, 200000)!;
  assert.equal(g.bpm, 128);
  assert.ok(g.constant, 'grille constante attendue');
  const first = g.beats.find((b) => b.beat === 1)!;
  const expected = off + 2 * p;
  assert.ok(Math.abs(first.timeMs / 1000 - expected) % (4 * p) < 0.02, `premier temps à ${first.timeMs} ms`);
});
test('drum and bass détectée à 87 BPM -> repliée à 174', () => {
  const p = 60 / 87;
  const beats = Array.from({ length: 200 }, (_, k) => 0.05 + k * p);
  const g = fitGrid(beats, beats.filter((_, k) => k % 4 === 0), 140000)!;
  assert.equal(g.bpm, 174);
});

console.log('Boucles');
test('groupe sans métronome (120 -> 128 BPM) : grille qui suit le tempo, à 15 ms près', () => {
  // instants d'un tempo qui accélère linéairement, quantifiés à 20 ms comme Beat This!
  const beats: number[] = [];
  for (let t = 0.3, k = 0; t < 200; k++) {
    beats.push(Math.round(t * 50) / 50);
    t += 60 / (120 + (8 * t) / 200);
  }
  const g = fitGrid(beats, beats.filter((_, k) => k % 4 === 0), 200000)!;
  assert.equal(g.constant, false);
  let worst = 0;
  for (const b of beats) worst = Math.max(worst, Math.min(...g.beats.map((x) => Math.abs(x.timeMs - b * 1000))));
  assert.ok(worst < 15, `écart max ${worst.toFixed(0)} ms`);
  const bpms = g.beats.map((b) => b.bpm);
  assert.ok(Math.min(...bpms) < 121.5 && Math.max(...bpms) > 126.5, `tempo local ${Math.min(...bpms)}-${Math.max(...bpms)}`);
});
test('électronique à 128 BPM avec temps hésitants : la grille reste fixe', () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const beats = Array.from({ length: 400 }, (_, k) => Math.round((0.2 + (k * 60) / 128 + rnd() * 0.02) * 50) / 50);
  const g = fitGrid(beats, beats.filter((_, k) => k % 4 === 0), 190000)!;
  assert.equal(g.constant, true);
  assert.equal(g.bpm, 128);
});
test('correction de grille : temps 1 décalé, grille recalée, retour à l\'identique', () => {
  const g = Array.from({ length: 40 }, (_, k) => ({ beat: (k % 4) + 1, bpm: 120, timeMs: 100 + k * 500 }));
  const s = adjustBeats(g, 1, 0, 20000);
  assert.equal(s.find((b) => b.timeMs === 600)!.beat, 1); // l'ancien temps 2 devient le 1
  const o = adjustBeats(g, 0, -150, 20000);
  assert.equal(o[0].timeMs, 450); // 100 - 150 < 0 : ce temps sort, le suivant (600) devient 450
  const back = adjustBeats(adjustBeats(g, 3, 40, 20000), -3, -40, 20000);
  assert.deepEqual(back.map((b) => [b.timeMs, b.beat]), g.map((b) => [b.timeMs, b.beat]));
  const later = adjustBeats(g, 0, 600, 20000);
  assert.equal(later[0].timeMs, 200); // un temps ajouté au début
  assert.equal(later[1].beat, 1);
});
test('waveform en cours de calcul par le player : longueur remplie (zéros de fin ignorés)', () => {
  const n = 150 * 60; // 60 s à 150 points/s
  const w = { pps: 150, low: new Uint8Array(n), mid: new Uint8Array(n), high: new Uint8Array(n) };
  for (let i = 0; i < 150 * 25; i++) w.mid[i] = 40; // 25 s déjà calculées
  assert.ok(Math.abs(waveformFilledMs(w) - 25000) < 10);
  assert.equal(waveformFilledMs(null), 0);
  const short = { pps: 150, low: new Uint8Array(150 * 10).fill(9), mid: new Uint8Array(150 * 10), high: new Uint8Array(150 * 10) };
  assert.ok(Math.abs(waveformFilledMs(short) - 10000) < 10);
});
console.log('Pilote audio du LTC');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arielo-test-'));
  const store = new ConfigStore(dir);
  const ltc = () => store.config.timecode.ltc;
  const change = (o: object) => store.set({ ...store.config, timecode: { ...store.config.timecode, ltc: { ...ltc(), ...o } } });
  test('réglages d’avant ce choix : automatique, carte conservée', () => {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ timecode: { ltc: { enabled: true, deviceId: 131 } } }));
    const old = new ConfigStore(dir).config.timecode.ltc;
    assert.deepEqual([old.api, old.deviceId, old.enabled], ['auto', 131, true]);
  });
  test('autre pilote : la carte est à rechoisir ; autre réglage : elle est gardée', () => {
    change({ deviceId: 130 });
    change({ levelDb: -6 });
    assert.equal(ltc().deviceId, 130);
    change({ api: 'wasapi' });
    assert.deepEqual([ltc().api, ltc().deviceId], ['wasapi', null]);
  });
  test('pilote inconnu refusé ; choix proposé sous Windows seulement', () => {
    change({ api: 'jack' });
    assert.equal(ltc().api, 'auto');
    assert.deepEqual(audioApis('darwin'), []);
    assert.deepEqual(audioApis('win32').map((a) => apiCode(a, 'win32')), [0, 6, 7, 8]);
    assert.equal(apiCode('asio', 'darwin'), 0);
  });
  test('Linux: drivers offered, interface kept by name, apart from the Mac and Windows settings', () => {
    assert.deepEqual(audioApis('linux'), ['system', 'alsa']);
    assert.deepEqual([ltc().linuxApi, ltc().linuxDevice], ['system', null]);
    change({ deviceId: 7, linuxDevice: 'Table Pro' });
    change({ levelDb: -9 });
    assert.deepEqual([ltc().deviceId, ltc().linuxDevice], [7, 'Table Pro']);
    change({ linuxApi: 'alsa' });
    assert.deepEqual([ltc().linuxApi, ltc().linuxDevice, ltc().deviceId], ['alsa', null, 7]);
    change({ linuxApi: 'jack', linuxDevice: 12 });
    assert.deepEqual([ltc().linuxApi, ltc().linuxDevice], ['system', null]);
  });
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('Linux audio');
{
  const node = (cls: string, name: string, desc: string, channels: number | undefined, position: unknown) => ({
    type: 'PipeWire:Interface:Node',
    info: { props: { 'media.class': cls, 'node.name': name, 'node.description': desc, 'audio.channels': channels, 'audio.position': position } },
  });
  const nodes = parsePwDump(
    JSON.stringify([
      { type: 'PipeWire:Interface:Core', info: { props: {} } },
      node('Audio/Sink', 'mixer.a', 'Mixer Music', 2, '[ FL, FR ]'),
      node('Audio/Sink/Internal', 'mixer.hw', 'Mixer', 10, '[AUX0,AUX1]'),
      node('Audio/Sink', 'hdmi.1', 'HDMI', 2, 'FL,FR'),
      node('Audio/Sink', 'hdmi.2', 'HDMI', 2, ['FL', 'FR']),
      node('Audio/Source', 'mic', 'HDMI', undefined, undefined),
      node('Audio/Sink', 'pro', 'Pro', 4, undefined),
      { type: 'PipeWire:Interface:Metadata', props: { 'metadata.name': 'default' }, metadata: [{ key: 'default.audio.sink', value: { name: 'mixer.a' } }] },
    ]),
  );
  test('PipeWire: outputs and inputs, no internal nodes, namesakes told apart', () => {
    assert.deepEqual(nodes.map((n) => `${n.name}${n.output ? '>' : '<'}${n.positions.length}`), ['Mixer Music>2', 'HDMI [hdmi.1]>2', 'HDMI [hdmi.2]>2', 'HDMI<2', 'Pro>4']);
    assert.deepEqual(nodes.filter((n) => n.isDefault).map((n) => n.node), ['mixer.a']);
    assert.deepEqual(nodes[4].positions, ['AUX0', 'AUX1', 'AUX2', 'AUX3']);
  });
  test('PipeWire: no session manager, nothing to open (it would wait forever)', () => {
    assert.deepEqual(parsePwDump(JSON.stringify([node('Audio/Sink', 'pro', 'Pro', 4, undefined)])), []);
  });
  test('PipeWire: channel order of 7.1, 5.1 and side 5.1; kept without known positions', () => {
    const map = (s: string) => alsaChannelMap(s.split(','))?.join('') ?? 'same';
    assert.deepEqual(['FL,FR,FC,LFE,RL,RR,SL,SR', 'FL,FR,FC,LFE,RL,RR', 'FL,FR,FC,LFE,SL,SR', 'FL,FR,FC,RL,RR'].map(map), ['01452367', '014523', '014523', '01423']);
    for (const s of ['FL,FR', 'FL,FR,SL,SR', 'FL,FR,RL,RR,FC,LFE', 'AUX0,AUX1,AUX2,AUX3,AUX4,AUX5,AUX6,AUX7', 'FL,FR,FC,LFE,AUX4,AUX5']) assert.equal(map(s), 'same');
  });
  test('PipeWire: no channel mixing, no fallback to another output, name escaped', () => {
    const props = pwStreamProps('a "b"', 'LTC');
    for (const p of ['stream.dont-remix = true', 'node.dont-fallback = true', 'target.object = "a \\"b\\""']) assert.ok(props.includes(p), p);
  });
  const cards = ' 0 [NVidia         ]: HDA-Intel - HDA NVidia\n                      HDA NVidia at 0xfc080000 irq 71\n 3 [II             ]: USB-Audio - Table Pro\n                      Table - Pro at usb-1\n 4 [X              ]: USB-Audio - Twin\n                      J\n 5 [X_1            ]: USB-Audio - Twin\n                      J\n';
  const pcm = '00-03: HDMI 0 : HDMI 0 : playback 1\n03-00: USB Audio : USB Audio : playback 1 : capture 1\n03-01: USB Audio : USB Audio #1 : playback 1 : capture 1\n04-00: USB Audio : USB Audio : playback 1\n05-00: USB Audio : USB Audio : capture 1\n';
  const pcms = parseAlsa(cards, pcm, (c, d) => c === 3 && d === 0);
  test('ALSA: one name per device, busy ones skipped, never the wrong output', () => {
    assert.deepEqual(pcms.map((p) => p.name), ['HDA NVidia (HDMI 0)', 'Table Pro (USB Audio)', 'Table Pro (USB Audio #1)', 'Twin (USB Audio) [X,0]', 'Twin (USB Audio) [X_1,0]']);
    assert.deepEqual(alsaNames(pcms, ['Default ALSA Device', 'Table Pro (USB Audio)', 'Twin (USB Audio)', 'Twin (USB Audio)']), [null, 'Table Pro (USB Audio #1)', 'Twin (USB Audio) [X,0]', 'Twin (USB Audio) [X_1,0]']);
    assert.deepEqual(alsaNames(pcms, ['Twin (USB Audio)']), [null]);
  });
  test('unplugged interface: impossible pace noticed, normal pace accepted', () => {
    const w = new StreamWatch(10);
    let t = 0;
    for (let i = 0; i < 2000; i++) assert.ok(w.block((t += i % 50 ? 10 : 2))); // grouped callbacks included
    let spin = 0;
    while (spin < 5000 && w.block((t += 0.01))) spin++;
    assert.ok(spin < 200, `${spin} blocks`);
    assert.ok(!w.stalled(t + 100) && w.stalled(t + 3000));
  });
  test('LTC: a wavering clock repeats no frame, a jump in the track is followed at once', () => {
    for (let phase = 0; phase < 1; phase += 0.05) {
      let last: number | null = null;
      const send = (x: number) => (last = steadyFrame(last, x, Math.floor(x)));
      const first = send(100 + phase);
      for (let i = 1; i < 500; i++) assert.equal(send(100 + phase + i + 0.25 * Math.sin(i / 3)), first + i);
      assert.equal(send(5000.5), 5000);
      assert.equal(send(20.5), 20);
    }
    // a deck 2% faster: one frame skipped now and then, never repeated, never far
    let last: number | null = null;
    for (let i = 0; i < 1000; i++) {
      const before: number | null = last;
      last = steadyFrame(last, i * 1.02, Math.floor(i * 1.02));
      assert.ok(before === null || last - before === 1 || last - before === 2);
      assert.ok(Math.abs(last + 0.5 - i * 1.02) < 0.9);
    }
  });
  test('LTC clock: a late thread changes nothing, a real stop of the sound is caught up once', () => {
    const c = new PlayoutClock();
    const ms = 512 / 48;
    // time of each block, the thread being `late` by that much
    const run = (from: number, to: number, late: (i: number) => number) => Array.from({ length: to - from }, (_, k) => c.next((from + k) * ms + late(from + k), ms));
    // one delay of 40 ms every 30 blocks, caught up one block at a time
    const busy = run(0, 1000, (i) => (i < 30 ? 0 : Math.max(0, 40 - (i % 30) * ms)));
    for (let i = 1; i < busy.length; i++) assert.ok(Math.abs(busy[i] - busy[i - 1] - ms) < 1, `block ${i}`);
    const stopped = run(1000, 1200, () => 200);
    const jumps = stopped.filter((t, i) => i && Math.abs(t - stopped[i - 1] - ms) > 1);
    assert.equal(jumps.length, 1);
    assert.ok(Math.abs(stopped[199] - (1199 * ms + 200)) < 1);
  });
}
console.log('Réseau (choix de l\'interface des platines)');
{
  const cable = { name: 'en8', address: '169.254.128.193', netmask: '255.255.0.0', broadcast: '169.254.255.255', mac: '' };
  const cable2 = { ...cable, address: '169.254.68.83' };
  const wifi = { name: 'en0', address: '192.0.2.10', netmask: '255.255.255.0', broadcast: '192.0.2.255', mac: '' };
  const cur = ifaceKey(cable);
  test('même interface, nouvelle adresse lien-local : relance immédiate', () => {
    assert.deepEqual(ifaceChange(cur, cable2, [cable2, wifi], 0, 1000), { restart: true, lostAt: 0 });
  });
  test('câble sans adresse un instant : pas de bascule sur le Wi-Fi pendant le délai de grâce', () => {
    const a = ifaceChange(cur, wifi, [wifi], 0, 1000);
    assert.deepEqual(a, { restart: false, lostAt: 1000 });
    assert.equal(ifaceChange(cur, wifi, [wifi], a.lostAt, 1000 + IFACE_GRACE_MS - 1).restart, false);
    // l'adresse revient (une autre) : relance sur le câble
    assert.deepEqual(ifaceChange(cur, cable2, [cable2, wifi], a.lostAt, 6000), { restart: true, lostAt: 0 });
  });
  test('câble absent au-delà du délai : bascule', () => {
    assert.equal(ifaceChange(cur, wifi, [wifi], 1000, 1000 + IFACE_GRACE_MS).restart, true);
  });
  test('rien de changé : pas de relance', () => {
    assert.deepEqual(ifaceChange(cur, cable, [cable, wifi], 0, 1000), { restart: false, lostAt: 0 });
  });
}
console.log('Jog (vitesse mesurée sur les positions précises CDJ-3000)');
{
  // paquets toutes les ~30 ms avec gigue réseau ; position du player donnée par `play(t)`
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
  const run = (play: (t: number) => number, nominal: (t: number) => number, from: number, to: number) => {
    const v = new VelocityTracker();
    const out: { t: number; pos: number; rate: number }[] = [];
    for (let t = from; t < to; t += 30 + rnd() * 6) {
      const pos = Math.round(play(t));
      out.push({ t, pos, rate: v.update(pos, t, nominal(t)) });
    }
    return out;
  };
  /** Plus grand écart entre la position extrapolée et le paquet suivant (le « va-et-vient » à l'écran). */
  const shake = (pk: { t: number; pos: number; rate: number }[], rateOf: (p: { rate: number }) => number) => {
    let worst = 0;
    for (let i = 1; i < pk.length; i++) {
      const reached = pk[i - 1].pos + (pk[i].t - pk[i - 1].t) * rateOf(pk[i - 1]);
      worst = Math.max(worst, Math.abs(reached - pk[i].pos));
    }
    return worst;
  };
  test('lecture normale avec gigue réseau : vitesse nominale conservée (pas de bruit)', () => {
    const pk = run((t) => t * 1.02, () => 1.02, 0, 5000);
    assert.ok(pk.slice(3).every((p) => p.rate === 1.02));
  });
  test('main posée sur le jog en lecture : vitesse 0 dès le 1er paquet figé, plus de va-et-vient', () => {
    const play = (t: number) => (t < 2000 ? t : 2000); // la position s'arrête à 2 s, le player se dit toujours en lecture
    const pk = run(play, () => 1, 0, 4000);
    const held = pk.filter((p) => p.t > 2100);
    assert.ok(held.every((p) => p.rate === 0));
    // avant : extrapolation à vitesse nominale -> ~30 ms d'aller-retour à chaque paquet ; après : aucun
    assert.ok(shake(held, () => 1) > 25);
    assert.ok(shake(held, (p) => p.rate) < 1);
  });
  test('jog tourné à l\'arrêt (avant puis arrière) : la vitesse suit le jog', () => {
    const play = (t: number) => 10000 + (t < 2000 ? t * 0.5 : 1000 - (t - 2000) * 0.8);
    const pk = run(play, () => 0, 0, 4000);
    const fwd = pk.filter((p) => p.t > 500 && p.t < 1900), back = pk.filter((p) => p.t > 2500);
    assert.ok(fwd.every((p) => Math.abs(p.rate - 0.5) < 0.15), 'avant');
    assert.ok(back.every((p) => Math.abs(p.rate + 0.8) < 0.15), 'arrière');
  });
  test('saut (hot cue) : reprise immédiate à la vitesse nominale', () => {
    const pk = run((t) => (t < 1000 ? t : 60000 + t), () => 1, 0, 2000);
    assert.equal(pk.find((p) => p.t > 1000)!.rate, 1);
  });
  for (const len of [1875, 469, 117]) {
    test(`boucle de ${len} ms : le retour au début n'est jamais pris pour une marche arrière`, () => {
      const v = new VelocityTracker();
      let rnd = 7;
      for (let t = 0; t < 6000; t += 30 + ((rnd = (rnd * 31 + 11) % 97) % 7)) {
        const rate = v.update(20000 + ((t * 1.0) % len), t, 1, true);
        if (t > 100) assert.equal(rate, 1, `t=${t}`);
      }
    });
  }
}
test('extrapolation dans une boucle', () => {
  const d = { positionMs: 1900, positionAt: 0, rate: 1, looping: true, loop: { startMs: 1000, endMs: 2000 } };
  assert.equal(extrapolate(d, 300), 1200);
  assert.equal(extrapolate({ ...d, looping: false }, 300), 2200);
});

console.log('Frontière d\'entrée de l\'analyse (données CDJ uniquement)');
test('l\'analyse de structure n\'importe que des types et ses propres modules (pas de décodage, FFT ni modèle)', () => {
  const dir = path.join(process.cwd(), 'src', 'engine', 'analysis');
  const seen = new Set<string>();
  const check = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = fs.readFileSync(path.join(dir, file + '.ts'), 'utf8');
    for (const m of src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']+)'/gm)) {
      if (m[1]) continue;
      // import de valeur : seulement un autre module d'analyse de structure, lui-même vérifié
      assert.ok(/^\.\/(structure|beatstructure)$/.test(m[2]), `import non typé dans ${file} : ${m[2]}`);
      check(m[2].slice(2));
    }
  };
  check('structure');
});
test('ANLZ : waveform 3 bandes PWV7 lue dans l\'ordre grave, médium, aigu (+ conversion d\'échelle)', () => {
  const n = 4;
  const tag = Buffer.alloc(24 + n * 3);
  tag.write('PWV7', 0, 'ascii');
  tag.writeUInt32BE(24, 4);
  tag.writeUInt32BE(tag.length, 8);
  tag.writeUInt32BE(3, 12);
  tag.writeUInt32BE(n, 16);
  for (let i = 0; i < n; i++) tag.set([10, 20, 30], 24 + i * 3); // grave 10, médium 20, aigu 30
  const head = Buffer.alloc(12);
  head.write('PMAI', 0, 'ascii');
  head.writeUInt32BE(12, 4);
  head.writeUInt32BE(12 + tag.length, 8);
  const file = Buffer.concat([head, tag]);
  const raw = parseAnlz(file, { raw: true }).waveform!;
  assert.deepEqual([raw.low[0], raw.mid[0], raw.high[0]], [10, 20, 30]);
  const cal = parseAnlz(file).waveform!;
  // la conversion est croissante et garde l'ordre des niveaux d'une même bande
  assert.ok(cal.low[0] >= 0 && cal.low[0] <= 255 && cal.mid[0] >= 0 && cal.high[0] >= 0);
});
test('ANLZ : waveform PWV7 à moitié calculée par le player, longueur remplie juste après conversion d\'échelle', () => {
  // 60 s, dont 25 s calculées ; la suite est à zéro (CDJ-3000 qui analyse un fichier « dossiers »)
  const n = 150 * 60;
  const tag = Buffer.alloc(24 + n * 3);
  tag.write('PWV7', 0, 'ascii');
  tag.writeUInt32BE(24, 4);
  tag.writeUInt32BE(tag.length, 8);
  tag.writeUInt32BE(3, 12);
  tag.writeUInt32BE(n, 16);
  for (let i = 0; i < 150 * 25; i++) tag.set([10, 20, 30], 24 + i * 3);
  const head = Buffer.alloc(12);
  head.write('PMAI', 0, 'ascii');
  head.writeUInt32BE(12, 4);
  head.writeUInt32BE(12 + tag.length, 8);
  const cal = parseAnlz(Buffer.concat([head, tag])).waveform!;
  // avant : 0 converti en (0, 1, 5), la waveform passait pour remplie sur 60 s
  assert.ok(Math.abs(waveformFilledMs(cal) - 25000) < 10, `${waveformFilledMs(cal)} ms`);
});
test('ANLZ : chemin du fichier audio (PPTH)', () => {
  const p = '/Contents/Love Potion.mp3';
  const str = Buffer.from(p + '\0', 'utf16le').swap16();
  const tag = Buffer.alloc(16 + str.length);
  tag.write('PPTH', 0, 'ascii');
  tag.writeUInt32BE(16, 4);
  tag.writeUInt32BE(tag.length, 8);
  tag.writeUInt32BE(str.length, 12);
  str.copy(tag, 16);
  const head = Buffer.alloc(28);
  head.write('PMAI', 0, 'ascii');
  head.writeUInt32BE(28, 4);
  head.writeUInt32BE(28 + tag.length, 8);
  assert.equal(parseAnlz(Buffer.concat([head, tag])).path, p);
});

test('dbserver : n° d\'Arielo, sinon n° 1-4 libre, jamais celui d\'une platine', () => {
  assert.deepEqual(dbPlayerNumbers(7, [1, 2]), [7, 4, 3]);
  assert.deepEqual(dbPlayerNumbers(7, [1, 2, 4, 33]), [7, 3]);
  // 4 platines : avant, Arielo empruntait le n° 4 ; la vraie platine 4 était dérangée
  assert.deepEqual(dbPlayerNumbers(7, [1, 2, 3, 4, 33]), [7]);
  assert.deepEqual(dbPlayerNumbers(2, [1, 3, 4]), [2]);
});

test('morceau Local reconnu sur CDJ malgré les mentions rekordbox (offset TC partagé)', () => {
  const local = { title: 'Afterimage (Justice Remix)', artist: 'Justice', durationMs: 284904 };
  assert.ok(sameTrack(local, { title: 'Afterimage (Justice Remix) [Amazon Music Original]', artist: 'Justice; RIMON', durationMs: 284000 }));
  assert.ok(sameTrack({ title: 'Ac/Id', artist: 'A*S*Y*S', durationMs: 438200 }, { title: 'Ac/Id (Original Mix)', artist: 'A*S*Y*S T78', durationMs: 438000 }));
  // chargé depuis les dossiers de la clé, sans tags lus par la CDJ : nom du fichier pour titre
  assert.ok(sameTrack(local, { title: 'Justice - Afterimage (Justice Remix).mp3', artist: '', durationMs: 284000 }));
  assert.ok(!sameTrack(local, { title: 'Daft Punk - Afterimage (Justice Remix).mp3', artist: '', durationMs: 284000 }));
  assert.ok(sameTrack({ title: 'Relax My Eyes', artist: '', durationMs: 192400 }, { title: 'Relax My Eyes', artist: 'ANOTR', durationMs: 192000 }));
  assert.ok(!sameTrack(local, { title: 'Afterimage (Justice Remix)', artist: 'Justice', durationMs: 290000 }), 'durée différente');
  assert.ok(!sameTrack(local, { title: 'Afterimage (Justice Remix)', artist: 'Daft Punk', durationMs: 284000 }), 'autre artiste');
  assert.ok(!sameTrack(local, { title: 'Afterimages', artist: 'Justice', durationMs: 284000 }), 'autre titre');
});

test('position précise au-delà de la fin du morceau : paquet isolé ignoré, répété suivi', () => {
  const src = new ProlinkSource({ name: 't', address: '127.0.0.1', netmask: '255.0.0.0', broadcast: '127.255.255.255', mac: '02:00:00:00:00:07' }, 7);
  type Player = { positionMs: number };
  const s = src as unknown as { onPrecise(p: object): void; players: Map<number, Player & Record<string, unknown>> };
  s.players.set(1, { number: 1, name: 'CDJ-3000', ip: '127.0.0.1', lastSeen: 0, trackSig: '', beats: null, status: null, positionMs: 0, positionAt: 0, rate: 0, lastPrecise: 0, velocity: new VelocityTracker() });
  const at = (positionMs: number, trackLengthS = 360) => (s.onPrecise({ number: 1, trackLengthS, positionMs, pitchPct: 0, bpm: 128 }), s.players.get(1)!.positionMs);
  assert.equal(at(60_000), 60_000);
  assert.equal(at(60_030 + 37 * 65536), 60_000, 'paquet abîmé ignoré');
  assert.equal(at(60_060), 60_060);
  assert.equal(at(400_000), 60_060);
  assert.equal(at(400_030), 400_030, 'répété : durée annoncée fausse, on suit la platine');
  assert.equal(at(500_000, 0), 500_000, 'durée inconnue');
});

test('noms de cartes son : caractères spéciaux perdus par RtAudio retrouvés (macOS)', () => {
  const real = parseProfiler('{"SPAudioDataType":[{"_items":[{"_name":"RODECaster Pro II","coreaudio_device_manufacturer":"RØDE"},{"_name":"Micro de «\\u00a0iPhone de Zoé\\u00a0»","coreaudio_device_manufacturer":"Apple Inc."},{"_name":"Scène (1+2)","coreaudio_device_manufacturer":"X"}]}]}');
  assert.equal(matchDeviceName('R\uFFFDDE: RODECaster Pro II', real), 'RØDE: RODECaster Pro II');
  assert.equal(matchDeviceName('Apple Inc.: Micro de \uFFFD\uFFFDiPhone de Zo\uFFFD\uFFFD\uFFFD', real), 'Apple Inc.: Micro de «\u00a0iPhone de Zoé\u00a0»');
  assert.equal(matchDeviceName('X: Sc\uFFFDne (1+2)', real), 'X: Scène (1+2)');
  assert.equal(matchDeviceName('Y: Sc\uFFFDne', real), null);
});

test('boucle CDJ-3000 : bornes à la microseconde, 1/16 de temps reconnue', () => {
  // statut relevé sur CDJ-3000 (boucle 1/16 à 120 BPM) : avant, lue à 65,5 ms près, fin = début, boucle perdue
  const b = Buffer.alloc(0x480);
  b[0x0a] = 0x0a;
  b.writeUInt16BE(12000, 0x92);
  Buffer.from('01ff8c000000000002643bc5000000000264b5d70101000000010010', 'hex').copy(b, 0x1b0);
  const loop = parseCdjStatus(b)?.loop;
  assert.ok(loop, 'boucle lue');
  assert.equal(loop.startMs, 40123.333);
  assert.ok(Math.abs(loop.endMs - loop.startMs - 31.25) < 0.1, `durée ${loop.endMs - loop.startMs}`);
  assert.equal(loop.beats, 1 / 16);
});

console.log('Langues');
test('messages du moteur : traduits dans chaque langue, cause comprise', () => {
  const m = msg('prolink.metaFailed', { n: 2, cause: msgOf(new MsgError(msg('nfs.mount', { status: 13 }))) });
  assert.equal(renderMsg(m, DICTS.fr.msg), 'Player 2 : lecture des métadonnées impossible (Montage NFS refusé (13))');
  assert.equal(renderMsg(m, DICTS.en.msg), 'Player 2: could not read metadata (NFS mount refused (13))');
  // après le passage par le réseau (JSON)
  assert.equal(renderMsg(JSON.parse(JSON.stringify(m)), DICTS.en.msg), renderMsg(m, DICTS.en.msg));
  assert.equal(renderMsg(msgOf(new Error('EHOSTDOWN')), DICTS.en.msg), 'EHOSTDOWN');
  assert.equal(renderMsg({ k: 'futur', a: {} } as never, DICTS.en.msg), 'futur');
});
test('messages signalés dans la barre du haut (cause comprise)', () => {
  assert.ok(isAlert(msg('prolink.muteWin', { names: 'CDJ-3000' })));
  assert.ok(isAlert(msg('prolink.muteLinux', { names: 'CDJ-3000' })));
  assert.ok(isAlert(msg('prolink.metaFailed', { n: 1, cause: msg('nfs.mount', { status: 13 }) })));
  assert.ok(!isAlert(msg('prolink.metaFailed', { n: 1, cause: msg('db.closed') })));
  assert.ok(!isAlert(msg('sim.ready')) && !isAlert(null));
});
test('langue du système : première connue, sinon anglais', () => {
  assert.equal(detectLang(['fr-CA', 'en']), 'fr');
  assert.equal(detectLang(['de-DE', 'fr_FR']), 'fr');
  assert.equal(detectLang(['ja']), 'en');
  assert.equal(detectLang([]), 'en');
});
test('dictionnaires : aucun texte vide, valeurs toutes reprises', () => {
  // chaque texte à valeurs est appelé avec des repères, qui doivent se retrouver dans la phrase de chaque langue
  const walk = (d: object, ref: object, path: string, lang: string): void => {
    for (const [k, v] of Object.entries(ref)) {
      const x = (d as Record<string, unknown>)[k];
      const at = `${lang} ${path}${k}`;
      if (typeof v === 'object') walk(x as object, v, `${path}${k}.`, lang);
      else if (typeof v === 'string') assert.ok(typeof x === 'string' && x.trim(), at);
      else {
        const args = path === 'msg.' ? [new Proxy({}, { get: (_t, p) => (p === 'cause' ? msg('stopped') : 7) }), () => '7'] : Array(v.length).fill(7);
        const count = (f: unknown) => (String((f as (...a: unknown[]) => string)(...args)).match(/7/g) ?? []).length;
        assert.equal(count(x), count(v), `${at} : une valeur manque`);
      }
    }
  };
  for (const [lang, d] of Object.entries(DICTS) as [Lang, Dict][]) walk(d, DICTS.fr, '', lang);
});

console.log(failures ? `\n${failures} test(s) en échec` : '\nTous les tests passent');
process.exit(failures ? 1 : 0);
