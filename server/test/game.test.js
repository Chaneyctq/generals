const test = require('node:test');
const assert = require('node:assert');
const { Game } = require('../src/game');
const { generateMap, reachable } = require('../src/mapgen');
const { EMPTY, MOUNTAIN, CITY, GENERAL, FOG, FOG_OBSTACLE } = require('../src/constants');

// 用字符画建图：. 空地  # 山  C 城市(40)  0-7 王城
function makeGame(rows) {
  const height = rows.length, width = rows[0].length;
  const terrain = new Uint8Array(width * height);
  const army = new Int32Array(width * height);
  const generals = [];
  rows.join('').split('').forEach((ch, i) => {
    if (ch === '#') terrain[i] = MOUNTAIN;
    else if (ch === 'C') { terrain[i] = CITY; army[i] = 40; }
    else if (/\d/.test(ch)) { terrain[i] = GENERAL; army[i] = 1; generals[+ch] = i; }
  });
  return new Game({ width, height, terrain, army, generals }, generals.length);
}

const decode = (c) => ({ terrain: c & 7, owner: ((c >> 3) & 15) - 1, army: Math.floor(c / 128) });

test('王城每 2 tick 产 1 兵，普通领地每 50 tick 产 1 兵', () => {
  const g = makeGame(['0...1']);
  for (let i = 0; i < 4; i++) g.tick();
  assert.strictEqual(g.army[0], 3);
  g.owner[1] = 0;
  g.army[1] = 1;
  for (let i = 4; i < 50; i++) g.tick();
  assert.strictEqual(g.army[0], 1 + 25 + 1);
  assert.strictEqual(g.army[1], 2);
});

test('移动留 1 兵，半兵带走一半', () => {
  const g = makeGame(['0...1']);
  g.army[0] = 10;
  g.queueMove(0, { id: 1, from: 0, to: 1 });
  g.tick();
  assert.strictEqual(g.army[1], 9);
  assert.strictEqual(g.owner[1], 0);
  g.queueMove(0, { id: 2, from: 1, to: 2, half: true });
  g.tick();
  assert.strictEqual(g.army[2], 4);
  assert.strictEqual(g.army[1], 5);
});

test('进攻：兵力相减，严格大于才占领', () => {
  const g = makeGame(['0C...1']);
  g.army[0] = 41;
  g.queueMove(0, { id: 1, from: 0, to: 1 });
  g.tick();
  assert.strictEqual(g.owner[1], -1);
  assert.strictEqual(g.army[1], 0);
  g.army[0] = 5;
  g.queueMove(0, { id: 2, from: 0, to: 1 });
  g.tick();
  assert.strictEqual(g.owner[1], 0);
  assert.strictEqual(g.army[1], 5); // 剩 4，同一 tick 结束时城市产兵 +1
});

test('不合法的步骤被跳过，同 tick 执行下一个合法步骤', () => {
  const g = makeGame(['0...1']);
  g.army[0] = 5;
  g.queueMove(0, { id: 1, from: 2, to: 3 }); // 起点不是自己的
  g.queueMove(0, { id: 2, from: 0, to: 1 });
  g.tick();
  assert.strictEqual(g.owner[1], 0);
  assert.strictEqual(g.players[0].lastMoveId, 2);
});

test('入队拒绝不相邻、跨行和走进山地', () => {
  const g = makeGame(['0.#', '..1']);
  assert.strictEqual(g.queueMove(0, { id: 1, from: 0, to: 2 }), false);
  assert.strictEqual(g.queueMove(0, { id: 2, from: 2, to: 3 }), false); // 行尾到下一行行首
  assert.strictEqual(g.queueMove(0, { id: 3, from: 1, to: 2 }), false);
  assert.strictEqual(g.queueMove(0, { id: 4, from: 0, to: 3 }), true);
});

test('清空队列', () => {
  const g = makeGame(['0...1']);
  g.queueMove(0, { id: 1, from: 0, to: 1 });
  g.queueMove(0, { id: 2, from: 1, to: 2 });
  g.clearQueue(0);
  assert.strictEqual(g.players[0].queue.length, 0);
});

test('攻下王城：吞并领地、兵力减半、王城变城市、游戏结束', () => {
  const g = makeGame(['0..1.']);
  g.owner[4] = 1;
  g.army[4] = 9;
  g.army[3] = 2;
  g.owner[2] = 0;
  g.army[2] = 10;
  g.queueMove(0, { id: 1, from: 2, to: 3 });
  g.tick();
  assert.strictEqual(g.terrain[3], CITY);
  assert.strictEqual(g.owner[3], 0);
  assert.strictEqual(g.army[3], 7);
  assert.strictEqual(g.owner[4], 0);
  assert.strictEqual(g.army[4], 5);
  assert.strictEqual(g.winner, 0);
  assert.strictEqual(g.over, true);
});

test('三人局吞并一人后游戏继续', () => {
  const g = makeGame(['0.1.2']);
  g.army[0] = 10;
  g.queueMove(0, { id: 1, from: 0, to: 1 });
  g.queueMove(0, { id: 2, from: 1, to: 2 });
  g.tick();
  g.tick();
  assert.strictEqual(g.players[1].alive, false);
  assert.strictEqual(g.over, false);
});

test('投降：领地变中立，王城变城市', () => {
  const g = makeGame(['0.1']);
  g.owner[1] = 1;
  g.surrender(1);
  assert.strictEqual(g.owner[1], -1);
  assert.strictEqual(g.owner[2], -1);
  assert.strictEqual(g.terrain[2], CITY);
  assert.strictEqual(g.winner, 0);
});

test('迷雾：只看到己方周围一圈，迷雾中山地和城市显示为障碍，王城隐藏', () => {
  const g = makeGame([
    '0....',
    '.....',
    '...#C',
    '....1',
  ]);
  const v = g.view(0).map(decode);
  assert.deepStrictEqual(v[0], { terrain: GENERAL, owner: 0, army: 1 });
  assert.strictEqual(v[6].terrain, EMPTY); // 斜对角可见
  assert.strictEqual(v[2].terrain, FOG);
  assert.strictEqual(v[13].terrain, FOG_OBSTACLE);
  assert.strictEqual(v[14].terrain, FOG_OBSTACLE);
  assert.strictEqual(v[19].terrain, FOG);
  assert.strictEqual(v[19].owner, -1);
});

test('出局玩家看到全图', () => {
  const g = makeGame(['0...1.2']);
  g.surrender(2);
  assert.ok(g.view(2).every((c) => (c & 7) !== FOG));
});

test('计分', () => {
  const g = makeGame(['0...1']);
  g.army[0] = 5;
  g.owner[1] = 0;
  g.army[1] = 3;
  assert.deepStrictEqual(g.scores()[0], { army: 8, land: 2, alive: true });
});

test('随机地图：尺寸、王城数量、城市兵力、王城互相连通', () => {
  for (const players of [2, 4, 8]) {
    for (let seed = 1; seed <= 30; seed++) {
      const m = generateMap(players, seed);
      assert.strictEqual(m.generals.length, players);
      assert.strictEqual(new Set(m.generals).size, players);
      const seen = reachable(m.width, m.height, m.terrain, m.generals[0]);
      for (const gi of m.generals) {
        assert.strictEqual(m.terrain[gi], GENERAL);
        assert.ok(seen[gi]);
      }
      m.terrain.forEach((t, i) => {
        if (t === CITY) assert.ok(m.army[i] >= 40 && m.army[i] <= 50);
      });
    }
  }
});

test('同一种子生成同一张图', () => {
  assert.deepStrictEqual(generateMap(4, 7), generateMap(4, 7));
});

test('自定义地图：边长、无山无城、高密度山仍保证连通', () => {
  const big = generateMap(2, 1, { size: 40 });
  assert.strictEqual(big.width, 40);
  const flat = generateMap(4, 2, { size: 20, mountains: 0, cities: 0 });
  assert.ok(flat.terrain.every((t) => t === EMPTY || t === GENERAL));
  const dense = generateMap(8, 3, { size: 12, mountains: 40, cities: 10 });
  const seen = reachable(dense.width, dense.height, dense.terrain, dense.generals[0]);
  assert.ok(dense.generals.every((gi) => seen[gi]));
  const cities = generateMap(2, 4, { size: 20, mountains: 0, cities: 10 }).terrain.filter((t) => t === CITY).length;
  assert.strictEqual(cities, 40);
});
