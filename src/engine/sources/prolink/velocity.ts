// Vitesse réelle de lecture d'un player, mesurée sur ses positions précises successives (CDJ-3000, ~30/s).
//
// La vitesse « nominale » (en lecture : 1 + pitch, sinon 0) ne suffit pas quand on touche le jog :
//  - main posée sur le jog en lecture (mode vinyle) : le player se dit en lecture mais la position ne bouge
//    plus -> extrapolée à vitesse 1 entre deux paquets, la waveform faisait un va-et-vient rapide ;
//  - jog tourné à l'arrêt, scratch, freinage : vitesse non nulle (ou négative) alors que le player est en pause.
// On garde la vitesse nominale tant que la vitesse mesurée lui correspond (plus stable que la mesure, bruitée
// par la gigue réseau), et la vitesse mesurée dès qu'elle s'en écarte nettement.

export class VelocityTracker {
  private lastPos = 0;
  private lastAt = 0;
  private vel = 0;

  /**
   * Nouvelle position précise. Renvoie la vitesse à utiliser pour extrapoler (positions/ms).
   * @param nominal vitesse annoncée par le player (1 + pitch en lecture, 0 sinon)
   */
  update(positionMs: number, at: number, nominal: number, looping = false): number {
    const dt = at - this.lastAt;
    const dp = positionMs - this.lastPos;
    this.lastPos = positionMs;
    this.lastAt = at;
    // premier paquet, trou dans la réception ou saut (hot cue, recherche, retour au début d'une boucle) : on
    // repart de la vitesse nominale. Un saut n'est pas une vitesse : mesuré comme tel, le retour de boucle
    // donnait une vitesse très négative et la waveform reculait pendant ~200 ms avant de se recaler.
    const jump = Math.abs(dp) > 2000 || (dt > 0 && Math.abs(dp / dt) > 6) || (looping && nominal > 0 && dp < 0);
    if (dt <= 0 || dt > 250 || jump) {
      this.vel = nominal;
      return nominal;
    }
    // position figée : arrêt immédiat (main posée sur le jog), sans attendre le lissage. En lecture, la
    // position avance de ~30 ms d'un paquet à l'autre : deux positions identiques veulent dire « arrêté ».
    if (dp === 0) this.vel = 0;
    else this.vel += 0.5 * (dp / dt - this.vel);
    const tolerance = 0.2 + 0.1 * Math.abs(nominal);
    if (Math.abs(this.vel - nominal) <= tolerance) return nominal;
    return Math.max(-8, Math.min(8, this.vel));
  }
}
