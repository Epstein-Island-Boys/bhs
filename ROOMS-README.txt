MULTIPLAYER (V56)
- MULTIPLAYER on the main menu joins the GLOBAL lobby on your game server automatically.
- PRIVATE ROOM (button inside the global lobby) opens the room-code screen. Leaving a room returns to the global lobby.
- Everything is relayed by server.js: no TURN / PeerJS / WebRTC. If the connection drops, the game reconnects by itself (a few tries),
  then returns to the main menu.
- IMPORTANT: redeploy server.js to Cloud Run with this version (it adds the global lobby). Cloud Run settings: max instances = 1,
  request timeout = 3600 s, allow unauthenticated access.
- The server address is set in index.html:  const SERVER_URL = 'wss://smashbhs-1013441680060.us-east4.run.app';
