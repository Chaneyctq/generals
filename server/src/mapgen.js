const { EMPTY, MOUNTAIN, CITY, GENERAL, DEFAULT_SETTINGS } = require('./constants');

// 可复现的随机数（测试时传固定种子）
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mapSize(playerCount) {
  return 15 + Math.floor(1.75 * playerCount); // 2 人 18，8 人 29
}

// 从 start 出发，不穿过山地，能到达的格子
function reachable(w, h, terrain, start) {
  const seen = new Uint8Array(w * h);
  const stack = [start];
  seen[start] = 1;
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i / w) | 0;
    const next = [];
    if (x > 0) next.push(i - 1);
    if (x < w - 1) next.push(i + 1);
    if (y > 0) next.push(i - w);
    if (y < h - 1) next.push(i + w);
    for (const j of next) {
      if (!seen[j] && terrain[j] !== MOUNTAIN) {
        seen[j] = 1;
        stack.push(j);
      }
    }
  }
  return seen;
}

function tryGenerate(playerCount, rand, size, mountainRate, cityRate) {
  const w = size;
  const h = w;
  const n = w * h;
  const terrain = new Uint8Array(n);
  const army = new Int32Array(n);
  const rnd = (k) => Math.floor(rand() * k);

  for (let i = 0; i < n; i++) {
    if (rand() < mountainRate) terrain[i] = MOUNTAIN;
  }

  // 王城：随机放置，保证两两曼哈顿距离不小于 minDist，失败就逐步放宽
  const generals = [];
  let minDist = Math.floor(w * 0.6);
  let attempts = 0;
  while (generals.length < playerCount) {
    if (++attempts > 2000) {
      minDist--;
      attempts = 0;
      if (minDist < 3) return null;
    }
    const i = rnd(n);
    if (terrain[i] !== EMPTY) continue;
    const x = i % w, y = (i / w) | 0;
    const ok = generals.every((g) => Math.abs(g % w - x) + Math.abs(((g / w) | 0) - y) >= minDist);
    if (ok) generals.push(i);
  }
  for (const g of generals) {
    terrain[g] = GENERAL;
    army[g] = 1;
  }

  const cityCount = Math.round(n * cityRate);
  for (let placed = 0, tries = 0; placed < cityCount && tries < 10000; tries++) {
    const i = rnd(n);
    if (terrain[i] !== EMPTY) continue;
    terrain[i] = CITY;
    army[i] = 40 + rnd(11);
    placed++;
  }

  const seen = reachable(w, h, terrain, generals[0]);
  if (!generals.every((g) => seen[g])) return null;

  return { width: w, height: h, terrain, army, generals };
}

function generateMap(playerCount, seed = Date.now(), settings = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const size = s.size || mapSize(playerCount);
  const rand = mulberry32(seed);
  let mountainRate = s.mountains / 100;
  for (let i = 1; i <= 200; i++) {
    const map = tryGenerate(playerCount, rand, size, mountainRate, s.cities / 100);
    if (map) return map;
    // 山太密导致王城之间不连通时，逐步减少山
    if (i % 20 === 0) mountainRate = Math.max(0, mountainRate - 0.05);
  }
  throw new Error('map generation failed');
}

module.exports = { generateMap, mapSize, reachable, mulberry32 };
