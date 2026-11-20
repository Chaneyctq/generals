# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

将军争霸 — a generals.io-style real-time strategy game for up to 8 players, built as a WeChat Mini Program (`miniprogram/`) backed by an authoritative Node.js WebSocket server (`server/`). Code comments and user-facing strings are in Chinese; keep that convention.

## Commands

All server commands run from `server/` (only dependency is `ws`; no build step, no linter configured):

```bash
npm install
npm start                                  # listens on PORT (default 3000)
npm test                                   # node --test test/*.test.js
node --test --test-name-pattern="半兵" test/game.test.js   # single test by name
npm run sim                                # end-to-end: spawns server + 8 bot clients, plays a full game incl. reconnect
npm run sim -- 2                           # sim with N players
node test/arena.js hard medium 20          # AI vs AI: win rates, turn-25 land, worst decide() time
```

Env vars: `PORT`, `TICK_MS` (default 500), `RECONNECT_GRACE_MS` (default 60000). The sim sets tiny values for both to run fast.

The client has no CLI build — it's opened in WeChat DevTools (`project.config.json` at the repo root, `miniprogramRoot: miniprogram/`). `miniprogram/config.js` switches between `mode: 'local'` (`localUrl`, use the LAN IP for real-device preview) and `mode: 'cloud'` (WeChat Cloud Hosting via `wx.cloud.connectContainer`).

## Architecture

**Server is authoritative; the client only renders server views and sends intents.**

- `server/src/game.js` — `Game`: pure game logic, no network/timers (tests drive it directly via `tick()`). Each `tick()` is a *half turn*: every alive player executes at most one queued move (move order rotates each tick); generals/cities grow +1 every 2 ticks, all owned land +1 every 50 ticks. Moves are validated only for shape on enqueue; legality (ownership, army > 1) is checked when executed, and invalid moves are skipped. Capturing a general transfers all land at half army; surrender/timeout neutralizes land. Generals become cities when lost.
- `server/src/room.js` — `Lobby`: owns all sockets and rooms, message routing (`hello`, `create_room` (optional `bot` level), `join_room`, `leave`, `start`, `set_settings`, `add_bot`, `remove_bot`, `move`, `clear_queue`), the per-room `setInterval` tick loop, and reconnection. Players are identified by a client-generated `pid` (stored in wx storage), not by socket; reconnecting with the same `pid` via `hello` restores room and game state. Disconnected members are removed (and surrender) after `RECONNECT_GRACE_MS`. Bots are room members with a `bot` level and no socket; `step()` asks each live bot for a move before `game.tick()`. A room is deleted once no human members remain.
- `server/src/ai.js` — `Bot`: computer player. `decide(cells, t, scores)` takes the same fogged `Game.view` a human client gets (no cheating) and returns one `{from, to}` per tick. It keeps memory of fog tiles, executes multi-step plans (opening expansion, quick land grabs, gather → push, city capture, defend/intercept, kill), and rescans every `scanEvery` ticks for urgent defend/kill (comparing arrival times when both sides race to kill). After a push lands, leftover army keeps rolling through enemy land (`rollOn`). When total army ≥ `press` × the strongest opponent's (public scores), the bot "presses": half the pause, gather-and-attack after every couple of quick grabs, lower `minPush`. Difficulty lives only in `LEVELS` parameters (reaction/scan interval, pause between plans, gather budget, opening schedule, cities, general-location inference, press threshold). Tune with `test/arena.js`; current ladder ≈ hard beats medium ~85%, medium/hard beat easy ~93%.
- `server/src/mapgen.js` — seeded (mulberry32) map generation with retries until all generals are mutually reachable; `mapSize(n)` gives auto board size.
- `server/src/constants.js` — terrain enums, timing, limits, default/allowed room settings.
- `server/src/index.js` — HTTP server (any HTTP request = health check) + `ws` server, 30s ping/terminate for dead sockets.

**Wire format for map cells** (`Game.view`, decoded in the client renderer and tests): each cell is one integer = `terrain + 8*(owner+1) + 128*army`. Fogged cells are just `FOG` (4) or `FOG_OBSTACLE` (5, mountain-or-city). Dead players and finished games get full visibility. Changing this encoding requires updating both `game.js` and `miniprogram/pages/game/renderer.js`.

**Move queue / ack**: the client keeps a local queue of sent moves with increasing `id`; each `tick` message carries `ack` = the player's `lastMoveId` consumed by the server, and the client drops queued entries with `id <= ack`.

**Client** (`miniprogram/`): `utils/net.js` is a single global WebSocket with auto-reconnect, outbound buffering while offline, a `last[type]` cache so pages can read messages that arrived before they loaded, and pub/sub via `net.on(type, fn)`. `pages/index` is the lobby (create/join by 4-digit code); `pages/game` holds both the waiting room and the match (`phase`), with `renderer.js` (Canvas 2D board, pan/zoom) and `input.js` (tap / drag-path / pan / pinch gesture recognition).

## Deployment constraint

Deployed to WeChat Cloud Hosting from `server/Dockerfile` (port 80, npmmirror registry). All room/game state is in memory, so the service **must run as exactly one instance** (min = max = 1).
