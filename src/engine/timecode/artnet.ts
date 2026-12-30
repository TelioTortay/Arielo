import dgram from 'node:dgram';
import type { FrameRate } from '../../shared/types';
import type { Timecode } from '../../shared/timecode';

/** Type Art-Net : 0 = Film 24, 1 = EBU 25, 2 = DF 29.97, 3 = SMPTE 30. */
function artnetType(fps: FrameRate): number {
  return fps === 24 ? 0 : fps === 25 ? 1 : fps === 29.97 ? 2 : 3;
}

/** Paquet ArtTimeCode (OpCode 0x9700). Octet 13 = StreamId (Art-Net 4). */
export function buildArtTimecode(tc: Timecode, fps: FrameRate, streamId: number): Buffer {
  const b = Buffer.alloc(19);
  b.write('Art-Net\0', 0, 'ascii');
  b.writeUInt16LE(0x9700, 8);
  b[10] = 0; // ProtVerHi
  b[11] = 14; // ProtVerLo
  b[12] = 0;
  b[13] = streamId & 0xff;
  b[14] = tc.f;
  b[15] = tc.s;
  b[16] = tc.m;
  b[17] = tc.h;
  b[18] = artnetType(fps);
  return b;
}

export class ArtnetSender {
  private sock: dgram.Socket | null = null;

  constructor(private bindAddress: string, private target: string, private port: number) {}

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      s.once('error', reject);
      // port 0 : on n'écoute pas, on envoie depuis l'interface choisie
      s.bind({ address: this.bindAddress, port: 0 }, () => {
        s.setBroadcast(true);
        s.removeAllListeners('error');
        s.on('error', (e) => console.error('[artnet]', e.message));
        this.sock = s;
        resolve();
      });
    });
  }

  send(tc: Timecode, fps: FrameRate, streamId: number): void {
    this.sock?.send(buildArtTimecode(tc, fps, streamId), this.port, this.target);
  }

  stop(): void {
    this.sock?.close();
    this.sock = null;
  }
}
