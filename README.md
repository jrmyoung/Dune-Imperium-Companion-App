# Imperial Diary: Dune: Imperium Uprising companion

A phone-first scorekeeper and stats tracker for our Uprising games, loosely modeled on Lotus for MTG:
a big tap-friendly table screen during the game, and a ledger of who won afterwards.

It's a static web app (plain HTML/CSS/JS, no build step) and installs to your home screen as an app (PWA).
It works offline after the first load.

## Features

**At the table**
- **Several tables at once**: the Play tab lists every game in progress (players, scores, round, clock). Each phone
  starts or opens its own; a player can't be seated at two tables, and a reload returns the phone to its game.
- **Several phones per game**: anyone with Editor access can Open the same game and pass turns or toggle perks
  from their own phone. Each phone sends only what it changed, so simultaneous taps on different things all count.
- Pick players, assign leaders (or 🎲 randomize), and drag ☰ (or shuffle) to set seat order. Seat 1 goes first.
- Tap a player's ● to change their colour (it swaps with whoever had it). Colours stay with players, not seat positions, and each player gets their last colour back by default.
- Game clock with pause/resume. It uses timestamps, so it survives screen lock, app switching and reloads.
- Round counter: + runs the end-of-round checklist, the clock switches to table time while the checklist is open, and Done hands the turn to the new first player (shown by the first-player token on their card); − only corrects a mistake. VP is not tracked mid-game (the board does that); enter it at the end.
- Turn tracker: tap **Next turn** or tap a player's card. Think time is tracked per player.
- **⚔️ Table time** for combat and discussion: the game clock keeps running, but no player is charged.
- **⏰ Turn nudge**: if one player holds the turn past a set time (default 90s, the digital game's limit; 1/1.5/2/3 min or off),
  their card glows and a "Still X's turn?" bar appears with a big Next button. The phone that started the game beeps and,
  on Android, vibrates. It repeats each interval until someone acts.
- **🗡 Swordmaster / 🏛 High Council** toggles on each player's card. The round they were taken is logged.
- **⛶ Table view**: turn the phone sideways (or tap the button) for a full-screen quadrant per player,
  life-counter style, with the top row rotated to face the players across the table and each leader's picture behind them.
  The centre hub has the clock, Next turn, ⚔️ table time and a menu.
- **🧾 End-of-round checklist** on New round: combat resolved, Makers (+1 spice on each maker space with no Agent:
  Imperial Basin, Hagga Basin, Deep Desert), recall Agents and pass First Player (it names who), reveal the next
  Conflict card. The round only advances on Done; it can be switched off per game or in setup.
- **↻ New round** button: adds 1 to the round and hands the turn to the new first player (the marker passes one seat each round).
- Keeps the screen awake during a game where the browser supports it.

**End of game**
- Final tally: VP, spice, solari and water, the round the game ended in, and who held the Swordmaster and High Council.
- The winner is picked automatically with Uprising tiebreakers (VP → spice → solari → water), and you can override it.
- Notes field for the trash talk.
- **Log a finished game** if you forgot to start the timer (enter the length by hand).

**Stats**
- Player leaderboard: wins (legacy + logged), games played, win %, average VP.
- Leader leaderboard: wins, times picked, win %.
- Total time played, average and longest game.
- Hall of fame & shame: biggest stomp, closest finish, slowest/fastest thinker, most-picked leader.

**History & roster**
- Full game log with every player's end-game stats. Edit any saved game (players, leaders, scores, winner, date, length, rounds, notes) or delete it.
- Edit players and leaders, and upload a picture for each leader. Leaders can have a table nickname (e.g. "Léa Seydoux" for Lady Margot Fenring).
- Legacy (pre-app) win counts are editable per player and per leader.
- Export/import a JSON backup, and export games as CSV for spreadsheets.

## Legacy data it ships with

| Player | Wins | | Leader | Wins |
|---|---|---|---|---|
| Yana | 5 | | Shaddam Corrino IV | 3 |
| Jerm | 3 | | Lady Margot Fenring ("Léa Seydoux") | 3 |
| Dea | 2 | | Muad'Dib | 3 |
| Basti | 2 | | Feyd-Rautha Harkonnen | 2 |
| Shaun | 1 | | Staban Tuek | 1 |
| Phil | 1 | | Gurney Halleck | 1 |
| Alex | 0 😢 | | Lady Amber Metulli | 1 |

Legacy wins count toward the win totals. They don't count toward win % or averages, because we don't know how many games were played back then.

## Live version

Hosted as a Claude artifact: https://claude.ai/artifact/6iWGHMvMG58svnZG79JchZ

In that version, data lives in the artifact's shared database rather than on one phone. Everyone the owner shares it with
sees the same games and stats, and can watch a game in progress update live.
To let someone record games, invite their email as an **Editor** from the Share menu. Anyone on the public link can only watch and browse stats.

## Running it yourself

- **Locally:** open `index.html` in a browser, or run `python3 -m http.server` in this folder and go to `http://localhost:8000`.
- **Hosted (recommended):** any static host works: GitHub Pages (Settings → Pages → deploy from branch, root), Netlify, Cloudflare Pages or Vercel.
  Open the URL on your phone, then use *Share → Add to Home Screen* (iOS) or *Install app* (Android).

## Data & sharing (self-hosted)

Self-hosted, data lives in the browser's localStorage on **one device**. Pick one phone as the official scorekeeper,
and use **Roster → Export backup** now and then so nothing is lost if that phone dies.
If everyone needs to see live stats on their own phone, the next step is a small shared backend (e.g. Supabase or Firebase).

## Self-hosting with Docker

```sh
git clone https://github.com/jrmyoung/Dune-Imperium-Companion-App.git
cd Dune-Imperium-Companion-App
docker build -t arrakis-ledger .
docker run -d --name arrakis-ledger --restart unless-stopped -p 8080:80 arrakis-ledger
```

Open `http://<server-ip>:8080`. For "Add to Home Screen", screen wake lock and the tilt sensor,
phones need HTTPS: put it behind Caddy, a Cloudflare Tunnel or Tailscale Serve.

Self-hosted, the app has no shared database: each phone keeps its own games in the browser.
Use Settings → Export backup / Import backup to move data between phones.
