const test = require('node:test');
const assert = require('node:assert');
const { Game } = require('../src/game');
const { generateMap } = require('../src/mapgen');
const { Bot } = require('../src/ai');
const { MOUNTAIN, CITY, GENERAL } = require('../src/constants');
const { play } = require('./arena');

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

function step(g, bots) {
  const scores = g.scores();
  bots.forEach((bot, p) => {
    if (!bot || !g.players[p].alive) return;
    const mv = bot.decide(g.view(p), g.t, scores);
    g.clearQueue(p);
    if (mv) g.queueMove(p, { id: g.t + 1, ...mv });
  });
  g.tick();
}

test('电脑每一步都从自己有兵的格子走向相邻的非山地格', () => {
  const g = new Game(generateMap(2, 42), 2);
  const bots = ['hard', 'medium'].map((lv, p) => new Bot(p, g.width, g.height, lv, p));
  let moves = 0;
  while (!g.over && g.t < 600) {
    const scores = g.scores();
    for (let p = 0; p < 2; p++) {
      if (!g.players[p].alive) continue;
      const mv = bots[p].decide(g.view(p), g.t, scores);
      if (!mv) continue;
      moves++;
      assert.strictEqual(g.owner[mv.from], p);
      assert.ok(g.army[mv.from] > 1);
      g.clearQueue(p);
      assert.ok(g.queueMove(p, { id: moves, ...mv }), `非法步骤 ${JSON.stringify(mv)}`);
    }
    g.tick();
  }
  assert.ok(moves > 200);
});

test('三档难度都会斩首看得到的弱小王城', () => {
  for (const level of ['easy', 'medium', 'hard']) {
    const g = makeGame(['0.1']);
    g.owner[1] = 0;
    g.army[0] = 30;
    g.army[2] = 5;
    const bots = [new Bot(0, 3, 1, level, 1), null];
    for (let i = 0; i < 20 && !g.over; i++) step(g, bots);
    assert.strictEqual(g.winner, 0, level);
  }
});

test('敌军逼近王城时回防：把附近的兵收回王城', () => {
  const g = makeGame(['0.....1.', '........']);
  for (const i of [1, 2, 3, 8, 9, 10]) g.owner[i] = 0;
  for (const i of [8, 9, 10]) g.army[i] = 10;
  for (const i of [1, 2, 3]) g.army[i] = 1;
  g.army[0] = 5;
  g.owner[4] = 1;
  g.army[4] = 30; // 离王城 4 步的敌方大军
  const bot = new Bot(0, g.width, g.height, 'hard', 1);
  bot.decide(g.view(0), g.t, g.scores());
  assert.strictEqual(bot.plan.kind, 'defend');
  for (let i = 0; i < 4; i++) step(g, [bot, null]);
  assert.ok(g.army[0] >= 25, `王城只有 ${g.army[0]}`);
});

test('迷雾里看不到的王城不会被当成目标', () => {
  const g = makeGame(['0.......1']);
  const bot = new Bot(0, g.width, g.height, 'hard', 1);
  bot.decide(g.view(0), g.t, g.scores());
  assert.strictEqual(bot.enemyGenerals.size, 0);
});

test('难度梯度：困难稳赢简单，中等稳赢简单', () => {
  for (const [strong, weak] of [['hard', 'easy'], ['medium', 'easy']]) {
    let wins = 0;
    for (let k = 0; k < 4; k++) {
      const levels = k % 2 ? [weak, strong] : [strong, weak];
      const r = play(levels, 2000 + k);
      if (r.winner >= 0 && levels[r.winner] === strong) wins++;
    }
    assert.ok(wins >= 3, `${strong} 对 ${weak} 只赢了 ${wins}/4`);
  }
});
