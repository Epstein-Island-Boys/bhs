MULTIPLAYER (V56)
- MULTIPLAYER on the main menu joins the GLOBAL lobby on your game server automatically.
- PRIVATE ROOM (button inside the global lobby) opens the room-code screen. Leaving a room returns to the global lobby.
- Everything is relayed by server.js: no TURN / PeerJS / WebRTC. If the connection drops, the game reconnects by itself (a few tries),
  then returns to the main menu.
- IMPORTANT: redeploy server.js to Cloud Run with this version (it adds the global lobby). Cloud Run settings: max instances = 1,
  request timeout = 3600 s, allow unauthenticated access.
- The server address is set in index.html:  const SERVER_URL = 'wss://smashbhs-1013441680060.us-east4.run.app';

RANKED MODE (added in V57, ported from V42 onto the V56 server-relay system)
- Main menu > RANKED. Log in / create an account (see FIREBASE-SETUP.txt, one-time), then QUEUE.
- The SERVER now runs the ranked queue (no PeerJS / room host any more). IMPORTANT: redeploy server.js to Cloud Run, the old one has no ranked queue.
- Pairing: closest Elo first (starts at 150 apart, +50 per second of waiting, so nobody waits forever), never the player you fought last.
  The queue is anonymous: no player list, no invites.
- A match is TWO games. The server picks a random player 1 for game 1 and swaps the sides for game 2 (both pick characters again).
- Elo: winner gains (rounds won across both games x 2), +1 for every 5 Elo the winner was BELOW the loser (-1 if above); loser loses the same; minimum 1.
  Games won decide the match, rounds break a 1-1 tie, still equal = draw (no Elo change).
- Leaving mid-match (ESC > Q), closing the tab or losing connection = forfeit: the other player is credited 2-0 on every unfinished game.
- Ranks (edit RANKS near the bottom of index.html, each has a little icon in RK_ICON): Student 0, Janitor 1100, Substitute 1180, Paraprofessional 1260, Support Specialist 1340, Coach 1420, Teacher 1520, Counselor 1630, Vice Principal 1750, Principal 1880, School Board 2020. Everyone starts at 1000.
- The ranked screen shows how many players are online (top right) and the full rank ladder once you are logged in.


CINEMATIC ULTIMATES ONLINE (added in V65.7, not ranked)
- Normal multiplayer matches (global lobby, private rooms, Wi-Fi) and spectating now have the same cinematic ultimates as vs-bot: meter, ULTIMATE key, camera, slow-mo and all the props.
- The host chooses ULTIMATES ON / OFF on the MATCH OPTIONS page (after both players lock in); the guest plays by the host's choice. Ranked never has ultimates.
- How it works: the host runs the ultimate for real and sends 'ult' / 'uend' events; the other screens replay the cinematic from the host's clock ("ghost" mode) and never change damage themselves.
- server.js only changed its version number, but redeploy it anyway so the page's version check stays quiet.


LAG / CLOUD RUN SETTINGS (V65.10)
- Deploy with:  bash deploy.sh   (or copy its flags). The important ones: --execution-environment gen2 (faster network, esp. with packet loss),
  --concurrency 1000 (default 80 = only ~40 players because each holds 2 sockets), --min-instances 1 (no cold start), --max-instances 1 (required).
- The Dockerfile now compresses the game page at build time (precompress.js) so a fresh instance serves it instantly.
- <service url>/stats shows players, matches and the server's event-loop stall time (loopDelayMs). If p99 / max there are big while people lag, the server itself is the bottleneck.
- Game page: Settings > Graphics > "AUTO RESOLUTION" (on by default) lowers the render resolution during a fight when the frame rate drops, then raises it again when there is headroom.
  The host's frame rate drives everybody's smoothness online, so a slow host used to lag both players.
- The HOST's fight keeps running when its browser tab is in the background (before, switching tabs froze the other player's screen).
