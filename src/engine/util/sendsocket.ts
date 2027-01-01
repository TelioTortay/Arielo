import dgram from 'node:dgram';
import { msg, MsgError } from '../../shared/i18n/messages';

/**
 * Socket UDP d'envoi (diffusion autorisée) lié à l'adresse d'une interface, port quelconque.
 *
 * Un socket lié à 0.0.0.0 laisse le système choisir l'interface de sortie d'après sa table de routage. Avec
 * plusieurs réseaux (Wi-Fi + câble direct vers une platine en 169.254.x.x), macOS envoyait par le mauvais
 * (EHOSTDOWN) : la platine ne recevait pas l'annonce. Lié à l'adresse de l'interface, l'envoi part par elle
 * (routage « scopé » de macOS, choix de l'interface par l'adresse source sous Windows).
 *
 * Linux routes by destination only: it works as long as the interfaces are on different networks (Wi-Fi and a direct
 * cable, for example). With two interfaces on the same network, the system picks one: see `prolink.muteLinux`.
 */
export function sendSocket(address: string, owned: dgram.Socket[], tag: string): Promise<dgram.Socket> {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    s.once('error', (e) => reject(new MsgError(msg('send.failed', { address, detail: e.message }))));
    s.bind({ address, port: 0 }, () => {
      s.removeAllListeners('error');
      s.on('error', (e) => console.warn(`${tag} envoi :`, e.message));
      s.setBroadcast(true);
      owned.push(s);
      resolve(s);
    });
  });
}
