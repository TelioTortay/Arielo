"""Fond de la fenêtre du .dmg (build/dmg/background.svg) : fond sombre, deux cases blanches pour les icônes, et entre
elles une petite waveform : un passage calme, une montée, et la tête de lecture juste avant le drop.

Le Finder ne sait pas masquer le nom des icônes, mais il l'écrit en noir : les cases s'arrêtent juste au-dessus, et le
nom se perd dans le fond sombre. Ne pas éclaircir le fond, ni agrandir les cases vers le bas.
    python3 scripts/make-dmg-background.py
Le rendu (background.tiff, 1x et 2x) et la disposition (DS_Store) sont faits une fois sur un Mac, et versionnés.
"""
import math

W, H, Y = 660, 400, 186            # fenêtre ; centre des icônes (128 px, posées à x = 170 et 490, noms en corps 10)
BOX = 146                          # côté des cases
X0, X1, HEAD, DROP = 276, 384, 318, 326   # waveform, tête de lecture, début du drop


def level(x):
    """Demi-hauteur (0..1) de la waveform."""
    t = (x - X0) / (DROP - X0)
    calm = (0.07 + 0.30 * max(0, t) ** 2) * (0.8 + 0.2 * math.sin(x * 0.75)) * min(1, (x - X0) / 8 + 0.2)
    u = max(0, min(1, (x - X0) / (X1 - X0)))
    drop = (0.74 + 0.17 * math.sin(x * 0.42 + 1.2) + 0.09 * math.sin(x * 0.93)) * math.sin(math.pi * min(1, (1 - u) * 1.15)) ** 0.55
    k = max(0, min(1, (x - DROP) / 7 + 0.5))   # passage de l'un à l'autre, sans marche
    k = k * k * (3 - 2 * k)
    return calm * (1 - k) + drop * k


def wave(amp):
    pts = [(X0 + i / 2, max(0.7, amp * level(X0 + i / 2))) for i in range(2 * (X1 - X0) + 1)]
    return ' '.join([f'{x:g},{Y - h:.1f}' for x, h in pts] + [f'{x:g},{Y + h:.1f}' for x, h in reversed(pts)])


big, small = wave(34), wave(19)
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">
<rect width="{W}" height="{H}" fill="#0b0b0d"/>
<clipPath id="l"><rect width="{HEAD}" height="{H}"/></clipPath>
<clipPath id="r"><rect x="{HEAD}" width="{W}" height="{H}"/></clipPath>
<g clip-path="url(#l)"><polygon points="{big}" fill="#3a3a44"/><polygon points="{small}" fill="#5c5c69"/></g>
<g clip-path="url(#r)"><polygon points="{big}" fill="#6d4aff" opacity=".6"/><polygon points="{small}" fill="#a18cff"/></g>
<rect x="{HEAD - 0.75}" y="{Y - 46}" width="1.5" height="92" fill="#fff"/>
<path d="M{HEAD - 6} {Y - 52}h12l-6 9z" fill="#fff"/>
<rect x="{170 - BOX / 2:g}" y="{Y - BOX / 2:g}" width="{BOX}" height="{BOX}" rx="32" fill="#fff"/>
<rect x="{490 - BOX / 2:g}" y="{Y - BOX / 2:g}" width="{BOX}" height="{BOX}" rx="32" fill="#fff"/>
</svg>
'''
open('build/dmg/background.svg', 'w').write(svg)
