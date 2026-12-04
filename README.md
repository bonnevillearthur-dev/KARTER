# KARTER — studio d'enregistrement vocal

Appli web pour enregistrer sa voix (rap, chant) sur PC, par-dessus une instru :
enregistrement multipiste, nettoyage de la voix, effets, autotune, éditeur de
notes, mixage, mastering et export MP3/WAV. Tout sur un seul écran.
Le cahier des charges complet est dans [PROMPT.md](PROMPT.md).

## Lancer KARTER sur ton PC

KARTER utilise des « modules JavaScript ». Les navigateurs les bloquent si on
ouvre `index.html` par un double-clic : il faut passer par un petit serveur local.

**Le plus simple (Windows) :** double-clique sur **`lancer-karter.bat`**.
Une fenêtre noire s'ouvre (laisse-la ouverte) et KARTER apparaît dans ton
navigateur. Il faut juste que Python soit installé (gratuit, Microsoft Store).

**À la main :**

1. Ouvre un terminal dans le dossier du projet.
2. Lance le serveur (Python est souvent déjà installé) :
   ```bash
   python -m http.server 8000
   ```
   (sur certains PC, c'est `python3` au lieu de `python`)
3. Ouvre **Chrome** ou **Edge** à l'adresse : <http://localhost:8000>
4. Pour arrêter le serveur : `Ctrl + C` dans le terminal.

⚠️ Garde toujours la même adresse (`localhost:8000`) : le navigateur range
les sauvegardes par adresse. Sur un autre port, tes projets n'apparaîtraient pas
(ils ne sont pas perdus : reviens sur le port 8000).

Au premier lancement, un **projet exemple** s'ouvre avec une **visite guidée**.
Tu peux la revoir avec la touche `?` → « Revoir le tuto ».

## Mode d'emploi express

1. **Instru** : « Importer une instru » (ou glisse un MP3/WAV sur la timeline).
   Le tempo et la tonalité sont détectés tout seuls (corrigeables en haut).
2. **Micro** : clique sous les vumètres → test du micro (réglage auto du niveau).
   Mets un casque !
3. **Enregistrer** : arme une piste (bouton `R`), puis `REC` (ou la touche `R`).
   Décompte 1-2-3-4, tu rappes, re-`R` pour arrêter : la prise se rejoue.
   En boucle (`L`), chaque tour devient une prise : choisis la meilleure.
4. **Effets** (panneau du bas) : un préréglage (Voix rap, Voix chant…) puis
   ajuste avec les boutons ronds. **Autotune** et **Notes** pour la justesse.
   Pour une voix de robot électro : préréglage « Voix robot » (vocodeur).
   Bouton **Avant / Après** (touche `A`) : réécoute ta voix brute pour
   entendre ce que les effets apportent.
5. **Mixage** : volumes, groupes, ducking, automation, mastering auto.
6. **Export** : MP3 (titre, artiste, pochette) ou WAV, ou pistes séparées.

Le projet se **sauvegarde tout seul** dans le navigateur (toutes les 2 s).
Pour une vraie copie de sécurité : navigateur à gauche → « Enregistrer… »
(fichier `.karter`). ⚠️ Vider les données du navigateur efface les sauvegardes internes.

## Organisation du code

Modules ES natifs, sans outil de build. Chaque fichier est commenté en français.

```
index.html              la structure de l'écran unique
css/style.css           les couleurs et la mise en page
js/main.js              le chef d'orchestre : crée tout et branche les boutons

js/etat/                les données
  projet.js               la "fiche" d'un projet (pistes, prises, effets…)
  etat.js                 l'état central, Annuler / Rétablir
  prereglages.js          les préréglages d'effets (+ les tiens)
  sauvegarde.js           IndexedDB (auto) et fichier .karter

js/audio/               le son
  moteur.js, transport.js, metronome.js, lecteur.js
  graphe.js               le câblage complet (pistes, effets, master)
  micro.js, enregistrement.js, worklets/   le micro et la capture
  instru.js               import + détection tempo / tonalité
  traitement.js, worker-traitement.js      les calculs lourds en parallèle
  prises-traitees.js      versions nettoyées / autotunées des prises
  ducking.js, export.js, formats.js, demo.js

js/dsp/                 les calculs audio "purs"
  fft.js, filtres.js, gammes.js, analyse-instru.js
  nettoyage.js            réduction de bruit, noise gate, dé-esseur
  hauteur.js              détection de la note chantée (YIN)
  psola.js                changer la hauteur sans changer le rythme
  autotune.js             autotune, harmonies, doublage
  vocodeur.js             le vocodeur (la voix fait parler un synthé)
  chaine-voix.js          l'ordre des traitements d'une prise

js/ui/                  l'affichage
  timeline.js, pistes.js, montage.js, panneau.js, navigateur.js, projets.js
  controles.js            boutons ronds, interrupteurs, curseurs
  onglets/                Effets, Autotune, Notes, Mixage, Export
  test-micro.js, tuto.js, aide.js, messages.js, raccourcis.js…

js/lib/lame.min.js      encodeur MP3 (voir Licences)
```

## Avancement

- [x] Étape 1 : écran unique, transport, métronome
- [x] Étape 2 : import d'instru, forme d'onde, détection BPM et tonalité
- [x] Étape 3 : enregistrement micro (test micro, décompte, boucle, latence, retour casque)
- [x] Étape 4 : multipistes, prises, montage, marqueurs
- [x] Étape 5 : nettoyage de la voix, effets, préréglages
- [x] Étape 6 : autotune (après coup et en direct)
- [x] Étape 7 : éditeur de notes
- [x] Étape 8 : doublage, harmonies, pitch / distorsion
- [x] Étape 9 : mixage, mastering, export
- [x] Étape 10 : sauvegarde, fichier .karter, tuto, projet exemple
- [x] Bonus : vocodeur (Robot, Chœur, Grave) + préréglage « Voix robot »

## Licences

- Code de KARTER : © Arthur.
- `js/lib/lame.min.js` : **lamejs 1.2.1**, encodeur MP3 en JavaScript,
  sous licence **LGPL-3.0** (<https://github.com/zhuker/lamejs>). Il est chargé
  tel quel, sans modification, et peut être remplacé par une autre version.
