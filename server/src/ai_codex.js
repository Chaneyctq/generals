const {
  MOUNTAIN, CITY, GENERAL, FOG, FOG_OBSTACLE,
} = require('./constants');

// 只依赖玩家视角信息的电脑玩家。
class Bot {
  constructor(me, width, height, level = 'medium', seed = Date.now()) {
    this.me = me;
    this.width = width;
    this.height = height;
    this.size = width * height;
    this.seed = (seed ^ ((me + 1) * 0x9e3779b9)) >>> 0;
    this.terrain = new Int8Array(this.size).fill(-1);
    this.lastOwner = new Int8Array(this.size).fill(-2);
    this.lastArmy = new Int32Array(this.size);
    this.lastSeen = new Int32Array(this.size).fill(-1);
    this.general = -1;
    this.level = level;
  }

  decode(code) {
    const terrain = code & 7;
    if (terrain === FOG || terrain === FOG_OBSTACLE) {
      return { terrain, owner: -2, army: 0, visible: false };
    }
    return {
      terrain,
      owner: ((code >> 3) & 15) - 1,
      army: code >> 7,
      visible: true,
    };
  }

  forNeighbors(i, fn) {
    const x = i % this.width;
    const y = (i / this.width) | 0;
    if (x > 0) fn(i - 1);
    if (x + 1 < this.width) fn(i + 1);
    if (y > 0) fn(i - this.width);
    if (y + 1 < this.height) fn(i + this.width);
  }

  manhattan(a, b) {
    return Math.abs((a % this.width) - (b % this.width))
      + Math.abs(((a / this.width) | 0) - ((b / this.width) | 0));
  }

  remember(cells, t) {
    for (let i = 0; i < this.size; i++) {
      const cell = this.decode(cells[i]);
      if (!cell.visible) continue;
      this.terrain[i] = cell.terrain;
      this.lastOwner[i] = cell.owner;
      this.lastArmy[i] = cell.army;
      this.lastSeen[i] = t;
      if (cell.owner === this.me && cell.terrain === GENERAL) this.general = i;
    }
  }

  addGoals(cells, visible, scores) {
    const goals = [];
    let strongest = -1;
    let strongestArmy = -1;
    for (let p = 0; p < scores.length; p++) {
      if (p !== this.me && scores[p].alive && scores[p].army > strongestArmy) {
        strongest = p;
        strongestArmy = scores[p].army;
      }
    }

    for (let i = 0; i < this.size; i++) {
      const cell = visible[i];
      if (cell.owner === this.me || cell.owner === -2) continue;
      if (!cell.visible && this.terrain[i] === -1) continue;
      const terrain = cell.visible ? cell.terrain : this.terrain[i];
      const owner = cell.visible ? cell.owner : this.lastOwner[i];
      const army = cell.visible ? cell.army : this.lastArmy[i];
      if (terrain === MOUNTAIN) continue;
      if (terrain === CITY && owner < 0) {
        goals.push({ index: i, kind: 'city', weight: 1600 + army * 2 });
      } else if (owner >= 0 && scores[owner] && scores[owner].alive) {
        let weight = 2600 + army * 3;
        if (owner === strongest) weight += 500;
        if (terrain === GENERAL) weight += 100000;
        goals.push({ index: i, kind: 'enemy', weight });
      }
    }
    return goals;
  }

  distanceField(goals, cells) {
    const distance = new Int16Array(this.size).fill(30000);
    const queue = new Int32Array(this.size);
    let head = 0;
    let tail = 0;
    for (const goal of goals) {
      distance[goal.index] = 0;
      queue[tail++] = goal.index;
    }
    while (head < tail) {
      const current = queue[head++];
      this.forNeighbors(current, (next) => {
        if (distance[next] !== 30000) return;
        const terrain = cells[next] & 7;
        if (terrain === MOUNTAIN || terrain === FOG_OBSTACLE) return;
        distance[next] = distance[current] + 1;
        queue[tail++] = next;
      });
    }
    return distance;
  }

  buildThreats(visible, scores) {
    const threats = new Int32Array(this.size);
    for (let i = 0; i < this.size; i++) {
      const enemy = visible[i];
      if (!enemy.visible || enemy.owner < 0 || enemy.owner === this.me) continue;
      if (!scores[enemy.owner] || !scores[enemy.owner].alive) continue;
      const attack = Math.max(0, enemy.army - 1);
      if (!attack) continue;
      this.forNeighbors(i, (to) => {
        const target = visible[to];
        if (target.visible && target.owner === this.me && attack > target.army) {
          threats[to] = Math.max(threats[to], attack - target.army);
        }
      });
    }
    return threats;
  }

  unknownAround(i, cells) {
    let count = 0;
    this.forNeighbors(i, (n) => {
      const terrain = cells[n] & 7;
      if (terrain === FOG || terrain === FOG_OBSTACLE) count++;
    });
    return count;
  }

  choose(cells, t, scores) {
    const visible = new Array(this.size);
    for (let i = 0; i < this.size; i++) visible[i] = this.decode(cells[i]);
    const goals = this.addGoals(cells, visible, scores);
    const distance = this.distanceField(goals, cells);
    const threats = this.buildThreats(visible, scores);
    let best = null;
    let bestScore = -Infinity;

    for (let from = 0; from < this.size; from++) {
      const source = visible[from];
      if (!source.visible || source.owner !== this.me || source.army <= 1) continue;
      this.forNeighbors(from, (to) => {
        const target = visible[to];
        if (!target.visible || target.terrain === MOUNTAIN) return;
        let score;
        if (target.owner !== this.me) {
          const moving = source.army - 1;
          const captures = moving > target.army;
          const threatened = threats[to] > 0;
          if (!captures && !threatened) return;
          if (captures) {
            score = 5000 + Math.min(1000, moving - target.army) * 10;
            if (target.terrain === GENERAL) score += 1000000;
            if (target.terrain === CITY) score += 30000;
            if (target.owner >= 0) score += 12000;
            score += this.unknownAround(to, cells) * 20;
          } else {
            score = 40000 + threats[to] * 20;
          }
        } else {
          const sourceDistance = distance[from];
          const targetDistance = distance[to];
          const reveals = this.unknownAround(to, cells);
          if (targetDistance >= sourceDistance && reveals === 0 && threats[to] === 0) return;
          score = 1200 + (sourceDistance - targetDistance) * 700
            + Math.min(source.army - target.army, 40) * 20
            + reveals * 90 + threats[to] * 100;
        }
        if (score > bestScore) {
          bestScore = score;
          best = { from, to, half: false };
        }
      });
    }
    if (best && bestScore >= 5000) return best;

    for (let from = 0; from < this.size; from++) {
      const source = visible[from];
      if (!source.visible || source.owner !== this.me || source.army <= 1) continue;
      this.forNeighbors(from, (to) => {
        const target = visible[to];
        if (!target.visible || target.owner !== -1 || target.terrain !== 0) return;
        let score = 500 + Math.min(source.army - 1, 40) * 20;
        score += this.unknownAround(to, cells) * 100;
        score -= Math.max(0, distance[from] - distance[to]) * 10;
        if (score > bestScore) {
          bestScore = score;
          best = { from, to, half: false };
        }
      });
    }
    return best;
  }

  decide(cells, t, scores) {
    if (!Array.isArray(cells) || cells.length !== this.size) return null;
    this.remember(cells, t);
    return this.choose(cells, t, scores);
  }
}

module.exports = { Bot };
