const {
  MOUNTAIN, CITY, GENERAL, FOG, FOG_OBSTACLE, MAX_QUEUE,
} = require('./constants');

// 一局游戏的纯逻辑，不涉及网络和定时器。
// 每次 tick() 是半个回合：每个玩家最多执行一步；每 2 tick 王城和城市产兵，每 50 tick 所有领地产兵。
class Game {
  constructor(map, playerCount) {
    this.width = map.width;
    this.height = map.height;
    this.terrain = Uint8Array.from(map.terrain);
    this.army = Int32Array.from(map.army);
    this.owner = new Int8Array(this.width * this.height).fill(-1);
    this.players = [];
    for (let p = 0; p < playerCount; p++) {
      const g = map.generals[p];
      this.owner[g] = p;
      this.players.push({ alive: true, general: g, queue: [], lastMoveId: 0 });
    }
    this.t = 0;
    this.winner = -1;
  }

  get turn() {
    return this.t >> 1;
  }

  get over() {
    return this.winner !== -1;
  }

  adjacent(a, b) {
    const w = this.width;
    const n = this.width * this.height;
    if (a < 0 || b < 0 || a >= n || b >= n) return false;
    if (b === a - w || b === a + w) return true;
    if (b === a - 1) return a % w !== 0;
    if (b === a + 1) return b % w !== 0;
    return false;
  }

  // 入队时只检查格式；能否真正执行到轮到它时再判断
  queueMove(p, move) {
    const pl = this.players[p];
    if (!pl || !pl.alive || this.over) return false;
    const { id, from, to, half } = move;
    if (!Number.isInteger(id) || !this.adjacent(from, to)) return false;
    if (this.terrain[to] === MOUNTAIN) return false;
    if (pl.queue.length >= MAX_QUEUE) return false;
    pl.queue.push({ id, from, to, half: !!half });
    return true;
  }

  clearQueue(p) {
    const pl = this.players[p];
    if (pl) pl.queue.length = 0;
  }

  tick() {
    if (this.over) return;
    this.t++;
    const count = this.players.length;
    for (let k = 0; k < count && !this.over; k++) {
      const p = (this.t + k) % count; // 每 tick 轮换先手
      if (this.players[p].alive) this.runNextMove(p);
    }
    if (this.t % 2 === 0) {
      for (let i = 0; i < this.terrain.length; i++) {
        if (this.owner[i] >= 0 && (this.terrain[i] === GENERAL || this.terrain[i] === CITY)) this.army[i]++;
      }
    }
    if (this.t % 50 === 0) {
      for (let i = 0; i < this.terrain.length; i++) {
        if (this.owner[i] >= 0) this.army[i]++;
      }
    }
  }

  // 跳过已经不合法的步骤，执行队列里第一个合法的
  runNextMove(p) {
    const pl = this.players[p];
    while (pl.queue.length) {
      const m = pl.queue.shift();
      pl.lastMoveId = m.id;
      if (this.owner[m.from] === p && this.army[m.from] > 1) {
        this.applyMove(p, m);
        return;
      }
    }
  }

  applyMove(p, { from, to, half }) {
    const moving = half ? this.army[from] >> 1 : this.army[from] - 1;
    this.army[from] -= moving;
    if (this.owner[to] === p) {
      this.army[to] += moving;
      return;
    }
    if (moving > this.army[to]) {
      const prev = this.owner[to];
      this.army[to] = moving - this.army[to];
      this.owner[to] = p;
      if (this.terrain[to] === GENERAL && prev >= 0) this.capture(p, prev, to);
    } else {
      this.army[to] -= moving;
    }
  }

  // 攻下王城：对方全部领地归己，兵力减半，王城变成城市
  capture(winner, loser, generalTile) {
    this.terrain[generalTile] = CITY;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] === loser) {
        this.owner[i] = winner;
        this.army[i] = Math.ceil(this.army[i] / 2);
      }
    }
    this.eliminate(loser);
  }

  // 投降或掉线超时：领地变中立，王城变城市
  surrender(p) {
    const pl = this.players[p];
    if (!pl || !pl.alive) return;
    this.terrain[pl.general] = CITY;
    for (let i = 0; i < this.owner.length; i++) {
      if (this.owner[i] === p) this.owner[i] = -1;
    }
    this.eliminate(p);
  }

  eliminate(p) {
    const pl = this.players[p];
    pl.alive = false;
    pl.queue.length = 0;
    const alive = this.players.filter((x) => x.alive);
    if (alive.length === 1) this.winner = this.players.indexOf(alive[0]);
  }

  visibility(p) {
    const w = this.width, h = this.height;
    const vis = new Uint8Array(w * h);
    if (!this.players[p].alive || this.over) return vis.fill(1);
    for (let i = 0; i < vis.length; i++) {
      if (this.owner[i] !== p) continue;
      const x = i % w, y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) vis[ny * w + nx] = 1;
        }
      }
    }
    return vis;
  }

  // 玩家视角的地图，每格压成一个整数：地形 + 8*(归属+1) + 128*兵力
  view(p) {
    const vis = this.visibility(p);
    const out = new Array(vis.length);
    for (let i = 0; i < vis.length; i++) {
      if (vis[i]) {
        out[i] = this.terrain[i] + 8 * (this.owner[i] + 1) + 128 * this.army[i];
      } else {
        const t = this.terrain[i];
        out[i] = t === MOUNTAIN || t === CITY ? FOG_OBSTACLE : FOG;
      }
    }
    return out;
  }

  scores() {
    const s = this.players.map((pl) => ({ army: 0, land: 0, alive: pl.alive }));
    for (let i = 0; i < this.owner.length; i++) {
      const o = this.owner[i];
      if (o >= 0) {
        s[o].army += this.army[i];
        s[o].land++;
      }
    }
    return s;
  }
}

module.exports = { Game };
