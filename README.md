# KARTER — studio d'enregistrement vocal

Appli web pour enregistrer sa voix (rap, chant) sur PC, par-dessus une instru.
Le cahier des charges complet est dans [PROMPT.md](PROMPT.md).

## Lancer KARTER sur ton PC

KARTER utilise des « modules JavaScript ». Les navigateurs les bloquent si on
ouvre `index.html` par un double-clic : il faut passer par un petit serveur local.

1. Ouvre un terminal dans le dossier du projet.
2. Lance le serveur (Python est souvent déjà installé) :
   ```bash
   python -m http.server 8000
   ```
   (sur certains PC, c'est `python3` au lieu de `python`)
3. Ouvre **Chrome** ou **Edge** à l'adresse : <http://localhost:8000>
4. Pour arrêter le serveur : `Ctrl + C` dans le terminal.

## Organisation du code

```
index.html          la structure de l'écran unique
css/style.css       les couleurs et la mise en page
js/main.js          le chef d'orchestre : crée tout et branche les boutons
js/audio/           le son
  moteur.js           le moteur audio (Web Audio API)
  transport.js        lecture, pause, stop, position, tempo
  metronome.js        le métronome (programmation précise des clics)
js/ui/              l'affichage
  timeline.js         règle des mesures, pistes, tête de lecture
  panneau.js          le panneau à onglets du bas
  vumetres.js         les barres de niveau
  messages.js         les notifications
  raccourcis.js       les raccourcis clavier
```

## Avancement

- [x] Étape 1 : écran unique, transport, métronome
- [ ] Étape 2 : import d'instru, forme d'onde, détection BPM et tonalité
- [ ] Étape 3 : enregistrement micro
- [ ] Étape 4 : multipistes, prises, montage
- [ ] Étape 5 : nettoyage de la voix, effets, préréglages
- [ ] Étape 6 : autotune
- [ ] Étape 7 : éditeur de notes
- [ ] Étape 8 : doublage, harmonies, pitch / distorsion
- [ ] Étape 9 : mixage, mastering, export
- [ ] Étape 10 : sauvegarde, raccourcis, mode d'emploi, projet exemple
