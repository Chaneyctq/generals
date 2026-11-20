// 端到端模拟：起一个服务进程，N 个脚本客户端建房、开局、贪心扩张，
// 中途测一次断线重连，再让大部分人掉线超时投降，直到分出胜负。
// 用法：node test/sim.js [人数，默认 8]
const { spawn } = require('child_process');
const path = require('path');
const crypto = require('crypto');
const WebSocket = require('ws');

const N = Number(process.argv[2]) || 8;
const PORT = 3999;
const URL = `ws://localhost:${PORT}`;
const MOUNTAIN = 1, FOG = 4, FOG_OBSTACLE = 5;

const server = spawn(process.execPath, [path.join(__dirname, '../src/index.js')], {
  env: { ...process.env, PORT, TICK_MS: 10, RECONNECT_GRACE_MS: 300 },
  stdio: ['ignore', 'inherit', 'inherit'],
});

function fail(msg) {
  console.error('FAIL:', msg);
  server.kill();
  process.exit(1);
}
setTimeout(() => fail('timeout'), 60000);

class Bot {
  constructor(i) {
    this.i = i;
    this.pid = crypto.randomUUID();
    this.moveId = 0;
    this.ticks = 0;
    this.gameStarts = 0;
    this.connect();
  }

  connect() {
    this.ws = new WebSocket(URL);
    this.ws.on('open', () => this.send({ type: 'hello', pid: this.pid, name: `bot${this.i}` }));
    this.ws.on('message', (d) => this.onMessage(JSON.parse(d)));
  }

  send(msg) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  onMessage(msg) {
    this.onAny && this.onAny(msg);
    if (msg.type === 'error') fail(`bot${this.i} error: ${msg.msg}`);
    if (msg.type === 'game_start') {
      this.gameStarts++;
      Object.assign(this, { w: msg.width, h: msg.height, me: msg.me });
    }
    if (msg.type === 'tick') {
      this.ticks++;
      if (msg.cells.length !== this.w * this.h) fail('cells length mismatch');
      this.lastScores = msg.scores;
      if (msg.ack >= this.moveId) this.act(msg.cells);
    }
    if (msg.type === 'game_over') this.gameOver = msg;
  }

  // 贪心：兵最多的格子往 敌方 > 中立空地 > 自己 的方向走
  act(cells) {
    const { w, me } = this;
    const owner = (c) => ((c >> 3) & 15) - 1;
    const army = (c) => Math.floor(c / 128);
    let best = -1;
    cells.forEach((c, i) => {
      if (owner(c) === me && army(c) > 1 && (best === -1 || army(c) > army(cells[best]))) best = i;
    });
    if (best === -1) return;
    const x = best % w;
    const options = [best - w, best + w, x > 0 ? best - 1 : -1, x < w - 1 ? best + 1 : -1]
      .filter((j) => j >= 0 && j < cells.length)
      .filter((j) => ![MOUNTAIN, FOG_OBSTACLE].includes(cells[j] & 7));
    if (!options.length) return;
    const rank = (j) => {
      const c = cells[j], o = owner(c), t = c & 7;
      if (o >= 0 && o !== me) return 3;
      if (t === FOG || (o === -1 && t !== 2)) return 2;
      return Math.random();
    };
    options.sort((a, b) => rank(b) - rank(a));
    this.send({ type: 'move', id: ++this.moveId, from: best, to: options[0] });
  }
}

setTimeout(run, 500);

function run() {
  const bots = Array.from({ length: N }, (_, i) => new Bot(i));
  const host = bots[0];
  let code;

  host.onAny = (msg) => {
    if (msg.type === 'hello_ok') host.send({ type: 'create_room', name: 'host' });
    if (msg.type === 'room_state' && !code) {
      code = msg.code;
      for (const b of bots.slice(1)) b.send({ type: 'join_room', code });
    }
    if (msg.type === 'room_state' && !msg.playing && msg.players.length === N && !host.started) {
      host.started = true;
      host.send({ type: 'start' });
    }
  };

  const check = setInterval(() => {
    if (!host.started || host.ticks === 0) return;
    if (host.ticks > 100 && !bots[1].reconnected) {
      bots[1].reconnected = true;
      bots[1].ws.close();
      bots[1].connect();
    }
    if (host.ticks > 200 && !host.dropped) {
      host.dropped = true;
      for (const b of bots.slice(2)) {
        b.ws.terminate();
        b.gone = true;
      }
    }
    const live = bots.filter((b) => !b.gone);
    if (live.every((b) => b.gameOver)) {
      clearInterval(check);
      const mes = new Set(bots.map((b) => b.me));
      if (mes.size !== N) fail('players did not get distinct indexes');
      if (bots[1].gameStarts !== 2) fail('reconnect did not resend game_start');
      const lands = host.lastScores.map((s) => s.land);
      console.log(`OK: ${N} players, ${host.ticks} ticks, winner ${host.gameOver.winnerName}, final land ${lands}`);
      server.kill();
      process.exit(0);
    }
  }, 20);
}
