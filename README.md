# Popmix

Un DJ de poche : il prépare une soirée, enchaîne les morceaux en accordant tempo et tonalité, et anime un blind test ou un karaoké.

<p><img src="docs/captures/affiche-desk-fr.jpg" width="62%" alt="Capture ordinateur"> <img src="docs/captures/affiche-mobile-fr.jpg" width="20%" alt="Capture téléphone"></p>

**Démo :** https://popmix.vercel.app

## Ce que fait l'appli
- **Préparer une soirée :** type de soirée, style et durée donnent une suite de phases d'énergie (accueil, groove, tubes, dancefloor, redescente), éventuellement à partir de tes goûts Spotify.
- **Mix DJ :** chaque extrait est analysé dans le navigateur (tempo réel, tonalité en notation Camelot 8A/9B…). Le titre suivant reste à moins de 6 % de tempo et dans une tonalité compatible, et la transition est calée sur les temps forts.
- **Pop-up de son :** ajouter un titre réoriente la suite de la playlist.
- **Cohérence musicale :** tags et morceaux « écoutés ensemble » issus de MusicBrainz et ListenBrainz.
- **Blind test et karaoké** en mode animateur : une seule personne pilote, et le son peut passer sur une autre enceinte. Les paroles viennent de LRCLIB.
- **Mode Spotify :** connexion OAuth PKCE (ton propre Client ID), titres joués en entier dans l'appli Spotify.
- **Guide intégré :** à quoi sert l'appli, comment elle marche et comment l'installer sur l'écran d'accueil.

## Technique
JavaScript sans framework côté client (`app.js`, analyse audio Web Audio API) et des fonctions serveur Node sur Vercel (`api/`) qui servent de relais vers Deezer, LRCLIB, MusicBrainz et ListenBrainz.
Variables d'environnement facultatives : `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` (création de playlists).

Les extraits Deezer durent 30 s. Les titres entiers passent uniquement par Spotify, conformément à ses conditions d'utilisation.

---
*Pocket DJ web app: party set builder, tempo/key-matched transitions computed in the browser (Web Audio), blind test and karaoke host mode. Vanilla JS + Vercel serverless relays (Deezer, LRCLIB, MusicBrainz/ListenBrainz, Spotify PKCE).*
