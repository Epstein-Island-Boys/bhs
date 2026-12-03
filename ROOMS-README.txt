ROOM CODES - how they connect now
1) If the game page can reach a WebSocket server (this repo's server.js), rooms go through it. No TURN, no quota.
2) If not (miinideck / nudgehost / any static host), rooms fall back to direct peer-to-peer. Works on most home/phone networks,
   but strict school Wi-Fi may block it, because there is no TURN relay any more.

To make rooms reliable while the page stays on miinideck/nudgehost:
  - run server.js somewhere that allows WebSockets (Fly.io, Koyeb, Hugging Face Space using the Dockerfile, or your own PC)
  - open index.html, find   const SERVER_URL = '';   and set it to   'wss://your-server-host'  (already set to your Cloud Run URL in V52)
    (or test first by opening the page with  ?server=wss://your-server-host  on the end of the link)
