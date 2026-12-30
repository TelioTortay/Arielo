// Process Electron du banc d'essai (voir scripts/bench.mjs).
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const [src, out, only] = process.argv.slice(-3);
const EXT = ['.mp3', '.wav', '.aif', '.aiff', '.flac', '.m4a', '.aac', '.ogg'];

function parseTime(s) {
  if (typeof s === 'number') return s * 1000;
  const m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(s);
  return m ? (Number(m[1]) * 60 + Number(m[2])) * 1000 : Number(s) * 1000;
}

app.whenReady().then(async () => {
  fs.mkdirSync(path.join(out, 'cache'), { recursive: true });
  let truth = {};
  try {
    truth = JSON.parse(fs.readFileSync(path.join(out, 'truth.json'), 'utf8').replace(/^﻿/, ''));
  } catch {}
  // annotations faites dans Arielo (Key Points > Corriger) : prioritaires sur truth.json, retrouvées par nom de fichier
  // données de l'app (Arielo, anciennement Axis)
  const axisData = process.env.ARIELO_DATA || ['Arielo', 'Axis'].map((n) => path.join(app.getPath('appData'), n)).find((d) => fs.existsSync(d)) || path.join(app.getPath('appData'), 'Arielo');
  let annotated = 0;
  try {
    const lib = JSON.parse(fs.readFileSync(path.join(axisData, 'library', 'library.json'), 'utf8'));
    // corrections retirées dans les réglages : archivées dans annotations-archive/<date>/ (la plus récente d'abord)
    const archiveRoot = path.join(axisData, 'annotations-archive');
    const archives = fs.existsSync(archiveRoot) ? fs.readdirSync(archiveRoot).sort().reverse().map((d) => path.join(archiveRoot, d)) : [];
    const annotationFile = (id) =>
      [path.join(axisData, 'tracks'), ...archives].map((d) => path.join(d, `${id}.annotation.json`)).find((f) => fs.existsSync(f));
    for (const t of lib.tracks) {
      try {
        const a = JSON.parse(fs.readFileSync(annotationFile(t.id), 'utf8'));
        if (a.marks.length) {
          truth[t.fileName] = a.marks.map((m) => ({ kind: m.kind, at: m.startMs / 1000 }));
          annotated++;
        }
      } catch {}
    }
  } catch {}
  console.log(`Vérité terrain : ${Object.keys(truth).length} morceau(x), dont ${annotated} annoté(s) dans Arielo (${axisData})`);
  const total = { ref: 0, det: 0, found: 0, labeled: 0, extra: 0, files: 0, perKind: {} };
  const totalPssi = { ref: 0, det: 0, found: 0, labeled: 0, extra: 0, files: 0, perKind: {} };
  // analyses rekordbox (ANLZ) : ARIELO_ANLZ=<dossier USBANLZ ou racine de clé exportée>
  const { indexAnlz, describeAnlz } = require(path.join(__dirname, '..', 'dist', 'bench', 'node.cjs'));
  const anlzIndex = process.env.ARIELO_ANLZ ? indexAnlz(process.env.ARIELO_ANLZ) : new Map();
  if (process.env.ARIELO_ANLZ) console.log(`Analyses rekordbox : ${anlzIndex.size} morceau(x) dans ${process.env.ARIELO_ANLZ}`);
  const addScore = (tot, s) => {
    tot.files++;
    for (const k of ['ref', 'det', 'found', 'labeled', 'extra']) tot[k] += s[k];
    for (const [k, v] of Object.entries(s.perKind)) {
      const t = (tot.perKind[k] ??= { n: 0, found: 0, labeled: 0 });
      t.n += v.n;
      t.found += v.found;
      t.labeled += v.labeled;
    }
  };
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(path.join(__dirname, '..', 'dist', 'bench', 'index.html'));
  // Beat This! (modèle téléchargé une fois dans <sortie>/models, ou ARIELO_MODEL_DIR)
  const { BeatTracker } = require(path.join(__dirname, '..', 'dist', 'bench', 'node.cjs'));
  const tracker = new BeatTracker(process.env.ARIELO_MODEL_DIR || path.join(out, 'models'), (m) => console.log(`   [modèle] ${m}`));
  const useBeatThis = process.env.ARIELO_BENCH_BEATTHIS !== '0';
  // ARIELO_BENCH_ANNOTATED=1 : seulement les morceaux qui ont une vérité terrain
  const onlyTruth = process.env.ARIELO_BENCH_ANNOTATED === '1';
  // sous-dossiers compris ; les morceaux sont identifiés par leur nom de fichier
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const fullOf = new Map();
  for (const p of walk(src)) if (!fullOf.has(path.basename(p))) fullOf.set(path.basename(p), p);
  const files = [...fullOf.keys()]
    .filter((f) => EXT.includes(path.extname(f).toLowerCase()) && (!only || f.toLowerCase().includes(only.toLowerCase())) && (!onlyTruth || truth[f]));
  const report = [];
  for (const f of files) {
    const full = fullOf.get(f);
    if (fs.statSync(full).size > 60e6) {
      console.log(`-- ${f} : ignoré (fichier trop gros)`);
      continue;
    }
    const cacheFile = path.join(out, 'cache', f + '.wave.json');
    const beatsFile = path.join(out, 'cache', f + '.beats.json');
    let wave = null, detected = null;
    try {
      wave = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (useBeatThis) detected = JSON.parse(fs.readFileSync(beatsFile, 'utf8'));
    } catch {}
    if (!wave || (useBeatThis && !detected)) {
      const b64 = fs.readFileSync(full).toString('base64');
      let ex;
      try {
        ex = await win.webContents.executeJavaScript(`benchExtract(${JSON.stringify(b64)})`);
      } catch (e) {
        console.log(`-- ${f} : décodage impossible (${e.message})`);
        continue;
      }
      const { mel, melFrames, ...w } = ex;
      wave = w;
      fs.writeFileSync(cacheFile, JSON.stringify(wave));
      if (useBeatThis) {
        const buf = Buffer.from(mel, 'base64');
        const melData = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
        const t0 = Date.now();
        detected = await tracker.track(melData, melFrames);
        console.log(`   [Beat This!] ${detected.beats.length} temps en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
        fs.writeFileSync(beatsFile, JSON.stringify(detected));
      }
    }
    const t = truth[f] ? truth[f].map((s) => ({ kind: s.kind, startMs: parseTime(s.at) })) : undefined;
    const an = anlzIndex.get(f.toLowerCase());
    if (process.env.ARIELO_ANLZ) console.log(`   [rekordbox] ${an ? describeAnlz(an) : 'pas d\'analyse pour ce fichier'}`);
    const b64 = (u) => Buffer.from(u).toString('base64');
    const anlz = an
      ? {
          beats: an.beats ?? [],
          phrases: an.phrases ?? null,
          kind: an.waveformKind,
          waveform: an.waveform ? { pps: an.waveform.pps, low: b64(an.waveform.low), mid: b64(an.waveform.mid), high: b64(an.waveform.high) } : null,
        }
      : undefined;
    const res = await win.webContents.executeJavaScript(`benchAnalyze(${JSON.stringify(wave)}, ${JSON.stringify(f)}, ${JSON.stringify(t)}, ${JSON.stringify(detected)}, ${JSON.stringify(anlz)})`);
    fs.writeFileSync(path.join(out, f.replace(/\.[^.]+$/, '') + '.png'), Buffer.from(res.png.split(',')[1], 'base64'));
    console.log(`-- ${f} : ${res.bpm} BPM [${res.gridInfo}] | ${res.firstBeats}`);
    console.log(`   ${res.sections}`);
    if (res.score) {
      const s = res.score;
      console.log(`   SCORE frontières ${s.found}/${s.ref}, bien étiquetées ${s.labeled}/${s.ref}, en trop ${s.extra}`);
      for (const m of s.misses) console.log(`     · ${m}`);
      addScore(total, s);
    }
    if (res.pssiSections) console.log(`   PSSI brut : ${res.pssiSections}`);
    if (res.pssiScore) {
      const s = res.pssiScore;
      console.log(`   SCORE PSSI brut : frontières ${s.found}/${s.ref}, bien étiquetées ${s.labeled}/${s.ref}, en trop ${s.extra}`);
      addScore(totalPssi, s);
    }
    report.push({ file: f, bpm: res.bpm, sections: res.sections, score: res.score });
  }
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)} %` : '—');
  const printTotal = (tot, title) => {
    if (!tot.files) return;
    console.log(`\n== ${title} (${tot.files} morceaux annotés, tolérance ±1 mesure) ==`);
    console.log(`   frontières trouvées ${tot.found}/${tot.ref} (${pct(tot.found, tot.ref)}), bien étiquetées ${tot.labeled}/${tot.ref} (${pct(tot.labeled, tot.ref)})`);
    console.log(`   précision ${pct(tot.found, tot.det)} (${tot.extra} sections en trop)`);
    for (const [k, v] of Object.entries(tot.perKind)) console.log(`   ${k.padEnd(10)} ${v.labeled}/${v.n} (${pct(v.labeled, v.n)})  frontière seule ${pct(v.found, v.n)}`);
  };
  printTotal(totalPssi, 'BASELINE : PHRASES REKORDBOX BRUTES');
  printTotal(total, 'SCORE AXIS');
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  app.quit();
});
