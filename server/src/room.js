const { Game } = require('./game');
const { generateMap, mapSize } = require('./mapgen');
const { Bot, LEVELS } = require('./ai');
const {
  TICK_MS, RECONNECT_GRACE_MS, MAX_PLAYERS, DEFAULT_SETTINGS, SETTINGS_LIMITS,
} = require('./constants');

const LEVEL_NAMES = { easy: '简单', medium: '中等', hard: '困难' };

// 管理所有连接和房间。玩家用客户端生成的 pid 识别，断线后用同一个 pid 重连即可回到原房间。
// 电脑玩家也是房间成员（带 bot 字段、没有连接），由服务器每 tick 替它走一步。
class Lobby {
  constructor() {
    this.sockets = new Map(); // pid -> ws
    this.rooms = new Map(); // code -> room
    this.pidRoom = new Map(); // pid -> code
  }

  send(pid, msg) {
    const ws = this.sockets.get(pid);
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  broadcast(room, msg) {
    for (const m of room.members) this.send(m.pid, msg);
  }

  handle(ws, msg) {
    if (!msg || typeof msg.type !== 'string') return;
    if (msg.type === 'ping') return ws.send('{"type":"pong"}');
    if (msg.type === 'hello') return this.hello(ws, msg);
    const pid = ws.pid;
    if (!pid) return;
    const room = this.rooms.get(this.pidRoom.get(pid));
    switch (msg.type) {
      case 'create_room': return this.createRoom(pid, msg.name, msg.bot);
      case 'join_room': return this.joinRoom(pid, String(msg.code || ''), msg.name);
      case 'leave': return room && this.leave(room, pid);
      case 'start': return room && this.start(room, pid);
      case 'set_settings': return room && this.setSettings(room, pid, msg);
      case 'add_bot': return room && this.addBot(room, pid, msg.level);
      case 'remove_bot': return room && this.removeBot(room, pid, msg.pid);
      case 'move':
      case 'clear_queue':
        return room && this.gameInput(room, pid, msg);
    }
  }

  hello(ws, { pid, name }) {
    if (typeof pid !== 'string' || pid.length < 8 || pid.length > 64) return;
    const old = this.sockets.get(pid);
    if (old && old !== ws) old.close();
    ws.pid = pid;
    ws.name = cleanName(name);
    this.sockets.set(pid, ws);

    const room = this.rooms.get(this.pidRoom.get(pid));
    this.send(pid, { type: 'hello_ok', room: room ? room.code : null });
    if (!room) return;
    const m = room.members.find((x) => x.pid === pid);
    m.connected = true;
    clearTimeout(m.dropTimer);
    this.sendRoomState(room);
    if (room.game) {
      this.send(pid, this.gameStartMsg(room, pid));
      this.sendTick(room, pid);
    }
  }

  disconnect(ws) {
    const pid = ws.pid;
    if (!pid || this.sockets.get(pid) !== ws) return;
    this.sockets.delete(pid);
    const room = this.rooms.get(this.pidRoom.get(pid));
    if (!room) return;
    const m = room.members.find((x) => x.pid === pid);
    m.connected = false;
    m.dropTimer = setTimeout(() => this.leave(room, pid), RECONNECT_GRACE_MS);
    this.sendRoomState(room);
  }

  // bot：顺手加一个该难度的电脑（首页“人机对战”）
  createRoom(pid, name, bot) {
    this.leaveCurrent(pid);
    let code;
    do code = String(1000 + Math.floor(Math.random() * 9000));
    while (this.rooms.has(code));
    const room = {
      code, host: pid, members: [], game: null, gamePids: [], bots: [], timer: null, settings: { ...DEFAULT_SETTINGS },
    };
    this.rooms.set(code, room);
    this.addMember(room, pid, name);
    if (LEVELS[bot]) this.addBot(room, pid, bot);
  }

  addBot(room, pid, level) {
    if (room.host !== pid || room.game || !LEVELS[level]) return;
    if (room.members.length >= MAX_PLAYERS) return this.send(pid, { type: 'error', msg: '房间已满' });
    let name = `电脑·${LEVEL_NAMES[level]}`;
    for (let k = 2; room.members.some((m) => m.name === name); k++) name = `电脑·${LEVEL_NAMES[level]}${k}`;
    const botPid = `bot-${Math.random().toString(36).slice(2, 10)}`;
    room.members.push({ pid: botPid, name, bot: level, connected: true, dropTimer: null });
    this.sendRoomState(room);
  }

  removeBot(room, pid, botPid) {
    if (room.host !== pid || room.game) return;
    const i = room.members.findIndex((m) => m.pid === botPid && m.bot);
    if (i === -1) return;
    room.members.splice(i, 1);
    this.sendRoomState(room);
  }

  joinRoom(pid, code, name) {
    const room = this.rooms.get(code);
    if (!room) return this.send(pid, { type: 'error', msg: '房间不存在' });
    if (this.pidRoom.get(pid) === code) return this.sendRoomState(room);
    if (room.game) return this.send(pid, { type: 'error', msg: '对局进行中，请等这局结束' });
    if (room.members.length >= MAX_PLAYERS) return this.send(pid, { type: 'error', msg: '房间已满' });
    this.leaveCurrent(pid);
    this.addMember(room, pid, name);
  }

  addMember(room, pid, name) {
    const ws = this.sockets.get(pid);
    if (name !== undefined && ws) ws.name = cleanName(name);
    room.members.push({ pid, name: ws ? ws.name : '玩家', connected: !!ws, dropTimer: null });
    this.pidRoom.set(pid, room.code);
    this.sendRoomState(room);
  }

  leaveCurrent(pid) {
    const room = this.rooms.get(this.pidRoom.get(pid));
    if (room) this.leave(room, pid);
  }

  leave(room, pid) {
    const i = room.members.findIndex((x) => x.pid === pid);
    if (i === -1) return;
    clearTimeout(room.members[i].dropTimer);
    room.members.splice(i, 1);
    this.pidRoom.delete(pid);
    if (room.game) {
      const p = room.gamePids.indexOf(pid);
      if (p !== -1) room.game.surrender(p);
      if (room.game.over) this.finish(room);
    }
    // 只剩电脑就解散房间
    const humans = room.members.filter((m) => !m.bot);
    if (humans.length === 0) {
      clearInterval(room.timer);
      this.rooms.delete(room.code);
      return;
    }
    if (room.host === pid) room.host = humans[0].pid;
    this.sendRoomState(room);
  }

  sendRoomState(room) {
    this.broadcast(room, {
      type: 'room_state',
      code: room.code,
      host: room.host,
      playing: !!room.game,
      players: room.members.map((m) => ({ pid: m.pid, name: m.name, connected: m.connected, bot: m.bot || null })),
      settings: room.settings,
      autoSize: mapSize(Math.max(2, room.members.length)),
    });
  }

  setSettings(room, pid, msg) {
    if (room.host !== pid || room.game) return;
    const s = { ...room.settings };
    if (msg.size === null) s.size = null;
    for (const k of ['size', 'mountains', 'cities']) {
      const v = msg[k];
      if (typeof v === 'number' && Number.isFinite(v)) {
        const [lo, hi] = SETTINGS_LIMITS[k];
        s[k] = Math.max(lo, Math.min(hi, Math.round(v)));
      }
    }
    room.settings = s;
    this.sendRoomState(room);
  }

  start(room, pid) {
    if (room.host !== pid || room.game) return;
    if (room.members.length < 2) return this.send(pid, { type: 'error', msg: '至少需要 2 人' });
    const n = room.members.length;
    room.gamePids = room.members.map((m) => m.pid);
    room.gameNames = room.members.map((m) => m.name);
    room.game = new Game(generateMap(n, Date.now(), room.settings), n);
    room.gameId = Date.now();
    const { width, height } = room.game;
    room.bots = room.members.map((m, p) => (m.bot ? new Bot(p, width, height, m.bot, room.gameId + p) : null));
    room.botMoveId = 0;
    this.sendRoomState(room);
    for (const m of room.members) this.send(m.pid, this.gameStartMsg(room, m.pid));
    for (const m of room.members) this.sendTick(room, m.pid);
    room.timer = setInterval(() => this.step(room), TICK_MS);
  }

  gameStartMsg(room, pid) {
    const g = room.game;
    return {
      type: 'game_start',
      gameId: room.gameId,
      width: g.width,
      height: g.height,
      me: room.gamePids.indexOf(pid),
      players: room.gameNames,
    };
  }

  step(room) {
    const g = room.game;
    const scores = g.scores();
    room.bots.forEach((bot, p) => {
      if (!bot || !g.players[p].alive) return;
      const mv = bot.decide(g.view(p), g.t, scores);
      g.clearQueue(p);
      if (mv) g.queueMove(p, { id: ++room.botMoveId, from: mv.from, to: mv.to, half: mv.half });
    });
    room.game.tick();
    for (const m of room.members) this.sendTick(room, m.pid);
    if (room.game.over) this.finish(room);
  }

  sendTick(room, pid) {
    if (!this.sockets.has(pid)) return; // 电脑和掉线的人不用发
    const g = room.game;
    const p = room.gamePids.indexOf(pid);
    if (p === -1) return;
    this.send(pid, {
      type: 'tick',
      turn: g.turn,
      cells: g.view(p),
      scores: g.scores(),
      ack: g.players[p].lastMoveId,
    });
  }

  finish(room) {
    clearInterval(room.timer);
    const g = room.game;
    this.broadcast(room, { type: 'game_over', winner: g.winner, winnerName: room.gameNames[g.winner] });
    room.game = null;
    room.gamePids = [];
    room.bots = [];
    this.sendRoomState(room);
  }

  gameInput(room, pid, msg) {
    const p = room.gamePids.indexOf(pid);
    if (!room.game || p === -1) return;
    if (msg.type === 'move') {
      room.game.queueMove(p, { id: msg.id, from: msg.from, to: msg.to, half: msg.half });
    } else {
      room.game.clearQueue(p);
    }
  }
}

function cleanName(name) {
  const s = typeof name === 'string' ? name.trim().slice(0, 12) : '';
  return s || '玩家';
}

module.exports = { Lobby };
