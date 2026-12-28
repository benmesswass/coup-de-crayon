# Coup de Crayon

Jeu de dessin et de devinettes, de 2 à 10 joueurs. Chacun sur son téléphone, on rejoint avec un lien ou un code à 4 lettres, sans compte.

- À chaque tour, un joueur choisit un mot parmi 3 et le dessine ; les autres le voient se faire en direct et tapent leurs réponses.
- Réponses tolérantes : accents, majuscules, tirets et pluriel ignorés. « Presque ! » n'est montré qu'à celui qui l'a tapé.
- Des lettres du mot se dévoilent au fil du temps.
- Plus on trouve vite, plus on marque ; le dessinateur marque 50 points par joueur qui trouve (300 max).
- Chacun dessine une fois par manche (2 à 5 manches, 60 à 120 s par dessin).
- Mots du jeu (375, écrits pour ce projet) + vos propres mots, ou uniquement les vôtres.
- Un joueur qui arrive en cours de partie joue tout de suite et retrouve le dessin en cours.

En plus : narrateur vocal, classement de la soirée, reconnexion automatique.

**Partie publique** (Coup de Crayon et Chats du café) : bouton sur l'accueil,
matchmaking automatique vers le salon public ouvert le plus rempli (ou
création), liste des salons ouverts avec joueurs/min/max, présence en ligne,
démarrage automatique après un court compte à rebours dès le minimum atteint
(immédiat si plein ; Chats du café démarre même en solo après ~8 s, les bots
complètent jusqu'à 4). Les parties privées par code/lien sont inchangées.
Présence sans donnée personnelle : `GET /api/public-status` et
`GET /api/chats/public-status` (CORS `*`) →
`{ online, waiting, publicRooms: [{ code, players, min, max }] }`.

Projet personnel, gratuit et non commercial, sans lien avec un éditeur de jeux. Le site demande aux moteurs de recherche de ne pas l'indexer.

## Lancer en local

```bash
npm install
npm start      # http://localhost:3000
npm test       # règles + partie complète avec de vrais clients
```

## Mettre en ligne (Render, gratuit)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/benmesswass/coup-de-crayon)

Offre gratuite : le serveur s'endort après 15 min sans visite (premier chargement ~50 s) et une partie en cours est perdue s'il redémarre.

## Architecture

Monolithe modulaire, état en mémoire, même socle que Minuit au Village, Fil Rouge, Mèche Courte et Bouquet Piégé.

```
src/game/engine.js        règles pures (le temps est un paramètre) : tours, mots, réponses, points, indices
src/game/words.js         liste de mots
src/rooms/roomService.js  salles, réglages, minuteurs serveur, classement, vue personnelle par joueur
src/transport/            API Socket.io : validation des entrées, erreurs typées, relais du dessin
src/observability.js      logs JSON structurés + compteurs (/healthz)
public/                   client mobile en JS natif, sans build (toile <canvas>)
test/                     node:test
```

Le serveur fait autorité et garde le temps. Le mot n'est envoyé qu'au dessinateur et à ceux qui l'ont trouvé, puis à tous à la révélation (vérifié par le test d'intégration).

Le dessin ne passe pas par l'état complet : chaque trait part par petits paquets (`draw`), relayés tels quels aux autres ; le serveur garde le dessin du tour pour ceux qui arrivent (`canvas`). Coordonnées entières sur une grille 1000 × 750, plafonds par dessin.

### Contrat d'API (Socket.io)

Chaque événement répond `{ ok: true, ... }` ou `{ ok: false, error: { code, message } }` ; l'état arrive par `state`.

| Événement | Données |
|---|---|
| `room:create` / `room:join` / `room:leave` | `{ name }` / `{ code, name, token? }` / – |
| `room:join-public` | `{ name, code? }` (code = salon de la liste, sinon automatique) |
| `lobby:settings` (hôte) | `{ settings: { rounds?, drawSec?, words?, customOnly? } }` |
| `lobby:kick` / `game:start` / `game:reset` / `scores:reset` (hôte) | `{ playerId }` / – |
| `game:choose` (dessinateur) | `{ index }` |
| `game:guess` | `{ text }` → `{ result: 'correct' \| 'close' \| 'wrong' \| 'chat', points? }` |
| `draw` (dessinateur) | `{ t: 'seg', s, c, w, p: [x, y, …] }`, `{ t: 'undo' }`, `{ t: 'clear' }` |

Événements reçus : `state`, `draw` (opération + `turn`), `canvas` (`{ turn, strokes }`), `kicked`.

## Chats du café (7e jeu du Salon, même service gratuit)

`/chats-du-cafe/` : 25 chats identiques (20 PNJ + 4 à 8 joueurs, bots de
remplissage), 1 à 2 voleurs de poissons cachés, manches de 90 s, 5 poissons,
vol en 2 s immobile, faim et gamelles, événement laser, accusation unique
(fausse accusation = chat fantôme), révélation des pseudos et moments
suspects en fin de manche. Moteur : `src/chats/engine.js`, client mobile
canvas + joystick : `public/chats-du-cafe/`.
