# Surround Studio

Convertit une piste audio **mono ou stéréo** d'une vidéo en **surround** (vraie conversion avec filtres, pas une duplication) et remuxe le résultat dans un **MKV** : la nouvelle piste est synchronisée, placée en piste par défaut, et les pistes d'origine peuvent être conservées.

| Format | Disposition | Débit |
|---|---|---|
| Dolby Digital (AC-3) | 5.1 | 640 kbps |
| DTS | 5.1 | 1509 kbps |
| Dolby TrueHD | 5.1 | sans perte (encodeur FFmpeg expérimental) |

## Traitement par canal
- **C (centre)** : passe-haut 80 Hz, anti-boue 250 Hz, présence 3 kHz, compresseur 3:1, nivellement voix (`speechnorm`), boost réglable, limiteur −1 dBFS (jamais de saturation).
- **L / R** : stéréo = extraction du centre (−25 %) ; mono = pseudo-stéréo décorrélée (Haas 11/17 ms).
- **LFE** : somme mono, passe-bas 120 Hz (2×), passe-haut 20 Hz.
- **Ls / Rs / Lrs / Rrs** : différence L−R retardée (12 / 25 ms) ou écho d'ambiance pour une source mono.
- Normalisation **loudnorm 2 passes** (ATSC A/85, EBU R128, cinéma) + limiteur de true-peak.

## Lancer
```
npm install
npm start          # dev (FFmpeg dans le PATH ou dossier ./codec)
npm run test:engine
```
Le .exe Windows est compilé par GitHub Actions (`.github/workflows/build.yml`) : dossier `SurroundStudio/` avec `SurroundStudio.exe` et `codec/ffmpeg.exe`.
