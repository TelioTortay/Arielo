# Journal des versions

## 2.3.0 — January 2, 2027

- **Linux**: Arielo now runs on Linux, as a `.deb`, `.rpm`, `.flatpak` or `.AppImage`.
- **Linux**: two audio drivers for the LTC, shared (PipeWire, or PulseAudio in stereo) and direct (ALSA). With PipeWire, channels are never mixed: each deck's LTC stays on its own channel, whatever the interface.
- **Linux**: an unplugged audio interface is reported, then opened again as soon as it comes back.
- **Quitting**: Arielo could stay open without a window for up to a minute after being closed, which kept the next launch waiting. It now quits at once.

## 2.2.0 — 31 décembre 2026

- **Arielo devient un logiciel libre**, sous licence GPL v3, publié sur GitHub. Les licences des composants sont livrées avec l'app.
- **Mac** : l'app est signée et notarisée par Apple. « Installer Arielo.command » n'est plus nécessaire et disparaît du zip.
- **Mac** : la fenêtre du `.dmg` a son propre fond.
- **Windows** : l'installeur a son propre habillage, à l'installation comme à la désinstallation. L'icône sur le Bureau est au choix, à la fin ; une mise à jour garde ce choix.
- **Windows : choix du pilote audio** pour le LTC, dans Réglages > Timecode : ASIO, WASAPI ou DirectSound. Avant, Arielo prenait ASIO dès qu'une carte en avait un, et cachait les autres cartes.
- **Windows : liste des cartes son juste** quand le LTC sort en ASIO. Elle pouvait afficher d'autres cartes à la place.
- **App plus légère** : les copies en double des bibliothèques et les modules de calcul sur carte graphique, inutilisés, ne sont plus embarqués.

## 2.1.0 — 30 décembre 2026

- **Arielo en anglais.** L'interface, les messages d'état et le menu macOS existent en français et en anglais. La langue suit celle de l'ordinateur ; elle se change dans Affichage > Langue. Chaque poste a la sienne : la régie peut être en français et le poste du sondier en anglais.
- **« Key Points » s'appelle maintenant « Structure ».** Seul le nom change ; tes corrections sont conservées.
- **Application allégée.** Elle ne contient plus que ce qui sert à la faire tourner ; le code source, les outils de test et les notes de développement y étaient embarqués par erreur.

## 2.0.0 — 30 décembre 2026

**Nouvelle interface, centrée sur les waveforms.**

- **Waveforms bord à bord**, plus grandes, sur fond noir. Le nom des sections s'affiche au-dessus de la vue détaillée ; la vue d'ensemble garde ses petites barres de couleur.
- **Tête de lecture au tiers de l'écran**, pour voir plus loin dans le morceau. Menu Affichage pour la remettre au centre, comme sur une CDJ.
- **Les 6 CDJ toujours affichées.** Une platine hors ligne se replie sur une ligne, et les autres prennent la place. Le choix 2, 4 ou 6 decks et ses raccourcis (Cmd+1, 2, 3) disparaissent.
- **Key Points en ruban**, au-dessus des decks : la section en cours se remplit de façon fluide, même sur un pre-drop très court.
- **Barre du haut** : source, carte réseau, affichage et réglages au même endroit. Les réglages s'ouvrent sur le côté, sans cacher tous les decks.
- **« Sortie désactivée »** remplace les tirets quand le timecode d'un deck n'est pas activé.

**Corrections**

- **« Revenir à l'analyse auto »** ne faisait plus rien depuis la 1.0.10.
- **Position et timecode** : un paquet réseau abîmé pouvait envoyer la position bien au-delà de la fin du morceau ; il est maintenant ignoré.
- **Noms de cartes son sur Mac** : les caractères spéciaux s'affichent correctement (« RØDE »).

## 1.0.10 — 18 décembre 2026

- **Plus solide face aux données abîmées.** Une analyse de waveform corrompue envoyée par une platine pouvait figer Arielo plusieurs secondes ; elle est maintenant ignorée tout de suite.
- **L'interface web ne peut plus faire tomber Arielo.** Des requêtes ou messages mal formés (navigateur, appareil du réseau) pouvaient arrêter le moteur ; ils sont maintenant refusés proprement.
- **Réglages protégés.** Une valeur invalide (cadence de TC, offset, sortie…) n'est plus enregistrée : elle aurait cassé le timecode jusqu'à la correction à la main.
- **N° d'Arielo sur le réseau : 7 minimum.** Les réglages acceptaient 5 et 6, numéros possibles d'une CDJ-3000.
- **Mode Local** : la position ne dépasse plus la fin du morceau quand on met en pause pile à la fin.

## 1.0.9 — 15 décembre 2026

- **Boucles courtes sur CDJ.** Une boucle de 1/16 de temps (ou 1/8) n'apparaissait parfois pas sur la waveform ; elle s'affiche maintenant à chaque fois, avec ses bornes exactes et son étiquette (« LOOP 1/16 T. »). Les autres boucles gagnent aussi en précision.
- **La tête de lecture ne recule plus au milieu d'une boucle courte** : au retour de boucle, elle revient directement au début.
- **Pitch exact** : -0.45 % s'affichait -0.44 %.
- **Pitch à -100 % : BPM à 0.0**, au lieu de la dernière valeur reçue (0.7).
- **Changement de Wi-Fi** : l'adresse de l'interface web se met à jour toute seule (et le serveur suit la nouvelle adresse si une interface est choisie dans les réglages).

## 1.0.8 — 15 décembre 2026

- **Mode Local : le son ne saute plus toutes les demi-secondes** après un déplacement dans le morceau.
- **Mode Local : plus de passage rejoué** en relâchant le clic après s'être déplacé pendant la lecture.
- **Mode Local : se déplacer dans le morceau pendant la lecture est plus fluide**, notamment sous Windows.
- **Boucles retirées du mode Local** : elles étaient instables (coupures, décalage) et ne servaient pas. Les boucles faites sur CDJ restent affichées.

## 1.0.7 — 14 décembre 2026

- **Morceaux chargés depuis les dossiers : infos tout de suite.** Le titre s'affichait parfois plusieurs secondes après le chargement, surtout après avoir enchaîné « Suivant » et « Précédent » sur la platine. Il s'affiche maintenant en quelques dizaines de millisecondes, parfois avant l'écran de la CDJ ; la grille et la waveform suivent pendant que la platine analyse le fichier.
- **Morceau déjà passé et rechargé** : sa waveform et sa grille reviennent tout de suite, la platine complète ensuite ce qui manque.

## 1.0.6 — 13 décembre 2026

- **Waveform nette.** Plus de marches d'escalier quand on zoome, plus de scintillement pendant le défilement : la forme est tracée en courbes lisses, sans perdre de détail. Le dessin est aussi plus léger, ce qui profite à l'interface web ouverte sur un autre appareil.

## 1.0.5 — 13 décembre 2026

- **Decks à l'écoute bien visibles.** Avec une table de mixage branchée en Pro DJ Link, les decks dont la voie est ouverte (fader, crossfader…) sont entourés d'un cadre violet épais ; sans table, c'est le master qui l'est.
- **Les Key Points suivent ce qu'on entend.** Avec une table, ils suivent le deck ouvert quand le master ne l'est pas (bouton « Suivre l'écoute »). Un deck choisi à la main reste prioritaire.
- **Volume du mode Local sans craquements** pendant le réglage.
- **Plus de réglage du volume à la molette** : il réagissait au moindre effleurement d'un trackpad ou d'une Magic Mouse. On règle en glissant sur le haut-parleur.

## 1.0.4 — 13 décembre 2026

- **Offset TC plus rapide à taper.** « 1:0:0:0 », ou simplement « 1 », donne 01:00:00:00 ; « 1:30 » donne 01:30:00:00. Les zéros et les champs de droite sont facultatifs ; « : », « . », « , » ou l'espace servent de séparateur. Valable sur le TC des decks, dans la playlist et dans les réglages des sorties. Une saisie impossible est refusée.
- **Volume de l'écoute en mode Local.** Cliquer sur le haut-parleur et glisser vers le haut ou le bas règle le volume (la molette aussi) ; un simple clic coupe ou rétablit le son, comme avant. Le volume est gardé sur chaque poste.

## 1.0.3 — 13 décembre 2026

- **L'offset TC d'un morceau préparé en Local est repris quand il est joué sur CDJ**, même si la platine le nomme autrement : mentions ajoutées par rekordbox (« [Amazon Music Original] », artistes en plus) ou nom du fichier pour un morceau des dossiers sans tags lisibles. Un morceau ajouté en Local alors qu'il est déjà chargé sur une CDJ est aussi reconnu tout de suite.
- **Plus de demande d'accès au micro** en glissant un morceau en mode Local.
- **Sur Mac, l'app se présente sous le nom d'Arielo** (et non plus « Electron ») dans les demandes d'autorisation de macOS.
- **Mode Local : déplacement dans le morceau.** Relâcher le clic hors de la waveform termine bien le geste ; avant, revenir sur la waveform continuait à déplacer la lecture.

## 1.0.2 — 13 décembre 2026

- **La waveform du master disparaissait des CDJ-3000 quand Arielo était branché.** Sur toutes les platines, la petite waveform du deck master (au-dessus de la sienne) restait vide, boucles affichées sur du vide, jusqu'à ce qu'on débranche Arielo. Arielo se présentait sur le réseau comme une platine d'ancienne génération, et les CDJ-3000 se croyaient sur un réseau mélangé. Il se présente maintenant comme un appareil qui n'est pas une platine.
- **Fichiers des dossiers avec 4 CDJ.** Pour connaître titre, grille et waveform d'un .mp3 ou .wav chargé par les dossiers, Arielo empruntait le n° d'une vraie platine quand les quatre étaient prises. Il interroge maintenant les CDJ-3000 sous son propre n°, sans gêner personne, et ne garde plus la connexion ouverte.
- **Waveform en noir et blanc quand un deck est en pause**, en couleur quand il joue : on voit d'un coup d'œil quels morceaux tournent.
- **BPM en grand**, lisible de loin.
- **Réglages refaits** (sections à gauche, explication de chaque réglage) et appliqués tout de suite, sans bouton Enregistrer.
- **Fenêtre À propos** et **menu macOS** complet en français (Réglages ⌘,, nombre de decks ⌘1 à ⌘3, grille ⌘G, source, lien de l'interface web ⇧⌘C). Sous Windows, Ctrl+, ouvre les réglages.

## 1.0.1 — 12 décembre 2026

- **Plus de titres ni de waveforms avec les clés exportées par les nouvelles versions de rekordbox.** rekordbox range maintenant sa base dans un dossier caché « .PIONEER » au lieu de « PIONEER », et Arielo ne la trouvait plus. Il cherche désormais aux deux endroits : les clés exportées avec une ancienne version continuent de fonctionner.

## 1.0.0 — 10 décembre 2026

Première version stable : Pro DJ Link validé sur CDJ-3000 (statuts, position précise, jog, boucles, clé rekordbox et fichiers « dossiers »), Key Points, timecode et interface web sur ordinateur, tablette et téléphone.

- **Waveform RGB façon CDJ-3000** (menu Apparence) : une couleur par instant, grave et subs en rouge, aigus en bleu-cyan, médium mêlé aux deux. Les couleurs ont été calées sur celles que des CDJ-3000 affichent pour les mêmes morceaux.
- **Câble des platines débranché un instant** : Arielo attend jusqu'à 10 s qu'il retrouve une adresse, au lieu de basculer aussitôt sur le Wi-Fi et de perdre les platines.
- **Lancement juste après une fermeture** : si l'ancienne fenêtre d'Arielo n'avait pas fini de se fermer, la nouvelle restait vide. Arielo attend maintenant quelques secondes que la place se libère.
- Nettoyage du code (fonctions inutilisées retirées) et documentation à jour.

## 0.5.7 — 10 décembre 2026

- **Interface web sur téléphone.** Ouverte depuis un téléphone (lien de l'interface web), elle affiche un panneau à la fois, avec une barre d'onglets en bas : Key Points (en grand, lisibles de loin), Decks (titre, section, temps, BPM et waveforms) et Timecode (grands chiffres). Fonctionne aussi en paysage. Sur l'écran d'accueil d'un iPhone, l'interface s'ouvre en plein écran.
- Sur tablette et ordinateur, rien ne change.

## 0.5.6 — 10 décembre 2026

- **Waveforms incomplètes sur les .mp3 / .wav chargés par les dossiers (CDJ-3000).** Certains morceaux s'affichaient avec une waveform arrêtée au début ou au milieu, alors que la platine l'avait entière. La partie que la platine n'avait pas encore calculée passait pour déjà remplie : Arielo arrêtait de la redemander et gardait la version partielle. En plus, l'interface pouvait ressortir une ancienne waveform incomplète gardée en cache, même après un redémarrage. Arielo suit maintenant l'analyse de la platine jusqu'au bout et affiche toujours la dernière version.
- Arielo attend aussi la grille des temps calculée par la platine, qui arrive parfois après la waveform. Elle pouvait manquer sur des fichiers « dossiers ».
- Platine lente à répondre pendant son analyse : Arielo patiente plus longtemps et redemande, au lieu d'abandonner.
- **Mac :** le texte de la demande d'accès au réseau local affichait des accents abîmés (« Ã© »).

## 0.5.5 — 10 décembre 2026

- **Boucles :** au retour au début de la boucle, la waveform faisait un grand saut en arrière avant de se recaler. Le retour de boucle était pris pour une marche arrière rapide (CDJ-3000). Il est maintenant reconnu comme un saut, et l'affichage lissé boucle en même temps que la platine.
- **Étiquettes au-dessus de la waveform :** les noms de sections (Drop, Breakdown…) et l'encart de la boucle ne passent plus derrière une waveform haute. Les noms de sections ont un fond sombre.
- **Pitch qui clignotait** (par exemple +0.05 % affiché 0.0 puis 0.1 en boucle). La CDJ-3000 envoie le pitch par deux voies, codé un peu différemment ; Arielo n'en utilise plus qu'une. Le pitch s'affiche au centième, comme sur la platine.

## 0.5.4 — 10 décembre 2026

- **Mac : platines invisibles avec plusieurs réseaux.** Avec la CDJ en câble direct et le Wi-Fi actif, macOS envoyait l'annonce d'Arielo par le Wi-Fi (erreur EHOSTDOWN) : la CDJ ne la recevait pas et n'envoyait aucun statut. L'annonce Pro DJ Link et l'inscription TCNet partent maintenant de l'interface choisie, quels que soient les autres réseaux.
- **Mac : petite icône hachurée** (Dock réduit, Finder en liste, menus) corrigée. Si l'ancienne reste affichée, macOS la garde en cache : redémarrer le Dock (`killall Dock`) ou le Mac.

## 0.5.3 — 10 décembre 2026

- **Mac : accès au réseau local, suite.** macOS reconnaît une app, pour cette autorisation, par un identifiant interne de son exécutable. Toutes les apps construites avec Electron partageaient le même : macOS confondait Arielo avec l'ancienne Axis.app (et d'autres apps Electron), et ne posait pas la question. Arielo a maintenant son propre identifiant, stable d'une version à l'autre.
- Alerte plus précise quand une platine est visible mais muette : si macOS refuse l'envoi, l'erreur exacte est affichée en haut de la fenêtre.

## 0.5.2 — 10 décembre 2026

- **Mac : accès au réseau local.** macOS (15 et plus) ne demandait pas l'autorisation, et bloquait en silence la détection des platines et l'envoi du timecode. L'app déclare maintenant pourquoi elle en a besoin (`NSLocalNetworkUsageDescription`) : macOS pose la question au premier lancement, et Arielo apparaît dans Réglages Système > Confidentialité et sécurité > Réseau local.

## 0.5.1 — 10 décembre 2026

- **Plein écran** (macOS, ou F11 sous Windows) : les boutons de fenêtre sont masqués, et la barre du haut reprend toute la largeur. Il restait un trou à leur place.

## 0.5.0 — 10 décembre 2026

- **Plus de barre de titre** : les boutons de fenêtre sont intégrés à la barre du haut d'Arielo.
  - Windows : réduire, agrandir et fermer à droite de Réglages (boutons natifs).
  - macOS : pastilles à gauche de l'icône Arielo.
  - La barre du haut déplace la fenêtre, et un double-clic l'agrandit.
- **Key Points** : la carte qui monte au passage à la section suivante finit son mouvement en douceur. Elle faisait un petit saut de 4 px à la fin.

## 0.4.3 — 10 décembre 2026

- **Fichiers .mp3 / .wav chargés par les dossiers sur CDJ-3000** : la waveform ne s'arrête plus au milieu.
  - La CDJ analyse ces fichiers progressivement après le chargement : Arielo suit son analyse jusqu'au bout, et les Key Points sont recalculés quand elle est complète.
  - La vue d'ensemble de la waveform se redessine quand les données se complètent. Elle gardait l'image du premier état, à moitié vide.

## 0.4.2 — 10 décembre 2026

- **Jog des platines** : Arielo mesure la vraie vitesse de lecture sur les positions envoyées par la CDJ-3000, au lieu de la supposer.
  - Main posée sur le jog en lecture : la waveform s'arrête net. Avant, elle faisait un va-et-vient rapide de gauche à droite.
  - Jog tourné à l'arrêt, scratch, freinage : la waveform suit le geste, dans les deux sens.
  - Le timecode suit la même vitesse réelle : main posée, il s'arrête avec la musique.
- Waveforms plus fluides : positions envoyées à l'interface 30 fois par seconde (au lieu de 20) et affichage lissé ; les sauts (hot cue, recherche) restent instantanés.

## 0.4.1 — 10 décembre 2026

- **App Windows** : installateur `Arielo-0.4.1-win-x64.exe`.
- **App Mac construite sur un Mac, par GitHub, et signée ad hoc** : fini le message « Arielo est endommagé » et le `xattr -cr`. Le message venait de la signature d'origine d'Electron, cassée par la fabrication de l'app depuis Windows ; macOS refuse ces apps même Gatekeeper désactivé.
- Releases publiées automatiquement sur GitHub à chaque version, avec les deux apps.

## 0.4.0 — 10 décembre 2026

- **Axis devient Arielo** : fenêtre, interface, app Mac (Arielo.app, « Installer Arielo.command »), nom annoncé aux platines (Pro DJ Link, TCNet) et sortie LTC.
- Les données (bibliothèque, analyses, corrections, réglages, modèle Beat This!) sont reprises automatiquement au premier lancement : l'ancien dossier « Axis » est renommé en « Arielo ».
- Sur Mac, la nouvelle app a un nouvel identifiant : macOS redemande l'accès au réseau local.

## 0.3.0 — 10 décembre 2026

### Platines (Pro DJ Link)
- Testé sur une vraie CDJ-3000.
- Titre, waveform et analyse du morceau déjà chargé quand Axis se connecte. Avant, il fallait recharger le morceau.
- Morceaux chargés par la navigation « dossiers » : titre, artiste et durée demandés à la platine, ainsi que la grille et la waveform calculées par la CDJ-3000. Avant, un autre morceau de la clé s'affichait.
- Waveform 3 bandes rekordbox lue dans le bon ordre (grave, médium, aigu) et ramenée à l'échelle d'Axis. Les Key Points calculés depuis les platines sont maintenant aussi bons que depuis l'audio.
- Morceau exporté sans analyse rekordbox : analyse demandée à la platine ; à défaut, message explicite.
- Choix de l'interface réseau revu toutes les 2 s : câble branché après le lancement, adresse obtenue tardivement. En automatique, bascule sur le réseau où des platines sont vues.
- Alerte quand une platine est visible mais que ses données sont bloquées (pare-feu Windows sur un réseau « Public », accès au réseau local sur macOS).
- Nom de la CDJ-3000 affiché correctement (« DJ-3000 » auparavant).
- Les corrections de Key Points et les offsets TC faits en mode Local servent aussi quand le même morceau est joué sur les platines.

### Grille (mode Local)
- Grille qui suit le tempo pour les morceaux joués sans métronome (September, disco, rock…), avec Beat This!.
- Beat This! calcule dans un processus séparé : l'interface et le timecode ne se figent plus pendant l'analyse.
- Correction manuelle de la grille : 4 → 1, 2 → 1, calage à la milliseconde.
- Traits de grille tirés des vrais temps : plus de premiers temps « serrés » en début de morceau.

### Key Points et analyse
- Analyse de structure au temps près : fake drops, pre-drops, paliers de build.
- Éditeur « Corriger » masqué derrière une option (Réglages > Analyse). Bouton « Retirer mes corrections », qui archive les corrections au lieu de les détruire.
- Intro possible à 00:00:00:00 dans l'éditeur.

### Mode Local
- Import fluide : waveform disponible tout de suite, ajout de morceaux pendant l'analyse.
- Fin de l'analyse en double quand un fichier était déposé sur une ligne de la liste.
- Sélection multiple dans les playlists : suppression et offset en lot.
- Écoute sans craquements ni variation de hauteur.

### Divers
- Icône d'Axis (Mac, fenêtre Windows, onglet du navigateur).
- App Mac (Apple Silicon) construite depuis Windows.
- Corrections : LTC « A number was expected », saisie des offsets, menus passant derrière les morceaux.

## 0.2.0
- Mode Local : lecteur, playlists, morceaux importés (copiés dans les données d'Axis).

## 0.1.0
- Première version : decks Pro DJ Link / TCNet / simulateur, Key Points, timecode LTC et Art-Net.
