import os from 'node:os';
import type { NetInterface } from '../../shared/types';

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => ((acc << 8) | Number(o)) >>> 0, 0);
}

function intToIp(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

export function broadcastOf(address: string, netmask: string): string {
  const ip = ipToInt(address);
  const mask = ipToInt(netmask);
  return intToIp(((ip & mask) | (~mask >>> 0)) >>> 0);
}

export function sameSubnet(a: string, b: string, netmask: string): boolean {
  const mask = ipToInt(netmask);
  return (ipToInt(a) & mask) === (ipToInt(b) & mask);
}

/** Interfaces IPv4 non-loopback. */
export function listInterfaces(): NetInterface[] {
  const out: NetInterface[] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, netmask: a.netmask, broadcast: broadcastOf(a.address, a.netmask), mac: a.mac });
    }
  }
  return out;
}

/**
 * Retrouve une interface par son nom (ex. "en5"). Si le nom est null (automatique) : celle du réseau où des
 * appareils ont été vus (hint = IP d'un appareil), sinon une adresse lien-local (câble direct), sinon la première.
 */
export function findInterface(name: string | null, hint?: string | null): NetInterface | null {
  const all = listInterfaces();
  if (name) return all.find((i) => i.name === name) ?? null;
  return (
    (hint ? all.find((i) => sameSubnet(hint, i.address, i.netmask)) : undefined) ??
    all.find((i) => i.address.startsWith('169.254.')) ??
    all[0] ??
    null
  );
}

/** Clé d'identité d'une interface (change si elle obtient une autre adresse). */
export function ifaceKey(i: NetInterface | null): string {
  return i ? `${i.name}|${i.address}|${i.netmask}` : '';
}

/** Délai laissé à l'interface utilisée pour retrouver une adresse avant d'en changer. */
export const IFACE_GRACE_MS = 10000;

/**
 * Faut-il relancer la source réseau ? `current` : ifaceKey de l'interface utilisée ; `wanted` : celle qu'on
 * choisirait maintenant ; `present` : interfaces qui ont une adresse ; `lostAt` : moment où l'interface utilisée
 * a perdu la sienne (0 sinon). Nouvelle adresse sur la même interface : relance immédiate. Interface utilisée
 * sans adresse (câble débranché un instant, adresse lien-local renégociée) : on attend IFACE_GRACE_MS au lieu
 * de basculer aussitôt sur une autre, le Wi-Fi en automatique.
 */
export function ifaceChange(
  current: string,
  wanted: NetInterface | null,
  present: NetInterface[],
  lostAt: number,
  now: number,
): { restart: boolean; lostAt: number } {
  if (ifaceKey(wanted) === current) return { restart: false, lostAt: 0 };
  const name = current.split('|')[0];
  if (name && wanted?.name !== name && !present.some((i) => i.name === name)) {
    const since = lostAt || now;
    if (now - since < IFACE_GRACE_MS) return { restart: false, lostAt: since };
  }
  return { restart: true, lostAt: 0 };
}

export function macToBytes(mac: string): Buffer {
  return Buffer.from(mac.split(':').map((h) => parseInt(h, 16) || 0));
}

export function ipToBytes(ip: string): Buffer {
  return Buffer.from(ip.split('.').map(Number));
}
