# Prompt — KARTER, studio d'enregistrement vocal

## Contexte
Je suis débutant en dev (Git, GitHub, Claude Code). Je veux une appli web, **KARTER**, pour enregistrer ma voix sur PC par-dessus des instrus et produire des morceaux de rap et de chant. L'esprit s'inspire d'un logiciel de MAO type FL Studio, mais l'outil est original (nom, design et code à nous).

## Dépôt
- Dépôt `bonnevillearthur-dev/KARTER`.
- **Supprimer l'ancienne appli muscu** (`index.html`, `sw.js`, `manifest.webmanifest`, icônes) et la remplacer par KARTER.
- Travailler sur une branche, avec un commit par étape et des messages clairs en français.

## Contraintes techniques
- Appli web pour **PC** (Chrome/Edge), avec la **Web Audio API** (AudioWorklet pour les traitements en temps réel).
- **Matériel** : micro USB en principal, micro-casque pour les tests. L'appli doit fonctionner avec n'importe quelle entrée audio.
- **Code découpé en plusieurs fichiers** (modules JS natifs : audio, effets, autotune, pistes, montage, interface, export, sauvegarde). Pas d'outil de build, juste un petit serveur local (ex. `python3 -m http.server`).
- **Commentaires détaillés en français** dans tout le code, pour que je puisse apprendre en le lisant.
- Interface en français, **studio sombre** : fond noir/gris foncé, **accents néon violet**, lisible.

## Priorité n°1 : simple à utiliser pour un novice
L'appli doit être utilisable par quelqu'un qui n'a jamais fait de musique sur ordinateur.

### Un seul écran, tout opérationnel
**Toutes les fonctions sont utilisables sur la même interface**, sans changer de page ni de fenêtre. Pas de parcours guidé : l'écran complet est disponible tout de suite (le tuto du premier lancement suffit à guider).

Disposition inspirée des logiciels de MAO classiques (design original), pensée pour un **PC portable 13-15 pouces** :
- **En haut : barre de transport**, toujours visible : lecture/pause/stop, **gros bouton REC** bien visible, métronome, **BPM et tonalité** (détectés automatiquement), **vumètres** (micro et sortie), bouton **Exporter**.
- **À gauche : navigateur repliable** (un clic pour le cacher) : mes instrus, préréglages d'effets, projets.
- **Au centre : timeline** avec la piste instru et les pistes de voix (prises, montage).
- **En bas : panneau à onglets** sur toute la largeur : **Effets / Autotune / Notes / Mixage / Export**. Hauteur ajustable.
- Les outils avancés (éditeur de notes, égaliseur détaillé…) vivent dans ces onglets : rien ne s'ouvre ailleurs.
- Raccourci ou bouton pour agrandir la timeline ou le panneau du bas quand on a besoin de place.

### Réglage des effets
- **Préréglages en 1 clic** (« Voix rap », « Voix chant », « Ad-libs », « Téléphone »…).
- **Gros boutons visuels** façon table de mixage, avec des noms parlants (« Écho », « Robot », « Grosse voix »…).
- **Un curseur « intensité »** (peu → beaucoup) par effet.

### Vocabulaire
- Des **mots simples** dans l'interface (« Rendre la voix plus régulière » plutôt que « Compresseur »), avec le **vrai terme en petit** pour que j'apprenne le vocabulaire du studio.

### Aides automatiques
- **Test micro au démarrage** : un assistant vérifie le micro et le casque, puis règle le niveau tout seul.
- **Alerte volume micro** : prévient si le son sature (trop fort) ou est trop faible, avant et pendant l'enregistrement.
- **Messages clairs** : en cas de problème (micro refusé, fichier illisible…), un message qui explique quoi faire.
- **Projet exemple** : un projet de démo déjà rempli pour découvrir l'appli sans rien préparer. L'instru de démo est générée par le code (pas de musique protégée par le droit d'auteur).

## Fonctionnalités (toutes en V1)

### Instru et transport
1. **Import d'instru** : MP3/WAV, affiché comme forme d'onde sur la timeline.
2. **Détection automatique** du **BPM** et de la **tonalité** de l'instru, modifiables à la main en cas d'erreur.
3. **Transport** : lecture, pause, stop, enregistrement, BPM, métronome.
4. **Compte à rebours** (1-2-3-4) avant l'enregistrement, et **boucle** sur un passage pour refaire un couplet.

### Enregistrement
5. **Micro** : choix de l'entrée audio, vumètre, compensation de la latence pour que la voix soit calée sur l'instru.
6. **Retour casque avec effets** : je m'entends avec reverb, compresseur et autotune pendant que j'enregistre.
   - **Relecture automatique** : dès que j'arrête d'enregistrer, la prise se rejoue pour que je l'écoute.

### Pistes et montage
7. **Multipistes** : jusqu'à **16 pistes** de voix (principale, backs, ad-libs…), avec volume, panoramique, muet et solo.
   - Chaque piste peut être **renommée**, **colorée** et **réordonnée** (glisser vers le haut ou le bas).
   - **Marqueurs** sur la timeline : Intro, Couplet, Refrain, Pont…
8. **Prises multiples** : plusieurs prises par piste, avec possibilité de choisir la meilleure.
9. **Montage** : couper, déplacer et dupliquer des morceaux de voix sur la timeline.
   - Les morceaux sont **aimantés à la grille** (temps et mesures du BPM). Maintenir Alt pour un placement libre.

### Nettoyage de la voix
10. **Réduction de bruit** (souffle, ventilo du PC).
11. **Noise gate** (coupe le son entre les phrases).
12. **Dé-esseur** (adoucit les « s » et « ch »).

### Effets par piste
13. Réverb + écho (delay), compresseur, égaliseur (graves, médiums, aigus).
14. **Pitch / distorsion** : voix plus grave ou plus aiguë, voix saturée ou façon « radio ».
15. **Doublage automatique** de la voix.
16. **Harmonies** : voix générées à la tierce ou à la quinte, au-dessus ou en dessous.
17. **Préréglages** : « Voix rap », « Voix chant », « Ad-libs », « Téléphone ».

### Autotune
18. Tonalité et gamme (pré-remplies grâce à la détection), vitesse de correction de naturel à très marqué.
19. **En direct** dans le casque (latence la plus faible possible) **et après l'enregistrement** (version recalculée plus propre).
20. **Éditeur de notes graphique** : afficher la courbe de hauteur de la voix et corriger chaque note à la main :
   - **déplacer une note** vers le haut ou le bas à la souris ;
   - **lisser ou garder le vibrato** d'une note ;
   - **couper une note en deux** ou **en fusionner deux** ;
   - **rejouer la note cible** avec un petit synthé pour vérifier la justesse.

### Mixage et mix final
21. **Onglet Mixage** :
   - **volume de l'instru**, avec baisse automatique de l'instru quand je rappe (ducking) ;
   - **bus de groupe** : regrouper les backs ou les ad-libs pour régler leur volume d'un coup ;
   - **automation** : faire varier un réglage dans le temps (ex. plus d'écho sur le dernier mot du refrain) ;
   - **effets sur le master** (le morceau entier).
22. **Mastering automatique** : un bouton qui rend le morceau plus fort et plus propre (compression, limiteur, normalisation).
23. **Export** : mix final en **WAV** et en **MP3**, plus **pistes séparées** (stems).
   - **Qualité MP3 au choix** : léger (128 kbps), standard (192), haute qualité (320).
   - **Infos du morceau** : titre, artiste, année, et **pochette** intégrée au MP3.
   - **Export d'un passage** seulement (ex. un extrait de 30 s pour les réseaux).

### Sauvegarde
24. **Sauvegarde automatique dans le navigateur** (instru, pistes, prises, montage, réglages), rechargée à la réouverture.
25. **Export et import d'un fichier projet**, pour garder une copie ou changer de PC.

### Confort
26. **Raccourcis clavier standards des logiciels de musique** (Espace = lecture/pause, R = enregistrer, Ctrl+Z / Ctrl+Y, Ctrl+S…), avec la liste affichée en appuyant sur **?**.
27. **Annuler / Rétablir** sur le montage et les réglages.
28. **Mode d'emploi intégré** : bulles d'aide et petit tuto au premier lancement.

## Évolutions futures (pas en V1)
- Vocodeur.

## Façon de travailler
Même si tout fait partie de la V1, avancer **par étapes**, chacune testable :
1. Suppression de l'appli muscu, structure des fichiers, écran unique (barre de transport, navigateur repliable, timeline, panneau à onglets), transport, métronome
2. Import d'instru, forme d'onde, détection BPM et tonalité
3. Test micro au démarrage, alerte volume, enregistrement, latence, compte à rebours, boucle, retour casque
4. Multipistes (16 max, noms, couleurs, ordre), marqueurs, prises, montage aimanté, annuler / rétablir
5. Nettoyage de la voix et effets de base, préréglages
6. Autotune automatique (en direct et après coup)
7. Éditeur de notes graphique
8. Doublage, harmonies, pitch / distorsion
9. Mixage (ducking, bus, automation, master), mastering, export WAV / MP3 / stems avec options
10. Sauvegarde (navigateur et fichier), raccourcis, mode d'emploi, projet exemple

Tout au long du projet : messages d'erreur clairs et vocabulaire simple. À chaque étape, vérifier qu'un novice s'y retrouve sans explication.

À chaque étape :
- dire ce qui a été fait et **comment le tester concrètement** ;
- expliquer simplement les **commandes Git** utilisées ;
- me poser des questions en QCM si une décision importante se présente.

Me rappeler d'utiliser un **casque** pour enregistrer.
