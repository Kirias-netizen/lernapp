# Lernapp BBW

Lern-PWA für Unternehmensführung, BFI und Entrepreneurship (THWS, BBW 7. Semester).

Auf dem iPhone in Safari öffnen und über Teilen auf den Home-Bildschirm legen. Die App funktioniert danach auch offline. Es gibt kein Konto: der Lernstand liegt nur auf dem Gerät und lässt sich in den Einstellungen als JSON-Datei sichern oder wiederherstellen.

Der Fragenkatalog steht unverändert in `data/katalog.json`. Was in den Unterlagen fehlt, steht in der App unter „Was fehlt noch“.

## Lokal ansehen

Im Repo einen statischen Server starten und die Seite im Browser öffnen:

```bash
python3 -m http.server 8080
```

Auf GitHub Pages liegt die App unter `https://kirias-netizen.github.io/lernapp/`. Die Pfade sind relativ, damit lokal und auf Pages dieselbe Fassung läuft. Ein Push auf `main` startet den Workflow `.github/workflows/pages.yml`.
