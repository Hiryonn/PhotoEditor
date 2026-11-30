# PhotoDraw

Logiciel de retouche d'image pour Windows, dans l'esprit de Photoshop / Photopea.

## Utilisation

Double-clique sur **PhotoDraw.exe**. C'est tout : rien à installer, pas de Node.js.

- Le logiciel s'ouvre dans sa propre fenêtre (il utilise le moteur de Microsoft Edge, présent sur tous les Windows 10/11).
- Les boutons Ouvrir / Enregistrer / Exporter utilisent les vraies boîtes de dialogue de Windows.
- Tu peux aussi glisser une image sur `PhotoDraw.exe`, ou faire clic droit sur une image → *Ouvrir avec* → PhotoDraw.
- Tu peux déplacer l'exe où tu veux (Bureau, clé USB…). Ses réglages sont rangés dans `%LOCALAPPDATA%\PhotoDraw`.

Au premier lancement, Windows SmartScreen peut afficher « Windows a protégé votre ordinateur » parce que l'exe n'est pas signé :
clique sur **Informations complémentaires → Exécuter quand même**.

## Fonctionnalités

- **Onglets** : plusieurs images ouvertes en même temps
- **Calques** : opacité, 16 modes de fusion, glisser-déposer pour réordonner, dupliquer, fusionner, aplatir
- **Outils** : déplacement, sélection rectangle/ellipse, pinceau (dureté, opacité, pression du stylet), gomme,
  pot de peinture, dégradé, pipette, texte, formes (rectangle, arrondi, ellipse, ligne, flèche), main, zoom
- **Réglages** : luminosité/contraste, niveaux, teinte/saturation, balance des couleurs, température, noir et blanc, sépia, négatif, seuil, postériser
- **Filtres** : flou gaussien, flou directionnel, netteté, contours, estampage, pixelisation, vignettage, bruit, ombre portée, contour extérieur
- **Image** : redimensionner (lisse ou pixel art), taille de la zone de travail, rotations, symétries, recadrage, rognage de la transparence
- **Historique** : jusqu'à 30 étapes (moins sur les très grosses photos, pour ne pas saturer la mémoire)
- **Actions** : enregistrement de séquences et traitement par lot de dossiers
- **Fichiers** : ouverture PNG/JPG/WebP/GIF/BMP/SVG, coller depuis le presse-papiers, export PNG/JPEG/WebP,
  projets `.pforge` qui conservent les calques

## Actions (séquences automatiques)

Comme dans Photoshop, tu peux enregistrer une suite de modifications puis la rejouer :

1. Dans le panneau **Actions** (à droite), clique sur **＋** et donne un nom à ta séquence : l'enregistrement démarre (point rouge).
2. Fais tes retouches normalement : filtres, réglages, redimensionnement, recadrage, calques, sélections, pinceau, formes, texte…
   Chaque opération apparaît comme une étape.
3. Clique sur **■** pour arrêter.
4. Sélectionne l'action puis **▶** (ou F10) pour la rejouer sur l'image ouverte.

**Traitement par lot** (bouton *Lot…* ou Ctrl+Alt+B) : rejoue une action sur toutes les images ouvertes
ou sur tout un **dossier** (sous-dossiers compris si tu veux). Les résultats vont dans le dossier de ton choix,
au format d'origine ou en PNG/JPEG/WebP, avec un suffixe dans le nom (ex. `_web`). Tu peux aussi remplacer les originaux.

- Décoche une étape pour la sauter, ↑ pour la remonter, ✕ pour la supprimer.
- *Adapter les positions* (option de l'action) : les sélections, coups de pinceau, textes… sont replacés proportionnellement sur des images de tailles différentes.
- *Image → Adapter la taille…* est idéal dans une action : réduit chaque image pour tenir dans un cadre (ex. 1920×1080).
- Les actions sont sauvegardées automatiquement, et s'exportent / s'importent en fichiers `.pfaction` (menu ⋯) pour les partager.

Appuie sur **F1** dans le logiciel pour la liste des raccourcis clavier.

## Pour les développeurs

```
app/              l'interface (HTML/CSS/JS) — s'ouvre aussi directement dans un navigateur pour tester
desktop/          le lanceur PhotoDraw.exe en Go (embarque app/, sert la page en local, dialogues Windows)
desktop/build.bat recompile PhotoDraw.exe sous Windows (nécessite Go : https://go.dev/dl/)
desktop/build.sh  idem sous Linux/macOS (ajoute aussi l'icône si Python + Pillow sont installés)
```

## Publier une version (launcher Ednid Factory)

1. Mets le nouveau numéro dans le fichier `VERSION` (ex. `1.0.3`).
2. Publie le tag correspondant (`v1.0.3`), par exemple en créant une Release sur GitHub.
3. GitHub construit `PhotoDraw.exe` (script `ednid-build.ps1`) et ajoute `PhotoDraw-win.zip` à la Release.
   Le résumé de l'action donne les lignes à mettre dans le catalogue du launcher.
