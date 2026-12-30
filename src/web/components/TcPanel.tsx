import { useAppState } from '../store';
import { T, tr } from '../i18n';

/** Barre du bas : le timecode de chaque output, et l'état des sorties LTC et Art-Net. */
export function TcPanel() {
  const st = useAppState();
  const status = st.status;
  const cfg = st.config;
  // mode Local : un seul player -> seul son output (et le master) a un sens
  const outputs = status?.mode === 'local' ? st.tc.filter((o) => o.id === 'master' || st.decks.some((d) => d.deck === Number(o.id))) : st.tc;
  return (
    <footer class="tcpanel">
      <div class="tc-head">
        <h2>{T.common.timecode}</h2>
        <span class="muted">{cfg ? `${cfg.timecode.fps === 29.97 ? '29.97 DF' : cfg.timecode.fps} fps` : ''}</span>
      </div>
      <div class="tc-outputs">
        {outputs.length === 0 && <span class="muted">{T.tc.none}</span>}
        {outputs.map((o) => (
          <div class={`tc-row ${o.running ? 'running' : ''}`} key={o.id}>
            <span class="tc-id">{o.id === 'master' ? 'M' : o.id}</span>
            <span class="tc-val">{o.tc}</span>
            <span class="tc-via">
              <span class={o.ltc ? 'on' : ''}>LTC</span>
              <span class={o.artnet ? 'on' : ''}>ART</span>
            </span>
          </div>
        ))}
      </div>
      <div class="tc-status">
        <div title={tr(status?.ltc.message)}>
          <span class={`dot ${status?.ltc.running ? 'ok' : ''}`} /> <span class="ell">{T.common.withDetail('LTC', tr(status?.ltc.message) || '—')}</span>
        </div>
        <div title={tr(status?.artnet.message)}>
          <span class={`dot ${status?.artnet.running ? 'ok' : ''}`} /> <span class="ell">{T.common.withDetail('Art-Net', tr(status?.artnet.message) || '—')}</span>
        </div>
      </div>
    </footer>
  );
}
